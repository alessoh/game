import * as THREE from 'three'
import { randRange, clamp } from '../core/utils.js'

// ---------------------------------------------------------------------------
// Combat + ambient FX. Everything pooled and instanced — fixed draw calls:
//   quads (alpha)   dust plumes, smoke, blood mist, sand wisps     [1 draw]
//   quads (add)     muzzle flashes, impact flashes, flame tongues  [1 draw]
//   points (alpha)  debris chips, dirt, blood droplets             [1 draw]
//   points (add)    sparks, glints, embers                         [1 draw]
//   segments        tracers (core + glow) and spark streaks        [2 draws]
//   shells          brass casings (InstancedMesh, one bounce)      [1 draw]
//   motes           GPU-animated ambient dust in the sunlight      [1 draw]
// Steady-state total: 8 draw calls (+1 flickering PointLight, no shadows).
// Zero allocation in spawn paths and per-frame loops: entries + temps pooled.
// ---------------------------------------------------------------------------

// atlas tiles (4x4 grid, indices in shader space: v grows upward)
const T_PUFF = 0, T_DIRT = 1, T_BLOOD = 2, T_WISP = 3
const T_FLASH = 4, T_SPARK = 5, T_FLAME = 6, T_CHIP = 7

const Z_AXIS = new THREE.Vector3(0, 0, 1)
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3()
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion()
const _m1 = new THREE.Matrix4()
const _e1 = new THREE.Euler()
const _s1 = new THREE.Vector3()
const _c1 = new THREE.Color()

// ---------------------------------------------------------------------------
// Procedural sprite atlas (all white/gray — tinted per particle)
// ---------------------------------------------------------------------------
function makeAtlas() {
  const S = 256, T = 64, H = T / 2
  const c = document.createElement('canvas')
  c.width = c.height = S
  const x = c.getContext('2d')

  function tile(idx, fn) {
    const col = idx % 4, row = 3 - Math.floor(idx / 4) // shader v-up -> canvas y-down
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

  // 0 — soft cauliflower puff (smoke / dust)
  tile(T_PUFF, () => {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2, ox = Math.cos(a) * 9, oy = Math.sin(a) * 9
      x.fillStyle = radial(1, 18, [[0, 'rgba(255,255,255,0.45)'], [1, 'rgba(255,255,255,0)']], ox, oy)
      x.fillRect(-H, -H, T, T)
    }
    x.fillStyle = radial(1, 26, [[0, 'rgba(255,255,255,0.8)'], [0.6, 'rgba(255,255,255,0.35)'], [1, 'rgba(255,255,255,0)']])
    x.fillRect(-H, -H, T, T)
  })

  // 1 — speckled dirt puff
  tile(T_DIRT, () => {
    x.fillStyle = radial(1, 26, [[0, 'rgba(255,255,255,0.85)'], [0.55, 'rgba(255,255,255,0.4)'], [1, 'rgba(255,255,255,0)']])
    x.fillRect(-H, -H, T, T)
    for (let i = 0; i < 34; i++) {
      const a = Math.random() * Math.PI * 2, d = Math.random() * 24
      x.fillStyle = `rgba(255,255,255,${0.25 + Math.random() * 0.45})`
      x.beginPath()
      x.arc(Math.cos(a) * d, Math.sin(a) * d, 0.7 + Math.random() * 1.8, 0, Math.PI * 2)
      x.fill()
    }
  })

  // 2 — irregular blood blob
  tile(T_BLOOD, () => {
    for (let i = 0; i < 3; i++) {
      const ox = randRange(-6, 6), oy = randRange(-6, 6)
      x.fillStyle = radial(1, 20, [[0, 'rgba(255,255,255,0.85)'], [0.5, 'rgba(255,255,255,0.5)'], [1, 'rgba(255,255,255,0)']], ox, oy)
      x.fillRect(-H, -H, T, T)
    }
    for (let i = 0; i < 7; i++) {
      const a = Math.random() * Math.PI * 2, d = 13 + Math.random() * 13
      x.fillStyle = 'rgba(255,255,255,0.7)'
      x.beginPath()
      x.arc(Math.cos(a) * d, Math.sin(a) * d, 1 + Math.random() * 2.4, 0, Math.PI * 2)
      x.fill()
    }
  })

  // 3 — wide soft wisp (wind-blown sand streak)
  tile(T_WISP, () => {
    x.scale(1, 0.34)
    x.fillStyle = radial(1, 30, [[0, 'rgba(255,255,255,0.7)'], [0.6, 'rgba(255,255,255,0.3)'], [1, 'rgba(255,255,255,0)']])
    x.fillRect(-H, -H * 3, T, T * 6)
  })

  // 4 — muzzle flash star
  tile(T_FLASH, () => {
    for (let i = 0; i < 6; i++) {
      x.save()
      x.rotate((i / 6) * Math.PI * 2 + (i % 2) * 0.26)
      const g = x.createLinearGradient(0, 0, 29, 0)
      g.addColorStop(0, 'rgba(255,255,255,0.95)')
      g.addColorStop(1, 'rgba(255,255,255,0)')
      x.fillStyle = g
      x.beginPath(); x.moveTo(2, -2.4); x.lineTo(29, 0); x.lineTo(2, 2.4); x.closePath(); x.fill()
      x.restore()
    }
    x.fillStyle = radial(0, 11, [[0, 'rgba(255,255,255,1)'], [0.5, 'rgba(255,255,255,0.8)'], [1, 'rgba(255,255,255,0)']])
    x.fillRect(-H, -H, T, T)
  })

  // 5 — hot spark dot
  tile(T_SPARK, () => {
    x.fillStyle = radial(0, 26, [[0, 'rgba(255,255,255,1)'], [0.18, 'rgba(255,255,255,0.95)'], [0.45, 'rgba(255,255,255,0.35)'], [1, 'rgba(255,255,255,0)']])
    x.fillRect(-H, -H, T, T)
  })

  // 6 — flame tongue (slightly elongated, warm falloff baked white->soft)
  tile(T_FLAME, () => {
    x.scale(1, 1.25)
    x.fillStyle = radial(0, 24, [[0, 'rgba(255,255,255,1)'], [0.35, 'rgba(255,244,205,0.85)'], [0.7, 'rgba(255,190,90,0.4)'], [1, 'rgba(255,140,40,0)']])
    x.fillRect(-H, -H, T, T)
  })

  // 7 — hard-edged chip / droplet
  tile(T_CHIP, () => {
    x.fillStyle = 'rgba(255,255,255,0.92)'
    x.beginPath()
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2, r = 8 + Math.random() * 7
      const px = Math.cos(a) * r, py = Math.sin(a) * r
      i === 0 ? x.moveTo(px, py) : x.lineTo(px, py)
    }
    x.closePath(); x.fill()
  })

  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 2
  return tex
}

// ---------------------------------------------------------------------------
// Instanced billboard quad system (custom shader; billboards in view space)
// ---------------------------------------------------------------------------
function makeQuadSystem(scene, tex, blending, max, renderOrder) {
  const base = new THREE.PlaneGeometry(1, 1)
  const geo = new THREE.InstancedBufferGeometry()
  geo.index = base.index
  geo.setAttribute('position', base.getAttribute('position'))
  geo.setAttribute('uv', base.getAttribute('uv'))
  const inst0 = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage)
  const inst1 = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage)
  const instC = new THREE.InstancedBufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage)
  geo.setAttribute('aInst0', inst0)
  geo.setAttribute('aInst1', inst1)
  geo.setAttribute('aColor', instC)
  geo.instanceCount = 0

  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: tex } },
    vertexShader: /* glsl */`
      attribute vec4 aInst0; // xyz pos, w rotation
      attribute vec4 aInst1; // sizeX, sizeY, tile, opacity
      attribute vec3 aColor;
      varying vec2 vUv;
      varying vec4 vCol;
      void main() {
        float cR = cos(aInst0.w), sR = sin(aInst0.w);
        vec2 off = position.xy * aInst1.xy;
        off = vec2(off.x * cR - off.y * sR, off.x * sR + off.y * cR);
        vec4 mv = modelViewMatrix * vec4(aInst0.xyz, 1.0);
        mv.xy += off;
        gl_Position = projectionMatrix * mv;
        float t = aInst1.z;
        vUv = (uv + vec2(mod(t, 4.0), floor(t / 4.0))) * 0.25;
        vCol = vec4(aColor, aInst1.w);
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
    transparent: true, depthWrite: false, blending,
  })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.frustumCulled = false
  mesh.renderOrder = renderOrder
  mesh.matrixAutoUpdate = false
  scene.add(mesh)

  const pool = []
  for (let i = 0; i < max; i++) pool.push({
    alive: false, t: 0, life: 1, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0,
    grav: 0, drag: 0, size0: 0.1, size1: 0.3, aspect: 1, rot: 0, rotV: 0,
    r: 1, g: 1, b: 1, op: 1, fi: 0.1, fo: 0.55, tile: 0,
  })
  let cursor = 0

  function take() {
    let e = null
    for (let i = 0; i < max; i++) {
      const cand = pool[cursor]
      cursor = (cursor + 1) % max
      if (!cand.alive) { e = cand; break }
    }
    if (!e) { e = pool[cursor]; cursor = (cursor + 1) % max }
    e.alive = true; e.t = 0; e.life = 1
    e.vx = e.vy = e.vz = 0; e.grav = 0; e.drag = 0
    e.size0 = 0.1; e.size1 = 0.3; e.aspect = 1
    e.rot = randRange(0, Math.PI * 2); e.rotV = 0
    e.r = e.g = e.b = 1; e.op = 1; e.fi = 0.1; e.fo = 0.55; e.tile = 0
    return e
  }

  function update(dt) {
    let n = 0
    const a0 = inst0.array, a1 = inst1.array, ac = instC.array
    for (let i = 0; i < max; i++) {
      const e = pool[i]
      if (!e.alive) continue
      e.t += dt
      if (e.t >= e.life) { e.alive = false; continue }
      e.vy += e.grav * dt
      if (e.drag) {
        const d = Math.max(0, 1 - e.drag * dt)
        e.vx *= d; e.vy *= d; e.vz *= d
      }
      e.px += e.vx * dt; e.py += e.vy * dt; e.pz += e.vz * dt
      e.rot += e.rotV * dt
      const f = e.t / e.life
      const env = f < e.fi ? f / e.fi : f > e.fo ? 1 - (f - e.fo) / (1 - e.fo) : 1
      const size = e.size0 + (e.size1 - e.size0) * f
      const i4 = n * 4, i3 = n * 3
      a0[i4] = e.px; a0[i4 + 1] = e.py; a0[i4 + 2] = e.pz; a0[i4 + 3] = e.rot
      a1[i4] = size; a1[i4 + 1] = size * e.aspect; a1[i4 + 2] = e.tile; a1[i4 + 3] = e.op * env
      ac[i3] = e.r; ac[i3 + 1] = e.g; ac[i3 + 2] = e.b
      n++
    }
    geo.instanceCount = n
    mesh.visible = n > 0
    if (n) { inst0.needsUpdate = true; inst1.needsUpdate = true; instC.needsUpdate = true }
  }

  function clear() {
    for (let i = 0; i < max; i++) pool[i].alive = false
    geo.instanceCount = 0
    mesh.visible = false
  }
  return { take, update, clear }
}

// ---------------------------------------------------------------------------
// Point sprite system (atlas tiles via gl_PointCoord)
// ---------------------------------------------------------------------------
function makePointSystem(scene, tex, blending, max, renderOrder) {
  const geo = new THREE.BufferGeometry()
  const aPos = new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage)
  const aData = new THREE.BufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage)
  const aCol = new THREE.BufferAttribute(new Float32Array(max * 3), 3).setUsage(THREE.DynamicDrawUsage)
  geo.setAttribute('position', aPos)
  geo.setAttribute('aData', aData)
  geo.setAttribute('aColor', aCol)
  geo.setDrawRange(0, 0)
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 500)

  const mat = new THREE.ShaderMaterial({
    uniforms: { uMap: { value: tex }, uScale: { value: 600 } },
    vertexShader: /* glsl */`
      attribute vec4 aData; // size, opacity, tile, unused
      attribute vec3 aColor;
      uniform float uScale;
      varying vec4 vCol;
      varying vec2 vTile;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(aData.x * uScale / max(0.1, -mv.z), 1.0, 96.0);
        vCol = vec4(aColor, aData.y);
        vTile = vec2(mod(aData.z, 4.0), floor(aData.z / 4.0));
      }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMap;
      varying vec4 vCol;
      varying vec2 vTile;
      void main() {
        vec2 uv = (vec2(gl_PointCoord.x, 1.0 - gl_PointCoord.y) + vTile) * 0.25;
        vec4 tex2 = texture2D(uMap, uv);
        float a = tex2.a * vCol.a;
        if (a < 0.004) discard;
        gl_FragColor = vec4(tex2.rgb * vCol.rgb, a);
      }`,
    transparent: true, depthWrite: false, blending,
  })
  const pts = new THREE.Points(geo, mat)
  pts.frustumCulled = false
  pts.renderOrder = renderOrder
  pts.matrixAutoUpdate = false
  scene.add(pts)

  const pool = []
  for (let i = 0; i < max; i++) pool.push({
    alive: false, t: 0, life: 1, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0,
    grav: 0, drag: 0, size0: 0.03, size1: 0.03, r: 1, g: 1, b: 1, op: 1,
    tile: T_SPARK, bounce: false, rest: 0.4,
  })
  let cursor = 0

  function take() {
    let e = null
    for (let i = 0; i < max; i++) {
      const cand = pool[cursor]
      cursor = (cursor + 1) % max
      if (!cand.alive) { e = cand; break }
    }
    if (!e) { e = pool[cursor]; cursor = (cursor + 1) % max }
    e.alive = true; e.t = 0; e.life = 0.5
    e.vx = e.vy = e.vz = 0; e.grav = 0; e.drag = 0
    e.size0 = e.size1 = 0.03; e.r = e.g = e.b = 1; e.op = 1
    e.tile = T_SPARK; e.bounce = false; e.rest = 0.4
    return e
  }

  function update(dt) {
    let n = 0
    const ap = aPos.array, ad = aData.array, ac = aCol.array
    for (let i = 0; i < max; i++) {
      const e = pool[i]
      if (!e.alive) continue
      e.t += dt
      if (e.t >= e.life) { e.alive = false; continue }
      e.vy += e.grav * dt
      if (e.drag) {
        const d = Math.max(0, 1 - e.drag * dt)
        e.vx *= d; e.vy *= d; e.vz *= d
      }
      e.px += e.vx * dt; e.py += e.vy * dt; e.pz += e.vz * dt
      if (e.bounce && e.py < 0.02 && e.vy < 0) {
        e.py = 0.02
        e.vy = -e.vy * e.rest
        e.vx *= 0.6; e.vz *= 0.6
      }
      const f = e.t / e.life
      const i3 = n * 3, i4 = n * 4
      ap[i3] = e.px; ap[i3 + 1] = e.py; ap[i3 + 2] = e.pz
      ad[i4] = e.size0 + (e.size1 - e.size0) * f
      ad[i4 + 1] = e.op * (1 - f)
      ad[i4 + 2] = e.tile; ad[i4 + 3] = 0
      ac[i3] = e.r; ac[i3 + 1] = e.g; ac[i3 + 2] = e.b
      n++
    }
    geo.setDrawRange(0, n)
    pts.visible = n > 0
    if (n) { aPos.needsUpdate = true; aData.needsUpdate = true; aCol.needsUpdate = true }
  }

  function clear() {
    for (let i = 0; i < max; i++) pool[i].alive = false
    geo.setDrawRange(0, 0)
    pts.visible = false
  }
  return { take, update, clear, material: mat }
}

// ---------------------------------------------------------------------------
// Segment system: tracers (hot core + warm glow shell) and spark streaks.
// Two InstancedMeshes (thin cylinders stretched along velocity).
// ---------------------------------------------------------------------------
function makeSegmentSystem(scene, max) {
  const geoC = new THREE.CylinderGeometry(1, 1, 1, 5, 1, true)
  geoC.rotateX(Math.PI / 2) // axis -> Z
  const matCore = new THREE.MeshBasicMaterial({
    color: '#ffffff', transparent: true, blending: THREE.AdditiveBlending,
    depthWrite: false, toneMapped: false,
  })
  const matGlow = new THREE.MeshBasicMaterial({
    color: '#ffffff', transparent: true, blending: THREE.AdditiveBlending,
    depthWrite: false, toneMapped: false,
  })
  const core = new THREE.InstancedMesh(geoC, matCore, max)
  const glow = new THREE.InstancedMesh(geoC, matGlow, max)
  for (const m of [core, glow]) {
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    m.frustumCulled = false
    m.count = 0
    _c1.setRGB(1, 1, 1)
    for (let i = 0; i < max; i++) m.setColorAt(i, _c1) // allocate instanceColor
    m.instanceColor.setUsage(THREE.DynamicDrawUsage)
  }
  core.renderOrder = 23
  glow.renderOrder = 22
  scene.add(core, glow)

  const pool = []
  for (let i = 0; i < max; i++) pool.push({
    alive: false, t: 0, life: 2, px: 0, py: 0, pz: 0, sx: 0, sy: 0, sz: 0,
    vx: 0, vy: 0, vz: 0, len: 3, rC: 0.013, rG: 0.05,
    cr: 1, cg: 1, cb: 1, gr: 1, gg: 0.6, gb: 0.3,
    grav: -3.5, maxDist: 400, traveled: 0, spark: false, bounces: 0,
  })
  let cursor = 0

  function take() {
    let e = null
    for (let i = 0; i < max; i++) {
      const cand = pool[cursor]
      cursor = (cursor + 1) % max
      if (!cand.alive) { e = cand; break }
    }
    if (!e) { e = pool[cursor]; cursor = (cursor + 1) % max }
    e.alive = true; e.t = 0; e.traveled = 0; e.bounces = 0; e.spark = false
    return e
  }

  function update(dt) {
    let nC = 0, nG = 0
    for (let i = 0; i < max; i++) {
      const e = pool[i]
      if (!e.alive) continue
      e.t += dt
      if (e.t >= e.life) { e.alive = false; continue }
      e.vy += e.grav * dt
      const spd = Math.sqrt(e.vx * e.vx + e.vy * e.vy + e.vz * e.vz)
      if (spd < 1e-4) { e.alive = false; continue }
      e.px += e.vx * dt; e.py += e.vy * dt; e.pz += e.vz * dt
      e.traveled += spd * dt

      const inv = 1 / spd
      const nx = e.vx * inv, ny = e.vy * inv, nz = e.vz * inv

      if (e.spark && e.py < 0.01 && e.vy < 0) {
        if (e.bounces >= 2) { e.alive = false; continue }
        e.bounces++
        e.py = 0.01
        e.vy = -e.vy * 0.45
        e.vx *= 0.65; e.vz *= 0.65
      }

      // draw length: grows out of the muzzle, shrinks into the impact point
      let drawLen = Math.min(e.len, e.traveled)
      let hx = e.px, hy = e.py, hz = e.pz
      if (!e.spark && e.traveled > e.maxDist) {
        const over = e.traveled - e.maxDist
        drawLen = e.len - over
        if (drawLen <= 0.03) { e.alive = false; continue }
        hx -= nx * over; hy -= ny * over; hz -= nz * over
      }

      const fade = e.spark ? 1 - e.t / e.life : 1
      _v1.set(nx, ny, nz)
      _q1.setFromUnitVectors(Z_AXIS, _v1)
      _v2.set(hx - nx * drawLen * 0.5, hy - ny * drawLen * 0.5, hz - nz * drawLen * 0.5)

      _s1.set(e.rC, e.rC, drawLen)
      _m1.compose(_v2, _q1, _s1)
      core.setMatrixAt(nC, _m1)
      _c1.setRGB(e.cr * fade, e.cg * fade, e.cb * fade)
      core.setColorAt(nC, _c1)
      nC++

      if (e.rG > 0) {
        _s1.set(e.rG, e.rG, drawLen * 1.04)
        _m1.compose(_v2, _q1, _s1)
        glow.setMatrixAt(nG, _m1)
        _c1.setRGB(e.gr * fade, e.gg * fade, e.gb * fade)
        glow.setColorAt(nG, _c1)
        nG++
      }
    }
    core.count = nC; glow.count = nG
    core.visible = nC > 0; glow.visible = nG > 0
    if (nC) { core.instanceMatrix.needsUpdate = true; core.instanceColor.needsUpdate = true }
    if (nG) { glow.instanceMatrix.needsUpdate = true; glow.instanceColor.needsUpdate = true }
  }

  function clear() {
    for (let i = 0; i < max; i++) pool[i].alive = false
    core.count = 0; glow.count = 0
    core.visible = glow.visible = false
  }
  return { take, update, clear }
}

// ---------------------------------------------------------------------------
// Shell casings: instanced brass cylinders, arc + spin, one bounce, fade out.
// ---------------------------------------------------------------------------
function makeShellSystem(scene, max, onBounce) {
  const geo = new THREE.CylinderGeometry(0.0058, 0.0058, 0.024, 6)
  const mat = new THREE.MeshStandardMaterial({
    color: '#c9963d', metalness: 0.85, roughness: 0.32,
    emissive: '#402a08', emissiveIntensity: 0.35,
  })
  const mesh = new THREE.InstancedMesh(geo, mat, max)
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
  mesh.frustumCulled = false
  mesh.castShadow = false
  mesh.count = 0
  scene.add(mesh)

  const pool = []
  for (let i = 0; i < max; i++) pool.push({
    alive: false, t: 0, px: 0, py: 0, pz: 0, vx: 0, vy: 0, vz: 0,
    rx: 0, ry: 0, rz: 0, wx: 0, wy: 0, wz: 0,
    rest: false, bounces: 0, qx: 0, qy: 0, qz: 0, qw: 1,
  })
  let cursor = 0

  function take() {
    const e = pool[cursor]
    cursor = (cursor + 1) % max
    e.alive = true; e.t = 0; e.rest = false; e.bounces = 0
    return e
  }

  const LIFE = 3.1, FADE = 0.3
  function update(dt) {
    let n = 0
    for (let i = 0; i < max; i++) {
      const e = pool[i]
      if (!e.alive) continue
      e.t += dt
      if (e.t >= LIFE) { e.alive = false; continue }
      if (!e.rest) {
        e.vy -= 9.8 * dt
        e.px += e.vx * dt; e.py += e.vy * dt; e.pz += e.vz * dt
        e.rx += e.wx * dt; e.ry += e.wy * dt; e.rz += e.wz * dt
        if (e.py < 0.012 && e.vy < 0) {
          if (e.bounces === 0) {
            e.bounces = 1
            e.py = 0.012
            e.vy = -e.vy * 0.38
            e.vx *= 0.55; e.vz *= 0.55
            e.wx *= 0.5; e.wy *= 0.5; e.wz *= 0.5
            onBounce(e.px, e.py, e.pz) // sparkle glint
          } else {
            e.rest = true
            e.py = 0.012
            _e1.set(Math.PI / 2, randRange(0, Math.PI * 2), 0, 'YXZ')
            _q1.setFromEuler(_e1)
            e.qx = _q1.x; e.qy = _q1.y; e.qz = _q1.z; e.qw = _q1.w
          }
        }
      }
      if (e.rest) _q1.set(e.qx, e.qy, e.qz, e.qw)
      else { _e1.set(e.rx, e.ry, e.rz, 'XYZ'); _q1.setFromEuler(_e1) }
      const s = Math.min(1, (LIFE - e.t) / FADE)
      _v2.set(e.px, e.py, e.pz)
      _s1.set(s, s, s)
      _m1.compose(_v2, _q1, _s1)
      mesh.setMatrixAt(n, _m1)
      n++
    }
    mesh.count = n
    mesh.visible = n > 0
    if (n) mesh.instanceMatrix.needsUpdate = true
  }

  function clear() {
    for (let i = 0; i < max; i++) pool[i].alive = false
    mesh.count = 0
    mesh.visible = false
  }
  return { take, update, clear }
}

// ---------------------------------------------------------------------------
// Ambient dust motes: static buffer, fully GPU-animated (drift + twinkle).
// ---------------------------------------------------------------------------
function makeMotes(scene, count, windX, windZ) {
  const geo = new THREE.BufferGeometry()
  const pos = new Float32Array(count * 3)
  const phase = new Float32Array(count)
  for (let i = 0; i < count; i++) {
    pos[i * 3] = randRange(-45, 45)
    pos[i * 3 + 1] = 0.06 + Math.pow(Math.random(), 1.7) * 2.4 // biased low
    pos[i * 3 + 2] = randRange(-45, 45)
    phase[i] = randRange(0, Math.PI * 2)
  }
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('aPhase', new THREE.BufferAttribute(phase, 1))
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 200)

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uScale: { value: 600 },
      uWind: { value: new THREE.Vector2(windX * 0.55, windZ * 0.55) },
    },
    vertexShader: /* glsl */`
      attribute float aPhase;
      uniform float uTime;
      uniform float uScale;
      uniform vec2 uWind;
      varying float vA;
      void main() {
        vec3 p = position;
        float wx = p.x + uTime * uWind.x + sin(uTime * 0.35 + aPhase) * 0.8;
        float wz = p.z + uTime * uWind.y + cos(uTime * 0.28 + aPhase * 1.3) * 0.8;
        p.x = mod(wx + 45.0, 90.0) - 45.0;
        p.z = mod(wz + 45.0, 90.0) - 45.0;
        p.y += sin(uTime * 0.6 + aPhase * 2.7) * 0.18;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uScale * 0.028 / max(0.5, -mv.z), 1.0, 5.0);
        // twinkle as motes drift through sun shafts
        vA = 0.25 + 0.75 * max(0.0, sin(uTime * 1.1 + aPhase * 5.0));
        // fade very close motes so they never read as big squares
        vA *= smoothstep(0.6, 2.5, -mv.z);
      }`,
    fragmentShader: /* glsl */`
      varying float vA;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.08, d) * vA * 0.34;
        if (a < 0.004) discard;
        gl_FragColor = vec4(vec3(1.0, 0.86, 0.62) * a, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  })
  const pts = new THREE.Points(geo, mat)
  pts.frustumCulled = false
  pts.renderOrder = 18
  pts.matrixAutoUpdate = false
  scene.add(pts)
  return { material: mat }
}

// ---------------------------------------------------------------------------
// Surface palettes for impact FX
// ---------------------------------------------------------------------------
const SURF = {
  concrete: { chip: [0.56, 0.53, 0.47], dust: [0.63, 0.58, 0.5], dustOp: 0.32 },
  plaster: { chip: [0.74, 0.68, 0.56], dust: [0.74, 0.67, 0.55], dustOp: 0.34 },
  brick: { chip: [0.6, 0.42, 0.32], dust: [0.62, 0.5, 0.4], dustOp: 0.32 },
  stone: { chip: [0.52, 0.5, 0.46], dust: [0.58, 0.55, 0.48], dustOp: 0.32 },
  sand: { chip: [0.55, 0.44, 0.29], dust: [0.64, 0.53, 0.36], dustOp: 0.4 },
  dirt: { chip: [0.45, 0.36, 0.24], dust: [0.55, 0.45, 0.31], dustOp: 0.38 },
  metal: { chip: [0.52, 0.52, 0.55], dust: [0.45, 0.45, 0.46], dustOp: 0.18 },
  wood: { chip: [0.47, 0.35, 0.22], dust: [0.52, 0.43, 0.3], dustOp: 0.28 },
}

// ---------------------------------------------------------------------------
export function initParticles(G) {
  const { scene } = G
  const atlas = makeAtlas()

  // wind shared by dust/wisps/smoke (normalized-ish)
  const WIND_X = 0.84, WIND_Z = 0.54

  const quadsA = makeQuadSystem(scene, atlas, THREE.NormalBlending, 256, 20) // dust/smoke/blood
  const quadsB = makeQuadSystem(scene, atlas, THREE.AdditiveBlending, 96, 24) // flashes/flame
  const ptsA = makePointSystem(scene, atlas, THREE.NormalBlending, 320, 21) // chips/droplets
  const ptsB = makePointSystem(scene, atlas, THREE.AdditiveBlending, 288, 25) // sparks/embers
  const segs = makeSegmentSystem(scene, 96)
  const shells = makeShellSystem(scene, 64, (x, y, z) => {
    const p = ptsB.take()
    p.px = x; p.py = y + 0.01; p.pz = z
    p.life = 0.12; p.size0 = 0.03; p.size1 = 0.012
    p.r = 1; p.g = 0.92; p.b = 0.7; p.op = 0.9; p.tile = T_SPARK
  })
  const motes = makeMotes(scene, 320, WIND_X, WIND_Z)

  // -------------------------------------------------------------------------
  // spawn helpers (no allocation — pooled entries, module temps)
  // -------------------------------------------------------------------------
  function dustPuff(x, y, z, nx, ny, nz, col, op, size0, size1, life) {
    const e = quadsA.take()
    e.px = x; e.py = y; e.pz = z
    e.vx = nx * 0.7 + WIND_X * 0.3 + randRange(-0.2, 0.2)
    e.vy = ny * 0.55 + 0.3
    e.vz = nz * 0.7 + WIND_Z * 0.3 + randRange(-0.2, 0.2)
    e.drag = 1.6; e.grav = -0.12
    e.size0 = size0; e.size1 = size1
    e.life = life; e.op = op
    e.fi = 0.12; e.fo = 0.4
    e.r = col[0]; e.g = col[1]; e.b = col[2]
    e.tile = Math.random() < 0.5 ? T_PUFF : T_DIRT
    e.rotV = randRange(-0.8, 0.8)
    return e
  }

  function chipBurst(x, y, z, nx, ny, nz, col, count, force) {
    for (let i = 0; i < count; i++) {
      const p = ptsA.take()
      p.px = x; p.py = y; p.pz = z
      const f = randRange(force * 0.5, force * 1.4)
      p.vx = nx * f + randRange(-1.4, 1.4)
      p.vy = ny * f + randRange(0.2, 1.6)
      p.vz = nz * f + randRange(-1.4, 1.4)
      p.grav = -9.8; p.life = randRange(0.35, 0.75)
      p.size0 = randRange(0.018, 0.042); p.size1 = p.size0 * 0.8
      p.r = col[0] * randRange(0.8, 1.1); p.g = col[1] * randRange(0.8, 1.1); p.b = col[2] * randRange(0.8, 1.1)
      p.op = 0.95; p.tile = T_CHIP
      p.bounce = true; p.rest = 0.25
    }
  }

  function impactFX(point, normal, surface) {
    // ground reported as concrete? in this desert map the floor is sand
    let s = surface
    if ((!SURF[s] || s === 'concrete') && normal.y > 0.9 && point.y < 0.06) s = 'sand'
    const pal = SURF[s] || SURF.concrete

    if (s === 'metal') {
      // bright spark fan
      for (let i = 0; i < 10; i++) {
        const p = ptsB.take()
        p.px = point.x; p.py = point.y; p.pz = point.z
        const f = randRange(2.5, 7)
        p.vx = normal.x * f + randRange(-2.6, 2.6)
        p.vy = normal.y * f + randRange(-0.6, 2.8)
        p.vz = normal.z * f + randRange(-2.6, 2.6)
        p.grav = -12; p.drag = 1.2
        p.life = randRange(0.2, 0.45)
        p.size0 = randRange(0.012, 0.026); p.size1 = 0.006
        p.r = 1; p.g = randRange(0.72, 0.88); p.b = randRange(0.3, 0.5)
        p.op = 1; p.tile = T_SPARK; p.bounce = true; p.rest = 0.4
      }
      // 2-3 bouncing spark streaks (short line trails)
      const nStreak = 2 + (Math.random() < 0.5 ? 1 : 0)
      for (let i = 0; i < nStreak; i++) {
        const e = segs.take()
        e.px = e.sx = point.x; e.py = e.sy = point.y; e.pz = e.sz = point.z
        const f = randRange(3.5, 7.5)
        e.vx = normal.x * f + randRange(-2.2, 2.2)
        e.vy = normal.y * f + randRange(0.4, 2.6)
        e.vz = normal.z * f + randRange(-2.2, 2.2)
        e.len = randRange(0.08, 0.16); e.rC = 0.005; e.rG = 0
        e.cr = 1; e.cg = 0.8; e.cb = 0.42
        e.grav = -22; e.life = randRange(0.35, 0.6)
        e.maxDist = 1e6; e.spark = true
      }
      // impact flash
      const q = quadsB.take()
      q.px = point.x + normal.x * 0.02; q.py = point.y + normal.y * 0.02; q.pz = point.z + normal.z * 0.02
      q.size0 = 0.14; q.size1 = 0.2; q.life = 0.055
      q.fi = 0.05; q.fo = 0.2; q.op = 0.9
      q.r = 1; q.g = 0.85; q.b = 0.55; q.tile = T_FLASH
      // thin smoke wisp appears just after the sparks
      const w = quadsA.take()
      w.px = point.x + normal.x * 0.05; w.py = point.y + normal.y * 0.05; w.pz = point.z + normal.z * 0.05
      w.vx = normal.x * 0.3; w.vy = 0.5; w.vz = normal.z * 0.3
      w.size0 = 0.06; w.size1 = 0.4; w.life = 0.9; w.op = 0.2
      w.fi = 0.35; w.fo = 0.55
      w.r = 0.45; w.g = 0.45; w.b = 0.46; w.tile = T_PUFF
    } else if (s === 'sand' || s === 'dirt') {
      // tall dirt kick
      for (let i = 0; i < 2; i++) {
        const q = quadsA.take()
        q.px = point.x + randRange(-0.05, 0.05); q.py = point.y + 0.12; q.pz = point.z + randRange(-0.05, 0.05)
        q.vx = normal.x * 0.35 + randRange(-0.15, 0.15)
        q.vy = randRange(1.3, 1.9)
        q.vz = normal.z * 0.35 + randRange(-0.15, 0.15)
        q.drag = 2.4; q.grav = -1.4
        q.aspect = randRange(1.6, 2.1)
        q.size0 = 0.14; q.size1 = randRange(0.45, 0.65)
        q.life = randRange(0.7, 1); q.op = 0.5
        q.fi = 0.06; q.fo = 0.35
        q.rot = randRange(-0.15, 0.15); q.rotV = 0
        q.r = pal.dust[0]; q.g = pal.dust[1]; q.b = pal.dust[2]
        q.tile = T_DIRT
      }
      chipBurst(point.x, point.y, point.z, normal.x, normal.y, normal.z, pal.chip, 8, 3.4)
      // low drifting base puff
      dustPuff(point.x, point.y + 0.06, point.z, normal.x, normal.y, normal.z,
        pal.dust, pal.dustOp, 0.16, 0.6, randRange(1.2, 1.8))
    } else {
      // concrete / plaster / wood: chips + lingering dust plume
      chipBurst(point.x, point.y, point.z, normal.x, normal.y, normal.z, pal.chip,
        s === 'wood' ? 5 : 6, 3.2)
      dustPuff(point.x, point.y, point.z, normal.x, normal.y, normal.z,
        pal.dust, pal.dustOp, 0.12, 0.55, randRange(1, 1.5))
      const l = dustPuff(point.x, point.y, point.z, normal.x, normal.y, normal.z,
        pal.dust, pal.dustOp * 0.65, 0.2, 0.85, randRange(1.9, 2.8))
      l.fi = 0.2 // second plume fades in late and lingers/drifts
    }
  }

  // -------------------------------------------------------------------------
  // tracers
  // -------------------------------------------------------------------------
  let lastPlayerTracer = null

  function spawnTracer(x, y, z, dx, dy, dz, speed, maxDist, enemy) {
    const e = segs.take()
    e.px = e.sx = x; e.py = e.sy = y; e.pz = e.sz = z
    e.vx = dx * speed; e.vy = dy * speed; e.vz = dz * speed
    e.len = clamp(speed * 0.013, 2, 4.6)
    e.rC = 0.012; e.rG = 0.05
    if (enemy) { // green-yellow so firefights read
      e.cr = 0.92; e.cg = 1; e.cb = 0.78
      e.gr = 0.5; e.gg = 0.62; e.gb = 0.16
    } else { // hot white core, warm glow shell
      e.cr = 1; e.cg = 0.98; e.cb = 0.92
      e.gr = 1; e.gg = 0.62; e.gb = 0.24
    }
    e.grav = -4.2 // slight drop at range
    e.maxDist = maxDist; e.life = 2.2; e.spark = false
    return e
  }

  // -------------------------------------------------------------------------
  // shells
  // -------------------------------------------------------------------------
  // weapons emits 'shellEject' synchronously after 'fire'; defer the fallback
  // to the next update tick so the first shot never double-spawns a casing
  let shellEjectSeen = false
  let pendingShells = 0

  function spawnShellAt(px, py, pz, vx, vy, vz) {
    const e = shells.take()
    e.px = px; e.py = py; e.pz = pz
    e.vx = vx; e.vy = vy; e.vz = vz
    e.rx = randRange(0, Math.PI * 2); e.ry = randRange(0, Math.PI * 2); e.rz = 0
    e.wx = randRange(-22, 22); e.wy = randRange(-16, 16); e.wz = randRange(-22, 22)
  }

  function spawnShellFromCamera() {
    const cam = G.camera
    _v1.set(0.24, -0.12, -0.32).applyQuaternion(cam.quaternion).add(cam.position)
    _v2.set(1, 0, 0).applyQuaternion(cam.quaternion) // right
    _v3.set(0, 0, -1).applyQuaternion(cam.quaternion) // forward
    const r = randRange(1.5, 2.3), f = randRange(-0.35, 0.15)
    spawnShellAt(
      _v1.x, _v1.y, _v1.z,
      _v2.x * r + _v3.x * f + randRange(-0.2, 0.2),
      _v2.y * r + _v3.y * f + randRange(1.5, 2.1),
      _v2.z * r + _v3.z * f + randRange(-0.2, 0.2))
  }

  // -------------------------------------------------------------------------
  // blood (tasteful: brief directional mist + droplets, nothing persists)
  // -------------------------------------------------------------------------
  function bloodFX(x, y, z, dx, dy, dz, big) {
    const n = big ? 3 : 2
    for (let i = 0; i < n; i++) {
      const q = quadsA.take()
      q.px = x + randRange(-0.05, 0.05); q.py = y + randRange(-0.05, 0.05); q.pz = z + randRange(-0.05, 0.05)
      q.vx = dx * randRange(1, 1.9); q.vy = dy * 1.2 + 0.25; q.vz = dz * randRange(1, 1.9)
      q.drag = 3; q.grav = -0.8
      q.size0 = big ? 0.16 : 0.1; q.size1 = big ? 0.62 : 0.4
      q.life = randRange(0.32, 0.48); q.op = 0.55
      q.fi = 0.08; q.fo = 0.3
      q.r = 0.34; q.g = 0.03; q.b = 0.03
      q.tile = T_BLOOD; q.rotV = randRange(-2, 2)
    }
    const drops = big ? 8 : 5
    for (let i = 0; i < drops; i++) {
      const p = ptsA.take()
      p.px = x; p.py = y; p.pz = z
      p.vx = dx * randRange(1.5, 3.4) + randRange(-1.2, 1.2)
      p.vy = dy * 1.5 + randRange(0.3, 1.8)
      p.vz = dz * randRange(1.5, 3.4) + randRange(-1.2, 1.2)
      p.grav = -9; p.life = randRange(0.25, 0.45)
      p.size0 = randRange(0.014, 0.03); p.size1 = p.size0 * 0.6
      p.r = 0.4; p.g = 0.04; p.b = 0.04; p.op = 0.9
      p.tile = T_CHIP
    }
  }

  // -------------------------------------------------------------------------
  // ambient: wreck fire + smoke column, wind gusts, slide/land dust
  // -------------------------------------------------------------------------
  // find a burnt vehicle in the map, else pick a safe open spot
  const wreckPos = new THREE.Vector3(-12, 0, -10)
  {
    let found = null
    G.scene.traverse((o) => {
      if (!found && o.name && /wreck|car\b|vehic|truck|burnt|hulk/i.test(o.name)) found = o
    })
    if (found) {
      found.updateWorldMatrix(true, false)
      found.getWorldPosition(wreckPos)
      wreckPos.y = Math.max(0, wreckPos.y - 0.2)
    } else {
      const candidates = [[-12, -10], [13, -7], [-9, 13], [11, 19], [0, -14]]
      outer: for (const [cx, cz] of candidates) {
        for (const c of G.world.colliders) {
          if (cx > c.min.x - 1 && cx < c.max.x + 1 && cz > c.min.z - 1 && cz < c.max.z + 1) continue outer
        }
        wreckPos.set(cx, 0, cz)
        break
      }
    }
  }
  const fireBase = wreckPos.y + 0.35

  const fireLight = new THREE.PointLight('#ff7a2a', 0, 13, 2)
  fireLight.position.set(wreckPos.x, fireBase + 0.7, wreckPos.z)
  scene.add(fireLight)

  let tAmb = randRange(0, 100)
  let flameT = 0, smokeT = 0, emberT = 0
  let gustT = randRange(3, 7)
  let slideDustT = 0, slideTick = 0
  let muzzleSmokeCount = 0

  function spawnGust() {
    const bx = randRange(-32, 32), bz = randRange(-32, 32)
    const n = 3
    for (let i = 0; i < n; i++) {
      const q = quadsA.take()
      // offsets perpendicular to the wind so the wisps sweep as a broken front
      q.px = bx + WIND_Z * (i - 1) * randRange(2.5, 4) + randRange(-2, 2)
      q.py = randRange(0.3, 0.7)
      q.pz = bz - WIND_X * (i - 1) * randRange(2.5, 4) + randRange(-2, 2)
      const spd = randRange(3.2, 4.6)
      q.vx = WIND_X * spd; q.vz = WIND_Z * spd; q.vy = randRange(0, 0.12)
      q.size0 = randRange(2, 2.8); q.size1 = randRange(5.5, 7.5)
      q.aspect = 0.3
      q.life = randRange(2.8, 4); q.op = randRange(0.09, 0.14)
      q.fi = 0.3; q.fo = 0.55
      q.rot = 0; q.rotV = 0
      q.r = 0.84; q.g = 0.72; q.b = 0.54
      q.tile = T_WISP
    }
  }

  function feetDust(x, y, z, scale, op) {
    const q = quadsA.take()
    q.px = x + randRange(-0.25, 0.25); q.py = y + 0.08; q.pz = z + randRange(-0.25, 0.25)
    q.vx = randRange(-0.4, 0.4) + WIND_X * 0.2
    q.vy = randRange(0.4, 0.8)
    q.vz = randRange(-0.4, 0.4) + WIND_Z * 0.2
    q.drag = 2; q.grav = -0.2
    q.size0 = 0.2 * scale; q.size1 = 0.75 * scale
    q.life = randRange(0.55, 0.85); q.op = op
    q.fi = 0.1; q.fo = 0.4
    q.r = 0.64; q.g = 0.53; q.b = 0.36
    q.tile = T_DIRT; q.rotV = randRange(-1, 1)
  }

  // -------------------------------------------------------------------------
  // events
  // -------------------------------------------------------------------------
  G.events.on('fire', ({ muzzleWorld, dir }) => {
    const t = spawnTracer(
      muzzleWorld.x + dir.x, muzzleWorld.y + dir.y, muzzleWorld.z + dir.z,
      dir.x, dir.y, dir.z, 350, 400, false)
    lastPlayerTracer = t
    if (!shellEjectSeen) pendingShells++
    // faint muzzle smoke every few shots
    if (++muzzleSmokeCount % 3 === 0) {
      const q = quadsA.take()
      q.px = muzzleWorld.x; q.py = muzzleWorld.y; q.pz = muzzleWorld.z
      q.vx = dir.x * 0.6 + WIND_X * 0.15; q.vy = 0.45; q.vz = dir.z * 0.6 + WIND_Z * 0.15
      q.drag = 1.8
      q.size0 = 0.06; q.size1 = 0.5
      q.life = 1.1; q.op = 0.13
      q.fi = 0.18; q.fo = 0.45
      q.r = 0.62; q.g = 0.58; q.b = 0.52; q.tile = T_PUFF
    }
  })

  G.events.on('shellEject', (p) => {
    shellEjectSeen = true
    pendingShells = 0
    const pos = p && (p.pos || p.position || p.origin)
    const vel = p && p.vel
    if (pos && pos.isVector3) {
      if (vel && vel.isVector3) spawnShellAt(pos.x, pos.y, pos.z, vel.x, vel.y, vel.z)
      else {
        _v2.set(1, 0, 0).applyQuaternion(G.camera.quaternion)
        spawnShellAt(pos.x, pos.y, pos.z,
          _v2.x * 1.8 + randRange(-0.2, 0.2), 1.8, _v2.z * 1.8 + randRange(-0.2, 0.2))
      }
    } else spawnShellFromCamera()
  })

  G.events.on('hit', ({ point, normal, surface }) => {
    // stop the just-fired tracer exactly at the impact point
    if (lastPlayerTracer && lastPlayerTracer.alive && lastPlayerTracer.traveled === 0) {
      _v1.set(lastPlayerTracer.sx, lastPlayerTracer.sy, lastPlayerTracer.sz)
      lastPlayerTracer.maxDist = Math.max(0.5, point.distanceTo(_v1) - 0.05)
    }
    impactFX(point, normal, surface)
  })

  G.events.on('enemyHit', ({ point, part }) => {
    if (lastPlayerTracer && lastPlayerTracer.alive && lastPlayerTracer.traveled === 0) {
      _v1.set(lastPlayerTracer.sx, lastPlayerTracer.sy, lastPlayerTracer.sz)
      lastPlayerTracer.maxDist = Math.max(0.5, point.distanceTo(_v1) - 0.05)
    }
    _v1.copy(point).sub(G.camera.position).normalize()
    bloodFX(point.x, point.y, point.z, _v1.x, _v1.y, _v1.z, part === 'head')
  })

  G.events.on('enemyKilled', ({ pos }) => {
    _v1.set(pos.x, pos.y + 1.1, pos.z).sub(G.camera.position).normalize()
    bloodFX(pos.x, pos.y + 1.1, pos.z, _v1.x, _v1.y, _v1.z, true)
  })

  G.events.on('enemyFire', ({ from, to, hit }) => {
    // enemies already fold miss deviation + fly-past extension into `to`
    _v1.copy(to).sub(from)
    let dist = _v1.length()
    _v1.multiplyScalar(1 / Math.max(0.001, dist))
    if (hit) dist = Math.max(0.5, dist - 0.4) // stop just short of the camera
    spawnTracer(from.x, from.y, from.z, _v1.x, _v1.y, _v1.z, 290, dist, true)

    // enemies render their own flash sprite + light — we only add faint
    // muzzle smoke and a couple of ember sparks so it doesn't double up
    const mx = from.x + _v1.x * 0.3, my = from.y + _v1.y * 0.3, mz = from.z + _v1.z * 0.3
    const q = quadsA.take()
    q.px = mx; q.py = my; q.pz = mz
    q.vx = _v1.x * 0.5 + WIND_X * 0.15; q.vy = 0.4; q.vz = _v1.z * 0.5 + WIND_Z * 0.15
    q.drag = 1.8
    q.size0 = 0.08; q.size1 = 0.42
    q.life = 0.85; q.op = 0.12
    q.fi = 0.15; q.fo = 0.45
    q.r = 0.62; q.g = 0.58; q.b = 0.52; q.tile = T_PUFF
    for (let i = 0; i < 2; i++) {
      const p = ptsB.take()
      p.px = mx; p.py = my; p.pz = mz
      p.vx = _v1.x * randRange(1, 2.4) + randRange(-0.8, 0.8)
      p.vy = randRange(-0.3, 0.9)
      p.vz = _v1.z * randRange(1, 2.4) + randRange(-0.8, 0.8)
      p.grav = -7; p.life = randRange(0.1, 0.2)
      p.size0 = 0.014; p.size1 = 0.006
      p.r = 1; p.g = 0.75; p.b = 0.4; p.op = 0.9; p.tile = T_SPARK
    }
  })

  G.events.on('slide', () => {
    slideDustT = 0.55
    slideTick = 0
    if (G.player) for (let i = 0; i < 4; i++) feetDust(G.player.pos.x, G.player.pos.y, G.player.pos.z, 1, 0.3)
  })

  G.events.on('land', (p) => {
    if (!G.player) return
    const f = clamp(((p && p.force) || 0.06) / 0.15, 0.3, 1.2)
    const n = Math.round(2 + f * 3)
    for (let i = 0; i < n; i++) feetDust(G.player.pos.x, G.player.pos.y, G.player.pos.z, f, 0.22 + f * 0.12)
    chipBurst(G.player.pos.x, G.player.pos.y + 0.05, G.player.pos.z, 0, 1, 0, SURF.sand.chip, Math.round(3 * f), 1.6)
  })

  G.events.on('gameReset', () => {
    segs.clear()
    shells.clear()
    ptsA.clear()
    ptsB.clear()
    lastPlayerTracer = null
    pendingShells = 0
  })

  // -------------------------------------------------------------------------
  return {
    update(dt) {
      if (G.photoFrozen) return
      tAmb += dt

      // point-size scale tracks fov (ADS zoom) + framebuffer height
      const uScale = G.renderer.domElement.height * 0.5 * G.camera.projectionMatrix.elements[5]
      ptsA.material.uniforms.uScale.value = uScale
      ptsB.material.uniforms.uScale.value = uScale
      motes.material.uniforms.uScale.value = uScale
      motes.material.uniforms.uTime.value = tAmb

      // --- burning wreck: flame tongues, smoke column, embers, flicker light
      flameT -= dt
      if (flameT <= 0) {
        flameT = 0.075
        const q = quadsB.take()
        q.px = wreckPos.x + randRange(-0.35, 0.35)
        q.py = fireBase + randRange(0, 0.2)
        q.pz = wreckPos.z + randRange(-0.35, 0.35)
        q.vy = randRange(1, 1.6); q.vx = WIND_X * 0.2; q.vz = WIND_Z * 0.2
        q.size0 = randRange(0.42, 0.6); q.size1 = 0.12
        q.life = randRange(0.35, 0.55); q.op = randRange(0.5, 0.8)
        q.fi = 0.15; q.fo = 0.45
        q.r = 1; q.g = randRange(0.55, 0.75); q.b = 0.22
        q.tile = T_FLAME; q.rotV = randRange(-1.5, 1.5)
      }
      smokeT -= dt
      if (smokeT <= 0) {
        smokeT = 0.3
        const q = quadsA.take()
        q.px = wreckPos.x + randRange(-0.3, 0.3)
        q.py = fireBase + 0.7
        q.pz = wreckPos.z + randRange(-0.3, 0.3)
        q.vy = randRange(1.1, 1.7)
        q.vx = WIND_X * randRange(0.3, 0.6); q.vz = WIND_Z * randRange(0.3, 0.6)
        q.size0 = randRange(0.6, 0.9); q.size1 = randRange(2.4, 3.2)
        q.life = randRange(3, 4.5); q.op = randRange(0.24, 0.34)
        q.fi = 0.12; q.fo = 0.5
        const shade = randRange(0.09, 0.16)
        q.r = shade; q.g = shade * 0.97; q.b = shade * 0.94
        q.tile = T_PUFF; q.rotV = randRange(-0.5, 0.5)
      }
      emberT -= dt
      if (emberT <= 0) {
        emberT = randRange(0.3, 0.7)
        const p = ptsB.take()
        p.px = wreckPos.x + randRange(-0.3, 0.3)
        p.py = fireBase + randRange(0.1, 0.4)
        p.pz = wreckPos.z + randRange(-0.3, 0.3)
        p.vx = WIND_X * randRange(0.4, 1) + randRange(-0.4, 0.4)
        p.vy = randRange(1.6, 3)
        p.vz = WIND_Z * randRange(0.4, 1) + randRange(-0.4, 0.4)
        p.grav = -0.6; p.drag = 0.8
        p.life = randRange(0.8, 1.5)
        p.size0 = 0.016; p.size1 = 0.005
        p.r = 1; p.g = 0.55; p.b = 0.2; p.op = 0.95; p.tile = T_SPARK
      }
      fireLight.intensity = 11 + Math.sin(tAmb * 11.3) * 2.6 + Math.sin(tAmb * 23.7) * 1.7 + Math.sin(tAmb * 5.1) * 1.2

      // --- occasional wind gust sweeping sand wisps across open ground
      gustT -= dt
      if (gustT <= 0) {
        gustT = randRange(5, 11)
        spawnGust()
      }

      // --- slide dust trail
      if (slideDustT > 0 && G.player) {
        slideDustT -= dt
        slideTick -= dt
        if (slideTick <= 0) {
          slideTick = 0.06
          feetDust(G.player.pos.x, G.player.pos.y, G.player.pos.z, 0.9, 0.28)
        }
      }

      // --- shell fallback (only when weapons never emitted 'shellEject')
      while (pendingShells > 0) { pendingShells--; spawnShellFromCamera() }

      // --- simulate + upload
      segs.update(dt)
      shells.update(dt)
      quadsA.update(dt)
      quadsB.update(dt)
      ptsA.update(dt)
      ptsB.update(dt)
    },
  }
}
