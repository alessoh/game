import * as THREE from 'three'
import { mulberry32 } from '../core/utils.js'

// Procedural canvas-based PBR texture factory. All map/prop materials come
// from here so the whole environment shares one consistent art direction.
// Factory API (frozen): T.sand(), T.concrete(tint), T.plaster(tint),
// T.metal(tint), T.darkMetal(). Everything else is richer internals used by
// map.js. Albedo canvases are sRGB; normal/roughness canvases are linear.

const cache = new Map()
const L = (a, b, t) => a + (b - a) * t
const clamp01 = (v) => Math.max(0, Math.min(1, v))

function canvas(w, h = w) {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  return [c, c.getContext('2d')]
}

function baseTex(c, rx, ry) {
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(rx, ry)
  t.anisotropy = 8
  return t
}
function srgbTex(c, rx = 1, ry = rx) {
  const t = baseTex(c, rx, ry)
  t.colorSpace = THREE.SRGBColorSpace
  return t
}
function linTex(c, rx = 1, ry = rx) {
  return baseTex(c, rx, ry) // linear (normal / roughness data)
}

// ---------------------------------------------------------------- noise/fbm
// Tileable multi-octave value noise → Float32Array in [0,1].
function fbmField(size, seed, octaves = 4, scale = 4, gain = 0.5) {
  const out = new Float32Array(size * size)
  let amp = 1, freq = scale, tot = 0
  for (let o = 0; o < octaves; o++) {
    const n = Math.max(2, Math.floor(freq))
    const lat = new Float32Array(n * n)
    const rng = mulberry32(seed + o * 131)
    for (let i = 0; i < n * n; i++) lat[i] = rng()
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * n
      const y0 = Math.floor(fy), ty = fy - y0
      const sy = ty * ty * (3 - 2 * ty)
      const ya = (y0 % n) * n, yb = ((y0 + 1) % n) * n
      for (let x = 0; x < size; x++) {
        const fx = (x / size) * n
        const x0 = Math.floor(fx), tx = fx - x0
        const sx = tx * tx * (3 - 2 * tx)
        const xa = x0 % n, xb = (x0 + 1) % n
        const v = L(L(lat[ya + xa], lat[ya + xb], sx), L(lat[yb + xa], lat[yb + xb], sx), sy)
        out[y * size + x] += v * amp
      }
    }
    tot += amp; amp *= gain; freq *= 2
  }
  for (let i = 0; i < out.length; i++) out[i] /= tot
  return out
}

// gray multiply-shading canvas from a field (values lo..hi out of 255)
function shadeCanvas(field, size, lo = 205, hi = 255) {
  const [c, ctx] = canvas(size)
  const img = ctx.createImageData(size, size)
  const d = img.data
  for (let p = 0, i = 0; p < field.length; p++, i += 4) {
    const g = lo + (hi - lo) * field[p]
    d[i] = d[i + 1] = d[i + 2] = g; d[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  return c
}

function multiplyField(ctx, size, field, lo, hi) {
  ctx.globalCompositeOperation = 'multiply'
  ctx.drawImage(shadeCanvas(field, size, lo, hi), 0, 0, size, size)
  ctx.globalCompositeOperation = 'source-over'
}

// per-pixel grain
function grain(ctx, size, vary, rng) {
  const img = ctx.getImageData(0, 0, size, size)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const n = (rng() - 0.5) * 2 * vary
    d[i] = Math.max(0, Math.min(255, d[i] + n))
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n))
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n))
  }
  ctx.putImageData(img, 0, 0)
}

// deterministic crack polylines. Call twice with the same seed to replay the
// exact same crack layout onto a height canvas.
function cracks(ctx, size, seed, n, color = 'rgba(28,24,19,0.55)', w = 1.4) {
  const rng = mulberry32(seed)
  ctx.strokeStyle = color
  ctx.lineCap = 'round'
  for (let i = 0; i < n; i++) {
    let x = rng() * size, y = rng() * size
    let a = rng() * Math.PI * 2
    ctx.lineWidth = w * (0.5 + rng())
    ctx.beginPath(); ctx.moveTo(x, y)
    const steps = 8 + ((rng() * 14) | 0)
    for (let s = 0; s < steps; s++) {
      a += (rng() - 0.5) * 1.15
      x += Math.cos(a) * (4 + rng() * 11)
      y += Math.sin(a) * (4 + rng() * 11)
      ctx.lineTo(x, y)
    }
    ctx.stroke()
  }
}

// vertical grime streaks running down from random heights
function streaks(ctx, size, rng, n, aMax = 0.1) {
  for (let i = 0; i < n; i++) {
    const x = rng() * size, w = 2 + rng() * 9
    const y0 = rng() * size * 0.35, len = size * (0.25 + rng() * 0.65)
    const g = ctx.createLinearGradient(0, y0, 0, y0 + len)
    const a = aMax * (0.35 + rng() * 0.65)
    g.addColorStop(0, `rgba(48,40,31,${a})`)
    g.addColorStop(1, 'rgba(48,40,31,0)')
    ctx.fillStyle = g
    ctx.fillRect(x, y0, w, len)
  }
}

function speckle(ctx, size, rng, n, col, rMax = 2.2, aMax = 0.2) {
  for (let i = 0; i < n; i++) {
    const g = col(rng)
    ctx.fillStyle = `rgba(${g[0]},${g[1]},${g[2]},${0.05 + rng() * aMax})`
    ctx.beginPath()
    ctx.arc(rng() * size, rng() * size, 0.4 + rng() * rMax, 0, 7)
    ctx.fill()
  }
}

// ---------------------------------------------------------------- normals
function fieldFromCanvas(c) {
  const size = c.width
  const d = c.getContext('2d').getImageData(0, 0, size, size).data
  const f = new Float32Array(size * size)
  for (let p = 0, i = 0; p < f.length; p++, i += 4) f[p] = d[i] / 255
  return f
}

function normalCanvasFromField(field, size, strength = 2) {
  const [c, ctx] = canvas(size)
  const img = ctx.createImageData(size, size)
  const d = img.data
  for (let y = 0; y < size; y++) {
    const yu = ((y - 1 + size) % size) * size, yd = ((y + 1) % size) * size, yc = y * size
    for (let x = 0; x < size; x++) {
      const xl = (x - 1 + size) % size, xr = (x + 1) % size
      let nx = (field[yc + xl] - field[yc + xr]) * strength
      let ny = (field[yd + x] - field[yu + x]) * strength
      const inv = 1 / Math.hypot(nx, ny, 1)
      const i = (yc + x) * 4
      d[i] = (nx * inv * 0.5 + 0.5) * 255
      d[i + 1] = (ny * inv * 0.5 + 0.5) * 255
      d[i + 2] = (inv * 0.5 + 0.5) * 255
      d[i + 3] = 255
    }
  }
  ctx.putImageData(img, 0, 0)
  return c
}

// gray height canvas helper
function heightCanvas(size, base = 128) {
  const [c, ctx] = canvas(size)
  ctx.fillStyle = `rgb(${base},${base},${base})`
  ctx.fillRect(0, 0, size, size)
  return [c, ctx]
}

// shared sand detail (normal canvas reused by ground mega material).
// Wind ripples + granular grain. The large-scale ripple term stays weak (it
// reads as ocean swell under raking light); the grain octaves carry the
// close-range read, so they get the strength.
let sandNormalC = null
function ensureSandNormal() {
  if (sandNormalC) return sandNormalC
  const S = 256
  const rip = fbmField(S, 77, 3, 9)
  const mot = fbmField(S, 11, 4, 6)
  const fine = fbmField(S, 313, 2, 48)
  const grit = fbmField(S, 907, 2, 104)
  const h = new Float32Array(S * S)
  const kx = (2 * Math.PI * 22) / S, ky = (2 * Math.PI * 6) / S
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const i = y * S + x
    const ripple = Math.sin(kx * x + ky * y + rip[i] * 4.0) * 0.5 + 0.5
    h[i] = mot[i] * 0.34 + ripple * 0.16 + fine[i] * 0.28 + grit[i] * 0.22
  }
  sandNormalC = normalCanvasFromField(h, S, 1.1)
  sandNormalC._heightField = h
  return sandNormalC
}

// tiled sand *albedo* detail, used as a per-metre multiplier on top of the
// low-density ground mega-splat (21 px/m on its own is a flat colour ramp).
let sandDetailC = null
function ensureSandDetail() {
  if (sandDetailC) return sandDetailC
  const S = 256
  const rng = mulberry32(6161)
  const a = fbmField(S, 313, 3, 26)
  const b = fbmField(S, 907, 2, 88)
  const [c, ctx] = canvas(S)
  const img = ctx.createImageData(S, S)
  const d = img.data
  for (let p = 0, i = 0; p < a.length; p++, i += 4) {
    const v = clamp01(0.5 + (a[p] - 0.5) * 1.5 + (b[p] - 0.5) * 0.9)
    d[i] = d[i + 1] = d[i + 2] = 40 + v * 190
    d[i + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  // gravel: bright grains and dark pits so the ground has readable aggregate
  speckle(ctx, S, rng, 900, (r) => { const g = 150 + r() * 105; return [g, g, g] }, 1.5, 0.5)
  speckle(ctx, S, rng, 520, (r) => { const g = 20 + r() * 55; return [g, g, g] }, 1.2, 0.45)
  grain(ctx, S, 12, rng)
  sandDetailC = c
  return sandDetailC
}

export function initTextures(G) {
  const T = {}

  // ------------------------------------------------------------------ sand
  T.sand = (repeat = 24) => {
    const key = 'sand' + repeat
    if (cache.has(key)) return cache.get(key)
    const S = 512
    const rng = mulberry32(101)
    const mot = fbmField(S, 11, 4, 6)
    const rip = fbmField(S, 77, 3, 9)
    const [c, ctx] = canvas(S)
    const img = ctx.createImageData(S, S)
    const d = img.data
    // sun-bleached tan, gentle shading (lighting rig is calibrated: keep bright)
    const kx = (2 * Math.PI * 22) / S, ky = (2 * Math.PI * 6) / S
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const i = y * S + x
      const ripple = Math.sin(kx * x + ky * y + rip[i] * 4.0) * 0.5 + 0.5
      const h = mot[i] * 0.62 + ripple * 0.38
      const m = 0.9 + 0.14 * h
      const p = i * 4
      d[p] = 213 * m; d[p + 1] = 183 * m; d[p + 2] = 139 * m; d[p + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
    // pebbles + dark flecks
    speckle(ctx, S, rng, 190, (r) => {
      const g = 130 + r() * 90
      return [g, g * 0.86, g * 0.64]
    }, 1.5, 0.18)
    grain(ctx, S, 6, rng)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, repeat),
      normalMap: linTex(ensureSandNormal(), repeat),
      roughness: 0.97, metalness: 0,
    })
    cache.set(key, m)
    return m
  }

  // -------------------------------------------------------------- concrete
  T.concrete = (tint = '#8d8578') => {
    const key = 'conc' + tint
    if (cache.has(key)) return cache.get(key)
    const S = 512
    const rng = mulberry32(202)
    const f = fbmField(S, 21, 4, 4)
    const [c, ctx] = canvas(S)
    ctx.fillStyle = tint
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, f, 168, 255)
    multiplyField(ctx, S, fbmField(S, 27, 2, 2), 214, 255) // pour-to-pour tone shift
    // aggregate speckle
    speckle(ctx, S, rng, 1500, (r) => { const g = 78 + r() * 130; return [g, g, g * 0.95] }, 1.8, 0.3)
    // horizontal form lines
    ctx.fillStyle = 'rgba(40,36,30,0.10)'
    for (let i = 1; i < 4; i++) ctx.fillRect(0, i * (S / 4) - 1, S, 2)
    streaks(ctx, S, rng, 34, 0.09)
    cracks(ctx, S, 2020, 6)
    grain(ctx, S, 8, rng)
    // height → normal (blotch + etched cracks)
    const [hc, hctx] = heightCanvas(S, 128)
    multiplyField(hctx, S, f, 175, 255)
    cracks(hctx, S, 2020, 6, 'rgba(0,0,0,0.85)', 1.6)
    const nrm = normalCanvasFromField(fieldFromCanvas(hc), S, 2.6)
    // roughness variation
    const [rc, rctx] = heightCanvas(256, 238)
    multiplyField(rctx, 256, fbmField(256, 23, 3, 4), 186, 255)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), normalMap: linTex(nrm, 1),
      roughnessMap: linTex(rc, 1), roughness: 1, metalness: 0.02,
    })
    m.normalScale.set(1.4, 1.4)
    cache.set(key, m)
    return m
  }

  // --------------------------------------------------------------- plaster
  // Sun-bleached stucco: soft mottling, small chipped-off flakes showing a
  // slightly darker scratch coat (never saturated brick red), hairline
  // cracks and faint dust streaks. Light albedo — the sun does the drama.
  T.plaster = (tint = '#cabb9f') => {
    const key = 'plaster' + tint
    if (cache.has(key)) return cache.get(key)
    const S = 512
    const rng = mulberry32(303)
    const f = fbmField(S, 31, 4, 4)
    const fine = fbmField(S, 37, 3, 22)
    // low-frequency patch variation (whole-wall scale): hides the fact that a
    // 512 tile repeats ~4x across a 12m facade, and gives the sun something
    // to grade across instead of one flat value.
    const macro = fbmField(S, 29, 2, 2)
    const [c, ctx] = canvas(S)
    const [hc, hctx] = heightCanvas(S, 132)
    ctx.fillStyle = tint
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, macro, 200, 255)
    multiplyField(ctx, S, f, 190, 255)
    multiplyField(ctx, S, fine, 224, 255)
    multiplyField(hctx, S, macro, 205, 255)
    multiplyField(hctx, S, f, 200, 255)
    // small chips + a few larger flakes where the top coat fell off
    const chip = (cx, cy, r) => {
      for (const [tc, isH] of [[ctx, false], [hctx, true]]) {
        tc.beginPath()
        const n = 5 + ((rng() * 3) | 0)
        for (let k = 0; k <= n; k++) {
          const a = (k / n) * Math.PI * 2
          const rr = r * (0.6 + rng() * 0.5)
          const px = cx + Math.cos(a) * rr, py = cy + Math.sin(a) * rr * 0.85
          if (k === 0) tc.moveTo(px, py); else tc.lineTo(px, py)
        }
        tc.closePath()
        tc.fillStyle = isH ? 'rgba(58,58,58,0.85)' : 'rgba(118,106,88,0.5)'
        tc.fill()
      }
      // bright broken edge catches the sun on the upper-left rim
      ctx.strokeStyle = 'rgba(255,250,238,0.28)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.arc(cx - r * 0.15, cy - r * 0.2, r * 0.8, Math.PI * 0.9, Math.PI * 1.9)
      ctx.stroke()
    }
    for (let i = 0; i < 190; i++) chip(rng() * S, rng() * S, 1.5 + rng() * 4.5)
    for (let i = 0; i < 11; i++) chip(rng() * S, rng() * S, 9 + rng() * 18)
    // hairline cracks: thin, low contrast (etched deeper into the normal)
    cracks(ctx, S, 3030, 9, 'rgba(84,74,58,0.34)', 0.8)
    cracks(hctx, S, 3030, 9, 'rgba(0,0,0,0.7)', 1.1)
    // trowel sweep: shallow arcs a plasterer's float leaves behind
    ctx.strokeStyle = 'rgba(255,250,238,0.06)'
    for (let i = 0; i < 40; i++) {
      const x = rng() * S, y = rng() * S, r = 40 + rng() * 130, a = rng() * Math.PI * 2
      hctx.strokeStyle = 'rgba(255,255,255,0.10)'
      ctx.lineWidth = hctx.lineWidth = 1.5 + rng() * 3
      for (const tc of [ctx, hctx]) {
        tc.beginPath(); tc.arc(x, y, r, a, a + 0.5 + rng() * 0.7); tc.stroke()
      }
    }
    streaks(ctx, S, rng, 34, 0.09)
    grain(ctx, S, 5, rng)
    const nrm = normalCanvasFromField(fieldFromCanvas(hc), S, 2.4)
    // roughness: chipped / water-stained patches wear differently from the
    // intact top coat, so the key light breaks into wide soft highlights
    const [rc, rctx] = heightCanvas(256, 236)
    multiplyField(rctx, 256, fbmField(256, 39, 3, 5), 200, 255)
    multiplyField(rctx, 256, fbmField(256, 43, 2, 2), 216, 255)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), normalMap: linTex(nrm, 1),
      roughnessMap: linTex(rc, 1), roughness: 1, metalness: 0,
    })
    m.normalScale.set(1.4, 1.4)
    cache.set(key, m)
    return m
  }

  // ----------------------------------------------------------------- brick
  T.brick = (tint = '#8a5a3c') => {
    const key = 'brick' + tint
    if (cache.has(key)) return cache.get(key)
    const S = 512
    const rng = mulberry32(404 + 1)
    const [c, ctx] = canvas(S)
    const [hc, hctx] = heightCanvas(S, 80)
    ctx.fillStyle = '#79705f' // mortar
    ctx.fillRect(0, 0, S, S)
    const bw = 86, bh = 43, mj = 7
    const rows = Math.ceil(S / bh)
    for (let r = 0; r < rows; r++) {
      const off = (r % 2) * (bw / 2)
      for (let bx = -bw; bx < S + bw; bx += bw) {
        const x = bx - off, y = r * bh
        const v = 0.78 + rng() * 0.5
        ctx.fillStyle = `rgb(${138 * v | 0},${88 * v | 0},${62 * v | 0})`
        ctx.fillRect(x + mj / 2, y + mj / 2, bw - mj, bh - mj)
        hctx.fillStyle = `rgb(${150 + rng() * 40 | 0},0,0)`
        const g = 140 + rng() * 40 | 0
        hctx.fillStyle = `rgb(${g},${g},${g})`
        hctx.fillRect(x + mj / 2, y + mj / 2, bw - mj, bh - mj)
        // chipped brick corner
        if (rng() < 0.18) {
          ctx.fillStyle = 'rgba(200,160,130,0.35)'
          ctx.fillRect(x + mj / 2 + rng() * 30, y + mj / 2 + rng() * 14, 12 + rng() * 20, 6 + rng() * 10)
        }
      }
    }
    multiplyField(ctx, S, fbmField(S, 41, 3, 5), 200, 255)
    streaks(ctx, S, rng, 26, 0.1)
    grain(ctx, S, 9, rng)
    const nrm = normalCanvasFromField(fieldFromCanvas(hc), S, 2.6)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), normalMap: linTex(nrm, 1),
      roughness: 0.95, metalness: 0,
    })
    cache.set(key, m)
    return m
  }

  // ----------------------------------------------------------------- metal
  T.metal = (tint = '#5a5e63') => {
    const key = 'metal' + tint
    if (cache.has(key)) return cache.get(key)
    const rng = mulberry32(404)
    const S = 256
    const [c, ctx] = canvas(S)
    ctx.fillStyle = tint
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, fbmField(S, 51, 3, 3), 210, 255)
    // brushed lines
    for (let i = 0; i < 160; i++) {
      const g = 60 + rng() * 130
      ctx.fillStyle = `rgba(${g},${g},${g},${0.05 + rng() * 0.09})`
      ctx.fillRect(rng() * S, rng() * S, 8 + rng() * 60, 1)
    }
    // scratches (light) + rust flecks
    ctx.strokeStyle = 'rgba(200,205,210,0.35)'
    for (let i = 0; i < 22; i++) {
      ctx.lineWidth = 0.7 + rng()
      const x = rng() * S, y = rng() * S, a = rng() * Math.PI * 2, l = 6 + rng() * 34
      ctx.beginPath(); ctx.moveTo(x, y)
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l); ctx.stroke()
    }
    speckle(ctx, S, rng, 90, (r) => [95 + r() * 60, 55 + r() * 25, 25 + r() * 15], 1.8, 0.35)
    grain(ctx, S, 6, rng)
    // painted steel: broad soft highlight, with worn/polished streaks pulling
    // parts of it sharper. Flat-black metals were the biggest material tell.
    const [rc, rctx] = heightCanvas(S, 110)
    multiplyField(rctx, S, fbmField(S, 52, 3, 4), 150, 255)
    rctx.fillStyle = 'rgba(60,60,60,0.5)'
    for (let i = 0; i < 40; i++) rctx.fillRect(rng() * S, rng() * S, 10 + rng() * 70, 1 + rng() * 2)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), roughnessMap: linTex(rc, 1),
      roughness: 1, metalness: 0.62,
    })
    cache.set(key, m)
    return m
  }

  T.darkMetal = () => {
    if (cache.has('dm')) return cache.get('dm')
    const rng = mulberry32(505)
    const S = 128
    const [c, ctx] = canvas(S)
    ctx.fillStyle = '#26282b'
    ctx.fillRect(0, 0, S, S)
    for (let i = 0; i < 90; i++) {
      const g = 30 + rng() * 40
      ctx.fillStyle = `rgba(${g},${g},${g + 3},${0.1 + rng() * 0.15})`
      ctx.fillRect(rng() * S, rng() * S, 4 + rng() * 40, 1)
    }
    grain(ctx, S, 5, rng)
    const m = new THREE.MeshStandardMaterial({ map: srgbTex(c, 1), roughness: 0.48, metalness: 0.85 })
    cache.set('dm', m)
    return m
  }

  // ------------------------------------------------------------------ rust
  T.rust = () => {
    if (cache.has('rust')) return cache.get('rust')
    const rng = mulberry32(606)
    const S = 256
    const [c, ctx] = canvas(S)
    const [hc, hctx] = heightCanvas(S, 128)
    ctx.fillStyle = '#77492a'
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, fbmField(S, 61, 4, 4), 165, 255)
    // orange bloom + near-black pit blotches
    for (let i = 0; i < 46; i++) {
      ctx.fillStyle = `rgba(${150 + rng() * 60 | 0},${75 + rng() * 30 | 0},${25 + rng() * 15 | 0},${0.1 + rng() * 0.22})`
      ctx.beginPath(); ctx.arc(rng() * S, rng() * S, 4 + rng() * 22, 0, 7); ctx.fill()
    }
    for (let i = 0; i < 30; i++) {
      ctx.fillStyle = `rgba(38,24,13,${0.12 + rng() * 0.25})`
      ctx.beginPath(); ctx.arc(rng() * S, rng() * S, 2 + rng() * 12, 0, 7); ctx.fill()
    }
    // drum ribs — horizontal bands (become rings on cylinders)
    for (const y of [S * 0.25, S * 0.5, S * 0.75]) {
      ctx.fillStyle = 'rgba(210,190,160,0.16)'
      ctx.fillRect(0, y - 3, S, 3)
      ctx.fillStyle = 'rgba(20,14,8,0.3)'
      ctx.fillRect(0, y, S, 3)
      hctx.fillStyle = '#e8e8e8'
      hctx.fillRect(0, y - 4, S, 8)
    }
    grain(ctx, S, 9, rng)
    const nrm = normalCanvasFromField(fieldFromCanvas(hc), S, 2.2)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), normalMap: linTex(nrm, 1),
      roughness: 0.85, metalness: 0.28,
    })
    cache.set('rust', m)
    return m
  }

  // ------------------------------------------------------------------ wood
  T.wood = () => {
    if (cache.has('wood')) return cache.get('wood')
    const rng = mulberry32(707)
    const S = 256
    const [c, ctx] = canvas(S)
    const [hc, hctx] = heightCanvas(S, 140)
    const pw = 43
    for (let px = 0; px < S; px += pw) {
      const v = 0.75 + rng() * 0.45
      ctx.fillStyle = `rgb(${146 * v | 0},${112 * v | 0},${74 * v | 0})`
      ctx.fillRect(px, 0, pw, S)
      // grain lines
      for (let i = 0; i < 14; i++) {
        const gx = px + 3 + rng() * (pw - 6)
        ctx.strokeStyle = `rgba(60,44,26,${0.08 + rng() * 0.16})`
        ctx.lineWidth = 0.6 + rng() * 1.2
        ctx.beginPath()
        ctx.moveTo(gx, 0)
        ctx.bezierCurveTo(gx + (rng() - 0.5) * 8, S * 0.33, gx + (rng() - 0.5) * 8, S * 0.66, gx + (rng() - 0.5) * 6, S)
        ctx.stroke()
      }
      // knot
      if (rng() < 0.5) {
        const kx = px + pw / 2, ky = rng() * S
        ctx.fillStyle = 'rgba(52,36,20,0.75)'
        ctx.beginPath(); ctx.ellipse(kx, ky, 3.5 + rng() * 3, 5 + rng() * 4, 0, 0, 7); ctx.fill()
      }
      // gap between planks
      ctx.fillStyle = 'rgba(24,17,10,0.85)'
      ctx.fillRect(px + pw - 2, 0, 2, S)
      hctx.fillStyle = '#3c3c3c'
      hctx.fillRect(px + pw - 3, 0, 3, S)
    }
    grain(ctx, S, 8, rng)
    const nrm = normalCanvasFromField(fieldFromCanvas(hc), S, 2)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), normalMap: linTex(nrm, 1),
      roughness: 0.87, metalness: 0,
    })
    cache.set('wood', m)
    return m
  }

  // ----------------------------------------------------------------- burnt
  T.burnt = () => {
    if (cache.has('burnt')) return cache.get('burnt')
    const rng = mulberry32(808)
    const S = 256
    const [c, ctx] = canvas(S)
    ctx.fillStyle = '#191410'
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, fbmField(S, 81, 4, 5), 120, 255)
    // ash gray + scorched rust patches
    for (let i = 0; i < 34; i++) {
      ctx.fillStyle = `rgba(${72 + rng() * 30 | 0},${68 + rng() * 26 | 0},${62 + rng() * 22 | 0},${0.08 + rng() * 0.2})`
      ctx.beginPath(); ctx.arc(rng() * S, rng() * S, 5 + rng() * 26, 0, 7); ctx.fill()
    }
    for (let i = 0; i < 22; i++) {
      ctx.fillStyle = `rgba(${96 + rng() * 40 | 0},${48 + rng() * 20 | 0},${18 + rng() * 12 | 0},${0.1 + rng() * 0.18})`
      ctx.beginPath(); ctx.arc(rng() * S, rng() * S, 3 + rng() * 16, 0, 7); ctx.fill()
    }
    grain(ctx, S, 10, rng)
    const m = new THREE.MeshStandardMaterial({ map: srgbTex(c, 1), roughness: 0.92, metalness: 0.18 })
    cache.set('burnt', m)
    return m
  }

  // ------------------------------------------------------------ corrugated
  T.corrugated = () => {
    if (cache.has('corr')) return cache.get('corr')
    const rng = mulberry32(909)
    const S = 128
    const [c, ctx] = canvas(S)
    const [hc, hctx] = heightCanvas(S, 128)
    for (let x = 0; x < S; x++) {
      const s = Math.sin((x / S) * Math.PI * 2 * 8)
      const g = 118 + s * 26
      ctx.fillStyle = `rgb(${g | 0},${(g * 1.02) | 0},${(g * 1.04) | 0})`
      ctx.fillRect(x, 0, 1, S)
      const hgt = 128 + s * 90
      hctx.fillStyle = `rgb(${hgt | 0},${hgt | 0},${hgt | 0})`
      hctx.fillRect(x, 0, 1, S)
    }
    // rust streaks running down
    for (let i = 0; i < 16; i++) {
      const x = rng() * S
      const g = ctx.createLinearGradient(0, 0, 0, S)
      g.addColorStop(0, `rgba(120,62,26,${0.12 + rng() * 0.22})`)
      g.addColorStop(1, 'rgba(120,62,26,0)')
      ctx.fillStyle = g
      ctx.fillRect(x, 0, 2 + rng() * 5, S)
    }
    grain(ctx, S, 7, rng)
    const nrm = normalCanvasFromField(fieldFromCanvas(hc), S, 2.6)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), normalMap: linTex(nrm, 1),
      roughness: 0.55, metalness: 0.55,
    })
    cache.set('corr', m)
    return m
  }

  // ----------------------------------------------------------------- hesco
  T.hesco = () => {
    if (cache.has('hesco')) return cache.get('hesco')
    const rng = mulberry32(111)
    const S = 256
    const [c, ctx] = canvas(S)
    const [hc, hctx] = heightCanvas(S, 110)
    ctx.fillStyle = '#9d8c66'
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, fbmField(S, 91, 3, 4), 170, 255)
    // cell bulges in height
    const cell = 32
    for (let cy = cell / 2; cy < S; cy += cell) for (let cx = cell / 2; cx < S; cx += cell) {
      const g = hctx.createRadialGradient(cx, cy, 2, cx, cy, cell * 0.62)
      g.addColorStop(0, 'rgba(210,210,210,0.85)')
      g.addColorStop(1, 'rgba(110,110,110,0)')
      hctx.fillStyle = g
      hctx.fillRect(cx - cell, cy - cell, cell * 2, cell * 2)
    }
    // wire grid
    ctx.strokeStyle = 'rgba(52,46,34,0.6)'
    ctx.lineWidth = 2
    for (let p = 0; p <= S; p += cell) {
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(S, p); ctx.stroke()
    }
    ctx.strokeStyle = 'rgba(220,208,170,0.28)'
    ctx.lineWidth = 1
    for (let p = 1; p <= S; p += cell) {
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.stroke()
    }
    // dusty top band + dark contact base
    let g2 = ctx.createLinearGradient(0, 0, 0, 34)
    g2.addColorStop(0, 'rgba(190,170,130,0.5)'); g2.addColorStop(1, 'rgba(190,170,130,0)')
    ctx.fillStyle = g2; ctx.fillRect(0, 0, S, 34)
    g2 = ctx.createLinearGradient(0, S - 30, 0, S)
    g2.addColorStop(0, 'rgba(30,24,16,0)'); g2.addColorStop(1, 'rgba(30,24,16,0.42)')
    ctx.fillStyle = g2; ctx.fillRect(0, S - 30, S, 30)
    grain(ctx, S, 8, rng)
    const nrm = normalCanvasFromField(fieldFromCanvas(hc), S, 2.2)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), normalMap: linTex(nrm, 1),
      roughness: 0.94, metalness: 0,
    })
    cache.set('hesco', m)
    return m
  }

  // --------------------------------------------------------------- sandbag
  T.sandbag = () => {
    if (cache.has('sbag')) return cache.get('sbag')
    const rng = mulberry32(222)
    const S = 128
    const [c, ctx] = canvas(S)
    ctx.fillStyle = '#93825f'
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, fbmField(S, 95, 3, 5), 200, 255)
    // weave crosshatch
    ctx.strokeStyle = 'rgba(60,52,36,0.14)'
    ctx.lineWidth = 1
    for (let p = 0; p < S; p += 4) {
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.stroke()
    }
    ctx.strokeStyle = 'rgba(200,186,146,0.1)'
    for (let p = 2; p < S; p += 5) {
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(S, p); ctx.stroke()
    }
    speckle(ctx, S, rng, 40, (r) => [70 + r() * 30, 58 + r() * 22, 40 + r() * 14], 3, 0.16)
    grain(ctx, S, 7, rng)
    const m = new THREE.MeshStandardMaterial({ map: srgbTex(c, 1), roughness: 0.97, metalness: 0 })
    cache.set('sbag', m)
    return m
  }

  // ------------------------------------------------------------------ road
  T.road = () => {
    if (cache.has('road')) return cache.get('road')
    const rng = mulberry32(333)
    const S = 512
    const [c, ctx] = canvas(S)
    const [hc, hctx] = heightCanvas(S, 128)
    ctx.fillStyle = '#37332e'
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, fbmField(S, 33, 4, 5), 190, 255)
    speckle(ctx, S, rng, 1200, (r) => { const g = 70 + r() * 110; return [g, g, g * 0.97] }, 1.1, 0.12)
    // wheel-polish bands (two lanes)
    for (const u of [0.22, 0.38, 0.62, 0.78]) {
      const g = ctx.createLinearGradient((u - 0.045) * S, 0, (u + 0.045) * S, 0)
      g.addColorStop(0, 'rgba(16,14,12,0)')
      g.addColorStop(0.5, 'rgba(16,14,12,0.3)')
      g.addColorStop(1, 'rgba(16,14,12,0)')
      ctx.fillStyle = g
      ctx.fillRect((u - 0.05) * S, 0, 0.1 * S, S)
    }
    // faded dashed center line (dash 64 / gap 64 tiles vertically)
    ctx.fillStyle = 'rgba(196,172,92,0.5)'
    for (let y = 8; y < S; y += 128) ctx.fillRect(S / 2 - 4, y, 8, 64)
    // worn edge lines
    ctx.fillStyle = 'rgba(210,205,196,0.32)'
    ctx.fillRect(0.07 * S - 3, 0, 6, S)
    ctx.fillRect(0.93 * S - 3, 0, 6, S)
    // chew the paint back off
    for (let i = 0; i < 260; i++) {
      ctx.fillStyle = `rgba(55,51,46,${0.5 + rng() * 0.5})`
      const lx = [S / 2 - 4, 0.07 * S - 3, 0.93 * S - 3][(rng() * 3) | 0]
      ctx.fillRect(lx + rng() * 8 - 1, rng() * S, 1 + rng() * 3, 1 + rng() * 4)
    }
    cracks(ctx, S, 4040, 9, 'rgba(14,12,10,0.6)', 1.7)
    cracks(hctx, S, 4040, 9, 'rgba(0,0,0,0.85)', 2)
    // potholes (keep off the tiling seam rows)
    for (let i = 0; i < 2; i++) {
      const px = (0.25 + rng() * 0.5) * S, py = (0.2 + rng() * 0.6) * S, pr = 9 + rng() * 14
      ctx.fillStyle = 'rgba(18,15,12,0.85)'
      ctx.beginPath(); ctx.ellipse(px, py, pr, pr * 0.7, 0, 0, 7); ctx.fill()
      ctx.strokeStyle = 'rgba(120,110,96,0.4)'
      ctx.lineWidth = 2
      ctx.beginPath(); ctx.ellipse(px, py, pr + 1, pr * 0.7 + 1, 0, 0, 7); ctx.stroke()
      hctx.fillStyle = '#101010'
      hctx.beginPath(); hctx.ellipse(px, py, pr, pr * 0.7, 0, 0, 7); hctx.fill()
    }
    // sand blown over both edges
    for (const [x0, x1] of [[0, 0.1 * S], [S, S - 0.1 * S]]) {
      const g = ctx.createLinearGradient(x0, 0, x1, 0)
      g.addColorStop(0, 'rgba(193,157,106,0.9)')
      g.addColorStop(1, 'rgba(193,157,106,0)')
      ctx.fillStyle = g
      ctx.fillRect(Math.min(x0, x1), 0, Math.abs(x1 - x0), S)
    }
    grain(ctx, S, 7, rng)
    const nrm = normalCanvasFromField(fieldFromCanvas(hc), S, 2.1)
    // wide roughness spread so the wheel-polish bands actually glint and the
    // gritty shoulder stays matte
    const [rc, rctx] = heightCanvas(256, 232)
    multiplyField(rctx, 256, fbmField(256, 34, 3, 4), 170, 255)
    for (const u of [0.22, 0.38, 0.62, 0.78]) {
      const g = rctx.createLinearGradient((u - 0.05) * 256, 0, (u + 0.05) * 256, 0)
      g.addColorStop(0, 'rgba(120,120,120,0)')
      g.addColorStop(0.5, 'rgba(120,120,120,0.75)')
      g.addColorStop(1, 'rgba(120,120,120,0)')
      rctx.fillStyle = g
      rctx.fillRect((u - 0.05) * 256, 0, 0.1 * 256, 256)
    }
    const map = srgbTex(c, 1, 8)
    const nt = linTex(nrm, 1, 8)
    const rt = linTex(rc, 1, 8)
    map.wrapS = nt.wrapS = rt.wrapS = THREE.ClampToEdgeWrapping
    const m = new THREE.MeshStandardMaterial({
      map, normalMap: nt, roughnessMap: rt, roughness: 1, metalness: 0.02,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    })
    cache.set('road', m)
    return m
  }

  // ------------------------------------------------- ground mega-splat map
  // One big non-repeating splat over the playable interior (96x96m): sand
  // base, dirt zones, asphalt pads, tire tracks, scorch + oil, and baked
  // contact-AO around every building footprint. High-frequency detail comes
  // from a repeated sand normal map (independent per-map UV transform).
  T.groundMega = (features = {}) => {
    if (cache.has('mega')) return cache.get('mega')
    const S = 2048
    const world = features.size || 96
    const k = S / world
    const px = (x) => (x + world / 2) * k
    const py = (z) => (z + world / 2) * k
    const rng = mulberry32(444)
    const [c, ctx] = canvas(S)
    ctx.fillStyle = '#cdac7d'
    ctx.fillRect(0, 0, S, S)
    // low-freq mottling (built small, scaled up)
    multiplyField(ctx, S, fbmField(512, 45, 4, 5), 212, 255)

    // dirt zones
    for (const dz of features.dirt || []) {
      const g = ctx.createRadialGradient(px(dz.x), py(dz.z), 2, px(dz.x), py(dz.z), dz.r * k)
      g.addColorStop(0, 'rgba(112,90,62,0.4)')
      g.addColorStop(1, 'rgba(112,90,62,0)')
      ctx.fillStyle = g
      ctx.beginPath(); ctx.arc(px(dz.x), py(dz.z), dz.r * k, 0, 7); ctx.fill()
    }
    // old asphalt pads
    for (const p of features.pads || []) {
      ctx.fillStyle = 'rgba(52,49,44,0.88)'
      ctx.fillRect(px(p.x - p.w / 2), py(p.z - p.d / 2), p.w * k, p.d * k)
      ctx.strokeStyle = 'rgba(150,130,100,0.4)'
      ctx.lineWidth = 3
      ctx.strokeRect(px(p.x - p.w / 2), py(p.z - p.d / 2), p.w * k, p.d * k)
      cracks(ctx, S, 500 + ((p.x * 7 + p.z * 13) | 0), 3, 'rgba(20,18,14,0.5)', 2)
    }
    // tire tracks: pairs of soft dashed dark lines
    for (const track of features.tracks || []) {
      for (const off of [-0.55, 0.55]) {
        ctx.strokeStyle = 'rgba(70,55,38,0.34)'
        ctx.lineWidth = 0.42 * k
        ctx.setLineDash([14, 9])
        ctx.beginPath()
        track.forEach((p, i) => {
          // offset perpendicular-ish: cheap constant x offset
          const X = px(p.x + off), Y = py(p.z)
          if (i === 0) ctx.moveTo(X, Y); else ctx.lineTo(X, Y)
        })
        ctx.stroke()
        ctx.setLineDash([])
      }
    }
    // contact AO under buildings / walls. Drawn into its own layer and blurred
    // before compositing — hard nested fillRects read as a stepped rectangular
    // halo out in open sand, which looks like a texture bug, not shadowing.
    {
      const AS = 1024, ak = AS / world
      const [aoc, aoctx] = canvas(AS)
      aoctx.fillStyle = '#fff'
      aoctx.fillRect(0, 0, AS, AS)
      aoctx.fillStyle = '#1e1810'
      for (const b of features.buildings || []) {
        aoctx.fillRect((b.x - b.w / 2 + world / 2 - 0.15) * ak, (b.z - b.d / 2 + world / 2 - 0.15) * ak,
          (b.w + 0.3) * ak, (b.d + 0.3) * ak)
      }
      ctx.save()
      ctx.globalCompositeOperation = 'multiply'
      ctx.globalAlpha = 0.62
      if ('filter' in ctx) ctx.filter = `blur(${Math.round(0.85 * ak)}px)`
      ctx.drawImage(aoc, 0, 0, S, S)
      ctx.restore()
    }
    // pale sand drifted into the lee of each mass (wind runs roughly +x here)
    for (const b of features.buildings || []) {
      if (b.w > 40 || b.d > 40) continue
      const gx = px(b.x + b.w / 2 + 0.9), gy = py(b.z)
      const g = ctx.createRadialGradient(gx, gy, 1, gx, gy, Math.max(b.d, 3) * 0.62 * k)
      g.addColorStop(0, 'rgba(233,206,163,0.5)')
      g.addColorStop(1, 'rgba(233,206,163,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.ellipse(gx, gy, 1.9 * k, Math.max(b.d, 3) * 0.62 * k, 0, 0, 7)
      ctx.fill()
    }
    // scorch marks
    for (const s of features.scorch || []) {
      let g = ctx.createRadialGradient(px(s.x), py(s.z), 1, px(s.x), py(s.z), s.r * k)
      g.addColorStop(0, 'rgba(12,10,8,0.92)')
      g.addColorStop(0.55, 'rgba(28,22,16,0.55)')
      g.addColorStop(1, 'rgba(28,22,16,0)')
      ctx.fillStyle = g
      ctx.beginPath(); ctx.arc(px(s.x), py(s.z), s.r * k, 0, 7); ctx.fill()
      g = ctx.createRadialGradient(px(s.x), py(s.z), 1, px(s.x), py(s.z), s.r * 0.4 * k)
      g.addColorStop(0, 'rgba(92,86,80,0.5)')
      g.addColorStop(1, 'rgba(92,86,80,0)')
      ctx.fillStyle = g
      ctx.beginPath(); ctx.arc(px(s.x), py(s.z), s.r * 0.4 * k, 0, 7); ctx.fill()
    }
    // oil stains
    for (const o of features.oil || []) {
      for (let i = 0; i < 3; i++) {
        const ox = px(o.x) + (rng() - 0.5) * o.r * k * 0.8
        const oy = py(o.z) + (rng() - 0.5) * o.r * k * 0.8
        const g = ctx.createRadialGradient(ox, oy, 1, ox, oy, o.r * k * (0.5 + rng() * 0.5))
        g.addColorStop(0, 'rgba(16,13,10,0.72)')
        g.addColorStop(1, 'rgba(16,13,10,0)')
        ctx.fillStyle = g
        ctx.beginPath(); ctx.arc(ox, oy, o.r * k, 0, 7); ctx.fill()
      }
    }
    // boot-scuff / churn patches where people walk
    for (const s of features.scuff || []) {
      for (let i = 0; i < 26; i++) {
        const a = rng() * Math.PI * 2, rr = Math.sqrt(rng()) * s.r
        const ox = px(s.x + Math.cos(a) * rr), oy = py(s.z + Math.sin(a) * rr)
        const g = ctx.createRadialGradient(ox, oy, 1, ox, oy, (0.3 + rng() * 0.5) * k)
        g.addColorStop(0, `rgba(96,76,52,${0.12 + rng() * 0.16})`)
        g.addColorStop(1, 'rgba(96,76,52,0)')
        ctx.fillStyle = g
        ctx.beginPath(); ctx.arc(ox, oy, 0.8 * k, 0, 7); ctx.fill()
      }
    }
    // debris speckle + tiled grain overlay. Density matters: at 21 px/m this
    // is the only thing keeping the bottom half of frame from being a ramp.
    speckle(ctx, S, rng, 9000, (r) => {
      const g = 100 + r() * 118
      return [g, g * 0.86, g * 0.64]
    }, 3.0, 0.26)
    speckle(ctx, S, rng, 3200, (r) => {
      const g = 46 + r() * 46
      return [g, g * 0.9, g * 0.74]
    }, 2.0, 0.24)
    const [gc, gctx] = canvas(128)
    gctx.fillStyle = '#808080'; gctx.fillRect(0, 0, 128, 128)
    grain(gctx, 128, 64, rng)
    ctx.globalAlpha = 0.07
    ctx.globalCompositeOperation = 'overlay'
    ctx.fillStyle = ctx.createPattern(gc, 'repeat')
    ctx.fillRect(0, 0, S, S)
    ctx.globalAlpha = 1
    ctx.globalCompositeOperation = 'source-over'

    // roughness: oil = shiny, scorch = matte-dark
    const [rc, rctx] = heightCanvas(512, 236)
    const rk = 512 / world
    for (const o of features.oil || []) {
      const g = rctx.createRadialGradient((o.x + world / 2) * rk, (o.z + world / 2) * rk, 1,
        (o.x + world / 2) * rk, (o.z + world / 2) * rk, o.r * rk)
      g.addColorStop(0, 'rgba(70,70,70,0.85)')
      g.addColorStop(1, 'rgba(70,70,70,0)')
      rctx.fillStyle = g
      rctx.beginPath(); rctx.arc((o.x + world / 2) * rk, (o.z + world / 2) * rk, o.r * rk, 0, 7); rctx.fill()
    }
    const map = srgbTex(c, 1)
    map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping
    const rt = linTex(rc, 1)
    rt.wrapS = rt.wrapT = THREE.ClampToEdgeWrapping
    const detail = linTex(ensureSandNormal(), world / 2.4)
    const m = new THREE.MeshStandardMaterial({
      map, roughnessMap: rt, normalMap: detail,
      roughness: 1, metalness: 0,
    })
    // The 2048 splat is 21 px/m — fine for macro zoning, useless up close. Mix
    // a per-metre tiled grain over it in the shader so the ground keeps
    // aggregate detail at 2m without a 4096 canvas in VRAM.
    const detailAlbedo = linTex(ensureSandDetail(), 1)
    m.userData.detailTex = detailAlbedo
    m.customProgramCacheKey = () => 'ashfall-mega-detail'
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uDetailMap = { value: detailAlbedo }
      shader.uniforms.uDetailScale = { value: world / 2.6 }
      shader.fragmentShader = 'uniform sampler2D uDetailMap;\nuniform float uDetailScale;\n' +
        shader.fragmentShader.replace('#include <map_fragment>', `#include <map_fragment>
        {
          float dtl = texture2D( uDetailMap, vMapUv * uDetailScale ).r;
          float dtlFar = texture2D( uDetailMap, vMapUv * uDetailScale * 0.19 ).r;
          diffuseColor.rgb *= 0.70 + 0.44 * dtl + 0.22 * dtlFar;
        }`)
    }
    cache.set('mega', m)
    return m
  }

  // ---------------------------------------------------------------- rubber
  T.rubber = () => {
    if (cache.has('rubber')) return cache.get('rubber')
    const rng = mulberry32(121)
    const S = 128
    const [c, ctx] = canvas(S)
    ctx.fillStyle = '#221f1e'
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, fbmField(S, 122, 3, 6), 190, 255)
    // dusty desert film
    speckle(ctx, S, rng, 60, (r) => [150 + r() * 50, 132 + r() * 40, 100 + r() * 30], 1.6, 0.1)
    grain(ctx, S, 6, rng)
    const m = new THREE.MeshStandardMaterial({ map: srgbTex(c, 1), roughness: 0.96, metalness: 0 })
    cache.set('rubber', m)
    return m
  }

  // ------------------------------------------------------- misc small mats
  T.interiorDark = () => {
    if (cache.has('int')) return cache.get('int')
    const m = new THREE.MeshBasicMaterial({ color: '#070605' })
    cache.set('int', m)
    return m
  }

  // ------------------------------------------------------- distant skyline
  // Cheap but *not* blank: mottled plaster, a floor string-course every 3m,
  // and a punched window grid at three value steps. Tiles at 6m/repeat so a
  // 5m shack and a 20m block both read as buildings, not painted cubes.
  T.distant = () => {
    if (cache.has('dist')) return cache.get('dist')
    const S = 256
    const rng = mulberry32(1313)
    const [c, ctx] = canvas(S)
    ctx.fillStyle = '#ab9a7c'
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, fbmField(S, 71, 4, 5), 176, 255)
    multiplyField(ctx, S, fbmField(S, 73, 2, 2), 200, 255)
    const HALF = S / 2 // 3m: one storey
    // floor string-course + its shadow
    for (let i = 0; i < 2; i++) {
      const y = i * HALF
      ctx.fillStyle = 'rgba(232,220,196,0.30)'; ctx.fillRect(0, y, S, 4)
      ctx.fillStyle = 'rgba(48,40,28,0.26)'; ctx.fillRect(0, y + 4, S, 3)
    }
    // window grid: 4 columns per 6m, 2 storeys, mixed values + a few boarded
    const cols = 4, wpx = 26, hpx = 34
    for (let r = 0; r < 2; r++) {
      for (let i = 0; i < cols; i++) {
        if (rng() < 0.12) continue // missing / bricked up
        const x = (i + 0.5) * (S / cols) - wpx / 2
        const y = r * HALF + 34
        const v = rng()
        ctx.fillStyle = v < 0.35 ? 'rgba(24,20,16,0.85)'
          : v < 0.72 ? 'rgba(52,46,38,0.75)' : 'rgba(86,78,64,0.6)'
        ctx.fillRect(x, y, wpx, hpx)
        ctx.fillStyle = 'rgba(20,16,12,0.5)' // lintel shadow inside the head
        ctx.fillRect(x, y, wpx, 5)
        ctx.fillStyle = 'rgba(226,214,190,0.4)' // sill
        ctx.fillRect(x - 2, y + hpx, wpx + 4, 3)
      }
    }
    streaks(ctx, S, rng, 22, 0.1)
    grain(ctx, S, 6, rng)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), roughness: 0.95, metalness: 0,
    })
    cache.set('dist', m)
    return m
  }

  // ----------------------------------------------------------- window glass
  // Dark, but *not* a flat void: low roughness so it picks up the sky env as a
  // gradient, plus grime and a reflected horizon line.
  T.glass = () => {
    if (cache.has('glass')) return cache.get('glass')
    const S = 128
    const rng = mulberry32(1717)
    const [c, ctx] = canvas(S)
    const g = ctx.createLinearGradient(0, 0, S * 0.4, S)
    g.addColorStop(0, '#2b2a2c')
    g.addColorStop(0.42, '#16161a')
    g.addColorStop(0.46, '#26221c')
    g.addColorStop(1, '#0b0a09')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, S, S)
    // dust film creeping in from the edges + a couple of cracks
    const e = ctx.createRadialGradient(S / 2, S / 2, S * 0.25, S / 2, S / 2, S * 0.72)
    e.addColorStop(0, 'rgba(150,132,102,0)')
    e.addColorStop(1, 'rgba(150,132,102,0.42)')
    ctx.fillStyle = e
    ctx.fillRect(0, 0, S, S)
    cracks(ctx, S, 1818, 2, 'rgba(190,180,164,0.35)', 0.9)
    speckle(ctx, S, rng, 60, (r) => { const v = 120 + r() * 90; return [v, v * 0.94, v * 0.8] }, 1.2, 0.2)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), roughness: 0.24, metalness: 0.1,
    })
    cache.set('glass', m)
    return m
  }

  // dim room behind a broken window — dark, but with a lit floor sliver so it
  // does not read as the same painted black on every opening
  T.room = () => {
    if (cache.has('room')) return cache.get('room')
    const S = 128
    const rng = mulberry32(1919)
    const [c, ctx] = canvas(S)
    ctx.fillStyle = '#171310'
    ctx.fillRect(0, 0, S, S)
    const g = ctx.createLinearGradient(0, S * 0.55, 0, S)
    g.addColorStop(0, 'rgba(96,80,58,0)')
    g.addColorStop(1, 'rgba(96,80,58,0.55)')
    ctx.fillStyle = g
    ctx.fillRect(0, S * 0.55, S, S * 0.45)
    speckle(ctx, S, rng, 40, (r) => { const v = 40 + r() * 60; return [v, v * 0.9, v * 0.72] }, 3, 0.2)
    grain(ctx, S, 5, rng)
    const m = new THREE.MeshStandardMaterial({ map: srgbTex(c, 1), roughness: 1, metalness: 0 })
    cache.set('room', m)
    return m
  }

  // ----------------------------------------------------------------- cloth
  // awnings, banners, laundry, tarps. Double sided (they are single planes).
  T.cloth = (tint = '#b8503a') => {
    const key = 'cloth' + tint
    if (cache.has(key)) return cache.get(key)
    const S = 128
    const rng = mulberry32(2121)
    const [c, ctx] = canvas(S)
    const [hc, hctx] = heightCanvas(S, 128)
    ctx.fillStyle = tint
    ctx.fillRect(0, 0, S, S)
    multiplyField(ctx, S, fbmField(S, 131, 3, 5), 178, 255)
    // weave + sag folds
    ctx.strokeStyle = 'rgba(40,32,24,0.12)'
    ctx.lineWidth = 1
    for (let p = 0; p < S; p += 3) {
      ctx.beginPath(); ctx.moveTo(p, 0); ctx.lineTo(p, S); ctx.stroke()
      ctx.beginPath(); ctx.moveTo(0, p); ctx.lineTo(S, p); ctx.stroke()
    }
    for (let i = 0; i < 9; i++) {
      const x = rng() * S, w = 3 + rng() * 8
      const gg = ctx.createLinearGradient(x - w, 0, x + w, 0)
      gg.addColorStop(0, 'rgba(30,24,18,0)')
      gg.addColorStop(0.5, `rgba(30,24,18,${0.1 + rng() * 0.18})`)
      gg.addColorStop(1, 'rgba(30,24,18,0)')
      ctx.fillStyle = gg
      ctx.fillRect(x - w, 0, w * 2, S)
      hctx.fillStyle = `rgba(200,200,200,${0.25 + rng() * 0.3})`
      hctx.fillRect(x - 1, 0, 2, S)
    }
    // sun bleach on top, dust at the hem
    let bg = ctx.createLinearGradient(0, 0, 0, S * 0.4)
    bg.addColorStop(0, 'rgba(255,246,224,0.3)'); bg.addColorStop(1, 'rgba(255,246,224,0)')
    ctx.fillStyle = bg; ctx.fillRect(0, 0, S, S * 0.4)
    bg = ctx.createLinearGradient(0, S * 0.72, 0, S)
    bg.addColorStop(0, 'rgba(140,118,84,0)'); bg.addColorStop(1, 'rgba(140,118,84,0.5)')
    ctx.fillStyle = bg; ctx.fillRect(0, S * 0.72, S, S * 0.28)
    grain(ctx, S, 7, rng)
    const nrm = normalCanvasFromField(fieldFromCanvas(hc), S, 1.6)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), normalMap: linTex(nrm, 1),
      roughness: 0.92, metalness: 0, side: THREE.DoubleSide,
    })
    cache.set(key, m)
    return m
  }

  // ------------------------------------------------------------ dead scrub
  // alpha-cut cross planes: the only soft silhouette in a world of boxes
  T.scrub = () => {
    if (cache.has('scrub')) return cache.get('scrub')
    const S = 128
    const rng = mulberry32(2323)
    const [c, ctx] = canvas(S)
    const [ac, actx] = canvas(S)
    actx.fillStyle = '#000'
    actx.fillRect(0, 0, S, S)
    ctx.fillStyle = '#6d5c3c'
    ctx.fillRect(0, 0, S, S)
    // branches radiating from a root at bottom centre
    const branch = (x0, y0, a, len, w, depth) => {
      let x = x0, y = y0, ang = a
      for (let s = 0; s < 7; s++) {
        const nx = x + Math.cos(ang) * (len / 7), ny = y + Math.sin(ang) * (len / 7)
        const v = 0.55 + rng() * 0.5
        ctx.strokeStyle = `rgb(${(122 * v) | 0},${(102 * v) | 0},${(64 * v) | 0})`
        actx.strokeStyle = '#fff'
        ctx.lineWidth = actx.lineWidth = w * (1 - s / 9)
        ctx.lineCap = actx.lineCap = 'round'
        for (const tc of [ctx, actx]) {
          tc.beginPath(); tc.moveTo(x, y); tc.lineTo(nx, ny); tc.stroke()
        }
        x = nx; y = ny
        ang += (rng() - 0.5) * 0.55
        if (depth < 2 && rng() < 0.4) branch(x, y, ang + (rng() - 0.5) * 1.5, len * 0.5, w * 0.6, depth + 1)
      }
    }
    for (let i = 0; i < 11; i++) {
      branch(S * (0.4 + rng() * 0.2), S - 2, -Math.PI / 2 + (rng() - 0.5) * 1.9,
        S * (0.45 + rng() * 0.45), 3.2 + rng() * 2.2, 0)
    }
    grain(ctx, S, 10, rng)
    const m = new THREE.MeshStandardMaterial({
      map: srgbTex(c, 1), alphaMap: linTex(ac, 1),
      alphaTest: 0.5, side: THREE.DoubleSide,
      roughness: 1, metalness: 0,
    })
    cache.set('scrub', m)
    return m
  }

  // -------------------------------------------------- world environment map
  // Tiny golden-hour equirect. Without this, every metalness>0 material in the
  // world has nothing to reflect and renders as flat near-black cardboard.
  T.envEquirect = () => {
    const [c, ctx] = canvas(256, 128)
    const w = 256, h = 128
    const sky = ctx.createLinearGradient(0, 0, 0, h * 0.5)
    sky.addColorStop(0, '#5d80b4')
    sky.addColorStop(0.55, '#c7a479')
    sky.addColorStop(1, '#ffd096')
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, w, h * 0.5)
    const gnd = ctx.createLinearGradient(0, h * 0.5, 0, h)
    gnd.addColorStop(0, '#c2a071')
    gnd.addColorStop(0.35, '#8d7048')
    gnd.addColorStop(1, '#4a3a24')
    ctx.fillStyle = gnd
    ctx.fillRect(0, h * 0.5, w, h * 0.5)
    // sun blob: G.sky.sunDir is front-right and low, so put it near the horizon
    const sx = w * 0.17, sy = h * 0.42
    const sg = ctx.createRadialGradient(sx, sy, 1, sx, sy, 22)
    sg.addColorStop(0, 'rgba(255,250,228,1)')
    sg.addColorStop(0.3, 'rgba(255,216,146,0.8)')
    sg.addColorStop(1, 'rgba(255,196,120,0)')
    ctx.fillStyle = sg
    ctx.beginPath(); ctx.arc(sx, sy, 22, 0, 7); ctx.fill()
    const t = new THREE.CanvasTexture(c)
    t.mapping = THREE.EquirectangularReflectionMapping
    t.colorSpace = THREE.SRGBColorSpace
    return t
  }

  T.simple = (color, rough = 0.9, metal = 0) => {
    const key = 'simple' + color + rough + metal
    if (cache.has(key)) return cache.get(key)
    const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal })
    cache.set(key, m)
    return m
  }

  // bullet pockmark decal sprite (instanced planes)
  T.pock = () => {
    if (cache.has('pock')) return cache.get('pock')
    const S = 64
    const [c, ctx] = canvas(S)
    const g = ctx.createRadialGradient(S / 2, S / 2, 1, S / 2, S / 2, S / 2)
    g.addColorStop(0, 'rgba(14,11,9,0.95)')
    g.addColorStop(0.35, 'rgba(52,45,38,0.8)')
    g.addColorStop(0.62, 'rgba(148,132,106,0.45)')
    g.addColorStop(1, 'rgba(148,132,106,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, S, S)
    const rng = mulberry32(999)
    for (let i = 0; i < 10; i++) {
      const a = rng() * Math.PI * 2, r = S * (0.28 + rng() * 0.2)
      ctx.fillStyle = 'rgba(30,25,20,0.5)'
      ctx.fillRect(S / 2 + Math.cos(a) * r, S / 2 + Math.sin(a) * r, 1.5, 1.5)
    }
    const t = srgbTex(c, 1)
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping
    const m = new THREE.MeshStandardMaterial({
      map: t, transparent: true, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2,
      roughness: 1, metalness: 0,
    })
    cache.set('pock', m)
    return m
  }

  G.textures = T
  return { update() {} }
}
