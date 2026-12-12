// In-game HUD: crosshair, hitmarkers, damage direction ring, ammo block,
// compass bearing tape, rotating radar, kill feed, score popups, streak
// callouts, wave banners, state chips. DOM + CSS owned entirely by this module.
export function initHud(G) {
  const root = document.getElementById('ui')
  const el = document.createElement('div')
  el.id = 'hud'
  el.innerHTML = `
    <style>
      #hud {
        --fg: rgba(232, 236, 238, 0.85);
        --dim: rgba(232, 236, 238, 0.5);
        --faint: rgba(232, 236, 238, 0.28);
        --amber: #ffb24d;
        --red: #ff4a38;
        --hair: rgba(255, 255, 255, 0.25);
        position: absolute; inset: 0; display: none;
        font-family: 'Segoe UI', system-ui, -apple-system, sans-serif;
        color: var(--fg);
        text-shadow: 0 1px 3px rgba(0, 0, 0, 0.85);
        -webkit-user-select: none; user-select: none;
      }
      #hud.active { display: block; }

      /* ---- crosshair ---- */
      #xhair { position: absolute; left: 50%; top: 50%; width: 0; height: 0; transition: opacity 70ms linear; will-change: opacity; }
      #xhair .xl { position: absolute; background: rgba(245, 247, 248, 0.92); box-shadow: 0 0 3px rgba(0, 0, 0, 0.9); will-change: transform; }
      #xhair .xv { width: 2px; height: 9px; left: -1px; top: -4.5px; }
      #xhair .xh { width: 9px; height: 2px; left: -4.5px; top: -1px; }
      #xhair .xdot { position: absolute; width: 3px; height: 3px; left: -1.5px; top: -1.5px; border-radius: 50%;
        background: rgba(245, 247, 248, 0.95); box-shadow: 0 0 3px rgba(0, 0, 0, 0.9); }

      /* ---- hitmarkers ---- */
      #hitm { position: absolute; left: 50%; top: 50%; width: 0; height: 0; opacity: 0; will-change: transform, opacity; }
      #hitm .hl { position: absolute; width: 2px; height: 8px; left: -1px; top: -4px; background: #fff;
        box-shadow: 0 0 2px rgba(0, 0, 0, 0.85); }
      #hitm.head .hl { background: #ff6a55; }
      #killm { position: absolute; left: 50%; top: 50%; width: 0; height: 0; opacity: 0; will-change: transform, opacity; }
      #killm .hl { position: absolute; width: 3px; height: 11px; left: -1.5px; top: -5.5px; background: #fff;
        box-shadow: 0 0 4px rgba(0, 0, 0, 0.9); }
      #killm.show { animation: kmPop 0.32s cubic-bezier(0.2, 0.8, 0.3, 1) both; }
      @keyframes kmPop {
        0% { opacity: 1; transform: scale(0.7); }
        55% { opacity: 1; transform: scale(1.5); }
        100% { opacity: 0; transform: scale(1.75); }
      }

      /* ---- damage direction arcs ---- */
      #dmg .arc { position: absolute; left: 50%; top: 50%; width: 150px; height: 150px; margin: -75px 0 0 -75px;
        border-radius: 50%; border: 3px solid transparent; border-top-color: rgba(255, 55, 38, 0.9);
        filter: drop-shadow(0 0 6px rgba(255, 40, 20, 0.55)); opacity: 0; will-change: transform, opacity; }

      /* ---- health / blood ---- */
      #blood { position: absolute; inset: 0; opacity: 0;
        background: radial-gradient(ellipse at center, transparent 40%, rgba(120, 0, 0, 0.48) 80%, rgba(70, 0, 0, 0.78) 100%); }
      #lowhp { position: absolute; inset: 0; opacity: 0;
        background: radial-gradient(ellipse at center, transparent 52%, rgba(165, 12, 6, 0.3) 100%); }
      #regen { position: absolute; left: 34px; bottom: 78px; font-size: 20px; font-weight: 300; line-height: 1;
        color: #7fd98a; opacity: 0; transition: opacity 0.3s; text-shadow: 0 0 8px rgba(90, 220, 120, 0.5), 0 1px 2px #000; }
      #regen.on { opacity: 0.9; animation: regenPulse 1.1s ease-in-out infinite; }
      @keyframes regenPulse { 50% { opacity: 0.35; } }

      /* ---- radio subtitle (wave briefings) ---- */
      #radio { position: absolute; left: 50%; bottom: 120px; transform: translateX(-50%); max-width: 640px;
        text-align: center; font-size: 13px; letter-spacing: 0.08em; line-height: 1.5; color: #f1e6d2;
        text-shadow: 0 1px 3px rgba(0,0,0,0.9); opacity: 0; transition: opacity 0.4s; }
      #radio.show { opacity: 1; }
      #radio .rtag { color: #e0a060; letter-spacing: 0.2em; font-size: 11px; }
      /* ---- ammo block ---- */
      #ammo { position: absolute; right: 32px; bottom: 32px; text-align: right; }
      #wname { font-size: 10px; letter-spacing: 3px; color: var(--dim); margin-bottom: 2px; text-transform: uppercase; }
      #ammo-nums { line-height: 1; }
      #mag { font-size: 46px; font-weight: 700; letter-spacing: 1px; }
      #res { font-size: 16px; font-weight: 300; color: var(--dim); margin-left: 4px; }
      #wmode { font-size: 9px; letter-spacing: 2.5px; color: var(--faint); margin-top: 6px; text-transform: uppercase; }
      #rbar { height: 2px; width: 128px; margin-left: auto; margin-top: 8px; background: rgba(255, 255, 255, 0.14); opacity: 0; }
      #rfill { height: 100%; width: 0%; background: var(--amber); }
      #ammo.rel #rbar { opacity: 1; }
      #ammo.low #mag { color: var(--amber); animation: lowPulse 0.7s step-end infinite; }
      #ammo.empty #mag { color: var(--red); animation: lowPulse 0.5s step-end infinite; }
      #ammo.dry #res { color: var(--red); }
      #ammo-hint { position: absolute; left: 50%; top: calc(50% + 46px); transform: translateX(-50%);
        font-size: 12px; letter-spacing: 0.3em; color: var(--red); opacity: 0; transition: opacity 0.15s;
        text-shadow: 0 1px 2px rgba(0,0,0,0.8); white-space: nowrap; }
      #ammo-hint.show { opacity: 1; }
      @keyframes lowPulse { 50% { opacity: 0.45; } }

      /* ---- state chips ---- */
      #chips { position: absolute; left: 32px; bottom: 32px; display: flex; gap: 8px; }
      .chip { font-size: 10px; letter-spacing: 3px; padding: 5px 10px 4px 10px; border: 1px solid var(--hair);
        border-left: 2px solid rgba(255, 255, 255, 0.6); color: var(--dim); background: rgba(8, 10, 12, 0.35);
        opacity: 0; transform: translateY(6px); transition: opacity 0.16s, transform 0.16s; }
      .chip.on { opacity: 1; transform: none; }
      #chip-reload.on { color: var(--amber); border-left-color: var(--amber); }

      /* ---- compass ---- */
      #compass { position: absolute; left: 50%; top: 24px; width: 400px; height: 40px; margin-left: -200px;
        -webkit-mask-image: linear-gradient(90deg, transparent, #000 14%, #000 86%, transparent);
        mask-image: linear-gradient(90deg, transparent, #000 14%, #000 86%, transparent); }
      #tape { position: absolute; left: 0; top: 0; height: 100%; will-change: transform; }
      #tape .tick { position: absolute; top: 8px; width: 1px; height: 6px; background: rgba(255, 255, 255, 0.5); }
      #tape .tick.mj { height: 9px; background: rgba(255, 255, 255, 0.85); }
      #tape .tlab { position: absolute; top: 17px; transform: translateX(-50%); white-space: nowrap; }
      #tape .card { font-size: 13px; font-weight: 600; letter-spacing: 1px; color: rgba(240, 243, 245, 0.95); }
      #tape .inter { font-size: 9px; font-weight: 400; top: 20px; color: var(--dim); letter-spacing: 1px; }
      #tape .deg { font-size: 8px; top: 21px; color: var(--faint); }
      #caret { position: absolute; left: 50%; top: 0; margin-left: -4px; width: 0; height: 0;
        border-left: 4px solid transparent; border-right: 4px solid transparent;
        border-top: 5px solid rgba(255, 255, 255, 0.9); filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.8)); }
      #pips .pip { position: absolute; top: 34px; width: 6px; height: 4px; margin-left: -3px; display: none;
        background: var(--red); clip-path: polygon(50% 0, 100% 100%, 0 100%);
        filter: drop-shadow(0 0 3px rgba(255, 40, 20, 0.7)); will-change: transform; }
      #bearing { position: absolute; left: 50%; top: 68px; transform: translateX(-50%); font-size: 11px;
        letter-spacing: 2px; padding: 2px 8px 1px 10px; border: 1px solid var(--hair);
        background: rgba(8, 10, 12, 0.4); font-variant-numeric: tabular-nums; }
      #objective { position: absolute; left: 50%; top: 96px; transform: translateX(-50%); font-size: 10px;
        letter-spacing: 3px; color: var(--dim); white-space: nowrap; text-transform: uppercase; }
      #objective #obj-b { color: var(--fg); font-weight: 600; }

      /* ---- radar ---- */
      #radar-wrap { position: absolute; left: 24px; top: 24px; width: 140px; height: 140px; }
      #radar { position: absolute; inset: 0; width: 140px; height: 140px; }
      #radar-label { position: absolute; left: 2px; top: 144px; font-size: 9px; letter-spacing: 2.5px; color: var(--dim); }

      /* ---- score ---- */
      #score-wrap { position: absolute; right: 24px; top: 24px; text-align: right; }
      #score-wrap .micro { font-size: 9px; letter-spacing: 3px; color: var(--dim); }
      #score { font-size: 22px; font-weight: 600; letter-spacing: 1px; font-variant-numeric: tabular-nums; }

      /* ---- kill feed ---- */
      #killfeed { position: absolute; right: 24px; top: 96px; display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
      .kf { display: flex; align-items: center; gap: 8px; font-size: 11px; letter-spacing: 2px; padding: 5px 10px;
        background: linear-gradient(90deg, rgba(8, 10, 12, 0), rgba(8, 10, 12, 0.65) 55%);
        border-right: 2px solid rgba(255, 178, 77, 0.85);
        animation: kfIn 0.3s cubic-bezier(0.2, 0.7, 0.2, 1) backwards; }
      .kf.hs { border-right-color: var(--red); }
      .kf svg { display: block; opacity: 0.9; }
      .kf .kf-you { color: var(--amber); font-weight: 600; }
      .kf .kf-host { color: var(--fg); }
      .kf.hs .kf-h { color: var(--red); }
      .kf.out { transition: opacity 0.5s; opacity: 0; }
      @keyframes kfIn { from { transform: translateX(26px); opacity: 0; } }

      /* ---- score popups ---- */
      #popups { position: absolute; left: 50%; top: 50%; }
      .pop { position: absolute; font-size: 14px; font-weight: 600; letter-spacing: 2px; white-space: nowrap;
        color: rgba(240, 244, 246, 0.95); opacity: 0; will-change: transform, opacity; }
      .pop.hs { color: var(--amber); }
      .pop.show { animation: popUp 0.9s ease-out both; }
      @keyframes popUp {
        0% { opacity: 0; transform: translateY(8px); }
        15% { opacity: 1; }
        100% { opacity: 0; transform: translateY(-34px); }
      }

      /* ---- streak callout ---- */
      #streak { position: absolute; left: 50%; top: 61%; transform: translateX(-50%); font-size: 15px; font-weight: 600;
        letter-spacing: 8px; padding-left: 8px; color: var(--amber); opacity: 0; white-space: nowrap;
        text-shadow: 0 0 14px rgba(255, 160, 60, 0.5), 0 1px 3px rgba(0, 0, 0, 0.9); }
      #streak.show { animation: streakIn 1.5s cubic-bezier(0.2, 0.7, 0.3, 1) both; }
      @keyframes streakIn {
        0% { opacity: 0; transform: translateX(-50%) scale(1.35); }
        12% { opacity: 1; transform: translateX(-50%) scale(1); }
        72% { opacity: 1; }
        100% { opacity: 0; transform: translateX(-50%) scale(1); }
      }

      /* ---- wave banner ---- */
      #wave { position: absolute; left: 0; right: 0; top: 26%; text-align: center; opacity: 0; }
      #wave.play { animation: waveIO 2.4s ease both; }
      @keyframes waveIO { 0% { opacity: 0; } 10% { opacity: 1; } 80% { opacity: 1; } 100% { opacity: 0; } }
      #wave .rule { position: absolute; top: 24px; height: 1px; width: 170px; }
      #wave .rule.rl { right: calc(50% + 150px); transform-origin: right center;
        background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.75)); }
      #wave .rule.rr { left: calc(50% + 150px); transform-origin: left center;
        background: linear-gradient(270deg, transparent, rgba(255, 255, 255, 0.75)); }
      #wave.play .rule { animation: ruleIn 0.5s cubic-bezier(0.2, 0.7, 0.2, 1) backwards; }
      @keyframes ruleIn { from { transform: scaleX(0); } }
      #wave-title { font-size: 38px; font-weight: 200; letter-spacing: 22px; padding-left: 22px;
        text-transform: uppercase; color: rgba(240, 243, 245, 0.95);
        text-shadow: 0 0 24px rgba(255, 170, 80, 0.25), 0 2px 8px rgba(0, 0, 0, 0.9); }
      #wave.play #wave-title { animation: wtIn 0.6s cubic-bezier(0.2, 0.7, 0.2, 1) backwards; }
      @keyframes wtIn { from { letter-spacing: 34px; opacity: 0; } }
      #wave-sub { margin-top: 8px; font-size: 11px; letter-spacing: 5px; color: var(--dim); text-transform: uppercase; }
      #wave.play #wave-sub { animation: wsIn 0.5s 0.22s cubic-bezier(0.2, 0.7, 0.2, 1) backwards; }
      @keyframes wsIn { from { opacity: 0; transform: translateY(6px); } }
    </style>
    <div id="blood"></div>
    <div id="lowhp"></div>
    <div id="dmg"></div>
    <div id="radar-wrap">
      <canvas id="radar"></canvas>
      <div id="radar-label">SECTOR 7</div>
    </div>
    <div id="compass">
      <div id="tape"></div>
      <div id="pips"></div>
      <div id="caret"></div>
    </div>
    <div id="bearing">000</div>
    <div id="objective"><span id="obj-a">STAND BY</span><span id="obj-b"></span></div>
    <div id="score-wrap"><div class="micro">SCORE</div><div id="score">0</div></div>
    <div id="killfeed"></div>
    <div id="xhair">
      <div class="xdot"></div>
      <div class="xl xv" id="xh-t"></div>
      <div class="xl xv" id="xh-b"></div>
      <div class="xl xh" id="xh-l"></div>
      <div class="xl xh" id="xh-r"></div>
    </div>
    <div id="hitm">
      <div class="hl"></div><div class="hl"></div><div class="hl"></div><div class="hl"></div>
    </div>
    <div id="killm">
      <div class="hl"></div><div class="hl"></div><div class="hl"></div><div class="hl"></div>
    </div>
    <div id="popups"></div>
    <div id="streak"></div>
    <div id="radio"><span class="rtag">OVERLORD //</span> <span id="radio-text"></span></div>
    <div id="wave">
      <div class="rule rl"></div><div class="rule rr"></div>
      <div id="wave-title"></div>
      <div id="wave-sub"></div>
    </div>
    <div id="regen">+</div>
    <div id="ammo-hint"></div>
    <div id="chips">
      <div class="chip" id="chip-sprint">SPRINT</div>
      <div class="chip" id="chip-crouch">CROUCH</div>
      <div class="chip" id="chip-reload">RELOADING</div>
    </div>
    <div id="ammo">
      <div id="wname">AR-15 · Suppressed</div>
      <div id="ammo-nums"><span id="mag">30</span><span id="res">/ 150</span></div>
      <div id="rbar"><div id="rfill"></div></div>
      <div id="wmode">5.56 · Auto</div>
    </div>
  `
  root.appendChild(el)

  const $ = (s) => el.querySelector(s)
  const xhair = $('#xhair'), hitm = $('#hitm'), killm = $('#killm')
  const xhT = $('#xh-t'), xhB = $('#xh-b'), xhL = $('#xh-l'), xhR = $('#xh-r')
  const blood = $('#blood'), lowhp = $('#lowhp'), regen = $('#regen')
  const ammo = $('#ammo'), magEl = $('#mag'), resEl = $('#res'), rfill = $('#rfill')
  const ammoHint = $('#ammo-hint')
  const scoreEl = $('#score'), feed = $('#killfeed')
  const tape = $('#tape'), pipsWrap = $('#pips'), bearingEl = $('#bearing')
  const objA = $('#obj-a'), objB = $('#obj-b')
  const wave = $('#wave'), wTitle = $('#wave-title'), wSub = $('#wave-sub')
  const streak = $('#streak'), popupsWrap = $('#popups'), dmgWrap = $('#dmg')
  const chipSprint = $('#chip-sprint'), chipCrouch = $('#chip-crouch'), chipReload = $('#chip-reload')

  // arm the hitmarker Xs (4 arms each, rotated 45/135/225/315)
  for (const [box, off] of [[hitm, 9], [killm, 11]]) {
    const arms = box.querySelectorAll('.hl')
    for (let i = 0; i < 4; i++) {
      arms[i].style.transform = 'rotate(' + (45 + i * 90) + 'deg) translateY(' + (-off) + 'px)'
    }
  }

  // ---- compass tape (bearing strip covering -90..450 deg for wraparound) ----
  const PXD = 3 // px per degree
  {
    const frag = document.createDocumentFragment()
    const cards = { 0: 'N', 90: 'E', 180: 'S', 270: 'W' }
    const inters = { 45: 'NE', 135: 'SE', 225: 'SW', 315: 'NW' }
    for (let deg = -90; deg <= 450; deg += 15) {
      const x = (deg + 90) * PXD
      const norm = ((deg % 360) + 360) % 360
      const tick = document.createElement('div')
      tick.className = 'tick' + (norm % 45 === 0 ? ' mj' : '')
      tick.style.left = x + 'px'
      frag.appendChild(tick)
      const lab = document.createElement('div')
      if (cards[norm] !== undefined) { lab.className = 'tlab card'; lab.textContent = cards[norm] }
      else if (inters[norm] !== undefined) { lab.className = 'tlab inter'; lab.textContent = inters[norm] }
      else { lab.className = 'tlab deg'; lab.textContent = String(norm).padStart(3, '0') }
      lab.style.left = x + 'px'
      frag.appendChild(lab)
    }
    tape.appendChild(frag)
    tape.style.width = (540 * PXD) + 'px'
  }

  // compass enemy pips pool
  const pips = []
  for (let i = 0; i < 20; i++) {
    const p = document.createElement('div')
    p.className = 'pip'
    pipsWrap.appendChild(p)
    pips.push(p)
  }

  // ---- damage direction arc pool ----
  const arcs = []
  for (let i = 0; i < 6; i++) {
    const a = document.createElement('div')
    a.className = 'arc'
    dmgWrap.appendChild(a)
    arcs.push({ el: a, h: 0, ttl: 0 })
  }
  let arcI = 0

  // ---- score popup pool ----
  const pops = []
  for (let i = 0; i < 10; i++) {
    const p = document.createElement('div')
    p.className = 'pop'
    popupsWrap.appendChild(p)
    pops.push(p)
  }
  let popI = 0
  function popup(text, hs) {
    const p = pops[popI++ % pops.length]
    p.textContent = text
    p.className = 'pop' + (hs ? ' hs' : '')
    p.style.left = (86 + Math.random() * 40) + 'px'
    p.style.top = (-34 + Math.random() * 52) + 'px'
    void p.offsetWidth
    p.classList.add('show')
  }

  function retrigger(node, cls) {
    node.classList.remove(cls)
    void node.offsetWidth
    node.classList.add(cls)
  }

  // ---- radar ----
  const RANGE = 42 // metres to radar edge
  const RR = 66    // radar radius px
  const RS = RR / RANGE
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  const radar = $('#radar')
  radar.width = 140 * dpr
  radar.height = 140 * dpr
  const rctx = radar.getContext('2d')

  // static rings/cross/view-cone prerender
  const radarBg = document.createElement('canvas')
  radarBg.width = 140 * dpr
  radarBg.height = 140 * dpr
  {
    const c = radarBg.getContext('2d')
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    c.beginPath(); c.arc(70, 70, RR, 0, Math.PI * 2)
    c.fillStyle = 'rgba(8, 12, 14, 0.52)'; c.fill()
    c.strokeStyle = 'rgba(255,255,255,0.08)'
    c.lineWidth = 1
    for (const r of [RR / 3, RR * 2 / 3]) { c.beginPath(); c.arc(70, 70, r, 0, Math.PI * 2); c.stroke() }
    c.beginPath(); c.moveTo(70 - RR, 70); c.lineTo(70 + RR, 70); c.moveTo(70, 70 - RR); c.lineTo(70, 70 + RR); c.stroke()
    // view cone (radar rotates with view, so the cone is fixed pointing up)
    const cone = c.createRadialGradient(70, 70, 4, 70, 70, RR)
    cone.addColorStop(0, 'rgba(255,255,255,0.10)')
    cone.addColorStop(1, 'rgba(255,255,255,0.0)')
    c.fillStyle = cone
    c.beginPath(); c.moveTo(70, 70)
    c.arc(70, 70, RR, -Math.PI / 2 - 0.65, -Math.PI / 2 + 0.65)
    c.closePath(); c.fill()
    c.beginPath(); c.arc(70, 70, RR, 0, Math.PI * 2)
    c.strokeStyle = 'rgba(255,255,255,0.35)'; c.lineWidth = 1; c.stroke()
  }

  // static collider footprints (precomputed once — map is built before HUD)
  const blips = []
  for (const c of G.world.colliders) {
    blips.push({
      x: (c.min.x + c.max.x) / 2,
      z: (c.min.z + c.max.z) / 2,
      w: c.max.x - c.min.x,
      d: c.max.z - c.min.z,
    })
  }

  // enemy "fired recently" bookkeeping (unsilenced fire pings the radar)
  const fireTimes = new WeakMap()

  function drawRadar(hudT) {
    const P = G.player
    const yaw = P.yaw
    rctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    rctx.clearRect(0, 0, 140, 140)
    rctx.drawImage(radarBg, 0, 0, 140, 140)
    rctx.save()
    rctx.beginPath(); rctx.arc(70, 70, RR - 1, 0, Math.PI * 2); rctx.clip()
    rctx.translate(70, 70)
    // world-anchored layer (rotates opposite the view)
    rctx.save()
    rctx.rotate(yaw)
    rctx.fillStyle = 'rgba(205, 215, 220, 0.30)'
    for (let i = 0; i < blips.length; i++) {
      const b = blips[i]
      const dx = b.x - P.pos.x, dz = b.z - P.pos.z
      if (dx * dx + dz * dz > (RANGE + 66) * (RANGE + 66)) continue
      rctx.fillRect((dx - b.w / 2) * RS, (dz - b.d / 2) * RS, b.w * RS, b.d * RS)
    }
    // enemy pings — only when they fired within the last 2s
    const list = G.enemies ? G.enemies.list : null
    if (list) {
      rctx.fillStyle = '#ff4a38'
      rctx.shadowColor = 'rgba(255, 60, 40, 0.8)'
      rctx.shadowBlur = 5
      for (let i = 0; i < list.length; i++) {
        const e = list[i]
        if (!e.alive) continue
        const t0 = fireTimes.get(e)
        if (t0 === undefined || G.time - t0 > 2) continue
        const dx = e.root.position.x - P.pos.x, dz = e.root.position.z - P.pos.z
        if (dx * dx + dz * dz > RANGE * RANGE) continue
        rctx.beginPath()
        rctx.arc(dx * RS, dz * RS, 2.6, 0, Math.PI * 2)
        rctx.fill()
      }
      rctx.shadowBlur = 0
    }
    rctx.restore()
    // sweep line (screen space)
    const sw = hudT * 1.35
    rctx.fillStyle = 'rgba(255,255,255,0.045)'
    rctx.beginPath(); rctx.moveTo(0, 0); rctx.arc(0, 0, RR, sw - 0.9, sw); rctx.closePath(); rctx.fill()
    rctx.strokeStyle = 'rgba(255,255,255,0.20)'
    rctx.lineWidth = 1
    rctx.beginPath(); rctx.moveTo(0, 0); rctx.lineTo(Math.cos(sw) * RR, Math.sin(sw) * RR); rctx.stroke()
    rctx.restore()
    // player chevron (fixed, radar rotates around it)
    rctx.save()
    rctx.translate(70, 70)
    rctx.fillStyle = 'rgba(245,247,248,0.95)'
    rctx.beginPath(); rctx.moveTo(0, -5); rctx.lineTo(4, 4); rctx.lineTo(0, 2); rctx.lineTo(-4, 4); rctx.closePath(); rctx.fill()
    // north marker on the rim
    rctx.fillStyle = 'rgba(255, 178, 77, 0.95)'
    rctx.font = '700 9px Segoe UI, sans-serif'
    rctx.textAlign = 'center'
    rctx.textBaseline = 'middle'
    rctx.fillText('N', Math.sin(yaw) * (RR - 8), -Math.cos(yaw) * (RR - 8))
    rctx.restore()
  }

  // ---- SVG glyphs for the kill feed ----
  const RIFLE_SVG = '<svg class="kf-w" width="40" height="13" viewBox="0 0 42 14" fill="currentColor">'
    + '<path d="M0 4.5 L2.5 3.5 L7 3.5 L7 8.5 L4 9.5 L1.5 9.5 L0 7 Z"/>'
    + '<rect x="7" y="4" width="13" height="3.6"/>'
    + '<path d="M9.5 7.6 L12.5 7.6 L11.8 11.5 L9 11.5 Z"/>'
    + '<path d="M14.5 7.6 L18.5 7.6 L17.6 13 L13.8 13 Z"/>'
    + '<rect x="20" y="4.6" width="13" height="1.9"/>'
    + '<rect x="24" y="2.6" width="1.4" height="2"/>'
    + '<rect x="10" y="1.8" width="1.8" height="2.2"/>'
    + '<rect x="33" y="3.7" width="8" height="3.4" rx="1"/></svg>'
  const HS_SVG = '<svg class="kf-h" width="11" height="11" viewBox="0 0 12 12" fill="currentColor">'
    + '<circle cx="6" cy="3.6" r="2.4"/>'
    + '<path d="M1.2 11 C2.2 7.8 4 6.8 6 6.8 C8 6.8 9.8 7.8 10.8 11 Z"/></svg>'

  function addFeed(headshot) {
    const d = document.createElement('div')
    d.className = 'kf' + (headshot ? ' hs' : '')
    d.innerHTML = '<span class="kf-you">YOU</span>' + RIFLE_SVG + (headshot ? HS_SVG : '') + '<span class="kf-host">HOSTILE</span>'
    feed.prepend(d)
    while (feed.children.length > 5) feed.lastChild.remove()
    setTimeout(() => {
      d.classList.add('out')
      setTimeout(() => d.remove(), 600)
    }, 4200)
  }

  // ---- state ----
  let hudT = 0
  let hmT = 0, bannerT = 0, bloodT = 0
  let reloadDur = 0, reloadT = 0
  let prevHp = 100
  let lastBearing = -1, lastAlive = -1, lastSecure = null
  let lastSpread = -1, lastXAlpha = -1
  let lastLowOp = -1, lastBloodOp = -1
  let sprintOn = false, crouchOn = false, reloadOn = false, regenOn = false
  const killTimes = []
  const STREAKS = ['DOUBLE KILL', 'TRIPLE KILL', 'QUAD KILL', 'KILL FRENZY', 'UNSTOPPABLE']

  const wrap180 = (d) => ((d + 180) % 360 + 360) % 360 - 180

  // ---- event wiring (all original subscriptions preserved) ----
  G.events.on('ammoChange', ({ mag, reserve }) => {
    magEl.textContent = mag
    resEl.textContent = '/ ' + reserve
    ammo.classList.toggle('empty', mag === 0)
    ammo.classList.toggle('low', mag > 0 && mag <= 8)
    ammo.classList.toggle('dry', reserve === 0)
    const hint = mag === 0 ? (reserve > 0 ? 'RELOAD' : 'NO AMMO') : ''
    ammoHint.textContent = hint
    ammoHint.classList.toggle('show', hint !== '')
  })

  G.events.on('ammoPickup', ({ amount }) => {
    if (amount > 0) popup('+' + amount + ' AMMO', false)
  })

  G.events.on('enemyHit', ({ part }) => {
    hmT = 0.15
    hitm.classList.toggle('head', part === 'head')
  })

  G.events.on('enemyKilled', ({ headshot }) => {
    // kill marker pop
    retrigger(killm, 'show')
    // feed row
    addFeed(headshot)
    // floating score
    popup(headshot ? '+150 HEADSHOT' : '+100', headshot)
    // streak window
    const now = G.time
    killTimes.push(now)
    while (killTimes.length && killTimes[0] < now - 3) killTimes.shift()
    if (killTimes.length >= 2) {
      streak.textContent = STREAKS[Math.min(killTimes.length - 2, STREAKS.length - 1)]
      retrigger(streak, 'show')
    }
  })

  G.events.on('playerHit', ({ fromDir }) => {
    bloodT = Math.min(1.4, bloodT + 0.6)
    if (fromDir) {
      const slot = arcs[arcI++ % arcs.length]
      slot.h = Math.atan2(-fromDir.x, -fromDir.z)
      slot.ttl = 0.65
    }
  })

  G.events.on('enemyFire', ({ from }) => {
    // all enemy fire is loud — ping the radar. `from` is the muzzle world
    // position (offset from the enemy root), so match the nearest shooter.
    const list = G.enemies ? G.enemies.list : null
    if (!list || !from) return
    let best = null
    let bestD = 6.25 // (2.5m)^2 search radius
    for (let i = 0; i < list.length; i++) {
      const e = list[i]
      if (!e.alive) continue
      const dx = e.root.position.x - from.x, dz = e.root.position.z - from.z
      const d = dx * dx + dz * dz
      if (d < bestD) { bestD = d; best = e }
    }
    if (best) fireTimes.set(best, G.time)
  })

  const radio = $('#radio'), radioText = $('#radio-text')
  let radioTimer = 0
  G.events.on('radio', ({ text }) => {
    radioText.textContent = String(text).toUpperCase()
    radio.classList.add('show')
    clearTimeout(radioTimer)
    radioTimer = setTimeout(() => radio.classList.remove('show'), 7000)
  })
  G.events.on('gameReset', () => { clearTimeout(radioTimer); radio.classList.remove('show') })

  G.events.on('scoreChange', ({ score }) => { scoreEl.textContent = score.toLocaleString('en-US') })

  G.events.on('waveStart', ({ n }) => {
    let alive = 0
    for (const e of G.enemies.list) if (e.alive) alive++
    wTitle.textContent = 'WAVE ' + n
    wSub.textContent = alive + ' HOSTILES INBOUND'
    retrigger(wave, 'play')
    bannerT = 2.5
  })

  G.events.on('waveClear', ({ n }) => {
    wTitle.textContent = 'WAVE ' + n + ' CLEAR'
    wSub.textContent = 'AREA SECURE — STAND BY'
    retrigger(wave, 'play')
    bannerT = 2.5
  })

  G.events.on('reloadStart', ({ duration }) => {
    reloadDur = duration || 2.1
    reloadT = 0
    ammo.classList.add('rel')
    rfill.style.width = '0%'
  })

  G.events.on('reloadEnd', () => {
    ammo.classList.remove('rel')
    rfill.style.width = '0%'
  })

  G.events.on('stateChange', ({ to }) => {
    el.classList.toggle('active', to === 'playing')
  })

  G.events.on('gameReset', () => {
    feed.innerHTML = ''
    killTimes.length = 0
    bloodT = 0; hmT = 0; bannerT = 0
    prevHp = 100
    lastAlive = -1; lastSecure = null; lastBearing = -1
    for (const a of arcs) { a.ttl = 0; a.el.style.opacity = 0 }
    wave.classList.remove('play')
    streak.classList.remove('show')
    ammo.classList.remove('rel')
    hitm.style.opacity = 0
  })

  return {
    update(dt) {
      if (G.state !== 'playing') return
      if (G.photoFrozen) dt = 0
      hudT += dt
      const P = G.player, V = G.view

      // ---- crosshair: transform-driven spread, fades on ADS ----
      const ads = V.adsFrac
      const spread = (5 + P.speedFrac * 9 + V.shake * 18) * (1 - ads)
      if (Math.abs(spread - lastSpread) > 0.05) {
        lastSpread = spread
        const o = spread + 5
        xhT.style.transform = 'translateY(' + (-o) + 'px)'
        xhB.style.transform = 'translateY(' + o + 'px)'
        xhL.style.transform = 'translateX(' + (-o) + 'px)'
        xhR.style.transform = 'translateX(' + o + 'px)'
      }
      const xa = Math.max(0, 1 - ads * 2.2)
      if (Math.abs(xa - lastXAlpha) > 0.02) { lastXAlpha = xa; xhair.style.opacity = xa }

      // ---- hitmarker: scale-pop, quick fade (150ms) ----
      if (hmT > 0) {
        hmT -= dt
        const k = Math.max(0, hmT / 0.15)
        const head = hitm.classList.contains('head')
        hitm.style.opacity = Math.min(1, k * 2.5)
        hitm.style.transform = 'scale(' + ((head ? 1.18 : 1) * (1 + 0.35 * k * k)).toFixed(3) + ')'
        if (hmT <= 0) hitm.style.opacity = 0
      }

      // ---- damage direction arcs (world-anchored, fade 600ms) ----
      for (let i = 0; i < arcs.length; i++) {
        const a = arcs[i]
        if (a.ttl <= 0) continue
        a.ttl -= dt
        if (a.ttl <= 0) { a.el.style.opacity = 0; continue }
        const rot = P.yaw - a.h
        a.el.style.transform = 'rotate(' + rot.toFixed(3) + 'rad)'
        a.el.style.opacity = Math.min(1, a.ttl / 0.45).toFixed(3)
      }

      // ---- blood vignette + low health pulse + regen indicator ----
      bloodT = Math.max(0, bloodT - dt * 0.8)
      const hp = P.health
      const lowFrac = hp < 45 ? 1 - hp / 45 : 0
      const bo = Math.min(1, bloodT + lowFrac * 0.55)
      if (Math.abs(bo - lastBloodOp) > 0.01) { lastBloodOp = bo; blood.style.opacity = bo.toFixed(3) }
      const lo = lowFrac > 0 ? (0.5 + 0.32 * Math.sin(hudT * 5.6)) * lowFrac : 0
      if (Math.abs(lo - lastLowOp) > 0.01) { lastLowOp = lo; lowhp.style.opacity = lo.toFixed(3) }
      const isRegen = hp > prevHp + 0.001 && hp < 99.5
      if (isRegen !== regenOn) { regenOn = isRegen; regen.classList.toggle('on', isRegen) }
      prevHp = hp

      // ---- compass tape + bearing + enemy pips ----
      const yawDeg = ((-P.yaw * 180 / Math.PI) % 360 + 360) % 360
      tape.style.transform = 'translateX(' + (200 - (yawDeg + 90) * PXD).toFixed(1) + 'px)'
      const bInt = Math.round(yawDeg) % 360
      if (bInt !== lastBearing) {
        lastBearing = bInt
        bearingEl.textContent = String(bInt).padStart(3, '0')
      }
      const list = G.enemies.list
      let alive = 0
      let pi = 0
      for (let i = 0; i < list.length; i++) {
        const e = list[i]
        if (!e.alive) continue
        alive++
        if (pi < pips.length) {
          const dx = e.root.position.x - P.pos.x, dz = e.root.position.z - P.pos.z
          const brgDeg = -Math.atan2(-dx, -dz) * 180 / Math.PI
          const rel = wrap180(brgDeg - yawDeg)
          if (rel > -64 && rel < 64) {
            const p = pips[pi++]
            p.style.display = 'block'
            p.style.transform = 'translateX(' + (200 + rel * PXD).toFixed(1) + 'px)'
            const t0 = fireTimes.get(e)
            p.style.opacity = (t0 !== undefined && G.time - t0 < 2) ? 1 : 0.45
          }
        }
      }
      for (let i = pi; i < pips.length; i++) {
        if (pips[i].style.display !== 'none') pips[i].style.display = 'none'
      }

      // ---- objective strip ----
      const secure = alive === 0
      if (alive !== lastAlive || secure !== lastSecure) {
        lastAlive = alive
        lastSecure = secure
        if (secure) {
          objA.textContent = 'AREA SECURE'
          objB.textContent = ' — STAND BY'
        } else {
          objA.textContent = 'ELIMINATE ALL HOSTILES'
          objB.textContent = ' — ' + alive + ' REMAINING'
        }
      }

      // ---- radar ----
      drawRadar(hudT)

      // ---- reload progress micro-bar ----
      if (G.weapons.reloading) {
        reloadT += dt
        rfill.style.width = Math.min(100, reloadT / reloadDur * 100).toFixed(1) + '%'
      }

      // ---- state chips ----
      if (P.sprinting !== sprintOn) { sprintOn = P.sprinting; chipSprint.classList.toggle('on', sprintOn) }
      if (P.crouched !== crouchOn) { crouchOn = P.crouched; chipCrouch.classList.toggle('on', crouchOn) }
      const rl = !!G.weapons.reloading
      if (rl !== reloadOn) { reloadOn = rl; chipReload.classList.toggle('on', rl) }

      // ---- banner timer (CSS drives visuals; timer only gates retriggers) ----
      if (bannerT > 0) bannerT -= dt
    },
  }
}
