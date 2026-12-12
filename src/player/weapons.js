import * as THREE from 'three'
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js'
import { damp, lerp, randRange, clamp } from '../core/utils.js'

// Weapon system: M4-class rifle viewmodel (in G.vmScene), gloved hands,
// procedural timeline animation, hitscan firing, ADS, staged reload.
// Emits: 'fire' {origin,dir,muzzleWorld}, 'hit' {point,normal,object,surface},
//        'enemyHit' {enemy,part,dmg,point}, 'reloadStart', 'reloadEnd',
//        'ammoChange' {mag,reserve}, 'adsChange' {frac},
//        'shellEject' {pos,vel} (world-space casing spawn, optional for fx)

// ---------- procedural textures ----------
function makeTex(w, h, draw) {
  const c = document.createElement('canvas')
  c.width = w; c.height = h
  draw(c.getContext('2d'), w, h)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}

// fine noise for polymer / fabric bump
function grainTexture() {
  return makeTex(96, 96, (ctx, w, h) => {
    const img = ctx.createImageData(w, h)
    for (let i = 0; i < img.data.length; i += 4) {
      const v = 118 + Math.random() * 36 | 0
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v
      img.data[i + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
  })
}

// height-field canvas -> tangent-space normal map (Sobel). Cloth and glove
// relief has to come from a normal map: a bump map on a 2cm-radius capsule is
// optically zero, which is what turned the forearm into a featureless tube.
function normalTex(size, drawHeight, strength = 2.4) {
  const c = document.createElement('canvas')
  c.width = c.height = size
  const ctx = c.getContext('2d')
  drawHeight(ctx, size, size)
  const src = ctx.getImageData(0, 0, size, size).data
  const out = ctx.createImageData(size, size)
  const at = (x, y) =>
    src[((((y % size) + size) % size) * size + (((x % size) + size) % size)) * 4] / 255
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (at(x + 1, y) - at(x - 1, y)) * strength
      const dy = (at(x, y + 1) - at(x, y - 1)) * strength
      const l = Math.hypot(dx, dy, 1)
      const i = (y * size + x) * 4
      out.data[i] = (-dx / l * 0.5 + 0.5) * 255
      out.data[i + 1] = (dy / l * 0.5 + 0.5) * 255
      out.data[i + 2] = (1 / l * 0.5 + 0.5) * 255
      out.data[i + 3] = 255
    }
  }
  ctx.putImageData(out, 0, 0)
  const t = new THREE.CanvasTexture(c)
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  return t
}

// ripstop: fine warp/weft threads with the coarser reinforcement grid on top
function weaveHeight(ctx, w, h) {
  ctx.fillStyle = '#808080'
  ctx.fillRect(0, 0, w, h)
  for (let y = 0; y < h; y += 4) {
    ctx.fillStyle = 'rgba(255,255,255,0.45)'
    ctx.fillRect(0, y, w, 2)
  }
  for (let x = 0; x < w; x += 4) {
    ctx.fillStyle = 'rgba(0,0,0,0.30)'
    ctx.fillRect(x, 0, 2, h)
  }
  for (let y = 0; y < h; y += 24) {
    ctx.fillStyle = 'rgba(255,255,255,0.8)'
    ctx.fillRect(0, y, w, 3)
  }
  for (let x = 0; x < w; x += 24) {
    ctx.fillStyle = 'rgba(255,255,255,0.8)'
    ctx.fillRect(x, 0, 3, h)
  }
}

// glove: raised knuckle-pad panels + stitched seam lines
function gloveHeight(ctx, w, h) {
  ctx.fillStyle = '#6e6e6e'
  ctx.fillRect(0, 0, w, h)
  for (let i = 0; i < 5; i++) {
    const x = 10 + i * 25, y = 30
    const g = ctx.createRadialGradient(x + 9, y + 9, 1, x + 9, y + 9, 14)
    g.addColorStop(0, 'rgba(255,255,255,0.9)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(x - 5, y - 5, 28, 28)
  }
  ctx.strokeStyle = 'rgba(24,24,24,0.9)'
  ctx.lineWidth = 2
  ctx.setLineDash([3, 4])
  for (const y of [16, 62, 98]) {
    ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke()
  }
  ctx.setLineDash([])
  for (let i = 0; i < 900; i++) {
    ctx.fillStyle = Math.random() < 0.5 ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.07)'
    ctx.fillRect(Math.random() * w, Math.random() * h, 1, 1)
  }
}

// roughness map: base wear blotches + thin polished scratch streaks
function scratchTexture() {
  return makeTex(256, 256, (ctx, w, h) => {
    ctx.fillStyle = '#d8d8d8'
    ctx.fillRect(0, 0, w, h)
    for (let i = 0; i < 60; i++) { // soft blotches
      ctx.fillStyle = Math.random() < 0.5 ? 'rgba(200,200,200,0.25)' : 'rgba(240,240,240,0.25)'
      const r = randRange(8, 40)
      ctx.beginPath()
      ctx.arc(Math.random() * w, Math.random() * h, r, 0, Math.PI * 2)
      ctx.fill()
    }
    for (let i = 0; i < 90; i++) { // polished scratches (darker = smoother)
      const g = 90 + Math.random() * 70 | 0
      ctx.strokeStyle = `rgba(${g},${g},${g},${randRange(0.25, 0.7)})`
      ctx.lineWidth = Math.random() < 0.8 ? 1 : 2
      const x = Math.random() * w, y = Math.random() * h
      const a = Math.random() * Math.PI, l = randRange(6, 46)
      ctx.beginPath()
      ctx.moveTo(x, y)
      ctx.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l)
      ctx.stroke()
    }
    for (let i = 0; i < 14; i++) { // bright rough nicks
      ctx.fillStyle = 'rgba(255,255,255,0.8)'
      ctx.fillRect(Math.random() * w, Math.random() * h, 2, 2)
    }
  })
}

// suppressor body: dark with heat-discoloration band near the rear + weld rings
function suppressorTexture() {
  return makeTex(64, 256, (ctx, w, h) => {
    ctx.fillStyle = '#191a1d'
    ctx.fillRect(0, 0, w, h)
    // canvas top = v=1 = rear (blast chamber): straw -> blue -> purple heat band
    const bands = [
      [10, 34, 'rgba(146,104,52,0.55)'],   // straw
      [30, 58, 'rgba(66,92,138,0.50)'],    // blue
      [52, 78, 'rgba(104,70,120,0.38)'],   // purple
    ]
    for (const [y0, y1, col] of bands) {
      const g = ctx.createLinearGradient(0, y0, 0, y1)
      g.addColorStop(0, 'rgba(0,0,0,0)')
      g.addColorStop(0.5, col)
      g.addColorStop(1, 'rgba(0,0,0,0)')
      ctx.fillStyle = g
      ctx.fillRect(0, y0, w, y1 - y0)
    }
    for (let y = 24; y < h; y += 38) { // faint baffle weld rings
      ctx.fillStyle = 'rgba(120,124,130,0.16)'
      ctx.fillRect(0, y, w, 2)
    }
    for (let i = 0; i < 220; i++) { // vertical heat streak noise
      ctx.fillStyle = `rgba(${140 + Math.random() * 60 | 0},${120 + Math.random() * 40 | 0},90,${Math.random() * 0.06})`
      ctx.fillRect(Math.random() * w, Math.random() * h, 1, randRange(4, 20))
    }
  })
}

// Picatinny recoil grooves, as MAPS rather than geometry. Real slots are 5.35mm
// cuts on a 10.2mm pitch: at 1600x900 that is 3-6px on screen, so built as
// standing ribs they clip to pure white on top and pure black on the front face
// and the rail turns into an aliased comb of xylophone teeth across the middle
// of the frame. Baked into an albedo + normal map they mip down to shading
// detail, which is what a rail is supposed to be at this screen size. Slot depth
// and width are jittered per tile so the repeat never reads as a perfect comb.
const RAIL_SLOTS = 5          // slots per texture tile
const RAIL_PITCH = 0.0102     // metres between slots
const slotFrac = (i) => 0.44 + (i % 2) * 0.06

function railHeight(ctx, w, h) {
  ctx.fillStyle = '#9c9c9c'
  ctx.fillRect(0, 0, w, h)
  const cell = h / RAIL_SLOTS
  for (let i = 0; i < RAIL_SLOTS; i++) {
    const y = i * cell
    const sw = cell * slotFrac(i)
    const v = 44 + (i % 3) * 9
    const g = ctx.createLinearGradient(0, y, 0, y + sw)
    g.addColorStop(0, '#9c9c9c')
    g.addColorStop(0.24, `rgb(${v},${v},${v})`)
    g.addColorStop(0.76, `rgb(${v},${v},${v})`)
    g.addColorStop(1, '#9c9c9c')
    ctx.fillStyle = g
    ctx.fillRect(0, y, w, sw)
  }
}

function railTexture() {
  return makeTex(32, 128, (ctx, w, h) => {
    ctx.fillStyle = '#4b4e53'
    ctx.fillRect(0, 0, w, h)
    const cell = h / RAIL_SLOTS
    for (let i = 0; i < RAIL_SLOTS; i++) {
      const sw = cell * slotFrac(i)
      ctx.fillStyle = `rgba(13,14,16,${0.8 + (i % 3) * 0.05})`
      ctx.fillRect(0, i * cell, w, sw)
      // worn rib shoulder catching the key — the one bright accent per slot
      ctx.fillStyle = 'rgba(196,201,210,0.16)'
      ctx.fillRect(0, i * cell + sw, w, 1.5)
    }
    for (let i = 0; i < 200; i++) { // handling wear on the flats
      ctx.fillStyle = Math.random() < 0.5 ? 'rgba(150,155,162,0.10)' : 'rgba(0,0,0,0.10)'
      ctx.fillRect(Math.random() * w, Math.random() * h, 1, 1)
    }
  })
}

// star-shaped muzzle flash sprite (additive; black stays invisible)
function flashTexture() {
  return makeTex(128, 128, (ctx, w, h) => {
    ctx.fillStyle = '#000'
    ctx.fillRect(0, 0, w, h)
    const cx = w / 2, cy = h / 2
    ctx.translate(cx, cy)
    for (let i = 0; i < 7; i++) { // spikes
      ctx.rotate(Math.PI * 2 / 7)
      const g = ctx.createLinearGradient(0, 0, 60, 0)
      g.addColorStop(0, 'rgba(255,240,200,0.95)')
      g.addColorStop(0.4, 'rgba(255,180,90,0.5)')
      g.addColorStop(1, 'rgba(255,120,40,0)')
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.moveTo(0, -5)
      ctx.lineTo(62, 0)
      ctx.lineTo(0, 5)
      ctx.fill()
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, 26)
    core.addColorStop(0, 'rgba(255,255,240,1)')
    core.addColorStop(0.5, 'rgba(255,200,120,0.75)')
    core.addColorStop(1, 'rgba(255,140,50,0)')
    ctx.fillStyle = core
    ctx.beginPath()
    ctx.arc(cx, cy, 26, 0, Math.PI * 2)
    ctx.fill()
  })
}

// soft round puff with real alpha (normal blending)
function smokeTexture() {
  return makeTex(64, 64, (ctx, w, h) => {
    const g = ctx.createRadialGradient(w / 2, h / 2, 2, w / 2, h / 2, w / 2)
    g.addColorStop(0, 'rgba(235,232,228,0.5)')
    g.addColorStop(0.55, 'rgba(225,222,218,0.22)')
    g.addColorStop(1, 'rgba(220,218,215,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, w, h)
  })
}

// ---------- easing ----------
const smoothT = (t) => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t)
const easeInC = (t) => t * t * t
const easeOutC = (t) => { const u = 1 - t; return 1 - u * u * u }
const ph = (t, a, b) => clamp((t - a) / (b - a), 0, 1)

const HPI = Math.PI / 2
const UP = new THREE.Vector3(0, 1, 0)

export function initWeapons(G) {
  const W = {
    mag: 30, magSize: 30, reserve: 150,
    firing: false, reloading: false,
    rpm: 750,
    dmgBody: 26, dmgHead: 65,
    ads: false,
    reserveMax: 240,
  }
  G.weapons = W

  // --- ammo economy. A run used to have exactly 180 rounds and no way to
  // get more, so the gun ran dry around wave 2-3. Each kill now scavenges a
  // few rounds and every wave clear tops the reserve back up to the starting
  // load, capped at reserveMax.
  const START_RESERVE = 150
  const KILL_AMMO = 12
  W.addReserve = (n) => {
    const add = Math.max(0, Math.min(n, W.reserveMax - W.reserve))
    if (add <= 0) return 0
    W.reserve += add
    G.events.emit('ammoChange', { mag: W.mag, reserve: W.reserve })
    G.events.emit('ammoPickup', { amount: add, reserve: W.reserve })
    return add
  }
  G.events.on('enemyKilled', () => { W.addReserve(KILL_AMMO) })
  G.events.on('waveClear', () => {
    W.addReserve(Math.max(0, START_RESERVE - W.reserve))
  })

  // --- viewmodel lighting: warm sun key (sun sits front-right in the sky),
  //     cool sky fill from the left, subtle warm rim from behind the barrel.
  // Key stays well under 1.5: at 2.5 the diffuse cloth clipped to white while
  // the metals stayed black — a ~10-stop viewmodel. Form comes from the IBL.
  const vmKey = new THREE.DirectionalLight('#ffd9a4', 1.25)
  vmKey.position.set(0.6, 0.85, -0.35)
  const vmFill = new THREE.DirectionalLight('#8fa9cc', 0.4)
  vmFill.position.set(-0.7, 0.25, 0.55)
  const vmRim = new THREE.DirectionalLight('#ffefd0', 0.55)
  vmRim.position.set(0.12, 0.4, -1.0)
  const vmHemi = new THREE.HemisphereLight('#a8bcd8', '#6d5a42', 0.35)
  // Warm ground bounce from below-left. Without it the receiver's underside and
  // the magazine fall to literal 0,0,0 — a black void on the hero asset is the
  // clearest "no IBL" tell there is.
  const vmBounce = new THREE.DirectionalLight('#c28f57', 0.32)
  vmBounce.position.set(-0.4, -0.9, 0.3)
  G.vmScene.add(vmKey, vmFill, vmRim, vmHemi, vmBounce)

  // tiny procedural golden-hour equirect -> PMREM environment so the anodized
  // metals actually read (specular metals are near-black without an env map)
  {
    const envTex = makeTex(512, 256, (ctx, w, h) => {
      const sky = ctx.createLinearGradient(0, 0, 0, h * 0.55)
      sky.addColorStop(0, '#7f9cc4')
      sky.addColorStop(0.7, '#e8b06a')
      sky.addColorStop(1, '#ffcf8a')
      ctx.fillStyle = sky
      ctx.fillRect(0, 0, w, h * 0.55)
      const gnd = ctx.createLinearGradient(0, h * 0.55, 0, h)
      gnd.addColorStop(0, '#8a6a44')
      gnd.addColorStop(1, '#40311f')
      ctx.fillStyle = gnd
      ctx.fillRect(0, h * 0.55, w, h * 0.45)
      // bright horizon band: what a real anodized receiver actually reflects
      const hz = ctx.createLinearGradient(0, h * 0.47, 0, h * 0.6)
      hz.addColorStop(0, 'rgba(255,214,150,0)')
      hz.addColorStop(0.5, 'rgba(255,226,176,0.85)')
      hz.addColorStop(1, 'rgba(255,200,130,0)')
      ctx.fillStyle = hz
      ctx.fillRect(0, h * 0.47, w, h * 0.13)
      const sr = w * 0.08
      const sun = ctx.createRadialGradient(w * 0.68, h * 0.45, 1, w * 0.68, h * 0.45, sr)
      sun.addColorStop(0, 'rgba(255,244,214,1)')
      sun.addColorStop(0.4, 'rgba(255,210,130,0.75)')
      sun.addColorStop(1, 'rgba(255,190,110,0)')
      ctx.fillStyle = sun
      ctx.beginPath()
      ctx.arc(w * 0.68, h * 0.45, sr, 0, Math.PI * 2)
      ctx.fill()
    })
    envTex.mapping = THREE.EquirectangularReflectionMapping
    envTex.colorSpace = THREE.SRGBColorSpace
    const pmrem = new THREE.PMREMGenerator(G.renderer)
    G.vmScene.environment = pmrem.fromEquirectangular(envTex).texture
    G.vmScene.environmentIntensity = 1.45
    pmrem.dispose()
    envTex.dispose()
  }

  // --- materials
  const grain = grainTexture()
  const scratch = scratchTexture()
  scratch.repeat.set(2, 1)
  const grain2 = grain.clone()
  grain2.repeat.set(3, 3)

  const weaveN = normalTex(128, weaveHeight, 2.2)
  weaveN.repeat.set(5, 5)
  const gloveN = normalTex(128, gloveHeight, 2.0)
  gloveN.repeat.set(2, 2)

  // Anodized aluminium is not a mirror. metalness ~0.55 + a lifted albedo keeps
  // the receiver reading as shadowed metal instead of collapsing to black.
  const mDark = new THREE.MeshStandardMaterial({
    color: '#33363a', roughness: 0.46, metalness: 0.55,
    roughnessMap: scratch, bumpMap: grain, bumpScale: 0.0002,
  })
  const mMid = new THREE.MeshStandardMaterial({
    color: '#3b3f44', roughness: 0.4, metalness: 0.62, roughnessMap: scratch,
  })
  const mLight = new THREE.MeshStandardMaterial({
    color: '#8d939a', roughness: 0.3, metalness: 0.88, roughnessMap: scratch,
  })
  const mPoly = new THREE.MeshStandardMaterial({
    color: '#34373a', roughness: 0.88, metalness: 0.04,
    bumpMap: grain2, bumpScale: 0.0007,
  })
  const mPolyD = new THREE.MeshStandardMaterial({
    color: '#26282b', roughness: 0.9, metalness: 0.03,
    bumpMap: grain2, bumpScale: 0.0006,
  })
  const mMag = new THREE.MeshStandardMaterial({
    color: '#2b2d2f', roughness: 0.82, metalness: 0.05,
    bumpMap: grain2, bumpScale: 0.0005,
  })
  const mSup = new THREE.MeshStandardMaterial({
    color: '#ffffff', map: suppressorTexture(),
    roughness: 0.52, metalness: 0.8, roughnessMap: scratch,
  })
  // Rail: own bucket so the slot maps can be tiled along the rail axis.
  // cboxG side-wall UVs are (x|y, 1-z) * 6, so v runs 6 units per metre; a
  // repeat of 1/(6 * RAIL_SLOTS * RAIL_PITCH) lands one slot every RAIL_PITCH
  // metres whatever length the rail body is.
  const mRail = (() => {
    const rep = 1 / (6 * RAIL_SLOTS * RAIL_PITCH)
    const c = railTexture()
    c.colorSpace = THREE.SRGBColorSpace
    c.repeat.set(1, rep)
    c.anisotropy = Math.min(8, G.renderer.capabilities.getMaxAnisotropy())
    const n = normalTex(128, railHeight, 1.1)
    n.repeat.set(1, rep)
    n.anisotropy = c.anisotropy
    return new THREE.MeshStandardMaterial({
      map: c, normalMap: n, normalScale: new THREE.Vector2(0.55, 0.55),
      roughness: 0.55, metalness: 0.62, roughnessMap: scratch,
    })
  })()
  // glove splits in two: rough fabric back / knuckle pads, and a darker
  // low-roughness synthetic palm + fingertips, so the hand has internal contrast
  const mGlove = new THREE.MeshStandardMaterial({
    color: '#4c4e3b', roughness: 0.92, metalness: 0,
    normalMap: gloveN, normalScale: new THREE.Vector2(0.85, 0.85),
  })
  const mPalm = new THREE.MeshStandardMaterial({
    color: '#2c2b26', roughness: 0.55, metalness: 0.06,
    normalMap: gloveN, normalScale: new THREE.Vector2(0.5, 0.5),
  })
  const mSleeve = new THREE.MeshStandardMaterial({
    color: '#6b5c3c', roughness: 0.95, metalness: 0,
    normalMap: weaveN, normalScale: new THREE.Vector2(0.6, 0.6),
  })
  const mBrass = new THREE.MeshStandardMaterial({ color: '#c9a24b', metalness: 1, roughness: 0.35 })
  // Coated glass: the env reflection is what makes a lens read as glass instead
  // of a painted disc. Dialled back from 2.4 though — at that strength the front
  // element mirrored the sky into a flat pale disc that read as a sticker rather
  // than something you look through.
  const mLensF = new THREE.MeshPhysicalMaterial({
    color: '#79b6ae', transparent: true, opacity: 0.4, roughness: 0.02,
    metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, ior: 1.52,
    envMapIntensity: 1.6, side: THREE.DoubleSide, depthWrite: false,
  })
  const mLensR = new THREE.MeshPhysicalMaterial({
    color: '#5d8b85', transparent: true, opacity: 0.44, roughness: 0.02,
    metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, ior: 1.52,
    envMapIntensity: 1.3, side: THREE.DoubleSide, depthWrite: false,
  })

  // --- geometry builders (init-time only)
  const bq = new THREE.Quaternion()
  const bv = new THREE.Vector3()
  function boxG(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.BoxGeometry(w, h, d)
    if (ry) g.rotateY(ry)
    if (rx) g.rotateX(rx)
    if (rz) g.rotateZ(rz)
    g.translate(x, y, z)
    return g
  }
  // Chamfered box. Production weapon art bevels every machined edge 0.3-1mm so
  // the edge catches a soft rolling highlight; a raw BoxGeometry corner reads as
  // an aliased hairline and is the fastest "blockout" tell there is. Built as a
  // chamfered-rect extrusion, re-indexed so it merges with the box/cyl buckets.
  function cboxG(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0, bev = 0.0009) {
    // ExtrudeGeometry's bevel grows outward from the shape, so pre-shrink the
    // profile by the chamfer to land on the requested outer dimensions.
    const b = Math.min(bev, w * 0.2, h * 0.2, d * 0.2)
    const hw = w / 2 - b, hh = h / 2 - b
    const s = new THREE.Shape()
    s.moveTo(-hw + b, -hh)
    s.lineTo(hw - b, -hh)
    s.quadraticCurveTo(hw, -hh, hw, -hh + b)
    s.lineTo(hw, hh - b)
    s.quadraticCurveTo(hw, hh, hw - b, hh)
    s.lineTo(-hw + b, hh)
    s.quadraticCurveTo(-hw, hh, -hw, hh - b)
    s.lineTo(-hw, -hh + b)
    s.quadraticCurveTo(-hw, -hh, -hw + b, -hh)
    let g = new THREE.ExtrudeGeometry(s, {
      depth: d - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b,
      bevelSegments: 1, curveSegments: 1, steps: 1,
    })
    g.translate(0, 0, -(d / 2 - b))
    // ExtrudeGeometry emits world-unit UVs; rescale to the same texel density
    // the box parts use so the shared scratch/grain maps still read.
    const uv = g.attributes.uv
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 6, uv.getY(i) * 6)
    g = mergeVertices(g)
    if (ry) g.rotateY(ry)
    if (rx) g.rotateX(rx)
    if (rz) g.rotateZ(rz)
    g.translate(x, y, z)
    return g
  }
  function cylG(r1, r2, h, seg, x, y, z, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.CylinderGeometry(r1, r2, h, seg)
    if (ry) g.rotateY(ry)
    if (rx) g.rotateX(rx)
    if (rz) g.rotateZ(rz)
    g.translate(x, y, z)
    return g
  }
  function capG(ax, ay, az, bx, by, bz, r) {
    const dx = bx - ax, dy = by - ay, dz = bz - az
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const g = new THREE.CapsuleGeometry(r, len, 4, 10)
    bq.setFromUnitVectors(UP, bv.set(dx / len, dy / len, dz / len))
    g.applyQuaternion(bq)
    g.translate((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2)
    return g
  }
  function sphG(r, x, y, z) {
    const g = new THREE.SphereGeometry(r, 10, 8)
    g.translate(x, y, z)
    return g
  }
  function bake(list, mat, parent) {
    const m = new THREE.Mesh(mergeGeometries(list), mat)
    parent.add(m)
    return m
  }

  // ================= rifle build (gun local: -Z muzzle, +Y up, +X right) ====
  const rig = new THREE.Group()
  const gun = new THREE.Group()
  rig.add(gun)
  G.vmScene.add(rig)

  const SIGHT_H = 0.088             // optic axis height == -ADS.pos.y
  const MUZ = new THREE.Vector3(0, 0.02, -0.662)
  const PORT = new THREE.Vector3(0.028, 0.030, -0.045)

  const dark = [], mid = [], light = [], poly = [], polyD = [], sup = [], rail = []
  const gloveR = [], palmR = [], sleeveR = []

  // upper receiver
  dark.push(cboxG(0.046, 0.052, 0.31, 0, 0.024, -0.01, 0, 0, 0, 0.0014))
  // lower receiver
  dark.push(cboxG(0.044, 0.048, 0.185, 0, -0.019, 0.04, 0, 0, 0, 0.0014))
  // magwell + flared lip
  dark.push(cboxG(0.05, 0.04, 0.062, 0, -0.045, -0.03, 0, 0, 0, 0.0012))
  mid.push(cboxG(0.054, 0.01, 0.066, 0, -0.062, -0.03, 0, 0, 0, 0.001))
  // Top rail: ONE continuous chamfered body, slots in the maps (see mRail).
  // Shortened from 0.5m to 0.385m — the old body ran from past the gas block all
  // the way back over the charging handle and into the buffer tube, which is not
  // a place any M4-pattern rifle has rail, and it buried the charging handle.
  rail.push(cboxG(0.036, 0.011, 0.385, 0, 0.0555, -0.1725, 0, 0, 0, 0.0011))
  // ejection port: recess, open door, brass deflector, forward assist
  dark.push(boxG(0.002, 0.024, 0.055, 0.0225, 0.024, -0.045))
  dark.push(boxG(0.0015, 0.026, 0.056, 0.03, 0.012, -0.045, 0, 0, -1.35))
  mid.push(boxG(0.006, 0.02, 0.012, 0.026, 0.024, -0.012, 0, 0.4, 0))
  mid.push(cylG(0.007, 0.007, 0.01, 10, 0.026, 0.024, 0.02, 0, 0, HPI))
  // charging handle: T-bar + shaft + latch
  dark.push(boxG(0.05, 0.008, 0.014, 0, 0.0515, 0.128))
  dark.push(boxG(0.012, 0.007, 0.05, 0, 0.0515, 0.1))
  dark.push(boxG(0.01, 0.006, 0.012, -0.028, 0.0515, 0.126))
  // fire selector (left), mag release (right), bolt catch (left)
  mid.push(cylG(0.006, 0.006, 0.006, 10, -0.0235, 0.008, 0.055, 0, 0, HPI))
  light.push(boxG(0.004, 0.007, 0.025, -0.026, 0.01, 0.043))
  light.push(cylG(0.005, 0.005, 0.005, 8, 0.0235, 0.005, -0.005, 0, 0, HPI))
  mid.push(boxG(0.004, 0.018, 0.014, -0.0235, 0.01, -0.01))
  // trigger guard + trigger
  dark.push(boxG(0.007, 0.004, 0.055, 0, -0.052, 0.048))
  dark.push(boxG(0.007, 0.014, 0.004, 0, -0.046, 0.022))
  light.push(boxG(0.005, 0.02, 0.006, 0, -0.04, 0.047, 0.25, 0, 0))
  // pistol grip: raked body + backstrap curve + base plug
  poly.push(cboxG(0.03, 0.092, 0.04, 0, -0.084, 0.094, -0.42, 0, 0, 0.0022))
  poly.push(capG(0, -0.045, 0.093, 0, -0.125, 0.13, 0.012))
  polyD.push(cboxG(0.028, 0.006, 0.038, 0, -0.128, 0.112, -0.42, 0, 0, 0.001))
  // buffer tube + castle nut + collapsible stock: slim CTR-style body with a
  // sloped underside wedge, cheek riser over the tube, butt pad, release lever
  mid.push(cylG(0.0145, 0.0145, 0.15, 12, 0, 0.018, 0.2, HPI, 0, 0))
  dark.push(cylG(0.017, 0.017, 0.008, 12, 0, 0.018, 0.132, HPI, 0, 0))
  poly.push(cboxG(0.034, 0.044, 0.095, 0, 0.002, 0.288, 0, 0, 0, 0.0022))
  poly.push(cboxG(0.03, 0.034, 0.045, 0, -0.021, 0.312, -0.42, 0, 0, 0.002))  // sloped toe
  poly.push(cboxG(0.028, 0.014, 0.07, 0, 0.031, 0.29, 0, 0, 0, 0.0018))       // cheek riser
  polyD.push(cboxG(0.038, 0.062, 0.011, 0, -0.006, 0.338, 0.06, 0, 0, 0.0022)) // butt pad
  polyD.push(boxG(0.02, 0.009, 0.028, 0, -0.024, 0.272))               // release lever
  // sling swivel loop on left of stock
  const sling = new THREE.TorusGeometry(0.0075, 0.0018, 6, 12)
  sling.rotateY(HPI)
  sling.translate(-0.02, 0, 0.3)
  mid.push(sling)
  // handguard: octagonal free-float tube + front cap + M-LOK slot insets
  mid.push(cylG(0.027, 0.027, 0.2, 8, 0, 0.02, -0.275, HPI, Math.PI / 8, 0))
  dark.push(cylG(0.0275, 0.0275, 0.008, 8, 0, 0.02, -0.376, HPI, Math.PI / 8, 0))
  light.push(cylG(0.0278, 0.0278, 0.002, 8, 0, 0.02, -0.377, HPI, Math.PI / 8, 0))
  for (const zx of [-0.22, -0.275, -0.33]) {
    polyD.push(boxG(0.002, 0.01, 0.045, 0.0272, 0.02, zx))
    polyD.push(boxG(0.002, 0.01, 0.045, -0.0272, 0.02, zx))
  }
  // barrel, gas block, gas tube
  mid.push(cylG(0.0085, 0.0085, 0.105, 12, 0, 0.02, -0.4275, HPI, 0, 0))
  dark.push(boxG(0.02, 0.026, 0.024, 0, 0.03, -0.4))
  mid.push(cylG(0.0028, 0.0028, 0.22, 8, 0, 0.0345, -0.28, HPI, 0, 0))
  // front sight block on the gas block: tower + post + protective ears
  dark.push(boxG(0.012, 0.02, 0.012, 0, 0.048, -0.4))
  light.push(cylG(0.0013, 0.0013, 0.011, 6, 0, 0.062, -0.4))
  dark.push(boxG(0.003, 0.014, 0.01, 0.0056, 0.06, -0.4))
  dark.push(boxG(0.003, 0.014, 0.01, -0.0056, 0.06, -0.4))
  // flash hider (partly under the suppressor) + suppressor (~3.8cm dia) + cap
  dark.push(cylG(0.01, 0.01, 0.032, 8, 0, 0.02, -0.492, HPI, 0, 0))
  sup.push(cylG(0.019, 0.019, 0.16, 16, 0, 0.02, -0.58, HPI, 0, 0))
  dark.push(cylG(0.0192, 0.0192, 0.012, 16, 0, 0.02, -0.655, HPI, 0, 0))
  light.push(cylG(0.0193, 0.0193, 0.0015, 16, 0, 0.02, -0.6595, HPI, 0, 0))
  // bore: the end cap was a closed disc, so the muzzle read as a sealed tube
  {
    const bore = new THREE.CircleGeometry(0.0066, 16)
    bore.rotateY(Math.PI)
    bore.translate(0, 0.02, -0.6615)
    polyD.push(bore)
  }
  // angled foregrip + ridges
  polyD.push(boxG(0.022, 0.045, 0.032, 0, -0.048, -0.315, -0.55, 0, 0))
  polyD.push(boxG(0.024, 0.003, 0.034, 0, -0.036, -0.322, -0.55, 0, 0))
  polyD.push(boxG(0.024, 0.003, 0.034, 0, -0.052, -0.312, -0.55, 0, 0))
  // red dot sight: riser, beveled hood shell, front hood, turrets
  dark.push(cboxG(0.032, 0.014, 0.062, 0, 0.0685, -0.06, 0, 0, 0, 0.0012))
  dark.push(cboxG(0.041, 0.005, 0.05, 0, SIGHT_H + 0.018, -0.06, 0, 0, 0, 0.0016))   // top
  dark.push(cboxG(0.005, 0.041, 0.05, 0.018, SIGHT_H, -0.06, 0, 0, 0, 0.0016))       // right
  dark.push(cboxG(0.005, 0.041, 0.05, -0.018, SIGHT_H, -0.06, 0, 0, 0, 0.0016))      // left
  mid.push(cboxG(0.042, 0.042, 0.006, 0, SIGHT_H, -0.086, 0, 0, 0, 0.0016))          // front hood ring
  // turrets: short, capped and knurled — the old 8mm side stub read as a lever
  mid.push(cylG(0.006, 0.006, 0.006, 10, 0, SIGHT_H + 0.0225, -0.06))
  light.push(cylG(0.0068, 0.0068, 0.0016, 12, 0, SIGHT_H + 0.0263, -0.06))
  mid.push(cylG(0.006, 0.006, 0.006, 10, 0.0225, SIGHT_H, -0.06, 0, 0, HPI))
  light.push(cylG(0.0068, 0.0068, 0.0016, 12, 0.0263, SIGHT_H, -0.06, 0, 0, HPI))
  // bright bezel ring at the front glass edge — sells lens depth
  {
    const bez = new THREE.TorusGeometry(0.0143, 0.001, 6, 20)
    bez.rotateX(0.14)
    bez.translate(0, SIGHT_H, -0.0842)
    light.push(bez)
  }

  // bottom accessory rail (same treatment — no proud ribs anywhere)
  rail.push(cboxG(0.03, 0.007, 0.09, 0, -0.0065, -0.325, 0, 0, 0, 0.0009))

  // Optic interior: hood floor + inner shroud tube, in their own matte near-black
  // material. The hood was a hollow five-sided box of the same semi-metallic
  // #33363a as the receiver, and the hip camera sits above the optic axis and
  // looks down INTO it — so the lit top face of the floor plate blew out into a
  // cream shelf across the bottom 40% of the sight window. The floor also drops
  // 3mm further out of the sight cone, and the shroud gives the housing real
  // tube shadow around the glass the way an optic body does.
  {
    const tube = new THREE.CylinderGeometry(0.0152, 0.0152, 0.055, 20, 1, true)
    tube.rotateX(HPI)
    tube.translate(0, SIGHT_H, -0.06)
    const floor = cboxG(0.041, 0.005, 0.05, 0, SIGHT_H - 0.021, -0.06, 0, 0, 0, 0.0016)
    const m = new THREE.Mesh(mergeGeometries([tube, floor]), new THREE.MeshStandardMaterial({
      color: '#0b0c0e', roughness: 0.96, metalness: 0.02, side: THREE.DoubleSide,
    }))
    tube.dispose(); floor.dispose()
    gun.add(m)
  }

  // optic glass: two tinted discs + collimated emissive dot at lens center
  const lensF = new THREE.Mesh(new THREE.CircleGeometry(0.0145, 24), mLensF)
  lensF.position.set(0, SIGHT_H, -0.084)
  lensF.rotation.x = 0.14
  const lensR = new THREE.Mesh(new THREE.CircleGeometry(0.0135, 24), mLensR)
  lensR.position.set(0, SIGHT_H, -0.036)
  const dotMat = new THREE.MeshBasicMaterial({
    transparent: true, blending: THREE.AdditiveBlending,
    depthWrite: false, toneMapped: false,
  })
  // 2-MOA dot: small and heavily saturated. The old 0.0021 radius at
  // (2.6,0.28,0.2) additive over a bright lens desaturated to a fat pink sticker.
  dotMat.color.setRGB(4.0, 0.1, 0.06)
  const dot = new THREE.Mesh(new THREE.CircleGeometry(0.0009, 12), dotMat)
  dot.position.set(0, SIGHT_H, -0.06) // exactly screen-center at full ADS
  gun.add(lensF, lensR, dot)

  // bolt carrier (visible through the port; blows back on fire, held on empty)
  const bolt = new THREE.Mesh(new THREE.BoxGeometry(0.004, 0.02, 0.05), mLight)
  bolt.position.set(0.0235, 0.024, -0.045)
  gun.add(bolt)

  // ---- curved 30rd magazine (own group so it animates in the reload)
  const MAG_PIVOT = new THREE.Vector3(0, -0.062, -0.03)
  const magGroup = new THREE.Group()
  magGroup.position.copy(MAG_PIVOT)
  gun.add(magGroup)
  {
    const parts = []
    let py = 0, pz = 0
    for (let i = 0; i < 4; i++) {
      const a = 0.12 + i * 0.15
      const dy = -Math.cos(a), dz = -Math.sin(a)
      parts.push(boxG(0.031, 0.052, 0.061, 0, py + dy * 0.024, pz + dz * 0.024, a, 0, 0))
      // side witness ribs
      parts.push(boxG(0.0335, 0.036, 0.004, 0, py + dy * 0.024, pz + dz * 0.024 - 0.028, a, 0, 0))
      py += dy * 0.046; pz += dz * 0.046
    }
    const aEnd = 0.12 + 3 * 0.15
    parts.push(boxG(0.037, 0.011, 0.068, 0, py - Math.cos(aEnd) * 0.005, pz - Math.sin(aEnd) * 0.005, aEnd, 0, 0))
    bake(parts, mMag, magGroup)
  }

  // ---- right hand (gloved, on grip) — static; trigger finger separate
  // fabric back + knuckle pads in mGlove, gripping surfaces in the darker mPalm
  palmR.push(capG(0.018, -0.05, 0.08, 0.021, -0.098, 0.102, 0.0165))    // palm
  gloveR.push(capG(0.024, -0.06, 0.088, 0.027, -0.1, 0.112, 0.0135))    // back of hand
  gloveR.push(capG(0.026, -0.106, 0.118, 0.03, -0.118, 0.135, 0.014))   // wrist
  const rFingers = [
    [0.019, -0.062, 0.07, 0.002, -0.057, 0.054, -0.014, -0.062, 0.063, 0.0068, 0.006],
    [0.02, -0.076, 0.075, 0.003, -0.071, 0.059, -0.013, -0.076, 0.068, 0.0066, 0.0058],
    [0.02, -0.089, 0.081, 0.005, -0.085, 0.067, -0.01, -0.089, 0.075, 0.0058, 0.005],
  ]
  for (const [kx, ky, kz, mx, my, mz, tx, ty, tz, r1, r2] of rFingers) {
    palmR.push(capG(kx, ky, kz, mx, my, mz, r1))
    palmR.push(capG(mx, my, mz, tx, ty, tz, r2))
    gloveR.push(sphG(0.0072, kx, ky, kz))     // knuckle pads stay fabric
    palmR.push(sphG(0.006, mx, my, mz))
  }
  palmR.push(capG(0.013, -0.046, 0.094, -0.006, -0.05, 0.086, 0.0075)) // thumb
  palmR.push(sphG(0.0068, -0.006, -0.05, 0.086))
  // Forearm: 2.2cm radius, not 3cm. At 3cm the sleeve capsule was a featureless
  // pale tube wide enough to hide the whole lower receiver and magazine. Runs
  // well past the bottom of the frustum so it exits frame instead of ending in a
  // capsule stub floating in the lower-left corner.
  sleeveR.push(capG(0.031, -0.12, 0.144, 0.104, -0.26, 0.34, 0.0225))
  palmR.push(capG(0.027, -0.104, 0.12, 0.032, -0.122, 0.14, 0.019))    // cuff band
  bake(gloveR, mGlove, gun)
  bake(palmR, mPalm, gun)
  bake(sleeveR, mSleeve, gun)

  // trigger finger: own pivot so it pulls on fire
  const trigFinger = new THREE.Group()
  const TK = new THREE.Vector3(0.018, -0.046, 0.064)
  trigFinger.position.copy(TK)
  {
    const parts = []
    parts.push(capG(0, 0, 0, 0.007 - TK.x, -0.038 - TK.y, 0.044 - TK.z, 0.0068))
    parts.push(capG(0.007 - TK.x, -0.038 - TK.y, 0.044 - TK.z, 0.002 - TK.x, -0.036 - TK.y, 0.049 - TK.z, 0.0058))
    parts.push(sphG(0.0068, 0, 0, 0))
    parts.push(sphG(0.0058, 0.007 - TK.x, -0.038 - TK.y, 0.044 - TK.z))
    bake(parts, mGlove, trigFinger)
  }
  gun.add(trigFinger)

  // ---- left hand + forearm (own group: leaves the gun during reloads)
  // pivoted at the wrist so reload rotations swing the hand, not the arm arc
  const HANDL_PIVOT = new THREE.Vector3(-0.022, -0.05, -0.3)
  const handL = new THREE.Group()
  handL.position.copy(HANDL_PIVOT)
  gun.add(handL)
  {
    const glove = [], palm = [], sleeve = []
    glove.push(capG(-0.019, -0.028, -0.318, -0.021, -0.06, -0.3, 0.016))
    glove.push(capG(-0.025, -0.03, -0.312, -0.026, -0.056, -0.298, 0.013))
    glove.push(capG(-0.024, -0.062, -0.296, -0.028, -0.078, -0.282, 0.0135))
    const lFingers = [
      [-0.018, -0.03, -0.33, -0.001, -0.026, -0.342, 0.014, -0.03, -0.333, 0.0068, 0.006],
      [-0.018, -0.041, -0.325, -0.001, -0.037, -0.337, 0.014, -0.041, -0.328, 0.0068, 0.006],
      [-0.018, -0.052, -0.319, -0.002, -0.048, -0.33, 0.012, -0.052, -0.322, 0.0064, 0.0056],
      [-0.017, -0.062, -0.313, -0.003, -0.059, -0.322, 0.01, -0.062, -0.315, 0.0054, 0.0048],
    ]
    for (const [kx, ky, kz, mx, my, mz, tx, ty, tz, r1, r2] of lFingers) {
      palm.push(capG(kx, ky, kz, mx, my, mz, r1))
      palm.push(capG(mx, my, mz, tx, ty, tz, r2))
      glove.push(sphG(0.007, kx, ky, kz))     // knuckle pads stay fabric
      palm.push(sphG(0.0058, mx, my, mz))
    }
    // C-clamp thumb riding the handguard toward the muzzle
    palm.push(capG(-0.022, -0.022, -0.3, -0.027, -0.01, -0.34, 0.0078))
    palm.push(sphG(0.0068, -0.027, -0.01, -0.34))
    // slimmer forearm, and a dark cuff band at the glove-to-sleeve boundary so
    // the limb has a readable joint instead of running on as one bare tube
    palm.push(capG(-0.0245, -0.066, -0.292, -0.029, -0.082, -0.278, 0.019))
    sleeve.push(capG(-0.028, -0.084, -0.276, -0.092, -0.30, -0.03, 0.0225))
    const gm = bake(glove, mGlove, handL)
    const pm = bake(palm, mPalm, handL)
    const sm = bake(sleeve, mSleeve, handL)
    gm.position.copy(HANDL_PIVOT).negate()
    pm.position.copy(HANDL_PIVOT).negate()
    sm.position.copy(HANDL_PIVOT).negate()
  }

  // bake the static rifle buckets (one draw call per material)
  bake(dark, mDark, gun)
  bake(mid, mMid, gun)
  bake(light, mLight, gun)
  bake(poly, mPoly, gun)
  bake(polyD, mPolyD, gun)
  bake(sup, mSup, gun)
  bake(rail, mRail, gun)

  // ================= muzzle flash =================
  const flashMat = new THREE.MeshBasicMaterial({
    color: '#ffd9a0', map: flashTexture(), transparent: true, opacity: 0,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  })
  const flashGroup = new THREE.Group()
  flashGroup.position.copy(MUZ)
  gun.add(flashGroup)
  const sideGeo = (() => {
    const a = new THREE.PlaneGeometry(0.2, 0.075)
    a.rotateY(HPI)
    a.translate(0, 0, -0.075)
    const b = new THREE.PlaneGeometry(0.2, 0.075)
    b.rotateY(HPI)
    b.rotateZ(HPI)
    b.translate(0, 0, -0.075)
    return mergeGeometries([a, b])
  })()
  const flashSide = new THREE.Mesh(sideGeo, flashMat)
  const flashFace = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.16), flashMat)
  flashFace.position.z = -0.012
  flashSide.frustumCulled = flashFace.frustumCulled = false
  flashGroup.add(flashSide, flashFace)
  // lights: world-space point so walls catch the shot, tiny vm light for hands
  const flashLight = new THREE.PointLight('#ffc27a', 0, 11, 2)
  G.scene.add(flashLight)
  const vmFlashLight = new THREE.PointLight('#ffcf8e', 0, 1.6, 2)
  vmFlashLight.position.set(0, 0.03, -0.6)
  gun.add(vmFlashLight)

  // ================= shell casings (pooled, arc right in vm space) ==========
  const CASINGS = 14
  const casingMesh = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.0026, 0.0026, 0.012, 6), mBrass, CASINGS)
  casingMesh.frustumCulled = false
  G.vmScene.add(casingMesh)
  const casings = []
  for (let i = 0; i < CASINGS; i++) {
    casings.push({
      on: false, life: 0,
      pos: new THREE.Vector3(), vel: new THREE.Vector3(),
      rot: new THREE.Vector3(), rv: new THREE.Vector3(),
    })
  }
  const dummy = new THREE.Object3D()

  // ================= smoke wisps (pooled planes, muzzle + port) =============
  const SMOKE = 10
  const smokeTex = smokeTexture()
  const smokes = []
  for (let i = 0; i < SMOKE; i++) {
    const mat = new THREE.MeshBasicMaterial({
      map: smokeTex, transparent: true, opacity: 0, depthWrite: false,
    })
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.05, 0.05), mat)
    m.visible = false
    m.frustumCulled = false
    G.vmScene.add(m)
    smokes.push({ mesh: m, on: false, life: 0, max: 1, vel: new THREE.Vector3(), grow: 1 })
  }
  let smokeAlt = 0

  // ================= poses & animation state =================
  // HIP framing is set by two hard requirements, and they pull against each
  // other: the optic has to sit BELOW the horizon (it must never compete with
  // the target zone) while the grip hand and magwell have to be ON SCREEN (a
  // first-person rifle with no visible hands reads as a floating prop).
  // The rear of the weapon is much closer to the camera than the optic, so it
  // magnifies faster: at 0.50m standoff the grip hand fell 3cm below the bottom
  // of the frustum while the optic sat at the horizon, and the rifle covered
  // ~20% of the screen. Pushing to 0.60m compresses that depth ratio (0.50/0.60
  // linear, ~14% of screen area, near CoD's 12-15%), the small muzzle-down pitch
  // lifts the rear another centimetre, and the hand, magwell and magazine now
  // land in the bottom sixth of frame with the optic top at ~60% height.
  const HIP = { pos: new THREE.Vector3(0.118, -0.174, -0.60), rot: new THREE.Euler(-0.06, 0.06, 0.02) }
  const ADS = { pos: new THREE.Vector3(0, -SIGHT_H, -0.26), rot: new THREE.Euler(0, 0, 0) }
  const SPRINT = { pos: new THREE.Vector3(0.1, -0.2, -0.46), rot: new THREE.Euler(-0.32, 0.55, 0.2) }
  rig.position.copy(HIP.pos)
  rig.rotation.copy(HIP.rot)

  let adsT = 0, adsE = 0, sprintFrac = 0
  let swayX = 0, swayY = 0
  let kick = 0, kickUp = 0, kickSide = 0, kickRoll = 0
  let bobT = 0, breathT = Math.random() * 10
  let cooldown = 0
  let reloadT = 0, prevReloadT = 0
  let flashT = 0
  let mouseDX = 0, mouseDY = 0
  let lastShot = -10
  let trigPull = 0, boltPulse = 0, boltBack = 0
  let seatK = 0, boltK = 0, landK = 0
  let lastAdsEmit = -1
  // damped reload offsets (gun body / left hand / magazine) — damping keeps
  // reload-cancel and stage joins pop-free
  const rl = { dip: 0, roll: 0, yaw: 0, pitch: 0, push: 0 }
  const ho = { x: 0, y: 0, z: 0, rx: 0, rz: 0 }
  const mo = { x: 0, y: 0, z: 0, rx: 0, rz: 0 }

  const _v1 = new THREE.Vector3()
  const _v2 = new THREE.Vector3()
  const _mw = new THREE.Vector3()

  G.events.on('land', ({ force }) => { landK = Math.min(landK + force * 1.6, 0.22) })
  G.events.on('jump', () => { landK = Math.min(landK + 0.045, 0.22) })
  G.events.on('gameReset', () => {
    W.mag = W.magSize
    W.reserve = START_RESERVE
    W.reloading = false
    W.firing = false
    W.ads = false
    reloadT = prevReloadT = 0
    G.events.emit('ammoChange', { mag: W.mag, reserve: W.reserve })
  })
  G.events.on('stateChange', ({ to }) => {
    // pointer unlock can eat the mouseup — never leave inputs stuck on
    if (to !== 'playing') { W.firing = false; W.ads = false }
  })

  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement === G.renderer.domElement) {
      mouseDX += e.movementX; mouseDY += e.movementY
    }
  })
  window.addEventListener('mousedown', (e) => {
    if (G.state !== 'playing') return
    // the click that (re)acquires pointer lock must not also fire a shot
    if (document.pointerLockElement !== G.renderer.domElement && !G.photoMode) return
    if (e.button === 0) W.firing = true
    if (e.button === 2) W.ads = true
  })
  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) W.firing = false
    if (e.button === 2) W.ads = false
  })
  window.addEventListener('contextmenu', (e) => e.preventDefault())
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyR' && G.state === 'playing') startReload()
  })

  function startReload() {
    if (W.reloading || W.mag === W.magSize || W.reserve <= 0) return
    W.reloading = true
    reloadT = 0
    prevReloadT = 0
    G.events.emit('reloadStart', { duration: 2.1 })
  }

  const ray = new THREE.Raycaster()
  const dirV = new THREE.Vector3()

  function spawnSmoke(lx, ly, lz, vx, vy, vz, scale) {
    for (const s of smokes) {
      if (s.on) continue
      s.on = true
      s.life = s.max = randRange(0.35, 0.55)
      s.mesh.visible = true
      s.mesh.position.set(lx, ly, lz)
      rig.localToWorld(s.mesh.position)
      s.vel.set(vx, vy, vz)
      s.grow = scale
      s.mesh.scale.setScalar(scale * 0.5)
      s.mesh.rotation.z = Math.random() * Math.PI * 2
      return
    }
  }

  function spawnCasing() {
    let slot = null, oldest = 1e9
    for (const c of casings) {
      if (!c.on) { slot = c; break }
      if (c.life < oldest) { oldest = c.life; slot = c }
    }
    slot.on = true
    slot.life = 0.9
    slot.pos.copy(PORT)
    rig.localToWorld(slot.pos)
    slot.vel.set(randRange(0.7, 1.1), randRange(0.5, 0.85), randRange(-0.15, 0.05))
    slot.vel.applyQuaternion(rig.quaternion)
    slot.rot.set(Math.random() * 3, Math.random() * 3, Math.random() * 3)
    slot.rv.set(randRange(-14, 14), randRange(-14, 14), randRange(-10, 10))
    // world-space event so fx can render long-lived casings if it wants to
    _v1.copy(slot.pos).applyMatrix4(G.camera.matrixWorld)
    _v2.setFromMatrixColumn(G.camera.matrixWorld, 0).multiplyScalar(1.3)
    _v2.y += 0.9
    G.events.emit('shellEject', { pos: _v1.clone(), vel: _v2.clone() })
  }

  // empty magazine: reload if there is reserve, otherwise a dry-fire click
  // (throttled so holding the trigger clicks like a real empty rifle)
  let lastDry = -10
  function fire() {
    if (W.mag <= 0) {
      if (W.reserve > 0) startReload()
      else if (G.time - lastDry > 0.28) {
        lastDry = G.time
        G.events.emit('dryFire')
      }
      return
    }
    W.mag--
    G.events.emit('ammoChange', { mag: W.mag, reserve: W.reserve })

    // spread: near-zero ADS, wider hip/moving, first-shot accuracy bonus
    const first = (G.time - lastShot) > 0.28 ? 0.45 : 1
    const spread = lerp(0.016, 0.0006, adsE) * first *
      (1 + G.player.speedFrac * lerp(1.5, 0.4, adsE))
    lastShot = G.time

    G.camera.updateMatrixWorld()
    dirV.set(randRange(-spread, spread), randRange(-spread, spread), -1)
      .unproject(G.camera).sub(G.camera.position).normalize()

    ray.set(G.camera.position, dirV)
    ray.far = 400

    const targets = [...G.world.enemyHitboxes, ...G.world.solids]
    const hits = ray.intersectObjects(targets, false)

    // tracer origin: actual vm muzzle position pushed through the world camera
    rig.updateMatrixWorld()
    _v1.copy(MUZ)
    gun.localToWorld(_v1)
    _mw.copy(_v1).applyMatrix4(G.camera.matrixWorld)
    G.events.emit('fire', { origin: G.camera.position.clone(), dir: dirV.clone(), muzzleWorld: _mw.clone() })

    if (hits.length) {
      const h = hits[0]
      const ud = h.object.userData
      if (ud.enemy) {
        const part = ud.part || 'body'
        const dmg = part === 'head' ? W.dmgHead : W.dmgBody
        ud.enemy.hit(dmg, h.point, part === 'head')
        G.events.emit('enemyHit', { enemy: ud.enemy, part, dmg, point: h.point.clone() })
      } else {
        G.events.emit('hit', {
          point: h.point.clone(),
          normal: (h.face?.normal ?? new THREE.Vector3(0, 1, 0)).clone()
            .transformDirection(h.object.matrixWorld),
          object: h.object,
          surface: ud.surface || 'concrete',
        })
      }
    }

    // recoil: sharp 2-frame kick back+up with slight rotation
    G.view.recoilPitch += 0.011 * lerp(1, 0.55, adsE)
    G.view.recoilYaw += randRange(-0.004, 0.004)
    G.view.shake = Math.min(1, G.view.shake + 0.08)
    kick = Math.min(kick + 0.03, 0.05)
    kickUp = Math.min(kickUp + 0.045 * lerp(1, 0.45, adsE), 0.08)
    kickSide = randRange(-0.006, 0.006)
    kickRoll = randRange(-0.02, 0.02)
    trigPull = 1
    boltPulse = 0.06

    // muzzle flash: random spin/scale, 1-2 frame life, world light
    flashT = 0.05
    flashGroup.rotation.z = Math.random() * Math.PI * 2
    flashFace.rotation.z = Math.random() * Math.PI * 2
    const fs = randRange(0.75, 1.3)
    flashSide.scale.set(fs, fs, randRange(0.8, 1.35))
    flashFace.scale.setScalar(randRange(0.7, 1.2))
    flashLight.position.copy(_mw)
    flashLight.intensity = 55

    // smoke: muzzle wisp every shot, port puff every other shot
    spawnSmoke(MUZ.x, MUZ.y, MUZ.z, randRange(-0.02, 0.02), 0.07, -0.12, 1.1)
    if ((smokeAlt = 1 - smokeAlt) === 0) {
      spawnSmoke(PORT.x, PORT.y, PORT.z, 0.22, 0.14, 0.02, 0.7)
    }
    spawnCasing()
  }

  return {
    update(dt) {
      const playing = G.state === 'playing' && G.player.alive
      const frozen = !!G.photoFrozen

      // --- ADS: 180ms eased timeline (ADS breaks sprint via controller gate)
      const wantAds = playing && W.ads && !W.reloading
      adsT = clamp(adsT + (wantAds ? dt : -dt) / 0.18, 0, 1)
      adsE = smoothT(adsT)
      G.view.adsFrac = adsE
      // ADS zoom is relative (50/75 = the original 1.5x) so it still zooms at
      // any FOV setting
      G.view.fovTarget = lerp(G.view.fovBase, G.view.fovBase * (50 / 75), adsE)

      // --- sprint blend; firing intent lowers it first (sprint-to-fire, no pop)
      const wantFire = playing && W.firing && !W.reloading
      const wantSprint = playing && G.player.sprinting && !wantFire && !wantAds
      sprintFrac = damp(sprintFrac, wantSprint ? 1 : 0, wantSprint ? 9 : 15, dt)

      // --- reload timeline
      if (W.reloading) {
        prevReloadT = reloadT
        reloadT += dt
        if (prevReloadT < 1.5 && reloadT >= 1.5) seatK = 1        // mag seats
        if (prevReloadT < 1.8 && reloadT >= 1.8) boltK = 1        // bolt drops
        if (reloadT >= 2.1) {
          const need = W.magSize - W.mag
          const take = Math.min(need, W.reserve)
          W.mag += take; W.reserve -= take
          W.reloading = false
          G.events.emit('reloadEnd', {})
          G.events.emit('ammoChange', { mag: W.mag, reserve: W.reserve })
        }
      }

      // --- firing (gated behind the sprint raise)
      // Cooldown ACCUMULATES (+= interval) instead of resetting, and more than
      // one round may fire in a long frame, so the rifle really is 750 rpm at
      // any frame rate (the old reset gave ~720 at 60/144 fps and 600 at 30).
      // Time is never banked while the trigger is up or the gun is blocked.
      cooldown -= dt
      if (wantFire && sprintFrac < 0.35) {
        for (let n = 0; cooldown <= 0 && n < 4; n++) {
          fire()
          cooldown += 60 / W.rpm
          if (W.mag <= 0 || W.reloading) break
        }
      }
      if (!wantFire || sprintFrac >= 0.35 || W.reloading) cooldown = Math.max(cooldown, 0)

      // --- impulse decay
      kick = damp(kick, 0, 18, dt)
      kickUp = damp(kickUp, 0, 16, dt)
      kickSide = damp(kickSide, 0, 14, dt)
      kickRoll = damp(kickRoll, 0, 14, dt)
      trigPull = damp(trigPull, 0, 22, dt)
      seatK = damp(seatK, 0, 10, dt)
      boltK = damp(boltK, 0, 12, dt)
      landK = damp(landK, 0, 7, dt)
      boltPulse = Math.max(0, boltPulse - dt)
      flashT -= dt
      const fA = flashT > 0 ? flashT / 0.05 : 0
      flashMat.opacity = fA > 0 ? 0.55 + fA * 0.45 : 0
      flashSide.visible = flashFace.visible = fA > 0
      flashLight.intensity = fA > 0 ? 55 * fA : 0
      vmFlashLight.intensity = fA > 0 ? 6 * fA : 0

      // --- bolt position: fire blowback + hold-open on empty / during reload
      const holdOpen = (W.reloading && reloadT < 1.8) || (!W.reloading && W.mag === 0)
      boltBack = damp(boltBack, holdOpen ? 1 : 0, 30, dt)
      const pulse = boltPulse > 0 ? Math.sin(Math.PI * (1 - boltPulse / 0.06)) : 0
      bolt.position.z = -0.045 + boltBack * 0.022 + pulse * 0.02
      trigFinger.rotation.x = trigPull * 0.35

      // --- sway / bob / breathing (held still for photo mode)
      if (!frozen) {
        breathT += dt
        bobT += dt * lerp(7.5, 11.5, G.player.speedFrac) *
          (G.player.moving && G.player.onGround ? 1 : 0) * lerp(1, 1.12, sprintFrac)
      }
      const swayAmt = 0.00015 * lerp(1, 0.3, adsE)
      swayX = damp(swayX, clamp(-mouseDX * swayAmt, -0.035, 0.035), 10, dt)
      swayY = damp(swayY, clamp(-mouseDY * swayAmt, -0.035, 0.035), 10, dt)
      mouseDX = 0; mouseDY = 0

      // idle breathing + micro drift
      const breathY = (Math.sin(breathT * 1.9) * 0.0013 + Math.sin(breathT * 0.9 + 1.3) * 0.0008) *
        (1 - adsE * 0.75)
      const driftRX = (Math.sin(breathT * 0.31) * 0.0022 + Math.sin(breathT * 0.53 + 2.1) * 0.0014) * (1 - adsE * 0.8)
      const driftRY = (Math.sin(breathT * 0.41 + 0.7) * 0.0025 + Math.sin(breathT * 0.23) * 0.0012) * (1 - adsE * 0.8)

      // figure-8 walk/sprint bob (x at half frequency of y)
      const bobAmp = 0.008 * G.player.speedFrac * lerp(1, 0.15, adsE) * lerp(1, 1.9, sprintFrac)
      const bx = Math.sin(bobT * 0.5) * bobAmp
      const by = Math.sin(bobT) * bobAmp * 0.5
      const bobRoll = Math.sin(bobT * 0.5) * 0.012 * G.player.speedFrac * (1 - adsE)
      const sprintPump = Math.sin(bobT) * 0.045 * sprintFrac
      const sprintPushZ = Math.sin(bobT * 0.5) * 0.008 * sprintFrac

      // --- staged reload offsets (targets, then damped application)
      let tDip = 0, tRoll = 0, tYaw = 0, tPitch = 0, tPush = 0
      let tHx = 0, tHy = 0, tHz = 0, tHrx = 0, tHrz = 0
      let tMx = 0, tMy = 0, tMz = 0, tMrx = 0, tMrz = 0
      if (W.reloading) {
        const t = reloadT
        // gun tilts in toward the player to expose the magwell
        const look = smoothT(ph(t, 0, 0.2)) * (1 - smoothT(ph(t, 1.8, 2.05)))
        tDip = look * 0.035
        tRoll = look * 0.3
        tYaw = look * 0.18
        tPitch = look * 0.1
        // magazine: out (drop, tumble) -> hidden -> in (rise, seat)
        let magDrop
        if (t < 0.6) magDrop = easeInC(ph(t, 0.26, 0.58))
        else if (t < 1.02) magDrop = 1
        else magDrop = 1 - easeOutC(ph(t, 1.02, 1.5))
        tMx = -0.06 * magDrop
        tMy = -0.4 * magDrop
        tMz = -0.05 * magDrop
        tMrx = -0.55 * magDrop
        tMrz = -0.25 * magDrop
        // left hand: grabs mag, carries it out and back in, then bolt release
        const hFollow = smoothT(ph(t, 0.06, 0.24)) * (1 - smoothT(ph(t, 1.5, 1.66)))
        const hBolt = smoothT(ph(t, 1.52, 1.7)) * (1 - smoothT(ph(t, 1.86, 2.04)))
        const jab = Math.sin(ph(t, 1.72, 1.82) * Math.PI)
        tHx = hFollow * (0.008 + tMx) + hBolt * -0.005 + jab * -0.014
        tHy = hFollow * (-0.07 + tMy) + hBolt * 0.045
        tHz = hFollow * (0.275 + tMz) + hBolt * 0.34
        tHrx = hFollow * -0.5 + hBolt * -0.2
        tHrz = hFollow * 0.3
      }
      // impulses: mag seat bump + bolt-release rock
      tDip += seatK * 0.014
      tPitch += seatK * 0.06 - boltK * 0.055
      tPush += boltK * -0.009
      const rlL = 24 // fast but continuous — stage joins and cancels never pop
      rl.dip = damp(rl.dip, tDip, rlL, dt)
      rl.roll = damp(rl.roll, tRoll, rlL, dt)
      rl.yaw = damp(rl.yaw, tYaw, rlL, dt)
      rl.pitch = damp(rl.pitch, tPitch, rlL, dt)
      rl.push = damp(rl.push, tPush, rlL, dt)
      ho.x = damp(ho.x, tHx, rlL, dt)
      ho.y = damp(ho.y, tHy, rlL, dt)
      ho.z = damp(ho.z, tHz, rlL, dt)
      ho.rx = damp(ho.rx, tHrx, rlL, dt)
      ho.rz = damp(ho.rz, tHrz, rlL, dt)
      mo.x = damp(mo.x, tMx, rlL, dt)
      mo.y = damp(mo.y, tMy, rlL, dt)
      mo.z = damp(mo.z, tMz, rlL, dt)
      mo.rx = damp(mo.rx, tMrx, rlL, dt)
      mo.rz = damp(mo.rz, tMrz, rlL, dt)

      magGroup.position.set(MAG_PIVOT.x + mo.x, MAG_PIVOT.y + mo.y, MAG_PIVOT.z + mo.z)
      magGroup.rotation.set(mo.rx, 0, mo.rz)
      // sprint shifts the support hand back toward the magwell (already damped
      // via sprintFrac, so sprint-to-fire transitions stay pop-free)
      handL.position.set(
        HANDL_PIVOT.x + ho.x + sprintFrac * 0.012,
        HANDL_PIVOT.y + ho.y + sprintFrac * 0.008,
        HANDL_PIVOT.z + ho.z + sprintFrac * 0.05)
      handL.rotation.set(ho.rx - sprintFrac * 0.14, 0, ho.rz + sprintFrac * 0.1)

      // --- compose the rig pose: hip -> ads -> sprint, plus all the layers
      let px = lerp(HIP.pos.x, ADS.pos.x, adsE)
      let py = lerp(HIP.pos.y, ADS.pos.y, adsE)
      let pz = lerp(HIP.pos.z, ADS.pos.z, adsE)
      let rx = lerp(HIP.rot.x, ADS.rot.x, adsE)
      let ry = lerp(HIP.rot.y, ADS.rot.y, adsE)
      let rz = lerp(HIP.rot.z, ADS.rot.z, adsE)
      const sf = sprintFrac * (1 - adsE)
      px = lerp(px, SPRINT.pos.x, sf)
      py = lerp(py, SPRINT.pos.y, sf)
      pz = lerp(pz, SPRINT.pos.z, sf)
      rx = lerp(rx, SPRINT.rot.x, sf)
      ry = lerp(ry, SPRINT.rot.y, sf)
      rz = lerp(rz, SPRINT.rot.z, sf)

      rig.position.set(
        px + swayX + bx + kickSide,
        py + swayY + by + breathY - rl.dip - landK * 0.3,
        pz + kick + rl.push + sprintPushZ)
      rig.rotation.set(
        rx + swayY * 1.7 + kickUp + rl.pitch + driftRX + landK * 0.85 + sprintPump,
        ry + swayX * 1.9 + rl.yaw + driftRY,
        rz + bobRoll + kickRoll + rl.roll)

      // red dot: slightly tighter and brighter as it approaches center
      dot.scale.setScalar(lerp(1.25, 1, adsE))

      // --- casings
      if (!frozen) {
        for (let i = 0; i < CASINGS; i++) {
          const c = casings[i]
          if (c.on) {
            c.life -= dt
            if (c.life <= 0) c.on = false
            c.vel.y -= 5.5 * dt
            c.pos.addScaledVector(c.vel, dt)
            c.rot.addScaledVector(c.rv, dt)
          }
          if (c.on) {
            dummy.position.copy(c.pos)
            dummy.rotation.set(c.rot.x, c.rot.y, c.rot.z)
            dummy.scale.setScalar(1)
          } else {
            dummy.position.set(0, -10, 0)
            dummy.scale.setScalar(0.0001)
          }
          dummy.updateMatrix()
          casingMesh.setMatrixAt(i, dummy.matrix)
        }
        casingMesh.instanceMatrix.needsUpdate = true

        // --- smoke wisps
        for (const s of smokes) {
          if (!s.on) continue
          s.life -= dt
          if (s.life <= 0) { s.on = false; s.mesh.visible = false; continue }
          const k = s.life / s.max
          s.mesh.position.addScaledVector(s.vel, dt)
          s.vel.y += 0.25 * dt
          s.mesh.scale.setScalar(s.grow * (0.5 + (1 - k) * 1.7))
          s.mesh.material.opacity = 0.32 * k * k
        }
      }

      // emit only on actual change (no per-frame allocation at steady state)
      if (Math.abs(adsE - lastAdsEmit) > 0.001) {
        lastAdsEmit = adsE
        G.events.emit('adsChange', { frac: adsE })
      }
    },
  }
}
