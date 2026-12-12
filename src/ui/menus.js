import { hfovToVfov, vfovToHfov } from '../core/utils.js'
// Main menu, pause menu, death screen, settings drawer, deploy sequence.
// Owns its DOM + CSS. While the game is in the 'menu' state this module also
// drives a slow cinematic camera over the map via G.cameraOverride.
export function initMenus(G) {
  const root = document.getElementById('ui')
  const el = document.createElement('div')
  el.id = 'menus'
  el.innerHTML = `
    <style>
      #menus {
        --fg: rgba(232, 236, 238, 0.88);
        --dim: rgba(232, 236, 238, 0.55);
        --faint: rgba(232, 236, 238, 0.32);
        --amber: #ffb24d;
        --amber-dim: rgba(255, 178, 77, 0.55);
        --red: #ff4a38;
        --hair: rgba(255, 255, 255, 0.22);
        position: absolute; inset: 0; pointer-events: none;
        font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
        color: var(--fg);
        -webkit-user-select: none; user-select: none;
      }
      #menus .mono { font-family: 'Cascadia Mono', Consolas, ui-monospace, monospace; }
      #menus .screen { position: absolute; inset: 0; display: none; }
      #menus .screen.active { display: flex; pointer-events: auto; }
      #menus button { font-family: inherit; }

      /* ================= MAIN MENU ================= */
      #screen-menu { flex-direction: column; justify-content: center; align-items: flex-start; padding-left: 9vw; }
      #screen-menu .scrim { position: absolute; inset: 0;
        background: linear-gradient(90deg, rgba(4, 6, 9, 0.86) 0%, rgba(4, 6, 9, 0.55) 38%, rgba(4, 6, 9, 0) 72%); }
      #screen-menu::before, #screen-menu::after { content: ''; position: absolute; left: 0; right: 0; height: 9vh; z-index: 1; }
      #screen-menu::before { top: 0; background: linear-gradient(rgba(2, 3, 5, 0.9), transparent); }
      #screen-menu::after { bottom: 0; background: linear-gradient(transparent, rgba(2, 3, 5, 0.9)); }
      .menu-col { position: relative; z-index: 2; display: flex; flex-direction: column; align-items: flex-start; }
      .eyebrow { font-size: 11px; letter-spacing: 6px; color: var(--amber-dim); margin-bottom: 14px; text-transform: uppercase; }
      #screen-menu h1 { font-size: clamp(64px, 10vw, 118px); line-height: 1; font-weight: 200;
        letter-spacing: 0.3em; margin-right: -0.3em; color: #f2ede2; text-transform: uppercase;
        text-shadow: 0 0 34px rgba(255, 168, 72, 0.3), 0 0 90px rgba(255, 140, 50, 0.18), 0 2px 6px rgba(0, 0, 0, 0.7); }
      #screen-menu.active h1 { animation: titleSpace 1.5s cubic-bezier(0.16, 0.8, 0.26, 1) backwards; }
      @keyframes titleSpace { from { letter-spacing: 0.52em; opacity: 0; filter: blur(6px); } }
      .menu-sub { font-size: 13px; letter-spacing: 9px; color: var(--dim); margin-top: 10px; text-transform: uppercase; }
      .hairline { width: 300px; height: 1px; margin: 30px 0 22px 0;
        background: linear-gradient(90deg, rgba(255, 178, 77, 0.6), rgba(255, 255, 255, 0.12) 60%, transparent); }
      #screen-menu.active .menu-col > * { animation: miIn 0.6s cubic-bezier(0.2, 0.7, 0.2, 1) backwards; }
      #screen-menu.active .menu-col > *:nth-child(1) { animation-delay: 0.15s; }
      #screen-menu.active .menu-col > *:nth-child(2) { animation-delay: 0.0s; }
      #screen-menu.active .menu-col > *:nth-child(3) { animation-delay: 0.25s; }
      #screen-menu.active .menu-col > *:nth-child(4) { animation-delay: 0.35s; }
      #screen-menu.active .menu-col > *:nth-child(5) { animation-delay: 0.45s; }
      #screen-menu.active .menu-col > *:nth-child(6) { animation-delay: 0.55s; }
      @keyframes miIn { from { opacity: 0; transform: translateX(-18px); } }

      /* menu items — CoD-style left column */
      .mi { display: flex; align-items: center; gap: 14px; width: 300px; background: none; border: none;
        border-left: 2px solid transparent; color: rgba(232, 236, 238, 0.72); font-size: 17px; font-weight: 300;
        letter-spacing: 6px; padding: 13px 18px; text-align: left; cursor: pointer; text-transform: uppercase;
        transition: color 0.16s, border-color 0.16s, background 0.16s, transform 0.16s;
        text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8); }
      .mi .acc { width: 8px; height: 1px; background: var(--amber); opacity: 0; transition: opacity 0.16s, width 0.16s; }
      .mi:hover { color: #fff; border-left-color: var(--amber); transform: translateX(6px);
        background: linear-gradient(90deg, rgba(255, 178, 77, 0.13), transparent 70%); }
      .mi:hover .acc { opacity: 1; width: 18px; }
      .mi.primary { color: #ffd9a4; }
      .mi.primary:hover { color: #ffe9c9; }

      .build { position: absolute; left: 32px; bottom: 26px; z-index: 2; font-size: 10px; letter-spacing: 3px;
        color: var(--faint); }
      .lock-hint { margin-top: 14px; font-size: 10px; letter-spacing: 2.5px; color: #e0a060; opacity: 0; transition: opacity 0.2s; }
      .lock-hint.show { opacity: 1; }
      .hint { position: absolute; right: 32px; bottom: 26px; z-index: 2; font-size: 10px; letter-spacing: 2.5px;
        color: var(--faint); text-transform: uppercase; }

      /* ================= PAUSE ================= */
      #screen-pause { flex-direction: column; justify-content: center; align-items: flex-start; padding-left: 9vw;
        background: rgba(5, 7, 10, 0.55);
        backdrop-filter: blur(12px) saturate(0.75) brightness(0.85);
        -webkit-backdrop-filter: blur(12px) saturate(0.75) brightness(0.85); }
      #screen-pause h1 { font-size: 44px; font-weight: 200; letter-spacing: 18px; margin-right: -18px;
        color: #eef1f3; text-transform: uppercase; text-shadow: 0 2px 12px rgba(0, 0, 0, 0.8); }

      /* ================= DEATH ================= */
      #screen-death { flex-direction: column; justify-content: center; align-items: center;
        background: radial-gradient(ellipse at center, rgba(70, 4, 2, 0.45), rgba(8, 4, 6, 0.9));
        backdrop-filter: blur(5px) saturate(0.6);
        -webkit-backdrop-filter: blur(5px) saturate(0.6); }
      #screen-death.active { animation: deathIn 1.6s ease both; }
      @keyframes deathIn { from { opacity: 0; } }
      .kia { font-size: clamp(64px, 9vw, 104px); font-weight: 200; letter-spacing: 0.34em; margin-right: -0.34em;
        color: #ff3b2d; text-transform: uppercase;
        text-shadow: 0 0 42px rgba(255, 40, 20, 0.5), 0 0 110px rgba(255, 40, 20, 0.3), 0 2px 8px rgba(0, 0, 0, 0.8); }
      #screen-death.active .kia { animation: kiaIn 1.8s cubic-bezier(0.16, 0.8, 0.26, 1) backwards; }
      @keyframes kiaIn { from { letter-spacing: 0.6em; opacity: 0; filter: blur(8px); } }
      .kia-sub { font-size: 12px; letter-spacing: 7px; color: var(--dim); margin-top: 14px; text-transform: uppercase; }
      #screen-death.active .kia-sub { animation: dfade 1s 0.5s both; }
      .stats { display: flex; gap: 14px; margin: 42px 0 38px 0; }
      #screen-death.active .stats { animation: dfade 1s 0.8s both; }
      @keyframes dfade { from { opacity: 0; transform: translateY(10px); } }
      .stat { min-width: 108px; padding: 14px 18px 12px 18px; text-align: center;
        border: 1px solid var(--hair); border-top: 2px solid rgba(255, 74, 56, 0.6);
        background: rgba(8, 10, 12, 0.5); }
      .stat .sv { font-size: 26px; font-weight: 600; letter-spacing: 1px; font-variant-numeric: tabular-nums; }
      .stat .sl { font-size: 9px; letter-spacing: 3px; color: var(--dim); margin-top: 4px; }
      .death-btns { display: flex; flex-direction: column; align-items: center; gap: 10px; }
      #screen-death.active .death-btns { animation: dfade 1s 1.1s both; }
      .btn { cursor: pointer; background: rgba(8, 10, 12, 0.5); border: 1px solid var(--hair);
        color: var(--fg); font-size: 14px; font-weight: 300; letter-spacing: 6px; padding: 13px 46px;
        text-transform: uppercase; transition: all 0.16s; text-shadow: 0 1px 3px rgba(0, 0, 0, 0.8); }
      .btn:hover { border-color: rgba(255, 255, 255, 0.5); color: #fff; background: rgba(255, 255, 255, 0.07); }
      .btn.primary { border-color: var(--amber-dim); color: #ffd9a4; }
      .btn.primary:hover { border-color: var(--amber); color: #ffe9c9; background: rgba(255, 178, 77, 0.14);
        box-shadow: 0 0 24px rgba(255, 160, 60, 0.15); }

      /* ================= SETTINGS DRAWER ================= */
      #settings { position: absolute; top: 0; right: 0; bottom: 0; width: 400px; z-index: 20;
        background: rgba(6, 9, 12, 0.92); border-left: 1px solid var(--hair);
        backdrop-filter: blur(14px); -webkit-backdrop-filter: blur(14px);
        transform: translateX(102%); transition: transform 0.28s cubic-bezier(0.2, 0.8, 0.2, 1);
        padding: 40px 36px; display: flex; flex-direction: column; }
      #settings.open { transform: translateX(0); pointer-events: auto; }
      .s-head { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 8px; }
      .s-title { font-size: 18px; font-weight: 300; letter-spacing: 8px; text-transform: uppercase; }
      .s-hair { height: 1px; background: linear-gradient(90deg, rgba(255, 178, 77, 0.5), transparent); margin-bottom: 26px; }
      .row { display: flex; align-items: center; gap: 12px; margin-bottom: 22px; }
      .rl { flex: 0 0 118px; font-size: 10px; letter-spacing: 2.5px; color: var(--dim); text-transform: uppercase; }
      .rv { flex: 0 0 44px; text-align: right; font-size: 12px; color: var(--fg); font-variant-numeric: tabular-nums; }
      #settings input[type=range] { flex: 1; -webkit-appearance: none; appearance: none; height: 2px;
        background: rgba(255, 255, 255, 0.18); outline: none; cursor: pointer; }
      #settings input[type=range]::-webkit-slider-thumb { -webkit-appearance: none; appearance: none;
        width: 5px; height: 16px; background: var(--amber); box-shadow: 0 0 6px rgba(255, 160, 60, 0.5); }
      #settings input[type=range]::-moz-range-thumb { width: 5px; height: 16px; border: none; border-radius: 0;
        background: var(--amber); }
      .seg { flex: 1; display: flex; gap: 4px; }
      .seg button { flex: 1; cursor: pointer; background: rgba(255, 255, 255, 0.04); border: 1px solid var(--hair);
        color: var(--dim); font-size: 10px; letter-spacing: 2px; padding: 7px 0 6px 0; transition: all 0.14s; }
      .seg button:hover { color: var(--fg); border-color: rgba(255, 255, 255, 0.4); }
      .seg button.sel { color: #ffd9a4; border-color: var(--amber-dim); background: rgba(255, 178, 77, 0.12); }
      .switch { position: relative; width: 42px; height: 20px; cursor: pointer; }
      .switch input { position: absolute; opacity: 0; width: 100%; height: 100%; margin: 0; cursor: pointer; }
      .switch .knob { position: absolute; inset: 0; border: 1px solid var(--hair); background: rgba(255, 255, 255, 0.05);
        transition: all 0.16s; pointer-events: none; }
      .switch .knob::after { content: ''; position: absolute; left: 3px; top: 3px; width: 12px; height: 12px;
        background: var(--dim); transition: all 0.16s; }
      .switch input:checked + .knob { border-color: var(--amber-dim); background: rgba(255, 178, 77, 0.12); }
      .switch input:checked + .knob::after { left: 25px; background: var(--amber); }
      .s-foot { margin-top: auto; }
      #btn-close-set { width: 100%; }

      /* ================= DEPLOY SEQUENCE ================= */
      #deploy { position: absolute; inset: 0; z-index: 30; display: none; background: #04060a; cursor: pointer;
        flex-direction: column; justify-content: center; align-items: flex-start; padding-left: 12vw;
        font-family: 'Cascadia Mono', Consolas, ui-monospace, monospace; }
      #deploy.active { display: flex; pointer-events: auto; }
      .d-eyebrow { font-size: 11px; letter-spacing: 7px; color: var(--amber-dim); margin-bottom: 20px; }
      .d-line { font-size: 17px; letter-spacing: 3px; color: rgba(232, 236, 238, 0.9); min-height: 26px;
        white-space: pre-wrap; max-width: min(64ch, 72vw); line-height: 1.55; }
      #d-bar { position: absolute; left: 12vw; bottom: 12vh; width: 240px; height: 1px; background: rgba(255, 255, 255, 0.14); }
      #d-fill { height: 100%; width: 0%; background: rgba(255, 178, 77, 0.9); }
      #d-skip { position: absolute; right: 32px; bottom: 26px; font-size: 10px; letter-spacing: 3px;
        color: var(--faint); }
    </style>

    <div class="screen" id="screen-menu">
      <div class="scrim"></div>
      <div class="menu-col">
        <div class="eyebrow mono">// TASK FORCE ASH — 0552 HRS</div>
        <h1>Ashfall</h1>
        <div class="menu-sub">Operation Ember Veil</div>
        <div class="hairline"></div>
        <button class="mi primary clickable" id="btn-deploy"><span class="acc"></span>Deploy</button>
        <button class="mi clickable" id="btn-settings"><span class="acc"></span>Settings</button>
      </div>
      <div class="build mono">ASHFALL // ALPHA BUILD — SECTOR 7</div>
      <div class="hint">WASD Move · Shift Sprint · Mouse2 Aim · R Reload · Space Jump · C Crouch</div>
    </div>

    <div class="screen" id="screen-pause">
      <div class="menu-col">
        <div class="eyebrow mono">// OPERATION SUSPENDED</div>
        <h1>Paused</h1>
        <div class="hairline"></div>
        <button class="mi primary clickable" id="btn-resume"><span class="acc"></span>Resume</button>
        <button class="mi clickable" id="btn-settings2"><span class="acc"></span>Settings</button>
        <button class="mi clickable" id="btn-quit"><span class="acc"></span>Main Menu</button>
        <div class="lock-hint mono" id="lock-hint">CLICK RESUME TO RE-ENGAGE THE MOUSE</div>
      </div>
    </div>

    <div class="screen" id="screen-death">
      <div class="kia">K.I.A.</div>
      <div class="kia-sub">You were eliminated</div>
      <div class="stats">
        <div class="stat"><div class="sv" id="st-wave">1</div><div class="sl">WAVE</div></div>
        <div class="stat"><div class="sv" id="st-kills">0</div><div class="sl">ELIMINATIONS</div></div>
        <div class="stat"><div class="sv" id="st-score">0</div><div class="sl">SCORE</div></div>
        <div class="stat"><div class="sv" id="st-acc">—</div><div class="sl">ACCURACY</div></div>
      </div>
      <div class="death-btns">
        <button class="btn primary clickable" id="btn-retry">Redeploy</button>
        <button class="btn clickable" id="btn-quit2">Main Menu</button>
      </div>
    </div>

    <div id="settings">
      <div class="s-head"><span class="s-title">Settings</span></div>
      <div class="s-hair"></div>
      <div class="row"><span class="rl">Sensitivity</span>
        <input type="range" class="clickable" id="opt-sens" min="0.2" max="2.5" step="0.05" value="1">
        <span class="rv" id="opt-sens-v">1.00</span></div>
      <div class="row"><span class="rl">Volume</span>
        <input type="range" class="clickable" id="opt-vol" min="0" max="1" step="0.05" value="0.6">
        <span class="rv" id="opt-vol-v">0.60</span></div>
      <div class="row"><span class="rl">Field of View</span>
        <input type="range" class="clickable" id="opt-fov" min="80" max="120" step="1" value="107">
        <span class="rv" id="opt-fov-v">107</span></div>
      <div class="row"><span class="rl">Quality</span>
        <div class="seg" id="opt-quality">
          <button class="clickable" data-q="low">LOW</button>
          <button class="clickable" data-q="medium">MED</button>
          <button class="clickable" data-q="high">HIGH</button>
        </div></div>
      <div class="row"><span class="rl">Motion Bob</span>
        <label class="switch clickable"><input type="checkbox" id="opt-bob" checked><span class="knob"></span></label>
        <span class="rv"></span></div>
      <div class="s-foot">
        <button class="btn clickable" id="btn-close-set">Close</button>
      </div>
    </div>

    <div id="deploy">
      <div class="d-eyebrow">DEPLOYING</div>
      <div class="d-line" id="d-line1"></div>
      <div class="d-line" id="d-line2"></div>
      <div id="d-bar"><div id="d-fill"></div></div>
      <div id="d-skip">CLICK TO SKIP</div>
    </div>
  `
  root.appendChild(el)

  const $ = (s) => el.querySelector(s)
  const screens = {
    menu: $('#screen-menu'),
    paused: $('#screen-pause'),
    dead: $('#screen-death'),
  }
  const settingsEl = $('#settings')
  const deployEl = $('#deploy')
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

  function show(name) {
    for (const k in screens) screens[k].classList.toggle('active', k === name)
  }

  // ---------------- UI sounds (audio module may subscribe; harmless if not)
  el.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('button, .switch, input')) G.events.emit('uiClick')
  })
  for (const b of el.querySelectorAll('button')) {
    b.addEventListener('mouseenter', () => G.events.emit('uiHover'))
  }

  // ---------------- settings: load / persist
  const LSKEY = 'ashfall.settings.v1'
  // fovSet is HORIZONTAL degrees at 16:9 (what the slider shows); G.view.fovBase
  // is the camera's VERTICAL fov. null = untouched, keep the default 75 vertical
  // (~107 horizontal). Older saves stored 90-110 that were applied as vertical
  // (a 121-134 degree fish-eye); they are re-read as horizontal on purpose.
  let fovSet = null
  const FOV_MIN = 80, FOV_MAX = 120
  const applyFov = (h) => { G.view.fovBase = hfovToVfov(h) }

  function saveSettings() {
    try {
      localStorage.setItem(LSKEY, JSON.stringify({
        sens: G.settings.sensitivity,
        vol: G.settings.volume,
        quality: G.settings.quality,
        fov: fovSet,
        bob: G.view.bobScale > 0.5,
      }))
    } catch (e) { /* storage unavailable */ }
  }

  function loadSettings() {
    let s = null
    try { s = JSON.parse(localStorage.getItem(LSKEY)) } catch (e) { /* ignore */ }
    if (!s || typeof s !== 'object') return
    if (typeof s.sens === 'number') G.settings.sensitivity = clamp(s.sens, 0.2, 2.5)
    if (typeof s.vol === 'number') {
      G.settings.volume = clamp(s.vol, 0, 1)
      G.audio?.setVolume?.(G.settings.volume)
    }
    if (s.quality === 'low' || s.quality === 'medium' || s.quality === 'high') G.settings.quality = s.quality
    if (typeof s.fov === 'number') {
      fovSet = clamp(Math.round(s.fov), FOV_MIN, FOV_MAX)
      applyFov(fovSet)
    }
    if (typeof s.bob === 'boolean') G.view.bobScale = s.bob ? 1 : 0
  }
  loadSettings()

  // reflect current values into the controls
  const sensIn = $('#opt-sens'), volIn = $('#opt-vol'), fovIn = $('#opt-fov'), bobIn = $('#opt-bob')
  sensIn.value = G.settings.sensitivity
  $('#opt-sens-v').textContent = G.settings.sensitivity.toFixed(2)
  volIn.value = G.settings.volume
  $('#opt-vol-v').textContent = G.settings.volume.toFixed(2)
  {
    const h = fovSet ?? Math.round(vfovToHfov(G.view.fovBase))
    fovIn.value = h
    $('#opt-fov-v').textContent = String(h)
  }
  bobIn.checked = G.view.bobScale > 0.5
  const qualBtns = $('#opt-quality').querySelectorAll('button')
  function markQuality() {
    for (const b of qualBtns) b.classList.toggle('sel', b.dataset.q === G.settings.quality)
  }
  markQuality()

  sensIn.oninput = (e) => {
    G.settings.sensitivity = parseFloat(e.target.value)
    $('#opt-sens-v').textContent = G.settings.sensitivity.toFixed(2)
    saveSettings()
  }
  volIn.oninput = (e) => {
    const v = parseFloat(e.target.value)
    G.settings.volume = v
    $('#opt-vol-v').textContent = v.toFixed(2)
    G.audio?.setVolume?.(v)
    saveSettings()
  }
  fovIn.oninput = (e) => {
    fovSet = clamp(parseFloat(e.target.value), FOV_MIN, FOV_MAX)
    applyFov(fovSet)
    $('#opt-fov-v').textContent = String(fovSet)
    saveSettings()
  }
  for (const b of qualBtns) {
    b.onclick = () => {
      G.settings.quality = b.dataset.q
      markQuality()
      saveSettings()
      G.events.emit('qualityChange', { quality: G.settings.quality })
    }
  }
  bobIn.onchange = () => {
    G.view.bobScale = bobIn.checked ? 1 : 0
    saveSettings()
  }

  let settingsOpen = false
  function openSettings() { settingsOpen = true; settingsEl.classList.add('open') }
  function closeSettings() { settingsOpen = false; settingsEl.classList.remove('open') }
  $('#btn-settings').onclick = openSettings
  $('#btn-settings2').onclick = openSettings
  $('#btn-close-set').onclick = closeSettings

  // ---------------- run stats (for the death screen)
  let shotsFired = 0, shotsHit = 0
  G.events.on('fire', () => { shotsFired++ })
  G.events.on('enemyHit', () => { shotsHit++ })
  G.events.on('gameReset', () => { shotsFired = 0; shotsHit = 0 })

  // ---------------- cinematic menu camera (G.cameraOverride)
  const CAM_DUR = [17, 13, 14]
  let camPath = 0, camT = 0, blendT = 1
  const cur = { px: 0, py: 0, pz: 0, lx: 0, ly: 0, lz: 0 }
  const prev = { px: 0, py: 0, pz: 0, lx: 0, ly: 0, lz: 0 }

  function pathPoint(i, t, o) {
    if (i === 0) {
      // wide orbital dolly around the compound
      const a = -0.7 + t * 0.062
      o.px = Math.cos(a) * 41
      o.py = 15 + Math.sin(t * 0.18) * 1.6
      o.pz = -6 + Math.sin(a) * 41
      o.lx = 0; o.ly = 3; o.lz = -8
    } else if (i === 1) {
      // low tracking shot across the southern approach
      const u = t / CAM_DUR[1]
      o.px = -30 + u * 56
      o.py = 2.6 + u * 1.6
      o.pz = 34 - u * 4
      o.lx = 0; o.ly = 4; o.lz = -22
    } else {
      // high crane descending toward the north compound
      const u = t / CAM_DUR[2]
      o.px = 10 - u * 18
      o.py = 22 - u * 10.5
      o.pz = 45 - u * 13
      o.lx = 0; o.ly = 2.5; o.lz = -34
    }
  }

  function copyPose(dst, src) {
    dst.px = src.px; dst.py = src.py; dst.pz = src.pz
    dst.lx = src.lx; dst.ly = src.ly; dst.lz = src.lz
  }

  function enterMenuCam(snap) {
    camPath = 0
    camT = 0
    if (snap) {
      blendT = 1
    } else {
      // ease from wherever the gameplay camera currently is
      const cam = G.camera
      const e = cam.matrixWorld.elements
      prev.px = cam.position.x; prev.py = cam.position.y; prev.pz = cam.position.z
      prev.lx = prev.px - e[8] * 20
      prev.ly = prev.py - e[9] * 20
      prev.lz = prev.pz - e[10] * 20
      blendT = 0
    }
  }

  function updateMenuCam(dt) {
    if (G.photoFrozen) return
    camT += dt
    if (camT > CAM_DUR[camPath]) {
      copyPose(prev, cur) // hold the outgoing frame, dissolve into the next path
      camPath = (camPath + 1) % CAM_DUR.length
      camT = 0
      blendT = 0
    }
    pathPoint(camPath, camT, cur)
    blendT = Math.min(1, blendT + dt / 2.4)
    const k = blendT * blendT * (3 - 2 * blendT)
    const px = prev.px + (cur.px - prev.px) * k
    const py = prev.py + (cur.py - prev.py) * k
    const pz = prev.pz + (cur.pz - prev.pz) * k
    const lx = prev.lx + (cur.lx - prev.lx) * k
    const ly = prev.ly + (cur.ly - prev.ly) * k
    const lz = prev.lz + (cur.lz - prev.lz) * k
    const cam = G.camera
    cam.position.set(px, py + Math.sin(camT * 0.5) * 0.25, pz)
    cam.lookAt(lx, ly, lz)
    cam.fov += (55 - cam.fov) * Math.min(1, dt * 2.5)
    cam.updateProjectionMatrix()
  }

  // ---------------- deploy sequence (brief, skippable)
  const D_L1 = 'SECTOR 7 — DAWN PATROL'
  const D_L2 = 'CLEAR THE COMPOUND. WEAPONS FREE.'
  const dLine1 = $('#d-line1'), dLine2 = $('#d-line2'), dFill = $('#d-fill')
  let deploying = false, deployT = 0, dLast = -1
  let dl2 = D_L2, dTotal = D_L1.length + D_L2.length, dRate = 42

  function startDeploy() {
    if (deploying) return
    deploying = true
    deployT = 0
    dLast = -1
    dl2 = D_L2 // instant canned placeholder; swapped if a briefing arrives in time
    dTotal = D_L1.length + dl2.length
    dRate = 42
    dLine1.textContent = ''
    dLine2.textContent = ''
    dFill.style.width = '0%'
    screens.menu.classList.remove('active')
    closeSettings()
    deployEl.classList.add('active')
    // mission briefing (Promise<string>) — only swap in if line 2 hasn't started
    // typing yet, and speed up so the whole sequence still finishes under 2s
    const p = G.getBriefing?.(1)
    if (p && p.then) {
      p.then((text) => {
        if (!deploying || !text || dLast > D_L1.length) return
        dl2 = String(text).toUpperCase().slice(0, 140)
        dTotal = D_L1.length + dl2.length
        dRate = Math.max(42, dTotal / 1.5)
      }).catch(() => {})
    }
  }

  function begin() {
    G.cameraOverride = false
    G.setState('playing')
    G.events.emit('gameStart')
  }

  function finishDeploy() {
    if (!deploying) return
    deploying = false
    deployEl.classList.remove('active')
    begin()
  }

  deployEl.addEventListener('click', finishDeploy)

  // ---------------- buttons
  $('#btn-deploy').onclick = () => { startDeploy() }
  $('#btn-resume').onclick = () => G.setState('playing')
  const lockHint = $('#lock-hint')
  G.events.on('pointerlockFailed', () => lockHint.classList.add('show'))
  $('#btn-retry').onclick = () => { begin() }
  const quit = () => G.setState('menu')
  $('#btn-quit').onclick = quit
  $('#btn-quit2').onclick = quit

  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Escape') return
    if (settingsOpen) { closeSettings(); return }
    // Esc only pauses. Resuming needs a click: an Esc keypress is not a user
    // gesture, so the browser would refuse the pointer lock.
    if (G.state === 'playing') G.setState('paused')
  })

  G.events.on('stateChange', ({ to }) => {
    if (to === 'playing') {
      show(null)
      closeSettings()
      deploying = false
      deployEl.classList.remove('active')
      G.cameraOverride = false
      lockHint.classList.remove('show')
      // pointer lock is requested by the controller on entering 'playing'
    } else if (to === 'menu') {
      show('menu')
      closeSettings()
      if (!G.photoMode) {
        G.cameraOverride = true
        enterMenuCam(false)
      }
    } else if (to === 'paused') {
      show('paused')
      document.exitPointerLock?.()
    } else if (to === 'dead') {
      $('#st-wave').textContent = G.run?.wave ?? 1
      $('#st-kills').textContent = G.run?.kills ?? 0
      $('#st-score').textContent = (G.run?.score ?? 0).toLocaleString('en-US')
      $('#st-acc').textContent = shotsFired > 0 ? Math.round(shotsHit / shotsFired * 100) + '%' : '—'
      show('dead')
      document.exitPointerLock?.()
    }
  })

  // boot: we start in the menu — take the camera for the cinematic
  show('menu')
  if (!G.photoMode) {
    G.cameraOverride = true
    enterMenuCam(true)
  }

  return {
    update(dt) {
      if (G.state === 'menu' && G.cameraOverride) updateMenuCam(dt)

      if (deploying) {
        deployT += dt
        const count = Math.min(dTotal, Math.floor(deployT * dRate))
        if (count !== dLast) {
          dLast = count
          if (count <= D_L1.length) {
            dLine1.textContent = D_L1.slice(0, count) + (count < D_L1.length ? '▌' : '')
            dLine2.textContent = ''
          } else {
            dLine1.textContent = D_L1
            dLine2.textContent = dl2.slice(0, count - D_L1.length) + (count < dTotal ? '▌' : '')
          }
        }
        dFill.style.width = Math.min(100, deployT / 1.8 * 100).toFixed(1) + '%'
        if (deployT >= 1.8) finishDeploy()
      }
    },
  }
}
