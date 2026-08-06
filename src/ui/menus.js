// Main menu, pause menu, death screen. Owns its DOM + CSS.
export function initMenus(G) {
  const root = document.getElementById('ui')
  const el = document.createElement('div')
  el.id = 'menus'
  el.innerHTML = `
    <style>
      #menus { position: absolute; inset: 0; font-family: 'Segoe UI', system-ui, sans-serif; color: #e8e4da; }
      #menus .screen { position: absolute; inset: 0; display: none; flex-direction: column; align-items: center; justify-content: center; background: rgba(5,6,10,0.72); backdrop-filter: blur(6px); }
      #menus .screen.active { display: flex; }
      #menus h1 { font-size: 84px; font-weight: 900; letter-spacing: 18px; margin-bottom: 6px; text-shadow: 0 4px 24px rgba(255,160,60,0.35); }
      #menus .sub { font-size: 15px; letter-spacing: 6px; opacity: 0.7; margin-bottom: 44px; text-transform: uppercase; }
      #menus button { pointer-events: auto; cursor: pointer; background: rgba(230,180,90,0.12); color: #f0ead9; border: 1px solid rgba(230,180,90,0.5); padding: 14px 54px; font-size: 19px; letter-spacing: 5px; text-transform: uppercase; margin: 7px; transition: all 0.15s; }
      #menus button:hover { background: rgba(230,180,90,0.32); border-color: #e6b45a; }
      #menus .settings { margin-top: 30px; font-size: 14px; opacity: 0.85; display: flex; flex-direction: column; gap: 10px; align-items: center; }
      #menus .settings label { display: flex; gap: 12px; align-items: center; pointer-events: auto; }
      #menus input[type=range] { width: 160px; }
      #menus .hint { position: absolute; bottom: 30px; font-size: 13px; letter-spacing: 2px; opacity: 0.55; }
      #menus .death-title { color: #ff4530; }
    </style>
    <div class="screen" id="screen-menu">
      <h1>ASHFALL</h1>
      <div class="sub">Operation Ember Veil — Sector 7</div>
      <button id="btn-deploy">Deploy</button>
      <div class="settings">
        <label>Sensitivity <input type="range" id="opt-sens" min="0.2" max="2.5" step="0.05" value="1"><span id="opt-sens-v">1.0</span></label>
        <label>Volume <input type="range" id="opt-vol" min="0" max="1" step="0.05" value="0.6"><span id="opt-vol-v">0.6</span></label>
      </div>
      <div class="hint">WASD move · SHIFT sprint · MOUSE2 aim · R reload · SPACE jump · C crouch</div>
    </div>
    <div class="screen" id="screen-pause">
      <h1 style="font-size:44px; letter-spacing:10px">PAUSED</h1>
      <button id="btn-resume">Resume</button>
      <button id="btn-quit">Main Menu</button>
    </div>
    <div class="screen" id="screen-death">
      <h1 class="death-title" style="font-size:54px; letter-spacing:12px">K.I.A.</h1>
      <div class="sub" id="death-stats"></div>
      <button id="btn-retry">Redeploy</button>
      <button id="btn-quit2">Main Menu</button>
    </div>
  `
  root.appendChild(el)

  const $ = (s) => el.querySelector(s)
  const screens = {
    menu: $('#screen-menu'),
    paused: $('#screen-pause'),
    dead: $('#screen-death'),
  }

  function show(name) {
    for (const k in screens) screens[k].classList.toggle('active', k === name)
  }

  $('#btn-deploy').onclick = () => { G.setState('playing'); G.events.emit('gameStart') }
  $('#btn-resume').onclick = () => G.setState('playing')
  $('#btn-retry').onclick = () => { G.setState('playing'); G.events.emit('gameStart') }
  const quit = () => G.setState('menu')
  $('#btn-quit').onclick = quit
  $('#btn-quit2').onclick = quit

  $('#opt-sens').oninput = (e) => {
    G.settings.sensitivity = parseFloat(e.target.value)
    $('#opt-sens-v').textContent = G.settings.sensitivity.toFixed(2)
  }
  $('#opt-vol').oninput = (e) => {
    const v = parseFloat(e.target.value)
    G.settings.volume = v
    $('#opt-vol-v').textContent = v.toFixed(2)
    G.audio?.setVolume?.(v)
  }

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Escape' && G.state === 'playing') G.setState('paused')
    else if (e.code === 'Escape' && G.state === 'paused') G.setState('playing')
  })

  G.events.on('stateChange', ({ to }) => {
    if (to === 'playing') {
      show(null)
      if (!G.photoMode) G.renderer.domElement.requestPointerLock?.()
    } else if (to === 'menu') show('menu')
    else if (to === 'paused') { show('paused'); document.exitPointerLock?.() }
    else if (to === 'dead') {
      $('#death-stats').textContent =
        `Wave ${G.run?.wave ?? 1} — ${G.run?.kills ?? 0} eliminations — score ${G.run?.score ?? 0}`
      show('dead')
      document.exitPointerLock?.()
    }
  })

  show('menu')
  return { update() {} }
}
