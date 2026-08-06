import * as THREE from 'three'
import { mulberry32 } from '../core/utils.js'

// Procedural canvas-based PBR texture factory. All map/prop materials come
// from here so the whole environment shares one consistent art direction.
// Each maker returns { map, roughnessMap?, normalMap? } style objects or a
// ready MeshStandardMaterial via mat().

function canvas(size) {
  const c = document.createElement('canvas')
  c.width = c.height = size
  return [c, c.getContext('2d')]
}

function tex(c, repeat = 1) {
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.repeat.set(repeat, repeat)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  return t
}

// grainy noise fill helper
function noise(ctx, size, base, vary, alpha = 1, rng = Math.random) {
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

const cache = new Map()

export function initTextures(G) {
  const T = {}

  T.sand = (repeat = 24) => {
    const key = 'sand' + repeat
    if (cache.has(key)) return cache.get(key)
    const rng = mulberry32(101)
    const [c, ctx] = canvas(512)
    ctx.fillStyle = '#a8895f'
    ctx.fillRect(0, 0, 512, 512)
    for (let i = 0; i < 2600; i++) {
      const shade = 130 + rng() * 60
      ctx.fillStyle = `rgba(${shade},${shade * 0.82},${shade * 0.58},${0.12 + rng() * 0.2})`
      ctx.beginPath()
      ctx.arc(rng() * 512, rng() * 512, 0.5 + rng() * 2.4, 0, 7)
      ctx.fill()
    }
    noise(ctx, 512, 0, 14, 1, rng)
    const m = new THREE.MeshStandardMaterial({ map: tex(c, repeat), roughness: 0.96, metalness: 0 })
    cache.set(key, m)
    return m
  }

  T.concrete = (tint = '#8d8578') => {
    const key = 'conc' + tint
    if (cache.has(key)) return cache.get(key)
    const rng = mulberry32(202)
    const [c, ctx] = canvas(512)
    ctx.fillStyle = tint
    ctx.fillRect(0, 0, 512, 512)
    for (let i = 0; i < 900; i++) {
      const g = 100 + rng() * 90
      ctx.fillStyle = `rgba(${g},${g},${g * 0.96},${0.05 + rng() * 0.12})`
      ctx.fillRect(rng() * 512, rng() * 512, 2 + rng() * 26, 1 + rng() * 8)
    }
    noise(ctx, 512, 0, 10, 1, rng)
    const m = new THREE.MeshStandardMaterial({ map: tex(c, 2), roughness: 0.9, metalness: 0.02 })
    cache.set(key, m)
    return m
  }

  T.plaster = (tint = '#b3a289') => {
    const key = 'plaster' + tint
    if (cache.has(key)) return cache.get(key)
    const rng = mulberry32(303)
    const [c, ctx] = canvas(512)
    ctx.fillStyle = tint
    ctx.fillRect(0, 0, 512, 512)
    // grime streaks
    for (let i = 0; i < 60; i++) {
      ctx.fillStyle = `rgba(60,50,40,${0.03 + rng() * 0.08})`
      const x = rng() * 512
      ctx.fillRect(x, 0, 2 + rng() * 10, 512 * (0.3 + rng() * 0.7))
    }
    noise(ctx, 512, 0, 9, 1, rng)
    const m = new THREE.MeshStandardMaterial({ map: tex(c, 1.5), roughness: 0.93, metalness: 0 })
    cache.set(key, m)
    return m
  }

  T.metal = (tint = '#5a5e63') => {
    const key = 'metal' + tint
    if (cache.has(key)) return cache.get(key)
    const rng = mulberry32(404)
    const [c, ctx] = canvas(256)
    ctx.fillStyle = tint
    ctx.fillRect(0, 0, 256, 256)
    for (let i = 0; i < 200; i++) {
      const g = 60 + rng() * 120
      ctx.fillStyle = `rgba(${g},${g},${g},${0.06 + rng() * 0.1})`
      ctx.fillRect(rng() * 256, rng() * 256, 1 + rng() * 40, 1 + rng() * 2)
    }
    const m = new THREE.MeshStandardMaterial({ map: tex(c, 1), roughness: 0.55, metalness: 0.75 })
    cache.set(key, m)
    return m
  }

  T.darkMetal = () => {
    if (cache.has('dm')) return cache.get('dm')
    const m = new THREE.MeshStandardMaterial({ color: '#2a2c2e', roughness: 0.5, metalness: 0.8 })
    cache.set('dm', m)
    return m
  }

  G.textures = T
  return { update() {} }
}
