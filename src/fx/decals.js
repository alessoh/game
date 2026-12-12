import * as THREE from 'three'
import { randRange, clamp } from '../core/utils.js'

// ---------------------------------------------------------------------------
// Bullet-hole decals. One InstancedBufferGeometry mesh = 1 draw call for all
// 150 decals. Layered procedural look per variant: dark core, chipped-edge
// ring, radial cracks, and a soft dust ring that takes the surface tint.
// Pool of 150; when full the oldest slot is recycled (new decal fades in,
// old one is simply replaced). Old decals also age out with a slow fade.
// No blood decals — walls stay clean (T-rating).
// ---------------------------------------------------------------------------

const Z_AXIS = new THREE.Vector3(0, 0, 1)
const _q1 = new THREE.Quaternion()
const _q2 = new THREE.Quaternion()
const _v1 = new THREE.Vector3()

// --- 2x2 atlas, 128px tiles: 3 bullet-hole variants + 1 soft sand pit ------
function makeDecalAtlas() {
  const S = 256, T = 128, H = T / 2
  const c = document.createElement('canvas')
  c.width = c.height = S
  const x = c.getContext('2d')

  function tile(idx, fn) {
    const col = idx % 2, row = 1 - Math.floor(idx / 2) // shader v-up
    x.save()
    x.translate(col * T + H, row * T + H)
    x.beginPath(); x.rect(-H, -H, T, T); x.clip()
    fn()
    x.restore()
  }
  const radial = (r0, r1, stops, ox = 0, oy = 0) => {
    const g = x.createRadialGradient(ox, oy, r0, ox, oy, r1)
    for (const [o, col] of stops) g.addColorStop(o, col)
    return g
  }

  function drawHole() {
    // 1) soft dust ring — mid-gray so the per-surface tint shows here
    x.fillStyle = radial(16, 58, [
      [0, 'rgba(150,150,150,0.34)'],
      [0.55, 'rgba(150,150,150,0.16)'],
      [1, 'rgba(150,150,150,0)'],
    ])
    x.fillRect(-H, -H, T, T)

    // 2) subtle radial cracks
    const nCracks = 5 + Math.floor(Math.random() * 4)
    for (let i = 0; i < nCracks; i++) {
      const a = (i / nCracks) * Math.PI * 2 + randRange(-0.3, 0.3)
      const len = randRange(24, 46)
      const mx = Math.cos(a + randRange(-0.18, 0.18)) * len * 0.55
      const my = Math.sin(a + randRange(-0.18, 0.18)) * len * 0.55
      x.strokeStyle = `rgba(26,22,18,${randRange(0.4, 0.7)})`
      x.lineWidth = randRange(1, 2.4)
      x.beginPath()
      x.moveTo(Math.cos(a) * 10, Math.sin(a) * 10)
      x.quadraticCurveTo(mx, my, Math.cos(a) * len, Math.sin(a) * len)
      x.stroke()
    }

    // 3) chipped-edge ring — light flecks of exposed material around the core
    for (let i = 0; i < 14; i++) {
      const a = Math.random() * Math.PI * 2
      const d = randRange(13, 22)
      x.fillStyle = `rgba(190,184,172,${randRange(0.3, 0.6)})`
      x.beginPath()
      x.arc(Math.cos(a) * d, Math.sin(a) * d, randRange(2, 5.5), 0, Math.PI * 2)
      x.fill()
    }

    // 4) dark core — irregular, near-black so tint barely affects it
    for (let i = 0; i < 3; i++) {
      const ox = randRange(-3, 3), oy = randRange(-3, 3)
      x.fillStyle = radial(1, 15, [
        [0, 'rgba(8,6,5,0.96)'],
        [0.55, 'rgba(14,11,9,0.7)'],
        [1, 'rgba(20,16,12,0)'],
      ], ox, oy)
      x.fillRect(-H, -H, T, T)
    }
    x.fillStyle = radial(0, 8, [[0, 'rgba(4,3,2,1)'], [1, 'rgba(6,5,4,0)']])
    x.fillRect(-H, -H, T, T)
  }

  tile(0, drawHole)
  tile(1, drawHole)
  tile(2, drawHole)

  // 3 — soft dark pit for sand/dirt (no cracks, no chips)
  tile(3, () => {
    x.fillStyle = radial(2, 46, [
      [0, 'rgba(30,24,16,0.8)'],
      [0.4, 'rgba(50,40,26,0.45)'],
      [0.75, 'rgba(90,74,50,0.18)'],
      [1, 'rgba(120,100,70,0)'],
    ])
    x.fillRect(-H, -H, T, T)
    for (let i = 0; i < 10; i++) {
      const a = Math.random() * Math.PI * 2, d = randRange(18, 40)
      x.fillStyle = `rgba(60,48,32,${randRange(0.2, 0.45)})`
      x.beginPath()
      x.arc(Math.cos(a) * d, Math.sin(a) * d, randRange(1.5, 4), 0, Math.PI * 2)
      x.fill()
    }
  })

  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 4
  return tex
}

// surface tints (multiply the mid-gray dust ring; dark core stays dark)
const TINT = {
  concrete: [0.8, 0.78, 0.73],
  plaster: [0.88, 0.82, 0.7],
  brick: [0.75, 0.55, 0.45],
  stone: [0.72, 0.7, 0.64],
  metal: [0.42, 0.43, 0.47],
  wood: [0.58, 0.45, 0.3],
  sand: [0.72, 0.6, 0.42],
  dirt: [0.6, 0.5, 0.35],
}

export function initDecals(G) {
  const MAX = 150
  const atlas = makeDecalAtlas()

  const base = new THREE.PlaneGeometry(1, 1)
  const geo = new THREE.InstancedBufferGeometry()
  geo.index = base.index
  geo.setAttribute('position', base.getAttribute('position'))
  geo.setAttribute('uv', base.getAttribute('uv'))
  const aPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage)
  const aQuat = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage)
  const aMisc = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4).setUsage(THREE.DynamicDrawUsage) // scale, tile, fade, unused
  const aColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3).setUsage(THREE.DynamicDrawUsage)
  geo.setAttribute('aPos', aPos)
  geo.setAttribute('aQuat', aQuat)
  geo.setAttribute('aMisc', aMisc)
  geo.setAttribute('aColor', aColor)
  geo.instanceCount = 0
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 500)

  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: atlas } },
    vertexShader: /* glsl */`
      attribute vec3 aPos;
      attribute vec4 aQuat;
      attribute vec4 aMisc; // scale, tile, fade
      attribute vec3 aColor;
      varying vec2 vUv;
      varying vec4 vCol;
      vec3 qrot(vec4 q, vec3 v) {
        return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v);
      }
      void main() {
        vec3 corner = vec3(position.xy * aMisc.x, 0.0);
        vec3 world = aPos + qrot(aQuat, corner);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(world, 1.0);
        float t = aMisc.y;
        vUv = (uv + vec2(mod(t, 2.0), floor(t / 2.0))) * 0.5;
        vCol = vec4(aColor, aMisc.z);
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMap;
      varying vec2 vUv;
      varying vec4 vCol;
      void main() {
        vec4 tex2 = texture2D(uMap, vUv);
        float a = tex2.a * vCol.a;
        if (a < 0.004) discard;
        gl_FragColor = vec4(tex2.rgb * vCol.rgb, a);
      }`,
    transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
  })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.frustumCulled = false
  mesh.renderOrder = 4 // just above world geometry, below particles
  mesh.matrixAutoUpdate = false
  G.scene.add(mesh)

  // --- pool ----------------------------------------------------------------
  const pool = []
  for (let i = 0; i < MAX; i++) pool.push({
    used: false, born: 0, life: 90,
    px: 0, py: 0, pz: 0, qx: 0, qy: 0, qz: 0, qw: 1,
    size: 0.1, tile: 0, r: 1, g: 1, b: 1,
  })
  let now = 0

  function take() {
    let free = null, oldest = pool[0], oldestBorn = Infinity, used = 0
    for (let i = 0; i < MAX; i++) {
      const d = pool[i]
      if (!d.used) { if (!free) free = d; continue }
      used++
      if (d.born < oldestBorn) { oldestBorn = d.born; oldest = d }
    }
    // near capacity: start the oldest decal's fade-out so slots free gracefully
    if (used >= MAX - 12 && oldestBorn + oldest.life - now > 3.2) {
      oldest.life = (now - oldestBorn) + 3.2
    }
    if (free) return free
    return oldest // hard-full: recycle oldest; fade-in hides the swap
  }

  G.events.on('hit', ({ point, normal, object, surface }) => {
    if (!object || !object.isMesh) return

    let s = surface
    // desert floor: flat upward hits at ground height read as sand
    if ((!TINT[s] || s === 'concrete') && normal.y > 0.9 && point.y < 0.06) s = 'sand'
    const tint = TINT[s] || TINT.concrete
    const sandy = s === 'sand' || s === 'dirt'

    const d = take()
    d.used = true
    d.born = now
    d.life = sandy ? 14 : 90 // sand pits are transient
    d.px = point.x + normal.x * 0.005
    d.py = point.y + normal.y * 0.005
    d.pz = point.z + normal.z * 0.005
    // orient +Z along the surface normal, then random roll around it
    _v1.copy(normal).normalize()
    _q1.setFromUnitVectors(Z_AXIS, _v1)
    _q2.setFromAxisAngle(Z_AXIS, randRange(0, Math.PI * 2))
    _q1.multiply(_q2)
    d.qx = _q1.x; d.qy = _q1.y; d.qz = _q1.z; d.qw = _q1.w
    d.size = sandy ? randRange(0.22, 0.3)
      : s === 'metal' ? randRange(0.07, 0.1)
        : randRange(0.09, 0.14)
    d.tile = sandy ? 3 : Math.floor(Math.random() * 3)
    d.r = tint[0]; d.g = tint[1]; d.b = tint[2]
  })

  G.events.on('gameReset', () => {
    for (let i = 0; i < MAX; i++) pool[i].used = false
    geo.instanceCount = 0
    mesh.visible = false
  })

  return {
    update(dt) {
      if (G.photoFrozen) return
      now += dt

      let n = 0
      const ap = aPos.array, aq = aQuat.array, am = aMisc.array, ac = aColor.array
      for (let i = 0; i < MAX; i++) {
        const d = pool[i]
        if (!d.used) continue
        const age = now - d.born
        if (age >= d.life) { d.used = false; continue }
        // quick fade-in, fixed-window fade-out at end of life (window is
        // life-independent so shortening a decal's life fades it smoothly)
        const fadeIn = Math.min(age / 0.1, 1)
        const fadeOut = clamp((d.life - age) / Math.min(d.life * 0.2, 3), 0, 1)
        const i3 = n * 3, i4 = n * 4
        ap[i3] = d.px; ap[i3 + 1] = d.py; ap[i3 + 2] = d.pz
        aq[i4] = d.qx; aq[i4 + 1] = d.qy; aq[i4 + 2] = d.qz; aq[i4 + 3] = d.qw
        am[i4] = d.size; am[i4 + 1] = d.tile; am[i4 + 2] = 0.95 * fadeIn * fadeOut; am[i4 + 3] = 0
        ac[i3] = d.r; ac[i3 + 1] = d.g; ac[i3 + 2] = d.b
        n++
      }
      geo.instanceCount = n
      mesh.visible = n > 0
      if (n) {
        aPos.needsUpdate = true; aQuat.needsUpdate = true
        aMisc.needsUpdate = true; aColor.needsUpdate = true
      }
    },
  }
}
