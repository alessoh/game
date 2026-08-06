// Procedural WebAudio: gunshots, impacts, footsteps, ambience, UI ticks.
// Skeleton synthesis; builder agent upgrades to layered cinematic sound.
export function initAudio(G) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)()
  const master = ctx.createGain()
  master.gain.value = 0.6
  master.connect(ctx.destination)
  G.audio = { ctx, master }

  const resume = () => { if (ctx.state === 'suspended') ctx.resume() }
  window.addEventListener('mousedown', resume)
  window.addEventListener('keydown', resume)

  function setVolume(v) { master.gain.value = v }
  G.audio.setVolume = setVolume

  // --- helpers
  function noiseBuffer(seconds) {
    const buf = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate)
    const d = buf.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
    return buf
  }
  const noise1s = null // built lazily

  function playGunshot({ volume = 1, distance = 0 } = {}) {
    const t = ctx.currentTime
    const out = ctx.createGain()
    const distMul = 1 / (1 + distance * 0.06)
    out.gain.value = 0.5 * volume * distMul
    out.connect(master)

    // crack: short noise burst through bandpass
    const crack = ctx.createBufferSource()
    crack.buffer = getNoise()
    const bp = ctx.createBiquadFilter()
    bp.type = 'bandpass'
    bp.frequency.value = 2600 - distance * 25
    bp.Q.value = 0.7
    const cg = ctx.createGain()
    cg.gain.setValueAtTime(1, t)
    cg.gain.exponentialRampToValueAtTime(0.001, t + 0.09)
    crack.connect(bp).connect(cg).connect(out)
    crack.start(t)
    crack.stop(t + 0.12)

    // boom: low thump
    const osc = ctx.createOscillator()
    osc.type = 'sine'
    osc.frequency.setValueAtTime(140, t)
    osc.frequency.exponentialRampToValueAtTime(45, t + 0.16)
    const og = ctx.createGain()
    og.gain.setValueAtTime(0.9, t)
    og.gain.exponentialRampToValueAtTime(0.001, t + 0.2)
    osc.connect(og).connect(out)
    osc.start(t)
    osc.stop(t + 0.22)
  }

  let _noise
  function getNoise() {
    if (!_noise) _noise = noiseBuffer(0.5)
    return _noise
  }

  function playTick(freq = 1500, dur = 0.05, vol = 0.25) {
    const t = ctx.currentTime
    const osc = ctx.createOscillator()
    osc.type = 'square'
    osc.frequency.value = freq
    const g = ctx.createGain()
    g.gain.setValueAtTime(vol, t)
    g.gain.exponentialRampToValueAtTime(0.001, t + dur)
    osc.connect(g).connect(master)
    osc.start(t)
    osc.stop(t + dur + 0.01)
  }

  // ambience: filtered noise wind
  let ambStarted = false
  function startAmbience() {
    if (ambStarted) return
    ambStarted = true
    const src = ctx.createBufferSource()
    src.buffer = noiseBuffer(4)
    src.loop = true
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 320
    const g = ctx.createGain()
    g.gain.value = 0.05
    src.connect(lp).connect(g).connect(master)
    src.start()
  }

  // --- event wiring
  G.events.on('fire', () => playGunshot({ volume: 1 }))
  G.events.on('enemyFire', ({ from }) => {
    const d = G.player ? from.distanceTo(G.camera.position) : 20
    playGunshot({ volume: 0.7, distance: d })
  })
  G.events.on('enemyHit', () => playTick(1300, 0.04, 0.18))
  G.events.on('enemyKilled', () => playTick(900, 0.09, 0.22))
  G.events.on('playerHit', () => playTick(220, 0.12, 0.3))
  G.events.on('reloadStart', () => playTick(700, 0.05, 0.15))
  G.events.on('reloadEnd', () => playTick(1000, 0.05, 0.15))
  G.events.on('stateChange', ({ to }) => { if (to === 'playing') startAmbience() })

  // footsteps
  let stepT = 0
  return {
    update(dt) {
      if (G.state !== 'playing' || !G.player?.moving || !G.player.onGround) return
      stepT += dt * (G.player.sprinting ? 3.2 : 2.1)
      if (stepT >= 1) {
        stepT = 0
        playTick(180 + Math.random() * 60, 0.06, 0.1)
      }
    },
  }
}
