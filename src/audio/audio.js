// ASHFALL audio — every sound synthesized in WebAudio, no samples.
// Master chain: master gain -> muffle lowpass (death/damage) -> compressor -> destination.
// A synthetic 'desert street' impulse response feeds a convolver; gun/impact
// sounds route a send into it so combat sits in a real-feeling space.
// API (frozen): G.audio = { ctx, master, setVolume }.
export function initAudio(G) {
  const AC = window.AudioContext || window.webkitAudioContext
  const ctx = new AC()
  const sr = ctx.sampleRate

  // ---------------------------------------------------------------- master
  const comp = ctx.createDynamicsCompressor()
  comp.threshold.value = -14
  comp.knee.value = 12
  comp.ratio.value = 5
  comp.attack.value = 0.002
  comp.release.value = 0.18
  comp.connect(ctx.destination)

  const muffle = ctx.createBiquadFilter() // swept down on death for muffled 1.5s
  muffle.type = 'lowpass'
  muffle.frequency.value = 19500
  muffle.Q.value = 0.2
  muffle.connect(comp)

  const master = ctx.createGain()
  master.gain.value = G.settings?.volume ?? 0.6
  master.connect(muffle)

  function setVolume(v) {
    master.gain.setTargetAtTime(Math.max(0, Math.min(1.5, v)), ctx.currentTime, 0.03)
  }
  G.audio = { ctx, master, setVolume }

  const resume = () => { if (ctx.state === 'suspended') ctx.resume() }
  window.addEventListener('mousedown', resume)
  window.addEventListener('keydown', resume)

  // ---------------------------------------------------------------- buffers
  let _white
  function whiteBuf() {
    if (_white) return _white
    _white = ctx.createBuffer(1, sr | 0, sr) // 1s mono white
    const d = _white.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
    return _white
  }

  let _wind
  function windBuf() {
    if (_wind) return _wind
    const len = (sr * 6) | 0
    _wind = ctx.createBuffer(2, len, sr) // stereo brown-ish noise, loopable
    for (let ch = 0; ch < 2; ch++) {
      const d = _wind.getChannelData(ch)
      let b = 0
      for (let i = 0; i < len; i++) {
        b += (Math.random() * 2 - 1) * 0.025
        b *= 0.985
        d[i] = b * 6
      }
      // crossfade the loop seam
      const f = (sr * 0.25) | 0
      for (let i = 0; i < f; i++) {
        const k = i / f
        d[i] = d[i] * k + d[len - f + i] * (1 - k)
      }
    }
    return _wind
  }

  // Synthetic IR: exponentially decaying noise, darkened over time, sparse
  // early reflections, independent noise per channel for stereo decorrelation.
  function buildIR() {
    const dur = 1.5
    const len = (sr * dur) | 0
    const buf = ctx.createBuffer(2, len, sr)
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch)
      let lp = 0
      for (let i = 0; i < len; i++) {
        const t = i / len
        const decay = Math.exp(-t * 7)
        const n = Math.random() * 2 - 1
        lp += (n - lp) * (0.35 - t * 0.22) // gets darker as it decays
        d[i] = lp * decay
      }
      // early reflections: hard slaps off nearby walls in first ~90ms
      for (let k = 0; k < 7; k++) {
        const at = ((0.012 + Math.random() * 0.08) * sr) | 0
        const amp = (0.5 + Math.random() * 0.5) * (ch ? 0.8 : 1)
        const w = (sr * 0.003) | 0
        for (let j = 0; j < w && at + j < len; j++)
          d[at + j] += (Math.random() * 2 - 1) * amp * (1 - j / w) * 0.5
      }
    }
    return buf
  }

  const verb = ctx.createConvolver()
  verb.buffer = buildIR()
  const verbReturn = ctx.createGain()
  verbReturn.gain.value = 0.55
  verb.connect(verbReturn)
  verbReturn.connect(master)

  // ---------------------------------------------------------------- helpers
  const rnd = (a, b) => a + Math.random() * (b - a)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v))

  function env(param, t, peak, attack, decay) {
    peak = Math.max(peak, 0.0002)
    param.setValueAtTime(0.0001, t)
    param.linearRampToValueAtTime(peak, t + attack)
    param.exponentialRampToValueAtTime(0.0001, t + attack + decay)
  }

  // out chain factory: gain [-> lowpass] [-> panner] -> master, optional verb send
  function chainOut({ pan = null, lpFreq = 0, send = 0 } = {}) {
    const g = ctx.createGain()
    let head = g
    if (lpFreq > 0 && lpFreq < 18000) {
      const lp = ctx.createBiquadFilter()
      lp.type = 'lowpass'
      lp.frequency.value = lpFreq
      head.connect(lp)
      head = lp
    }
    if (pan !== null && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner()
      p.pan.value = clamp(pan, -1, 1)
      head.connect(p)
      head = p
    }
    head.connect(master)
    if (send > 0) {
      const s = ctx.createGain()
      s.gain.value = send
      g.connect(s)
      s.connect(verb)
    }
    return g
  }

  // filtered white-noise burst
  function nHit({ t, type = 'bandpass', freq, freqEnd = 0, Q = 1, peak, attack = 0.002, decay, rate = 1, out }) {
    const src = ctx.createBufferSource()
    src.buffer = whiteBuf()
    src.playbackRate.value = rate
    src.loop = true
    const f = ctx.createBiquadFilter()
    f.type = type
    f.frequency.setValueAtTime(freq, t)
    if (freqEnd > 0) f.frequency.exponentialRampToValueAtTime(freqEnd, t + attack + decay)
    f.Q.value = Q
    const g = ctx.createGain()
    env(g.gain, t, peak, attack, decay)
    src.connect(f)
    f.connect(g)
    g.connect(out)
    src.start(t, rnd(0, 0.7)) // random offset: every burst gets fresh noise
    src.stop(t + attack + decay + 0.05)
  }

  // pitched tone (sine/triangle/square) with optional gliss
  function tone({ t, freq, freqEnd = 0, type = 'sine', peak, attack = 0.002, decay, out }) {
    const o = ctx.createOscillator()
    o.type = type
    o.frequency.setValueAtTime(freq, t)
    if (freqEnd > 0) o.frequency.exponentialRampToValueAtTime(freqEnd, t + attack + decay)
    const g = ctx.createGain()
    env(g.gain, t, peak, attack, decay)
    o.connect(g)
    g.connect(out)
    o.start(t)
    o.stop(t + attack + decay + 0.05)
  }

  // pan + distance from a world position, relative to the camera (no allocs)
  function spat(pos) {
    const cam = G.camera
    if (!cam || !pos) return { pan: 0, dist: 8 }
    const cp = cam.position
    const dx = pos.x - cp.x, dy = pos.y - cp.y, dz = pos.z - cp.z
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const e = cam.matrixWorld.elements // column 0 = camera right vector
    const dot = dx * e[0] + dy * e[1] + dz * e[2]
    return { pan: clamp(dot / Math.max(dist, 0.001), -1, 1) * 0.75, dist }
  }

  // ---------------------------------------------------------------- gunshot
  // Layered: sub thump + noise crack + body + punch + mechanical clack +
  // stereo crack doublers + action cycle + verb tail + two alternating
  // street-slap echoes. Distance rolls off level, air-absorbs highs, and
  // pushes the echoes later. Tiny per-shot pitch/gain variation.
  let echoSide = 1
  function gunshot({ t = ctx.currentTime, vol = 1, dist = 0, pan = 0, suppressed = false } = {}) {
    const roll = 1 / (1 + dist * 0.07)
    const v = vol * roll * rnd(0.92, 1.05)
    if (v < 0.004) return
    const rate = rnd(0.94, 1.06)
    const lpFreq = dist > 4 ? 14000 / (1 + dist * 0.09) : 0
    const out = chainOut({
      pan,
      lpFreq,
      send: v * (suppressed ? 0.12 : 0.42) * clamp(0.45 + dist * 0.02, 0.45, 1),
    })
    out.gain.value = v

    // (a) sub thump 50-80Hz, fast decay — the chest hit
    tone({
      t, out,
      freq: (suppressed ? 74 : 64) * rate, freqEnd: 42,
      peak: suppressed ? 1.05 : 0.9, attack: 0.001, decay: 0.13,
    })
    // (b) the crack: bandpassed noise, 3ms attack
    nHit({
      t, out,
      freq: (suppressed ? 950 : 2100) * rate, freqEnd: (suppressed ? 600 : 1300) * rate, Q: 0.9,
      peak: suppressed ? 0.32 : 1.0, attack: 0.003, decay: 0.075, rate,
    })
    // body: lower meat under the crack
    nHit({
      t, out,
      freq: 420 * rate, Q: 0.7,
      peak: suppressed ? 0.5 : 0.62, attack: 0.002, decay: 0.06, rate,
    })
    // punch: ~230Hz knock that reads as 'caliber' even on small speakers
    tone({
      t, out,
      freq: 235 * rate, freqEnd: 130,
      peak: suppressed ? 0.42 : 0.5, attack: 0.002, decay: 0.09,
    })
    // (c) mechanical clack (inaudible at range, skip to save nodes)
    if (dist < 30) {
      nHit({
        t, out,
        type: 'highpass', freq: 3900, Q: 0.8,
        peak: suppressed ? 0.35 : 0.5, attack: 0.001, decay: 0.02, rate,
      })
    }
    // stereo width: detuned crack doublers just off-center (close shots only)
    if (dist < 8 && v > 0.1) {
      const wp = suppressed ? 0.24 : 0.8
      const wL = chainOut({ pan: pan - 0.35 })
      wL.gain.value = v * 0.3
      const wR = chainOut({ pan: pan + 0.35 })
      wR.gain.value = v * 0.3
      nHit({ t, out: wL, freq: (suppressed ? 880 : 1950) * rate, Q: 1.1, peak: wp, attack: 0.003, decay: 0.06, rate: rate * 0.97 })
      nHit({ t: t + 0.002, out: wR, freq: (suppressed ? 1010 : 2280) * rate, Q: 1.1, peak: wp, attack: 0.003, decay: 0.055, rate: rate * 1.03 })
    }
    // action cycling 'chk-chk' right behind the player's own shot
    if (dist < 2) {
      nHit({ t: t + 0.055, out, type: 'highpass', freq: 3200, peak: 0.09, attack: 0.002, decay: 0.018, rate })
      nHit({ t: t + 0.078, out, type: 'bandpass', freq: 1400, Q: 2, peak: 0.05, attack: 0.002, decay: 0.02, rate })
    }
    // (d) street-slap echoes: one off each side of the street, alternating
    // per shot; the second arrives later, darker and fainter.
    echoSide = -echoSide
    const e1 = chainOut({ pan: clamp(pan + 0.4 * echoSide, -1, 1), lpFreq: 3800 })
    e1.gain.value = v
    nHit({
      t: t + 0.088 + dist * 0.0016, out: e1,
      freq: 800 * rate, Q: 1.1,
      peak: (suppressed ? 0.06 : 0.17), attack: 0.004, decay: 0.13, rate: rate * 0.9,
    })
    if (!suppressed && v > 0.05) {
      const e2 = chainOut({ pan: clamp(pan - 0.45 * echoSide, -1, 1), lpFreq: 2400 })
      e2.gain.value = v
      nHit({
        t: t + 0.163 + dist * 0.0021, out: e2,
        freq: 620 * rate, Q: 1.2,
        peak: 0.09, attack: 0.006, decay: 0.17, rate: rate * 0.85,
      })
    }
  }

  // brass casing hitting the ground beside the player: 2-3 descending tinks
  function brassTinkle() {
    const t = ctx.currentTime + rnd(0.3, 0.42)
    const out = chainOut({ pan: rnd(0.2, 0.45) }) // ejection side
    out.gain.value = 1
    const f0 = rnd(5800, 8200)
    tone({ t, out, type: 'triangle', freq: f0, peak: 0.022, attack: 0.001, decay: 0.05 })
    tone({ t: t + rnd(0.07, 0.11), out, type: 'triangle', freq: f0 * rnd(0.92, 1.1), peak: 0.014, attack: 0.001, decay: 0.04 })
    if (Math.random() < 0.5)
      tone({ t: t + rnd(0.16, 0.22), out, type: 'triangle', freq: f0 * rnd(0.85, 1.05), peak: 0.008, attack: 0.001, decay: 0.03 })
  }

  // bullet whip-by: filtered snap with fast doppler-ish pitch drop and a
  // live pan sweep — starts near center, whips out to the pass side.
  function whipby(side) {
    const t = ctx.currentTime + rnd(0.005, 0.02)
    const out = ctx.createGain()
    out.gain.value = rnd(0.5, 0.7)
    let head = out
    if (ctx.createStereoPanner) {
      const p = ctx.createStereoPanner()
      p.pan.setValueAtTime(clamp(side * 0.2, -1, 1), t)
      p.pan.linearRampToValueAtTime(clamp(side * 1.5, -1, 1), t + 0.08)
      out.connect(p)
      head = p
    }
    head.connect(master)
    const s = ctx.createGain()
    s.gain.value = 0.08
    out.connect(s)
    s.connect(verb)
    nHit({
      t, out,
      freq: 3400, freqEnd: 700, Q: 2.2,
      peak: 0.55, attack: 0.004, decay: 0.075, rate: rnd(0.95, 1.1),
    })
    nHit({
      t: t + 0.01, out,
      freq: 1200, freqEnd: 400, Q: 1.2,
      peak: 0.2, attack: 0.006, decay: 0.09,
    })
  }

  // ---------------------------------------------------------------- impacts
  function impact(surface, point) {
    const { pan, dist } = spat(point)
    const roll = 1 / (1 + dist * 0.06)
    if (roll < 0.02) return
    const t = ctx.currentTime
    const out = chainOut({ pan, lpFreq: dist > 12 ? 9000 / (1 + dist * 0.04) : 0, send: 0.12 })
    out.gain.value = roll
    const rate = rnd(0.9, 1.12)
    if (surface === 'metal') {
      // resonant ring: sharp tick + two ringing partials
      nHit({ t, out, type: 'highpass', freq: 2800, peak: 0.4, attack: 0.001, decay: 0.02, rate })
      const f0 = rnd(1700, 3100)
      tone({ t, out, freq: f0, peak: 0.16, attack: 0.001, decay: 0.16 })
      tone({ t, out, freq: f0 * 1.62, peak: 0.08, attack: 0.001, decay: 0.1 })
    } else if (surface === 'sand' || surface === 'dirt') {
      nHit({ t, out, type: 'lowpass', freq: 620, peak: 0.42, attack: 0.002, decay: 0.06, rate })
      nHit({ t: t + 0.012, out, type: 'bandpass', freq: 1500, Q: 0.6, peak: 0.1, attack: 0.004, decay: 0.05, rate })
    } else if (surface === 'wood') {
      nHit({ t, out, type: 'bandpass', freq: 900 * rate, Q: 1.4, peak: 0.4, attack: 0.001, decay: 0.05, rate })
      tone({ t, out, freq: 240 * rate, peak: 0.12, attack: 0.001, decay: 0.07 })
    } else {
      // concrete chip: bright tick + gritty debris + a late pebble grain
      nHit({ t, out, type: 'bandpass', freq: 3100 * rate, Q: 1.1, peak: 0.42, attack: 0.001, decay: 0.03, rate })
      nHit({ t: t + 0.01, out, type: 'highpass', freq: 1800, peak: 0.14, attack: 0.005, decay: 0.07, rate })
      tone({ t, out, freq: 190 * rate, peak: 0.1, attack: 0.001, decay: 0.05 })
      nHit({ t: t + rnd(0.025, 0.06), out, type: 'bandpass', freq: rnd(2200, 4200), Q: 2, peak: 0.06, attack: 0.002, decay: 0.03, rate })
    }
    // occasional ricochet zing: rises then falls
    if (Math.random() < 0.15 && surface !== 'sand') {
      const zt = t + 0.015
      const o = ctx.createOscillator()
      o.type = 'sine'
      const f0 = rnd(2200, 3600)
      o.frequency.setValueAtTime(f0, zt)
      o.frequency.exponentialRampToValueAtTime(f0 * 1.35, zt + 0.045)
      o.frequency.exponentialRampToValueAtTime(520, zt + 0.34)
      const g = ctx.createGain()
      env(g.gain, zt, 0.11, 0.012, 0.33)
      o.connect(g)
      g.connect(out)
      o.start(zt)
      o.stop(zt + 0.4)
      nHit({ t: zt, out, type: 'bandpass', freq: f0, freqEnd: 700, Q: 3, peak: 0.06, attack: 0.01, decay: 0.3 })
    }
  }

  // ---------------------------------------------------------------- hitmarker
  function hitmarker(head) {
    const t = ctx.currentTime
    const out = chainOut({})
    out.gain.value = 1
    // crisp two-layer tick
    tone({ t, out, type: 'square', freq: head ? 5200 : 4100, peak: 0.055, attack: 0.001, decay: 0.014 })
    tone({ t: t + 0.004, out, type: 'triangle', freq: head ? 1750 : 1300, peak: 0.09, attack: 0.001, decay: 0.03 })
    if (head) tone({ t: t + 0.01, out, freq: 2800, peak: 0.045, attack: 0.002, decay: 0.11 }) // tiny ring
  }

  // empty-chamber click: dry hammer tick + small spring rattle
  function dryClick() {
    const t = ctx.currentTime
    const out = chainOut({ pan: 0.15 })
    out.gain.value = 1
    tone({ t, out, type: 'square', freq: 2300, freqEnd: 1400, peak: 0.06, attack: 0.001, decay: 0.012 })
    nHit({ t: t + 0.003, out, type: 'bandpass', freq: 3200, peak: 0.12, attack: 0.001, decay: 0.03, rate: rnd(0.95, 1.05) })
  }

  // ammo scavenged: soft double tick, quieter than the hitmarker
  function ammoTick() {
    const t = ctx.currentTime
    const out = chainOut({})
    out.gain.value = 1
    tone({ t, out, type: 'triangle', freq: 1500, peak: 0.035, attack: 0.001, decay: 0.03 })
    tone({ t: t + 0.06, out, type: 'triangle', freq: 1900, peak: 0.03, attack: 0.001, decay: 0.03 })
  }

  function fleshThwack(point) {
    const { pan, dist } = spat(point)
    const roll = 1 / (1 + dist * 0.05)
    const t = ctx.currentTime
    const out = chainOut({ pan })
    out.gain.value = roll
    nHit({ t, out, type: 'lowpass', freq: 560, peak: 0.3, attack: 0.002, decay: 0.05, rate: rnd(0.9, 1.1) })
    tone({ t, out, freq: 150, freqEnd: 90, peak: 0.14, attack: 0.001, decay: 0.06 })
  }

  // ---------------------------------------------------------------- reload foley
  // Timed to the 2.1s reload: mag release, mag out, mag in, bolt release.
  function reloadFoley(duration = 2.1) {
    const k = duration / 2.1
    const t0 = ctx.currentTime
    const out = chainOut({ send: 0.04 })
    out.gain.value = 0.85
    // soft handling-cloth bed under the whole sequence
    nHit({ t: t0 + 0.1 * k, out, type: 'bandpass', freq: 480, Q: 0.4, peak: 0.035, attack: 0.3, decay: duration * 0.65 })
    // 0.15s mag-release click
    let t = t0 + 0.15 * k
    tone({ t, out, type: 'square', freq: 2400, peak: 0.05, attack: 0.001, decay: 0.015 })
    nHit({ t, out, type: 'highpass', freq: 3000, peak: 0.12, attack: 0.001, decay: 0.02 })
    // 0.4s mag-out slide (down-sweep scrape) + soft handling rustle
    t = t0 + 0.4 * k
    nHit({ t, out, type: 'bandpass', freq: 1500, freqEnd: 500, Q: 1.6, peak: 0.14, attack: 0.01, decay: 0.12 })
    nHit({ t: t + 0.05, out, type: 'bandpass', freq: 700, Q: 0.5, peak: 0.05, attack: 0.02, decay: 0.14 })
    // 1.3s mag-in thunk: spring zip into low body + click
    t = t0 + 1.3 * k
    tone({ t: t - 0.035, out, type: 'triangle', freq: 900, freqEnd: 1500, peak: 0.02, attack: 0.005, decay: 0.05 })
    tone({ t, out, freq: 210, freqEnd: 120, peak: 0.3, attack: 0.001, decay: 0.06 })
    nHit({ t, out, type: 'bandpass', freq: 1100, Q: 1.2, peak: 0.22, attack: 0.001, decay: 0.035 })
    // 1.8s bolt release: metallic double clack
    t = t0 + 1.8 * k
    nHit({ t, out, type: 'highpass', freq: 2600, peak: 0.26, attack: 0.001, decay: 0.02 })
    tone({ t, out, type: 'square', freq: 1900, peak: 0.05, attack: 0.001, decay: 0.02 })
    nHit({ t: t + 0.045, out, type: 'highpass', freq: 2100, peak: 0.18, attack: 0.001, decay: 0.03 })
    tone({ t: t + 0.045, out, freq: 300, freqEnd: 170, peak: 0.16, attack: 0.001, decay: 0.05 })
  }

  // ---------------------------------------------------------------- footsteps + movement foley
  let stepT = 0
  let stepSide = 1
  function footstep() {
    const P = G.player
    const t = ctx.currentTime
    stepSide = -stepSide
    const vol = (P.crouched ? 0.2 : P.sprinting ? 1.25 : 0.75) * rnd(0.85, 1.1)
    const out = chainOut({ pan: stepSide * 0.14 })
    out.gain.value = vol
    // heel thud
    tone({ t, out, freq: rnd(95, 130), freqEnd: 62, peak: 0.16, attack: 0.002, decay: 0.06 })
    nHit({ t, out, type: 'lowpass', freq: 380, peak: 0.1, attack: 0.002, decay: 0.05, rate: rnd(0.85, 1.15) })
    // grit scuff slightly after
    nHit({ t: t + 0.014, out, type: 'highpass', freq: rnd(1600, 2400), peak: 0.07, attack: 0.006, decay: 0.045, rate: rnd(0.9, 1.2) })
    // gear jingle when sprinting: kit bouncing on the vest
    if (P.sprinting && !P.crouched)
      nHit({ t: t + 0.02, out, type: 'highpass', freq: rnd(4800, 6400), peak: 0.028, attack: 0.004, decay: 0.05, rate: rnd(0.9, 1.3) })
  }

  function rustle(vol = 0.06, dur = 0.16) {
    const t = ctx.currentTime
    const out = chainOut({})
    out.gain.value = 1
    nHit({ t, out, type: 'bandpass', freq: rnd(700, 1000), Q: 0.5, peak: vol, attack: 0.02, decay: dur, rate: rnd(0.8, 1.1) })
  }

  function landThump(force) {
    const k = clamp(force / 0.14, 0.15, 1)
    const t = ctx.currentTime
    const out = chainOut({})
    out.gain.value = 1
    tone({ t, out, freq: 82, freqEnd: 48, peak: 0.3 * k, attack: 0.002, decay: 0.1 })
    nHit({ t, out, type: 'lowpass', freq: 420, peak: 0.16 * k, attack: 0.003, decay: 0.08 })
    if (k > 0.5) nHit({ t: t + 0.02, out, type: 'highpass', freq: 1800, peak: 0.05 * k, attack: 0.01, decay: 0.06 }) // gear rattle
  }

  function slideScrape() {
    const t = ctx.currentTime
    const out = chainOut({})
    out.gain.value = 1
    nHit({ t, out, type: 'lowpass', freq: 1300, freqEnd: 500, peak: 0.16, attack: 0.03, decay: 0.42, rate: 0.9 })
    nHit({ t, out, type: 'highpass', freq: 2200, peak: 0.05, attack: 0.02, decay: 0.3, rate: 1.1 })
  }

  // ---------------------------------------------------------------- ambience
  // Evolving bed: brown-noise wind with slow gust LFOs, sparse distant
  // rumbles, occasional far-off gunfire. Starts on first deploy.
  let ambStarted = false
  const amb = { gain: null, hp: null, duck: null }
  function startAmbience() {
    if (ambStarted) return
    ambStarted = true
    const g = ctx.createGain()
    g.gain.value = 0.0001
    const hp = ctx.createBiquadFilter() // low-health 'stress' raises this
    hp.type = 'highpass'
    hp.frequency.value = 24
    const duck = ctx.createGain() // sidechain-style dip under player shots
    duck.gain.value = 1
    g.connect(hp)
    hp.connect(duck)
    duck.connect(master)
    amb.gain = g
    amb.hp = hp
    amb.duck = duck
    g.gain.setTargetAtTime(1, ctx.currentTime, 2.5)

    const src = ctx.createBufferSource()
    src.buffer = windBuf()
    src.loop = true
    const lp = ctx.createBiquadFilter()
    lp.type = 'lowpass'
    lp.frequency.value = 480
    lp.Q.value = 0.4
    const wg = ctx.createGain()
    wg.gain.value = 0.05
    src.connect(lp)
    lp.connect(wg)
    wg.connect(g)
    src.start()

    // slow gust LFO on wind level + a slower one on its brightness
    const lfo1 = ctx.createOscillator()
    lfo1.frequency.value = 0.07
    const d1 = ctx.createGain()
    d1.gain.value = 0.022
    lfo1.connect(d1)
    d1.connect(wg.gain)
    lfo1.start()
    const lfo2 = ctx.createOscillator()
    lfo2.frequency.value = 0.031
    const d2 = ctx.createGain()
    d2.gain.value = 190
    lfo2.connect(d2)
    d2.connect(lp.frequency)
    lfo2.start()
  }

  function distantRumble() {
    if (!amb.gain) return
    const t = ctx.currentTime
    const o = ctx.createOscillator()
    o.type = 'sine'
    o.frequency.setValueAtTime(rnd(34, 52), t)
    const g = ctx.createGain()
    g.gain.setValueAtTime(0.0001, t)
    g.gain.linearRampToValueAtTime(rnd(0.02, 0.035), t + 1.4)
    g.gain.exponentialRampToValueAtTime(0.0001, t + rnd(3.5, 5))
    o.connect(g)
    g.connect(amb.gain)
    o.start(t)
    o.stop(t + 5.2)
  }

  function distantGunfire() {
    // a far patrol: 2-5 very quiet muffled pops with big verb
    const n = 2 + (Math.random() * 4 | 0)
    const pan = rnd(-0.7, 0.7)
    let t = ctx.currentTime + 0.05
    for (let i = 0; i < n; i++) {
      gunshot({ t, vol: rnd(0.07, 0.11), dist: rnd(60, 120), pan, suppressed: false })
      t += rnd(0.09, 0.32)
    }
    // sometimes someone answers from across the valley — a real firefight
    if (Math.random() < 0.45) {
      let t2 = t + rnd(0.5, 1.1)
      const n2 = 2 + (Math.random() * 3 | 0)
      const pan2 = -pan * rnd(0.6, 1)
      for (let i = 0; i < n2; i++) {
        gunshot({ t: t2, vol: rnd(0.06, 0.09), dist: rnd(70, 120), pan: pan2, suppressed: false })
        t2 += rnd(0.1, 0.3)
      }
    }
  }

  // ---------------------------------------------------------------- UI + stingers
  function uiTick(freq, vol, dur = 0.02) {
    const t = ctx.currentTime
    const out = chainOut({})
    out.gain.value = 1
    tone({ t, out, type: 'square', freq, peak: vol, attack: 0.001, decay: dur })
    tone({ t: t + 0.003, out, type: 'sine', freq: freq * 0.55, peak: vol * 0.9, attack: 0.001, decay: dur * 1.8 })
  }

  function waveStartSting() {
    const t = ctx.currentTime
    const out = chainOut({ send: 0.35 })
    out.gain.value = 0.85
    // military snare-ish crack
    nHit({ t, out, type: 'bandpass', freq: 1650, Q: 0.8, peak: 0.5, attack: 0.002, decay: 0.16 })
    nHit({ t, out, type: 'lowpass', freq: 420, peak: 0.35, attack: 0.002, decay: 0.22 })
    // pitched tom underneath + cinematic sub drop
    tone({ t, out, freq: 185, freqEnd: 82, peak: 0.5, attack: 0.003, decay: 0.32 })
    tone({ t, out, freq: 64, freqEnd: 30, peak: 0.4, attack: 0.01, decay: 0.55 })
    // second softer hit — a "ra-tat" military feel
    nHit({ t: t + 0.14, out, type: 'bandpass', freq: 1650, Q: 0.8, peak: 0.24, attack: 0.002, decay: 0.12 })
    tone({ t: t + 0.14, out, freq: 150, freqEnd: 75, peak: 0.24, attack: 0.003, decay: 0.24 })
  }

  function waveClearSting() {
    const t = ctx.currentTime
    const out = chainOut({ send: 0.3 })
    out.gain.value = 0.7
    tone({ t, out, freq: 392, peak: 0.1, attack: 0.01, decay: 0.7 })
    tone({ t: t + 0.09, out, freq: 587.3, peak: 0.11, attack: 0.01, decay: 0.9 })
    tone({ t: t + 0.09, out, type: 'triangle', freq: 1174.7, peak: 0.03, attack: 0.02, decay: 0.8 })
    tone({ t, out, freq: 98, peak: 0.12, attack: 0.02, decay: 0.8 })
  }

  function deathSound() {
    const t = ctx.currentTime
    // dull body thud
    const out = chainOut({})
    out.gain.value = 1
    tone({ t, out, freq: 90, freqEnd: 40, peak: 0.5, attack: 0.003, decay: 0.25 })
    nHit({ t, out, type: 'lowpass', freq: 300, peak: 0.3, attack: 0.004, decay: 0.2 })
    // ear-ring: two barely-detuned sines beating, fading over ~2s
    tone({ t: t + 0.05, out, freq: 3350, peak: 0.022, attack: 0.02, decay: 2.1 })
    tone({ t: t + 0.05, out, freq: 3388, peak: 0.018, attack: 0.02, decay: 1.9 })
    // muffle the world for ~1.5s
    const f = muffle.frequency
    f.cancelScheduledValues(t)
    f.setValueAtTime(Math.max(f.value, 500), t)
    f.exponentialRampToValueAtTime(480, t + 0.06)
    f.setValueAtTime(480, t + 0.9)
    f.exponentialRampToValueAtTime(19500, t + 1.6)
  }

  function unmuffle() {
    const t = ctx.currentTime
    muffle.frequency.cancelScheduledValues(t)
    muffle.frequency.setTargetAtTime(19500, t, 0.08)
  }

  // menu hover/click via delegation (menus own their DOM; we only listen)
  let lastHover = null
  document.addEventListener('pointerover', (e) => {
    if (G.state === 'playing') return
    const b = e.target && e.target.closest ? e.target.closest('button') : null
    if (b && b !== lastHover) {
      lastHover = b
      uiTick(2300, 0.035, 0.014)
    } else if (!b) lastHover = null
  })
  document.addEventListener('pointerdown', (e) => {
    if (G.state === 'playing') return
    const b = e.target && e.target.closest ? e.target.closest('button') : null
    if (b) uiTick(1500, 0.06, 0.03)
  })

  // ---------------------------------------------------------------- low health heartbeat
  let hbTimer = 0
  let stressed = false
  function heartbeat() {
    const t = ctx.currentTime
    const out = chainOut({})
    out.gain.value = 1
    tone({ t, out, freq: 58, freqEnd: 40, peak: 0.28, attack: 0.01, decay: 0.11 }) // lub
    tone({ t: t + 0.18, out, freq: 52, freqEnd: 38, peak: 0.2, attack: 0.01, decay: 0.1 }) // dub
  }
  function setStress(on) {
    if (on === stressed) return
    stressed = on
    if (amb.hp) amb.hp.frequency.setTargetAtTime(on ? 480 : 24, ctx.currentTime, 0.5)
    if (amb.gain) amb.gain.gain.setTargetAtTime(on ? 0.55 : 1, ctx.currentTime, 0.5)
  }

  // ---------------------------------------------------------------- event wiring
  G.events.on('fire', () => {
    gunshot({ vol: 0.95, dist: 0, pan: 0, suppressed: !!G.weapons?.suppressed })
    if (Math.random() < 0.6) brassTinkle()
    // sidechain feel: dip the ambience bed under your own shots
    if (amb.duck) {
      const t = ctx.currentTime
      amb.duck.gain.setTargetAtTime(0.45, t, 0.012)
      amb.duck.gain.setTargetAtTime(1, t + 0.08, 0.3)
    }
  })

  G.events.on('enemyFire', ({ from, to, hit }) => {
    const { pan, dist } = spat(from)
    // supersonic snap arrives before the muzzle report
    if (!hit) {
      let side = pan
      if (to && G.camera) {
        // pass side: which side of the camera the bullet line goes by
        const e = G.camera.matrixWorld.elements
        const mx = (from.x + to.x) * 0.5 - G.camera.position.x
        const my = (from.y + to.y) * 0.5 - G.camera.position.y
        const mz = (from.z + to.z) * 0.5 - G.camera.position.z
        side = clamp((mx * e[0] + my * e[1] + mz * e[2]) * 0.8, -0.9, 0.9)
      }
      whipby(side)
    }
    gunshot({
      t: ctx.currentTime + dist / 343,
      vol: 0.7, dist, pan, suppressed: false,
    })
  })

  G.events.on('hit', ({ point, surface }) => impact(surface, point))

  G.events.on('enemyHit', ({ part, point }) => {
    hitmarker(part === 'head')
    fleshThwack(point)
  })

  G.events.on('enemyKilled', ({ headshot }) => {
    const t = ctx.currentTime
    const out = chainOut({ send: 0.1 })
    out.gain.value = 1
    tone({ t, out, freq: 110, freqEnd: 55, peak: 0.22, attack: 0.002, decay: 0.14 })
    tone({ t: t + 0.02, out, type: 'triangle', freq: headshot ? 1900 : 1500, peak: 0.05, attack: 0.001, decay: 0.05 })
  })

  G.events.on('playerHit', ({ dmg, from }) => {
    const { pan } = from ? spat(from) : { pan: 0 }
    const t = ctx.currentTime
    const out = chainOut({ pan: pan * 0.5 })
    out.gain.value = 1
    tone({ t, out, freq: 130, freqEnd: 70, peak: 0.3, attack: 0.002, decay: 0.1 })
    nHit({ t, out, type: 'lowpass', freq: 700, peak: 0.2, attack: 0.002, decay: 0.07, rate: rnd(0.9, 1.1) })
    nHit({ t: t + 0.01, out, type: 'highpass', freq: 2500, peak: 0.04, attack: 0.005, decay: 0.05 }) // gear snap
    // heavy hits briefly muffle the world + leave a faint ring
    if ((dmg ?? 0) >= 18 && G.player?.alive) {
      const f = muffle.frequency
      f.cancelScheduledValues(t)
      f.setTargetAtTime(2400, t, 0.012)
      f.setTargetAtTime(19500, t + 0.14, 0.22)
      tone({ t: t + 0.03, out, freq: 3300, peak: 0.012, attack: 0.02, decay: 0.5 })
    }
  })

  G.events.on('playerDied', () => {
    deathSound()
    setStress(false)
  })

  G.events.on('reloadStart', ({ duration }) => reloadFoley(duration || 2.1))
  G.events.on('dryFire', () => dryClick())
  G.events.on('ammoPickup', () => ammoTick())
  G.events.on('jump', () => rustle(0.05, 0.1))
  G.events.on('land', ({ force }) => landThump(force ?? 0.06))
  G.events.on('slide', () => slideScrape()) // controller may emit; harmless if not
  G.events.on('waveStart', () => waveStartSting())
  G.events.on('waveClear', () => waveClearSting())
  G.events.on('stateChange', ({ to }) => {
    if (to === 'playing') {
      startAmbience()
      unmuffle()
    } else if (to === 'paused' || to === 'menu') {
      // CoD-style: the world goes soft behind the menu
      const t = ctx.currentTime
      muffle.frequency.cancelScheduledValues(t)
      muffle.frequency.setTargetAtTime(to === 'paused' ? 1000 : 4000, t, 0.06)
    }
  })
  G.events.on('gameReset', () => {
    setStress(false)
    unmuffle()
  })

  // ADS foley: soft cloth shift when aiming in/out (edge-detect on frac)
  let lastAds = 0
  G.events.on('adsChange', ({ frac }) => {
    if (frac > 0.5 && lastAds <= 0.5) rustle(0.045, 0.08)
    else if (frac < 0.5 && lastAds >= 0.5) rustle(0.03, 0.07)
    lastAds = frac
  })

  // sprint start rustle (edge-detect in update)
  let wasSprinting = false

  // ambience event timers
  let rumbleT = rnd(8, 18)
  let farFireT = rnd(20, 40)

  // ---------------------------------------------------------------- update
  return {
    update(dt) {
      if (G.photoFrozen) return

      const P = G.player
      const playing = G.state === 'playing'

      // footsteps: speed-aware cadence, near-silent crouch, loud sprint
      if (playing && P && P.moving && P.onGround && P.alive) {
        const cadence = (1.55 + P.speedFrac * 1.35) * (P.crouched ? 0.72 : 1)
        stepT += dt * cadence
        if (stepT >= 1) {
          stepT -= 1
          footstep()
        }
      } else stepT = 0.7 // primed so first step lands quickly

      // sprint-start cloth/gear rustle
      const sprinting = !!(P && P.sprinting && P.moving)
      if (sprinting && !wasSprinting) rustle(0.07, 0.18)
      wasSprinting = sprinting

      // ambience events
      if (playing && ambStarted) {
        rumbleT -= dt
        if (rumbleT <= 0) {
          rumbleT = rnd(14, 30)
          distantRumble()
        }
        farFireT -= dt
        if (farFireT <= 0) {
          farFireT = rnd(20, 40)
          distantGunfire()
        }
      }

      // low-health heartbeat + stress; cleans up as regen brings health back
      if (playing && P && P.alive && P.health < 32) {
        setStress(true)
        hbTimer -= dt
        if (hbTimer <= 0) {
          hbTimer = 0.62 + (P.health / 32) * 0.42 // faster when nearly dead
          heartbeat()
        }
      } else if (stressed && (!P || !P.alive || P.health > 38 || !playing)) {
        setStress(false)
        hbTimer = 0
      }
    },
  }
}
