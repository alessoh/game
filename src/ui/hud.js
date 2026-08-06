// In-game HUD: crosshair, hitmarkers, ammo, health vignette, compass,
// kill feed, wave banner, score. DOM + CSS owned entirely by this module.
export function initHud(G) {
  const root = document.getElementById('ui')
  const el = document.createElement('div')
  el.id = 'hud'
  el.innerHTML = `
    <style>
      #hud { position: absolute; inset: 0; font-family: 'Segoe UI', system-ui, sans-serif; color: #e8e4da; display: none; }
      #hud.active { display: block; }
      #xhair { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); }
      #xhair .l { position: absolute; background: rgba(240,240,235,0.9); box-shadow: 0 0 2px rgba(0,0,0,0.8); }
      #hitmarker { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%) rotate(45deg); opacity: 0; width: 22px; height: 22px; }
      #hitmarker .hl { position: absolute; background: #fff; width: 2px; height: 7px; }
      #hitmarker.head .hl { background: #ff5540; }
      #ammo { position: absolute; right: 42px; bottom: 34px; text-align: right; text-shadow: 0 1px 3px rgba(0,0,0,0.9); }
      #ammo .mag { font-size: 42px; font-weight: 700; letter-spacing: 1px; }
      #ammo .res { font-size: 18px; opacity: 0.75; }
      #score { position: absolute; left: 42px; bottom: 34px; font-size: 20px; text-shadow: 0 1px 3px rgba(0,0,0,0.9); }
      #wave-banner { position: absolute; left: 50%; top: 22%; transform: translateX(-50%); font-size: 34px; font-weight: 800; letter-spacing: 6px; text-transform: uppercase; opacity: 0; text-shadow: 0 2px 8px rgba(0,0,0,0.9); }
      #killfeed { position: absolute; right: 24px; top: 80px; font-size: 14px; text-align: right; text-shadow: 0 1px 2px rgba(0,0,0,0.9); }
      #killfeed div { margin-bottom: 4px; opacity: 0.9; }
      #compass { position: absolute; left: 50%; top: 18px; transform: translateX(-50%); width: 340px; overflow: hidden; height: 26px; -webkit-mask-image: linear-gradient(90deg, transparent, #000 20%, #000 80%, transparent); mask-image: linear-gradient(90deg, transparent, #000 20%, #000 80%, transparent); }
      #compass .strip { position: absolute; white-space: nowrap; font-size: 14px; letter-spacing: 2px; text-shadow: 0 1px 2px #000; }
      #blood { position: absolute; inset: 0; pointer-events: none; opacity: 0; background: radial-gradient(ellipse at center, transparent 40%, rgba(120,0,0,0.55) 100%); }
      #reload-hint { position: absolute; left: 50%; top: 58%; transform: translateX(-50%); font-size: 15px; letter-spacing: 2px; opacity: 0; text-shadow: 0 1px 3px #000; }
    </style>
    <div id="compass"><div class="strip"></div></div>
    <div id="xhair"></div>
    <div id="hitmarker">
      <div class="hl" style="left:10px; top:0"></div>
      <div class="hl" style="left:10px; bottom:0"></div>
      <div class="hl" style="left:0; top:10px; transform:rotate(90deg)"></div>
      <div class="hl" style="right:0; top:10px; transform:rotate(90deg)"></div>
    </div>
    <div id="blood"></div>
    <div id="ammo"><span class="mag">30</span> <span class="res">/ 150</span></div>
    <div id="score">SCORE 0</div>
    <div id="wave-banner"></div>
    <div id="killfeed"></div>
    <div id="reload-hint">RELOADING</div>
  `
  root.appendChild(el)

  const $ = (s) => el.querySelector(s)
  const xhair = $('#xhair'), hm = $('#hitmarker'), blood = $('#blood')
  const ammoMag = $('#ammo .mag'), ammoRes = $('#ammo .res')
  const scoreEl = $('#score'), banner = $('#wave-banner'), feed = $('#killfeed')
  const strip = $('#compass .strip'), reloadHint = $('#reload-hint')

  // crosshair lines built dynamically for spread animation
  const lines = []
  for (let i = 0; i < 4; i++) {
    const l = document.createElement('div')
    l.className = 'l'
    xhair.appendChild(l)
    lines.push(l)
  }

  // compass strip content
  const dirs = []
  for (let d = -360; d <= 720; d += 15) {
    const names = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' }
    const norm = ((d % 360) + 360) % 360
    dirs.push(names[norm] ?? (norm % 45 === 0 ? norm : '·'))
  }
  strip.textContent = dirs.join('  ')

  let hmT = 0, bannerT = 0, bloodT = 0

  G.events.on('ammoChange', ({ mag, reserve }) => {
    ammoMag.textContent = mag
    ammoRes.textContent = '/ ' + reserve
    ammoMag.style.color = mag === 0 ? '#ff5540' : (mag <= 8 ? '#ffb340' : '')
  })
  G.events.on('enemyHit', ({ part }) => {
    hmT = 0.25
    hm.classList.toggle('head', part === 'head')
  })
  G.events.on('playerHit', () => { bloodT = Math.min(1.4, bloodT + 0.7) })
  G.events.on('scoreChange', ({ score }) => { scoreEl.textContent = 'SCORE ' + score })
  G.events.on('waveStart', ({ n }) => {
    banner.textContent = 'WAVE ' + n
    bannerT = 3
  })
  G.events.on('waveClear', ({ n }) => {
    banner.textContent = 'WAVE ' + n + ' CLEAR'
    bannerT = 2.5
  })
  G.events.on('enemyKilled', ({ headshot }) => {
    const d = document.createElement('div')
    d.textContent = headshot ? 'HEADSHOT +150' : 'ELIMINATED +100'
    if (headshot) d.style.color = '#ff5540'
    feed.prepend(d)
    while (feed.children.length > 5) feed.lastChild.remove()
    setTimeout(() => d.remove(), 4000)
  })
  G.events.on('reloadStart', () => { reloadHint.style.opacity = 0.9 })
  G.events.on('reloadEnd', () => { reloadHint.style.opacity = 0 })
  G.events.on('stateChange', ({ to }) => {
    el.classList.toggle('active', to === 'playing')
  })

  return {
    update(dt) {
      if (G.state !== 'playing') return
      // crosshair spread: base + movement + firing, collapses on ADS
      const ads = G.view.adsFrac
      const spread = (5 + G.player.speedFrac * 9 + G.view.shake * 18) * (1 - ads)
      const th = 1.5, len = 8
      const alpha = 1 - ads
      xhair.style.opacity = alpha
      // top, bottom, left, right
      const cfg = [
        { w: th, h: len, x: -th / 2, y: -spread - len },
        { w: th, h: len, x: -th / 2, y: spread },
        { w: len, h: th, x: -spread - len, y: -th / 2 },
        { w: len, h: th, x: spread, y: -th / 2 },
      ]
      lines.forEach((l, i) => {
        const c = cfg[i]
        l.style.width = c.w + 'px'
        l.style.height = c.h + 'px'
        l.style.left = c.x + 'px'
        l.style.top = c.y + 'px'
      })

      hmT -= dt
      hm.style.opacity = hmT > 0 ? 1 : 0

      bloodT = Math.max(0, bloodT - dt * 0.8)
      const hp = G.player.health
      const lowHp = hp < 55 ? (1 - hp / 55) : 0
      blood.style.opacity = Math.min(1, bloodT + lowHp * 0.9)

      bannerT -= dt
      banner.style.opacity = Math.max(0, Math.min(1, bannerT))

      // compass
      const yawDeg = ((-G.player.yaw * 180 / Math.PI) % 360 + 360) % 360
      const pxPerDeg = strip.scrollWidth / 1080 // covers -360..720
      strip.style.left = (170 - (yawDeg + 360) * pxPerDeg) + 'px'
    },
  }
}
