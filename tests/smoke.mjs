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
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
  })
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } })
  const pageErrors = []
  page.on('pageerror', (e) => pageErrors.push(e.message))
  // ignore missing-resource noise (no /api under vite preview); everything else counts
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) pageErrors.push(m.text())
  })

  const t0 = Date.now()
  await page.goto(url, { waitUntil: 'load' })
  await page.waitForFunction(() => window.__G && window.__G.time > 0.2, null, { timeout: 240_000 })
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
    // one real frame: count draw calls across every pass
    const info = G.renderer.info
    info.autoReset = false; info.reset()
    G.postfxModule.render()
    out.drawCalls = info.render.calls
    info.autoReset = true
    // 20 simulated seconds of combat (player kept alive)
    G.postfxModule.render = () => {}
    for (let i = 0; i < 60 * 20; i++) { G.player.health = 100; G.renderLoop() }
    G.postfxModule.render = render
    out.stateAfter = G.state
    out.enemiesMoved = G.enemies.list.some((e) => e.speed > 0.05 || !e.alive)
    out.hud = !!document.getElementById('ammo')
    return out
  })

  check(r.menuState === 'menu', `starts on the main menu (state=${r.menuState})`)
  check(r.wave === 1 && r.enemies > 0, `wave 1 spawns soldiers (wave=${r.wave}, enemies=${r.enemies})`)
  check(r.drawCalls > 0 && r.drawCalls <= DRAW_CALL_BUDGET, `draw calls ${r.drawCalls} <= ${DRAW_CALL_BUDGET}`)
  check(r.stateAfter === 'playing', `still playing after 20s of combat (state=${r.stateAfter})`)
  check(r.enemiesMoved, 'soldiers move')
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
