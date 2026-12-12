// Photo/debug mode for automated visual QA.
// Enable with ?photo=1 — skips menu, exposes window.__photo:
//   set(x, y, z, yawDeg, pitchDeg, fov?) — place the camera
//   spawnEnemies(n, frozen?)             — spawn soldiers (frozen = posed)
//   fire()                               — one shot (muzzle flash + tracer)
//   shot(maxWidth?)                      — render + return JPEG dataURL
//   hud(show)                            — toggle HUD visibility
export function initDebug(G) {
  if (!G.photoMode) return { update() {} }

  let frozen = false

  const api = {
    set(x, y, z, yawDeg = 0, pitchDeg = 0, fov) {
      const P = G.player
      P.pos.set(x, y, z)
      P.vel.set(0, 0, 0)
      P.yaw = yawDeg * Math.PI / 180
      P.pitch = pitchDeg * Math.PI / 180
      if (fov) { G.view.fovBase = fov; G.view.fovTarget = fov; G.camera.fov = fov }
      return 'ok'
    },
    spawnEnemies(n, freeze = true) {
      G.enemies.spawnWave(n)
      frozen = freeze
      return G.enemies.list.length
    },
    clearEnemies() { G.enemies.clear(); return 'ok' },
    fire() {
      G.weapons.firing = true
      setTimeout(() => { G.weapons.firing = false }, 30)
      return 'ok'
    },
    hud(show) {
      document.getElementById('ui').style.display = show ? '' : 'none'
      return 'ok'
    },
    shot(maxWidth = 1600) {
      // render one frame fresh, then read pixels
      G.renderLoop?.()
      const src = G.renderer.domElement
      const scale = Math.min(1, maxWidth / src.width)
      const c = document.createElement('canvas')
      c.width = Math.round(src.width * scale)
      c.height = Math.round(src.height * scale)
      c.getContext('2d').drawImage(src, 0, 0, c.width, c.height)
      return c.toDataURL('image/jpeg', 0.92)
    },
    get frozen() { return frozen },
    async save(name, maxWidth = 1600) {
      const data = api.shot(maxWidth)
      const r = await fetch('http://localhost:8787/shot', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name, data }),
      })
      return await r.text()
    },
  }
  window.__photo = api

  // photo mode: go straight into the game, silent audio
  setTimeout(() => {
    G.settings.volume = 0
    G.audio?.setVolume?.(0)
    G.setState('playing')
    G.events.emit('gameStart')
    // prevent auto wave spawns from moving things around: keep run paused-ish
    G.run.intermission = 99999
  }, 100)

  return {
    update() {
      if (frozen) {
        // hold enemies in place: zero their AI motion each frame by
        // restoring positions is complex; instead we simply skip their update
        // by monkey-flag — enemies module checks G.photoFrozen.
      }
      G.photoFrozen = frozen
    },
  }
}
