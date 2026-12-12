# ASHFALL — Module Contract

Browser FPS, Three.js + Vite. Aesthetic target: modern Call of Duty (golden-hour
desert warzone, cinematic postprocessing, punchy gunfeel). This file is the
authority on cross-module APIs. **Do not change these APIs — richer internals
only.** If a module needs a new cross-module hook, add an event, don't reach
into another module's file.

## The `G` context (created in src/main.js)

| Field | Type | Meaning |
|---|---|---|
| `G.state` | `'menu'\|'playing'\|'paused'\|'dead'` | game state; change only via `G.setState(to)` |
| `G.time`, `G.dt` | number | seconds since boot / last frame delta |
| `G.events` | Events | emitter: `on(name,fn)`, `emit(name,payload)` |
| `G.settings` | `{sensitivity, volume, quality}` | user settings |
| `G.renderer, G.scene, G.camera` | three.js | main world render; camera rotation order `'YXZ'` |
| `G.vmScene, G.vmCamera` | three.js | weapon viewmodel overlay (own lights!) |
| `G.composer` | EffectComposer | render via composer only |
| `G.world.colliders` | `[{min:V3, max:V3}]` | AABBs the player collides with |
| `G.world.solids` | `Mesh[]` | bullet/sight raycast targets (world) |
| `G.world.enemyHitboxes` | `Mesh[]` | userData `{enemy, part:'head'\|'body'}` |
| `G.world.playerSpawn` | V3 | set by map |
| `G.world.enemySpawns` | `V3[]` | set by map |
| `G.world.coverPoints` | `V3[]` | set by map, used by AI |
| `G.player` | see controller | `pos`(feet) `vel yaw pitch health alive onGround crouched sprinting moving speedFrac` |
| `G.view` | see controller | `fovBase fovTarget recoilPitch recoilYaw adsFrac shake bobScale` |
| `G.weapons` | see weapons | `mag magSize reserve reserveMax firing reloading ads`, `addReserve(n)` |
| `G.enemies` | `{list, spawnWave(n), clear()}` | AI roster |
| `G.run` | `{wave kills score}` | current run stats |
| `G.audio` | `{ctx, master, setVolume(v)}` | WebAudio graph root |
| `G.sky` | `{uniforms, sunDir:V3}` | sun direction shared with lighting |
| `G.sun` | DirectionalLight | the sun |
| `G.photoMode` / `G.photoFrozen` | bool | automated-screenshot mode (see src/debug.js) |
| `G.cameraOverride` | bool | set true (e.g. by menus for an orbiting menu cam) to make the controller stop driving `G.camera`; the setter must animate the camera itself and set false when done |

Every module: `initX(G)` returns `{ update(dt) }`. Modules add their own
content to scenes in init. Wire cross-module reactions through events.

## Events (complete list — add new ones here if you add any)

| Event | Payload | Emitted by |
|---|---|---|
| `stateChange` | `{from, to}` | main |
| `gameStart` | — | menus (Deploy/Redeploy) |
| `gameReset` | — | game (clears run) |
| `resize` | `{w, h}` | renderer |
| `pointerlock` | `{locked}` | controller |
| `pointerlockFailed` | — | controller (browser refused the lock; state forced back to 'paused') |
| `jump` / `land` | `—` / `{force}` | controller |
| `fire` | `{origin, dir, muzzleWorld}` | weapons (player shot) |
| `hit` | `{point, normal, object, surface}` | weapons (world impact) |
| `enemyHit` | `{enemy, part, dmg, point}` | weapons |
| `enemyKilled` | `{enemy, headshot, pos}` | enemies |
| `enemyFire` | `{from, to, hit}` | enemies (shot at player) |
| `playerHit` | `{dmg, fromDir, from}` | enemies |
| `playerDied` | — | game |
| `ammoChange` | `{mag, reserve}` | weapons |
| `ammoPickup` | `{amount, reserve}` | weapons (kill scavenge / wave-clear top-up) |
| `dryFire` | — | weapons (trigger pulled with mag and reserve empty) |
| `reloadStart` / `reloadEnd` | `{duration}` / `{}` | weapons |
| `adsChange` | `{frac}` | weapons |
| `waveStart` / `waveClear` | `{n}` | game |
| `scoreChange` | `{score}` | game |
| `radio` | `{text}` | core/briefing (wave 2+ radio line; shown by HUD) |
| `slide` | `{speed}` | controller (sprint-slide start) |
| `shellEject` | `{pos, vel}` | weapons (world-space casing spawn) |
| `uiClick` / `uiHover` | — | menus (for UI sounds) |
| `qualityChange` | `{quality}` | menus (settings); applied by core/quality.js |

## File ownership (builder agents: touch ONLY your files)

| Files | Owner domain |
|---|---|
| `src/world/map.js`, `src/world/textures.js` | environment art |
| `src/world/sky.js`, `src/world/lighting.js` | atmosphere/lighting |
| `src/core/postfx.js` | postprocessing |
| `src/player/controller.js` | movement feel |
| `src/player/weapons.js` | weapons/viewmodel |
| `src/ai/enemies.js` | enemy models/AI/animation |
| `src/fx/particles.js`, `src/fx/decals.js` | combat FX |
| `src/audio/audio.js` | sound |
| `src/ui/hud.js`, `src/ui/menus.js` | UI |
| `src/main.js`, `src/game.js`, `src/core/*` (rest), `src/debug.js`, `index.html` | integrator (main loop) — DO NOT EDIT |

## Hard constraints

- Keep 60fps on a mid-range GPU: instanced meshes for repeated props, merged
  geometry for static detail, pooled particles, max ~200 draw calls.
- No external network assets, no downloads: all textures procedural
  (canvas/shader), all audio synthesized (WebAudio). `three` is the only
  runtime dependency of the game bundle (`@anthropic-ai/sdk` is used only by the
  serverless function in `api/`).
- Everything must survive `vite build` (no top-level await, ESM only).
- Respect `G.photoFrozen` (skip AI/motion updates when true).
- Do not remove or rename exported `init*` functions.
- Shadows: only meaningful casters (`castShadow`), everything `receiveShadow`.
- The viewmodel lives in `G.vmScene` (separate camera at origin) so it never
  clips walls; it needs its own lights matched to the sky.
