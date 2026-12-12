// Headless smoke test: boots the production build in Chromium (software
// WebGL via SwiftShader), starts a run, lets a wave spawn and fight, and
// fails on any page error or a draw-call regression.
//
//   npm run build && npm run test:smoke
//
// Needs Playwright's Chromium: `npx playwright install chromium` (CI does
// this). Set SMOKE_URL to test an already-running server instead of
// starting `vite preview`, and SMOKE_CHROME to use a system Chrome binary.
import { spawn } from 'node:child_process'
import { chromium } from 'playwright'

const DRAW_CALL_BUDGET = Number(process.env.SMOKE_DRAW_CALLS || 400) // HIGH, wave 1
const PORT = 4179
let server = null
let url = process.env.SMOKE_URL

async function startServer() {
  server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: 'ignore' })
  url = `http://localhost:${PORT}/`
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(url)).ok) return } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500))
  }
  throw new Error('vite preview did not start')
}

const failures = []
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${msg}`); if (!ok) failures.push(msg) }

let browser
try {
  if (!url) await startServer()
  browser = await chromium.launch({
    executablePath: process.env.SMOKE_CHROME || undefined, // optional system Chrome
    // full Chromium in new-headless mode: the default headless shell has no
    // usable WebGL, so the renderer never comes up
    channel: process.env.SMOKE_CHROME ? undefined : 'chromium',
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  })
  // small viewport + LOW quality keep software rendering tolerable on 2-core CI
  // runners (the draw-call check below switches to HIGH explicitly)
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } })
  await page.addInitScript(() => {
    try { localStorage.setItem('ashfall.settings.v1', JSON.stringify({ quality: 'low' })) } catch (e) { /* ignore */ }
  })
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  // ignore missing-resource noise (no /api under vite preview); everything else counts
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push(m.text())
  })

  const t0 = Date.now()
  await page.goto(url, { waitUntil: 'load' })
  const gl = await page.evaluate(() => {
    const c = document.createElement('canvas').getContext('webgl2')
    if (!c) return null
    const d = c.getExtension('WEBGL_debug_renderer_info')
    return d ? c.getParameter(d.UNMASKED_RENDERER_WEBGL) : 'webgl2'
  })
  check(!!gl, `WebGL 2 available (${gl})`)
  if (!gl) throw new Error('no WebGL 2 in this browser')
  try {
    await page.waitForFunction(() => window.__G && window.__G.time > 0, null, { timeout: 600_000 })
  } catch (e) {
    console.log('page errors so far:', pageErrors)
    throw e
  }
  check(true, `boots (${((Date.now() - t0) / 1000).toFixed(1)}s under software WebGL)`)

  const r = await page.evaluate(async () => {
    const G = window.__G
    const out = {}
    out.menuState = G.state
    G.cameraOverride = false
    G.setState('playing')
    G.events.emit('gameStart')
    G.run.intermission = 0
    // step the simulation without rendering so the test runs in real time
    const render = G.postfxModule.render
    G.postfxModule.render = () => {}
    for (let i = 0; i < 30 && !G.enemies.list.length; i++) G.renderLoop()
    out.enemies = G.enemies.list.length
    out.wave = G.run.wave
    G.postfxModule.render = render
    // one real frame on HIGH: count draw calls across every pass
    G.events.emit('qualityChange', { quality: 'high' })
    const info = G.renderer.info
    info.autoReset = false; info.reset()
    G.postfxModule.render()
    out.drawCalls = info.render.calls
    info.autoReset = true
    // 20 simulated seconds of combat (player kept alive)
    const start = G.enemies.list.map((e) => [e, e.root.position.x, e.root.position.z])
    G.postfxModule.render = () => {}
    for (let i = 0; i < 60 * 20; i++) { G.player.health = 100; G.renderLoop() }
    G.postfxModule.render = render
    out.stateAfter = G.state
    // furthest any soldier travelled from where it spawned
    out.maxTravel = Math.max(0, ...start.map(([e, x, z]) => Math.hypot(e.root.position.x - x, e.root.position.z - z)))
    out.hud = !!document.getElementById('ammo')
    return out
  })

  check(r.menuState === 'menu', `starts on the main menu (state=${r.menuState})`)
  check(r.wave === 1 && r.enemies > 0, `wave 1 spawns soldiers (wave=${r.wave}, enemies=${r.enemies})`)
  check(r.drawCalls > 0 && r.drawCalls <= DRAW_CALL_BUDGET, `draw calls ${r.drawCalls} <= ${DRAW_CALL_BUDGET}`)
  check(r.stateAfter === 'playing', `still playing after 20s of combat (state=${r.stateAfter})`)
  check(r.maxTravel > 2, `soldiers move (furthest travelled ${r.maxTravel.toFixed(1)}m)`)
  check(r.hud, 'HUD is mounted')
  check(pageErrors.length === 0, `no page errors${pageErrors.length ? ': ' + pageErrors.slice(0, 3).join(' | ') : ''}`)
} catch (e) {
  check(false, `smoke run crashed: ${e.message}`)
} finally {
  await browser?.close()
  server?.kill()
}

if (failures.length) {
  console.error(`\n${failures.length} smoke check(s) failed`)
  process.exit(1)
}
console.log('\nsmoke OK')
