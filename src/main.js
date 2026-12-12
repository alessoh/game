import { Events } from './core/events.js'
import { initRenderer } from './core/renderer.js'
import { initPostFX } from './core/postfx.js'
import { initTextures } from './world/textures.js'
import { initSky } from './world/sky.js'
import { initLighting } from './world/lighting.js'
import { initMap } from './world/map.js'
import { initController } from './player/controller.js'
import { initWeapons } from './player/weapons.js'
import { initEnemies } from './ai/enemies.js'
import { initParticles } from './fx/particles.js'
import { initDecals } from './fx/decals.js'
import { initAudio } from './audio/audio.js'
import { initHud } from './ui/hud.js'
import { initMenus } from './ui/menus.js'
import { initGame } from './game.js'
import { initBriefing } from './core/briefing.js'
import { initDebug } from './debug.js'
import { initQuality } from './core/quality.js'

const params = new URLSearchParams(location.search)

// G is the shared game context every module receives.
const G = {
  state: 'menu', // menu | playing | paused | dead
  time: 0,
  events: new Events(),
  settings: { sensitivity: 1, volume: 0.6, quality: 'high' },
  world: {
    colliders: [],      // AABBs {min: Vector3, max: Vector3}
    solids: [],         // meshes bullets/AI sight-rays hit
    enemyHitboxes: [],  // meshes with userData {enemy, part}
  },
  photoMode: params.get('photo') === '1',
  setState(to) {
    const from = G.state
    if (from === to) return
    G.state = to
    G.events.emit('stateChange', { from, to })
  },
}
window.__G = G // debugging convenience

// Init order matters: renderer → world → player → systems → UI → game.
const modules = [
  initRenderer(G),
  initTextures(G),
  initSky(G),
  initLighting(G),
  initMap(G),
  initController(G),
  initWeapons(G),
  initEnemies(G),
  initParticles(G),
  initDecals(G),
  initAudio(G),
  initHud(G),
  initMenus(G),
  initGame(G),
  initBriefing(G),
  initDebug(G),
]

let last = performance.now()
function frame(now = performance.now()) {
  requestAnimationFrame(frame)
  const dt = Math.min((now - last) / 1000, 1 / 20)
  last = now
  G.time += dt
  G.dt = dt
  for (const m of modules) m.update(dt)
  G.postfxModule.render()
}

// postfx must init after all scene content exists
G.postfxModule = initPostFX(G)
modules.push(G.postfxModule)
modules.push(initQuality(G)) // needs the composer + passes to exist

// expose a single-frame render for photo mode
G.renderLoop = () => {
  for (const m of modules) m.update(1 / 60)
  G.postfxModule.render()
}

frame()
