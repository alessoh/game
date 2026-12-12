import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { mulberry32 } from '../core/utils.js'

// ASHFALL combat compound: a ~90x90m golden-hour desert warzone built
// entirely from primitives + procedural textures. Registers:
//   G.world.colliders — AABBs {min,max} the player collides with
//   G.world.solids    — meshes bullets/AI raycasts hit
//   G.world.enemySpawns / G.world.playerSpawn / G.world.coverPoints
//
// Perf: everything static merges into one mesh per material bucket
// (~15 draws), repeated props are InstancedMesh (~10 draws). All placement is
// deterministic (mulberry32) so the map is identical every boot.
export function initMap(G) {
  const { scene, textures: T } = G
  const rng = mulberry32(7)
  const V3 = THREE.Vector3

  const addCollider = (x0, y0, z0, x1, y1, z1) =>
    G.world.colliders.push({ min: new V3(x0, y0, z0), max: new V3(x1, y1, z1) })
  const boxCollider = (x, z, w, h, d, y = 0) =>
    addCollider(x - w / 2, y, z - d / 2, x + w / 2, y + h, z + d / 2)
  const cover = []

  // ------------------------------------------------------- material buckets
  // Static geometry accumulates per material, merges to one mesh at the end.
  const buckets = new Map()
  function defBucket(name, mat, opts = {}) {
    buckets.set(name, { mat, geos: [], opts })
  }
  defBucket('plasterA', T.plaster('#cfc0a4'), { surface: 'plaster' })
  defBucket('plasterB', T.plaster('#c3ac8c'), { surface: 'plaster' })
  defBucket('plasterC', T.plaster('#b3a189'), { surface: 'plaster' })
  defBucket('concrete', T.concrete('#98907f'), { surface: 'concrete' })
  defBucket('concDark', T.concrete('#837a6a'), { surface: 'concrete' })
  defBucket('brick', T.brick(), { surface: 'brick' })
  defBucket('wood', T.wood(), { surface: 'wood' })
  defBucket('metal', T.metal('#7d8078'), { surface: 'metal' })
  defBucket('darkMetal', T.darkMetal(), { surface: 'metal' })
  defBucket('corrugated', T.corrugated(), { surface: 'metal' })
  defBucket('burnt', T.burnt(), { surface: 'metal' })
  defBucket('interior', T.interiorDark(), { ao: false, shadow: false, surface: 'concrete' })
  defBucket('glass', T.glass(), { ao: false, shadow: false, surface: 'concrete' })
  defBucket('room', T.room(), { ao: false, shadow: false, surface: 'concrete' })
  defBucket('cloth', T.cloth('#b8503a'), { ao: false, surface: 'wood' })
  defBucket('clothB', T.cloth('#7d8b7a'), { ao: false, surface: 'wood' })
  defBucket('clothC', T.cloth('#c9b58a'), { ao: false, surface: 'wood' })
  // Drifts keep castShadow off (low domes, not worth the shadow-pass cost) but
  // DO take baked contact AO: without it their silhouette meets the sand at a
  // hard bright edge and they read as pale blobs floating on the ground rather
  // than as banked sand.
  defBucket('drift', T.sand(6), { shadow: false, surface: 'sand' })
  // saturated painted steel: the only complement to the tan in the palette
  defBucket('paintTeal', T.painted('#3a6b6e'), { surface: 'metal' })
  defBucket('paintBlue', T.painted('#3b5a84'), { surface: 'metal' })
  defBucket('paintRed', T.painted('#8f4a2f'), { surface: 'metal' })
  defBucket('clothD', T.cloth('#4a7893'), { ao: false, surface: 'wood' })
  // grime washes: transparent, never a raycast target
  defBucket('stain', T.stain(), { ao: false, shadow: false, solid: false, surface: 'concrete' })
  // three skyline value/hue steps so the distant ring is not one flat tone
  defBucket('distant', T.distant(), { ao: false, shadow: false, surface: 'concrete' })
  defBucket('distantB', T.distant('#c2b192', 2323), { ao: false, shadow: false, surface: 'concrete' })
  defBucket('distantC', T.distant('#8f8369', 3737), { ao: false, shadow: false, surface: 'concrete' })

  const _m4 = new THREE.Matrix4()
  const _q = new THREE.Quaternion()
  const _e = new THREE.Euler(0, 0, 0, 'YXZ')
  const _p = new THREE.Vector3()
  const _s = new THREE.Vector3()

  function put(name, geo, x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    _e.set(rx, ry, rz)
    _q.setFromEuler(_e)
    _m4.compose(_p.set(x, y, z), _q, _s.set(sx, sy, sz))
    geo.applyMatrix4(_m4)
    buckets.get(name).geos.push(geo)
    return geo
  }
  const raw = (name, geo) => { buckets.get(name).geos.push(geo); return geo }

  // local frame helper for multi-part props (vehicles, stalls) so a whole
  // prop rotates around its own origin
  function local(ox, oz, ry0) {
    const M0 = new THREE.Matrix4().makeRotationY(ry0).setPosition(ox, 0, oz)
    return (name, geo, lx, ly, lz, rx = 0, ry = 0, rz = 0) => {
      _e.set(rx, ry, rz)
      _q.setFromEuler(_e)
      _m4.compose(_p.set(lx, ly, lz), _q, _s.set(1, 1, 1))
      geo.applyMatrix4(_m4).applyMatrix4(M0)
      buckets.get(name).geos.push(geo)
    }
  }

  // box with UVs scaled so textures tile per world-meter (tile = m per repeat)
  function bx(w, h, d, tile = 0) {
    const g = new THREE.BoxGeometry(w, h, d)
    if (tile > 0) {
      const uv = g.attributes.uv
      const face = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]]
      for (let f = 0; f < 6; f++) {
        const [su, sv] = face[f]
        for (let i = f * 4; i < f * 4 + 4; i++) {
          uv.setXY(i, (uv.getX(i) * su) / tile, (uv.getY(i) * sv) / tile)
        }
      }
    }
    return g
  }
  // Chamfered box: 45-degree cut on the four vertical edges. A raw BoxGeometry
  // corner is a perfect mathematical edge that catches no light and reads as
  // "primitive"; a 4cm chamfer gives every building corner a bright sun-facing
  // sliver and a dark one, which is most of what sells masonry at distance.
  // Indexed with unshared verts so faces stay flat and it merges with bx().
  function bevelBx(w, h, d, c = 0.05, tile = 0) {
    const hw = w / 2, hd = d / 2, hy = h / 2
    c = Math.min(c, hw * 0.4, hd * 0.4)
    const ring = [
      [-hw + c, -hd], [hw - c, -hd], [hw, -hd + c], [hw, hd - c],
      [hw - c, hd], [-hw + c, hd], [-hw, hd - c], [-hw, -hd + c],
    ]
    const pos = [], uvs = [], idx = []
    const quad = (a, b, cc, dd, ua, ub, va, vb) => {
      const base = pos.length / 3
      pos.push(...a, ...b, ...cc, ...dd)
      uvs.push(ua, va, ub, va, ub, vb, ua, vb)
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
    }
    let run = 0
    for (let i = 0; i < 8; i++) {
      const a = ring[i], b = ring[(i + 1) % 8]
      const seg = Math.hypot(b[0] - a[0], b[1] - a[1])
      const u0 = tile > 0 ? run / tile : 0
      const u1 = tile > 0 ? (run + seg) / tile : 1
      const v1 = tile > 0 ? h / tile : 1
      quad([a[0], -hy, a[1]], [b[0], -hy, b[1]], [b[0], hy, b[1]], [a[0], hy, a[1]], u0, u1, 0, v1)
      run += seg
    }
    // caps as triangle fans from the centre
    for (const [y, flip] of [[hy, false], [-hy, true]]) {
      const base = pos.length / 3
      pos.push(0, y, 0)
      uvs.push(tile > 0 ? 0 : 0.5, tile > 0 ? 0 : 0.5)
      for (let i = 0; i < 8; i++) {
        pos.push(ring[i][0], y, ring[i][1])
        uvs.push(tile > 0 ? ring[i][0] / tile : 0.5 + ring[i][0] / w,
          tile > 0 ? ring[i][1] / tile : 0.5 + ring[i][1] / d)
      }
      for (let i = 0; i < 8; i++) {
        const a = base + 1 + i, b = base + 1 + ((i + 1) % 8)
        if (flip) idx.push(base, b, a); else idx.push(base, a, b)
      }
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
    g.setIndex(idx)
    g.computeVertexNormals()
    return g
  }

  const cyl = (r0, r1, h, seg = 10) => new THREE.CylinderGeometry(r0, r1, h, seg)
  const plane = (w, h) => new THREE.PlaneGeometry(w, h)

  // Hanging cloth. A flat quad reads as painted board: bake in a catenary sag
  // across the span, a slow wind wave, and a hem that hangs lower at the free
  // corners, so the low sun grades across the folds instead of hitting one
  // constant normal. 9x7 verts — nothing, and it merges like any other geo.
  function sagPlane(w, h, sag = 0.16, wave = 0.05, seed = 1) {
    const g = new THREE.PlaneGeometry(w, h, 8, 6)
    const p = g.attributes.position
    const r = mulberry32(seed)
    const ph = r() * 6.283, ph2 = r() * 6.283
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) / w                 // -0.5 .. 0.5
      const v = p.getY(i) / h + 0.5           // 0 hem .. 1 head
      const droop = (0.25 - u * u) * 4 * sag * (1 - v * 0.4)
      p.setY(i, p.getY(i) - droop)
      p.setZ(i, (Math.sin(u * 7.5 + ph) * wave + Math.sin(v * 3.3 + ph2) * wave * 0.55) * (1.15 - v))
    }
    g.computeVertexNormals()
    return g
  }

  // ground-contact dust fillets, flushed to one instanced mesh at the end
  const contactItems = []
  const contact = (x, z, r, a = 1) => contactItems.push({
    x, y: 0.014, z, rx: -Math.PI / 2, ry: rng() * Math.PI, s: r, tint: a,
  })
  // sand banked against an obstruction; wind runs roughly +x across the map
  const driftGeo = new THREE.SphereGeometry(1, 9, 6)
  function bank(x, z, len, h, ry2, wide = 1) {
    put('drift', driftGeo.clone(), x, -h * 0.72, z, 0, ry2, 0, len * 0.5, h * 1.72, wide * 0.5)
  }

  // y = base height (feet), not center
  function putBox(name, w, h, d, x, z, o = {}) {
    const geo = o.bevel
      ? bevelBx(w, h, d, o.bevel, o.tile ?? 0)
      : bx(w, h, d, o.tile ?? 0)
    put(name, geo, x, (o.y ?? 0) + h / 2, z, o.rx ?? 0, o.ry ?? 0, o.rz ?? 0)
  }

  // AABB colliders approximating a Y-rotated box: sliced into slabs along the
  // box's local x so a 6-degree building rotation does not leave invisible
  // walls at the corners.
  function rotCollider(x, z, w, d, h, ry, y = 0, slices = 5) {
    if (Math.abs(ry) < 1e-3) { boxCollider(x, z, w, h, d, y); return }
    const ca = Math.cos(ry), sa = Math.sin(ry)
    for (let i = 0; i < slices; i++) {
      const u0 = -w / 2 + (w * i) / slices, u1 = -w / 2 + (w * (i + 1)) / slices
      let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
      for (const [u, v] of [[u0, -d / 2], [u1, -d / 2], [u1, d / 2], [u0, d / 2]]) {
        const wx = x + u * ca + v * sa, wz = z - u * sa + v * ca
        x0 = Math.min(x0, wx); x1 = Math.max(x1, wx)
        z0 = Math.min(z0, wz); z1 = Math.max(z1, wz)
      }
      addCollider(x0, y, z0, x1, y + h, z1)
    }
  }

  // world-space point of a local offset inside a Y-rotated building
  const bw = (b, u, v) => [
    b.x + u * Math.cos(b.ry || 0) + v * Math.sin(b.ry || 0),
    b.z - u * Math.sin(b.ry || 0) + v * Math.cos(b.ry || 0),
  ]

  // ------------------------------------------------------------- structures
  // Each building is composed, not extruded: a main mass, an upper setback (or
  // two) that breaks the roofline, ground wings/porches where the plan has
  // room, an exterior stair on some, and a roof hut on others. `mass` entries
  // are in the building's local frame (u = along w, v = along d) so a rotated
  // building carries its own parts around with it.
  //   mass  {u,v,w,d,h,y?,ry?,mat?}   upper setbacks use y = main height
  //   stair {dir,off,top,run?}        exterior stair climbing one face
  //   hut   {u,v,w,d,h,dir}           roof access hut
  //   par   [z-, z+, x-, x+]          parapet height per edge (0 = broken away)
  const BLD = [
    { x: -26, z: -20, w: 12, d: 9, h: 6.6, mat: 'plasterA', stories: 2, parapet: true,
      par: [0.95, 0.5, 0.7, 0.42],
      faces: ['x+', 'z+', 'z-'], door: { dir: 'x+', off: -1.6 },
      ac: [{ dir: 'x+', off: 2.4, y: 2.3 }, { dir: 'x+', off: 0.6, y: 5.2 }],
      roof: ['tank', 'antenna', 'dish'], damage: 'se', lean: [{ dir: 'x-', off: 1.2 }],
      mass: [
        { u: -2.2, v: -1.5, w: 7.4, d: 5.4, h: 2.5, y: 6.6 },
        { u: 1.5, v: 6.4, w: 6, d: 4, h: 3.6 },
        { u: -4.6, v: 5.4, w: 2.8, d: 2.2, h: 2.5 },
      ],
      stair: { dir: 'z-', off: -3.6, top: 6.6, run: 1 },
      hut: { u: 3.4, v: -1.4, w: 1.9, d: 1.8, h: 2.1, dir: 'z+' } },

    { x: -17.5, z: -13, w: 5, d: 5, h: 3.2, mat: 'plasterB', stories: 1, parapet: true,
      ry: 0.10, par: [0.5, 0.85, 0.34, 0.6],
      faces: ['z+', 'x+'], door: { dir: 'z+', off: 0.8 }, roof: ['vents'],
      mass: [{ u: 1.1, v: -0.9, w: 2.7, d: 2.6, h: 1.7, y: 3.2 }] },

    { x: 14, z: -25, w: 13, d: 8, h: 4.2, mat: 'plasterB', stories: 1, parapet: true,
      par: [0.45, 0.9, 0.62, 0.45],
      faces: ['z+', 'x-', 'x+'], door: { dir: 'z+', off: -2.2 },
      ac: [{ dir: 'z+', off: 3.6, y: 2.6 }], roof: ['ac', 'antenna', 'dish'],
      awning: { off: -2.2 },
      mass: [{ u: -3.2, v: -0.9, w: 6.2, d: 5.2, h: 3.0, y: 4.2 }],
      stair: { dir: 'x+', off: -2.6, top: 4.2, run: 1 },
      hut: { u: -5.0, v: 1.2, w: 1.9, d: 1.8, h: 2.0, dir: 'x+' } },

    { x: 16, z: -37.5, w: 16, d: 9, h: 5.6, mat: 'concrete', stories: 1, parapet: true,
      par: [0.55, 0.4, 0.55, 0.4],
      faces: ['z+'], roof: ['vents', 'pipe'], bigDoor: true, noBlank: ['x-'],
      lean: [{ dir: 'z-', off: -3.4 }, { dir: 'x+', off: 2.6 }],
      mass: [{ u: 0, v: 0.4, w: 16.1, d: 4.2, h: 1.6, y: 5.6 }] },

    { x: 26, z: 12, w: 11, d: 11, h: 6.9, mat: 'plasterA', stories: 2, parapet: true,
      par: [0.6, 1.05, 0, 0.5],
      faces: ['x-', 'z-', 'z+'], door: { dir: 'x-', off: 2.2 },
      ac: [{ dir: 'x-', off: -1.6, y: 2.4 }, { dir: 'x-', off: -3.4, y: 5.4 }],
      roof: ['tank', 'ac'], damage: 'nw', lean: [{ dir: 'x+', off: -1.8 }],
      mass: [
        { u: 2.1, v: 1.9, w: 6.6, d: 6.6, h: 2.7, y: 6.9 },
        { u: -6.4, v: -3.4, w: 2.6, d: 3.4, h: 2.6 },
      ],
      stair: { dir: 'z+', off: -3.2, top: 6.9, run: 1 } },

    { x: -22, z: 24, w: 8, d: 8, h: 3.8, mat: 'plasterB', stories: 1, parapet: true,
      ry: -0.115, par: [0.42, 0.75, 0.95, 0.5],
      faces: ['z-', 'x+'], door: { dir: 'z-', off: 1.2 }, roof: ['vents', 'antenna'],
      mass: [
        { u: -1.4, v: 1.1, w: 4.6, d: 4.4, h: 2.9, y: 3.8 },
        { u: 0.6, v: -5.4, w: 3.2, d: 2.6, h: 2.4 },
      ],
      hut: null },

    { x: 32, z: -14, w: 5, d: 4, h: 2.6, mat: 'corrugated', stories: 1, parapet: false,
      faces: [], door: null, noBlank: ['z+', 'z-', 'x+', 'x-'] },

    { x: -14, z: -37, w: 9, d: 7, h: 4.6, mat: 'brick', stories: 1, parapet: true,
      ry: 0.085, par: [0.7, 0.45, 0.55, 0.9],
      faces: ['z+', 'x+'], door: { dir: 'z+', off: -1.8 }, roof: ['pipe', 'dish'],
      mass: [{ u: 1.7, v: -0.7, w: 5.0, d: 4.4, h: 2.1, y: 4.6 }] },
  ]

  // ------------------------------------------------------------ ground mega
  // building footprints feed baked contact-AO in the mega ground texture
  const feat = {
    size: 96,
    dirt: [
      { x: -2, z: 26, r: 7 }, { x: 9, z: 7, r: 6 }, { x: -22, z: -8, r: 8 },
      { x: 24, z: -20, r: 7 }, { x: -28, z: 14, r: 6 }, { x: 12, z: -33, r: 5 },
    ],
    pads: [{ x: 14, z: -17, w: 8, d: 5 }, { x: -14, z: 13, w: 6, d: 4 }],
    tracks: [
      [{ x: -2, z: 44 }, { x: -2, z: 30 }, { x: -3, z: 12 }, { x: -1, z: -6 }, { x: -2, z: -26 }, { x: -2, z: -44 }],
      [{ x: 2, z: -30 }, { x: 6, z: -31 }, { x: 10, z: -31.5 }, { x: 16, z: -31 }],
      [{ x: -4, z: 8 }, { x: -12, z: 10 }, { x: -20, z: 14 }, { x: -26, z: 20 }],
      [{ x: 3, z: 26 }, { x: 12, z: 22 }, { x: 22, z: 19 }, { x: 31, z: 21 }, { x: 38, z: 26 }],
      [{ x: 1, z: -8 }, { x: 10, z: -6 }, { x: 20, z: -4 }, { x: 29, z: -6 }, { x: 36, z: -10 }],
      [{ x: -6, z: -18 }, { x: -14, z: -20 }, { x: -22, z: -24 }, { x: -30, z: -30 }],
    ],
    buildings: [
      { x: -26, z: -20, w: 12, d: 9 }, { x: -17.5, z: -13, w: 5, d: 5 },
      { x: 14, z: -25, w: 13, d: 8 }, { x: 16, z: -37.5, w: 16, d: 9 },
      { x: 26, z: 12, w: 11, d: 11 }, { x: -22, z: 24, w: 8, d: 8 },
      { x: -30, z: 2, w: 10, d: 9 }, { x: 32, z: -14, w: 5, d: 4 },
      { x: -14, z: -37, w: 9, d: 7 }, { x: 35, z: 33, w: 3, d: 3 },
      { x: 0, z: -45, w: 90, d: 1.4 }, { x: 0, z: 45, w: 90, d: 1.4 },
      { x: -45, z: 0, w: 1.4, d: 90 }, { x: 45, z: 0, w: 1.4, d: 90 },
    ],
    scorch: [
      { x: -3.5, z: -2, r: 3.2 }, { x: -27, z: 3, r: 2.6 }, { x: 14, z: 20, r: 2.2 },
      { x: -33, z: -28, r: 1.8 }, { x: 28, z: 28, r: 1.6 }, { x: 21, z: -3.5, r: 2.3 },
    ],
    oil: [
      { x: 30.5, z: -11, r: 1.4 }, { x: -9.5, z: -24.5, r: 1.2 },
      { x: 5.5, z: -16, r: 1.6 }, { x: -3, z: -2, r: 1.2 },
    ],
    // churned-up ground where people actually walk: doorways, gate throats,
    // the nests, the market. Breaks the flat colour ramp in the lower frame.
    scuff: [
      { x: -2, z: 40, r: 4 }, { x: -2, z: -40, r: 4 }, { x: 0, z: 13.5, r: 3 },
      { x: 9, z: 6, r: 3.4 }, { x: -19.5, z: -21.6, r: 2.6 }, { x: 20.5, z: 12, r: 2.6 },
      { x: 12, z: -20.6, r: 2.8 }, { x: -14, z: 8, r: 2.4 }, { x: 20, z: -8, r: 2.4 },
      { x: -22, z: 19.6, r: 2.4 }, { x: 6.5, z: -33, r: 3 }, { x: 35, z: 30, r: 2.4 },
    ],
  }

  // secondary building masses shadow the ground too
  for (const b of BLD) {
    for (const m of b.mass || []) {
      if (m.y) continue // upper setbacks float, no ground contact
      const [mx, mz] = bw(b, m.u, m.v)
      feat.buildings.push({ x: mx, z: mz, w: m.w, d: m.d })
    }
  }

  const ground = new THREE.Mesh(new THREE.PlaneGeometry(96, 96, 1, 1), T.groundMega(feat))
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  scene.add(ground)

  // invisible flat plane catches all bullet/LOS rays for the ground (the
  // visible dune apron below is too dense to raycast every frame)
  const groundProxy = new THREE.Mesh(new THREE.PlaneGeometry(460, 460, 1, 1))
  groundProxy.rotation.x = -Math.PI / 2
  groundProxy.visible = false
  groundProxy.userData.surface = 'sand'
  groundProxy.updateMatrixWorld()
  scene.add(groundProxy)
  G.world.solids.push(groundProxy)

  // dune apron: flat under the arena, rolling dunes outside the walls
  {
    const apron = new THREE.PlaneGeometry(460, 460, 76, 76)
    const pos = apron.attributes.position
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i)
      const r = Math.max(Math.abs(x), Math.abs(y))
      if (r > 50) {
        const t = Math.min((r - 50) / 42, 1)
        const e = t * t * (3 - 2 * t)
        const h = e * (1.15 +
          Math.sin(x * 0.055 + y * 0.031) * 0.6 +
          Math.sin(x * 0.021 - y * 0.043 + 1.7) * 0.5 +
          Math.sin(x * 0.013 + y * 0.011) * 0.4)
        pos.setZ(i, Math.max(h, 0) * 1.35)
      }
    }
    apron.computeVertexNormals()
    const m = new THREE.Mesh(apron, T.sand(52))
    m.rotation.x = -Math.PI / 2
    m.position.y = -0.03
    m.receiveShadow = true
    scene.add(m)
  }

  // ------------------------------------------------------------------ road
  // cracked asphalt strip running the full compound north-south
  {
    const road = new THREE.Mesh(new THREE.PlaneGeometry(8, 96, 1, 1), T.road())
    road.rotation.x = -Math.PI / 2
    road.position.set(-2, 0.02, 0)
    road.receiveShadow = true
    road.userData.surface = 'concrete'
    scene.add(road)
    G.world.solids.push(road)
  }

  // ------------------------------------------------------- ground relief
  // The walkable floor is a hard plane at y=0 — the player controller clamps
  // to it and the AI assumes it — so relief here is built *upward* as sand
  // masses rather than by displacing the ground plane downward, which would
  // leave the player walking on air over every swale. Everything in this pass
  // is under 0.35m: readable as terrain, ignorable as collision, exactly like
  // the existing wall drifts.
  {
    // 1) road shoulder: the asphalt used to terminate in a razor-straight line
    //    against the sand for 96m. Banked sand along both edges plus overwash
    //    fingers reaching across the carriageway break that edge up.
    for (let i = 0; i < 13; i++) {
      const z = -44 + i * 7.2 + (rng() - 0.5) * 2.2
      if (Math.abs(z) > 40 && Math.abs(z) < 47) continue // keep the gate throats clear
      for (const [ex, s] of [[-6.25, -1], [2.25, 1]]) {
        if (rng() < 0.18) continue
        bank(ex + s * (rng() - 0.5) * 0.4, z, 5 + rng() * 5, 0.13 + rng() * 0.09, 0, 1.5 + rng())
      }
    }
    for (const [fx, fz, fl] of [[-4.6, -28, 5], [0.4, -9, 4.2], [-3.2, 15, 5.5],
      [1.2, 33, 4], [-5.0, -38, 3.6], [-1.4, 24, 4.6]]) {
      bank(fx, fz, fl, 0.085, Math.PI / 2 + (rng() - 0.5) * 0.5, 2.2 + rng() * 1.6)
    }

    // 2) broad berms across the open plaza: something for the low sun to rake
    //    and for the eye to read distance against
    for (const [bx2, bz, bl, bh, br, bwd] of [
      [24, 25.5, 17, 0.32, 0.55, 5.0], [-33, -30, 14, 0.3, -0.5, 4.4],
      [34.8, 3, 15, 0.28, 1.35, 4.0], [12, 33, 13, 0.26, -0.42, 3.6],
      [-30, 36, 12, 0.3, 0.75, 3.4], [-38, 12, 13, 0.26, 1.5, 3.2],
      [8, -42, 11, 0.24, 0.2, 3.0], [-22, -30, 9, 0.22, 0.9, 2.6],
      [26, -32, 8, 0.2, -0.7, 2.4], [-11, 20, 7.5, 0.2, 0.5, 2.2],
    ]) {
      bank(bx2, bz, bl, bh, br, bwd)
      // a lower secondary ridge alongside so it is not one clean lozenge
      bank(bx2 + Math.sin(br) * 2.6, bz + Math.cos(br) * 2.6, bl * 0.62,
        bh * 0.6, br + 0.25, bwd * 0.7)
    }

    // 3) blast craters: a real depression is impossible against a flat floor,
    //    but the thrown-up rim lip is what actually reads from eye level, and
    //    the scorch is already baked into the ground splat underneath.
    for (const [cx, cz, cr] of [[14, 20, 2.2], [-33, -28, 1.9], [28, 28, 1.7], [21, -3.5, 2.0]]) {
      const n = 11
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2 + rng() * 0.2
        const rr = cr * (0.92 + rng() * 0.22)
        bank(cx + Math.cos(a) * rr, cz + Math.sin(a) * rr,
          cr * 0.95, 0.13 + rng() * 0.11, a + Math.PI / 2, 1.1 + rng() * 0.5)
      }
    }
  }

  // -------------------------------------------------- perimeter walls/gates
  // road gap x -6.8..2.8 in the north + south walls, closed with metal gates
  {
    const H = 4.2, TH = 1.2
    const wallMats = ['concDark', 'concrete', 'plasterC']
    // The boundary wall is the biggest continuous surface in the shot set, and
    // as one extruded slab with one coping height it carried no information at
    // all — a dead straight band across every frame. Built instead as discrete
    // cast panels: expressed vertical joints, a coping that steps between
    // panels, a stained plinth, mixed panel material, and bays that have been
    // blown out and patched. The collider stays a single full-height run so the
    // level boundary is never actually breachable.
    const wallSeg = (x, z, w, d) => {
      const horiz = w > d
      const len = horiz ? w : d
      const th = horiz ? d : w
      const n = Math.max(2, Math.round(len / 7.4))
      const pl = len / n
      const c0 = (horiz ? x : z) - len / 2
      const inward = horiz ? (z > 0 ? -1 : 1) : (x > 0 ? -1 : 1)
      boxCollider(x, z, w + 0.01, H + 0.3, d + 0.01)
      for (let i = 0; i < n; i++) {
        const cc = c0 + pl * (i + 0.5)
        const px2 = horiz ? cc : x, pz2 = horiz ? z : cc
        const mat = wallMats[(rng() * 3) | 0]
        const roll = rng()
        const pw = horiz ? pl - 0.06 : th
        const pd = horiz ? th : pl - 0.06
        if (roll < 0.09) {
          // blown bay: stub course, rubble both sides, a corrugated sheet
          // lashed across the gap and hescos stacked behind it
          const sh = 0.9 + rng() * 0.5
          putBox(mat, pw, sh, pd, px2, pz2, { tile: 3.4, bevel: 0.05 })
          for (let k = 0; k < 4; k++) {
            const t = (rng() - 0.5) * pl * 0.8
            const cl = 0.7 + rng() * 0.9, ct = th * 0.9
            putBox('plasterC', horiz ? cl : ct, 0.3 + rng() * 0.55, horiz ? ct : cl,
              px2 + (horiz ? t : 0), pz2 + (horiz ? 0 : t),
              { y: sh, tile: 2.4, ry: (rng() - 0.5) * 0.3, rz: (rng() - 0.5) * 0.22 })
          }
          for (let k = 0; k < 5; k++) {
            put('darkMetal', cyl(0.013, 0.013, 0.5 + rng() * 0.7, 4),
              px2 + (horiz ? (rng() - 0.5) * pl * 0.7 : inward * 0.2),
              sh + 0.5, pz2 + (horiz ? inward * 0.2 : (rng() - 0.5) * pl * 0.7),
              (rng() - 0.5) * 0.9, 0, (rng() - 0.5) * 0.9)
          }
          putBox('corrugated', horiz ? pl * 0.72 : 0.08, 2.5, horiz ? 0.08 : pl * 0.72,
            px2 + (horiz ? 0 : inward * (th / 2 + 0.06)),
            pz2 + (horiz ? inward * (th / 2 + 0.06) : 0),
            { y: 0.5, ry: (rng() - 0.5) * 0.05, rz: horiz ? 0.03 : 0 })
          contact(px2 + (horiz ? 0 : inward * 1.4), pz2 + (horiz ? inward * 1.4 : 0), 5.2)
          bank(px2 + (horiz ? 0 : inward * 1.1), pz2 + (horiz ? inward * 1.1 : 0),
            pl * 0.8, 0.34, horiz ? 0 : Math.PI / 2, 2.4)
          continue
        }
        const jagged = roll < 0.2
        const ph = jagged ? H * (0.62 + rng() * 0.12) : H + (rng() - 0.5) * 0.34
        putBox(mat, pw, ph, pd, px2, pz2, { tile: 3.4, bevel: 0.05 })
        if (jagged) {
          // shelled top: broken masonry teeth instead of a coping course
          for (let k = 0; k < 3; k++) {
            const t = (rng() - 0.5) * pl * 0.7
            const cl = 0.8 + rng() * 1.1, ct = th * 0.85
            putBox(mat, horiz ? cl : ct, 0.25 + rng() * 0.5, horiz ? ct : cl,
              px2 + (horiz ? t : 0), pz2 + (horiz ? 0 : t),
              { y: ph, tile: 2.4, rz: (rng() - 0.5) * 0.18 })
          }
        } else {
          putBox('concDark', pw + (horiz ? 0 : 0.3), 0.2 + rng() * 0.09, pd + (horiz ? 0.3 : 0),
            px2, pz2, { y: ph, tile: 3.4, bevel: 0.04 })
        }
        // expressed construction joint between panels
        putBox('concDark', horiz ? 0.16 : th + 0.1, ph * 0.98, horiz ? th + 0.1 : 0.16,
          px2 + (horiz ? pl / 2 : 0), pz2 + (horiz ? 0 : pl / 2), { tile: 2.4, bevel: 0.03 })
        // stained plinth / splash zone
        putBox('concDark', pw + 0.06, 0.52, pd + 0.1, px2, pz2, { tile: 1.6, bevel: 0.04 })
        // grime washing down the inner face
        if (rng() < 0.55) {
          const so = (rng() - 0.5) * pl * 0.6
          put('stain', plane(1.5 + rng() * 1.4, ph * 0.72),
            px2 + (horiz ? so : inward * (th / 2 + 0.05)), ph * 0.42,
            pz2 + (horiz ? inward * (th / 2 + 0.05) : so),
            0, horiz ? (inward > 0 ? 0 : Math.PI) : inward * Math.PI / 2, 0)
        }
      }
    }
    wallSeg(-25.9, -45, 38.2, TH); wallSeg(23.9, -45, 42.2, TH)
    wallSeg(-25.9, 45, 38.2, TH); wallSeg(23.9, 45, 42.2, TH)
    wallSeg(-45, 0, TH, 90); wallSeg(45, 0, TH, 90)

    // buttresses on inner faces for rhythm
    for (const [x, z] of [
      [-36, -44.05], [-16, -44.05], [14, -44.05], [36, -44.05],
      [-36, 44.05], [-16, 44.05], [14, 44.05], [36, 44.05],
      [-44.05, -36], [-44.05, -16], [-44.05, 4], [-44.05, 24],
      [44.05, -34], [44.05, -14], [44.05, 6], [44.05, 26],
    ]) {
      putBox('concDark', z > 40 || z < -40 ? 0.8 : 0.7, 3.3, z > 40 || z < -40 ? 0.7 : 0.8, x, z, { tile: 3.4 })
      boxCollider(x, z, 0.9, 3.3, 0.9)
    }

    // gates (north + south): pillars + double corrugated leaves + crossbar
    for (const gz of [-45, 45]) {
      const s = Math.sign(gz)
      for (const gx of [-7.2, 3.2]) {
        putBox('concrete', 0.9, 3.9, 0.9, gx, gz, { tile: 3 })
        boxCollider(gx, gz, 1.0, 3.9, 1.0)
      }
      putBox('corrugated', 4.85, 2.9, 0.1, -4.35, gz - s * 0.1, { ry: s * 0.05 })
      putBox('corrugated', 4.85, 2.9, 0.1, 0.55, gz + s * 0.08, { ry: -s * 0.07 })
      putBox('darkMetal', 9.6, 0.12, 0.14, -1.95, gz, { y: 2.55 })
      putBox('darkMetal', 9.6, 0.12, 0.14, -1.95, gz, { y: 0.55 })
      addCollider(-6.9, 0, gz - 0.35, 2.9, 3.5, gz + 0.35)
    }
  }

  // ------------------------------------------------------------- buildings
  const doorSpots = [] // for pock clusters near entries

  // face frame: origin on the wall face, outward normal, and the yaw that maps
  // a box's local +z to that normal and local +x to the face tangent.
  function faceOf(b, dir, off) {
    const R = b.ry || 0
    let u, v, nu, nv, base
    if (dir === 'z+') { u = off; v = b.d / 2; nu = 0; nv = 1; base = 0 }
    else if (dir === 'z-') { u = off; v = -b.d / 2; nu = 0; nv = -1; base = Math.PI }
    else if (dir === 'x+') { u = b.w / 2; v = off; nu = 1; nv = 0; base = Math.PI / 2 }
    else { u = -b.w / 2; v = off; nu = -1; nv = 0; base = -Math.PI / 2 }
    const [x, z] = bw(b, u, v)
    const c = Math.cos(R), s = Math.sin(R)
    const ry = base + R
    return { x, z, nx: nu * c + nv * s, nz: -nu * s + nv * c, ry, tx: Math.cos(ry), tz: -Math.sin(ry) }
  }
  // place a box on a face: W along the wall, H vertical, D out of the wall
  function facePut(name, f, tOff, y, W, H, D, out, tile = 0, extraRy = 0) {
    put(name, bx(W, H, D, tile),
      f.x + f.tx * tOff + f.nx * out, y, f.z + f.tz * tOff + f.nz * out,
      0, f.ry + extraRy, 0)
  }

  // A window is not a black rectangle painted on a box. It is a glazed plane
  // set behind a four-sided reveal that stands proud of the facade, so the low
  // sun throws a hard bar of shadow across the head and down one jamb. That
  // recess read is what stops a building looking like cardboard.
  function opening(b, dir, off, cy, ww, wh, kind) {
    const f = faceOf(b, dir, off)
    const P = 0.17          // how far the surround stands off the wall
    const T = 0.13          // reveal member thickness
    const inner = kind === 'board' ? 'wood' : kind === 'room' ? 'room'
      : kind === 'glass' ? 'glass' : 'interior'
    put(inner, plane(ww, wh), f.x + f.nx * 0.012, cy, f.z + f.nz * 0.012, 0, f.ry, 0)
    // Glazing with nothing behind it is a painted rectangle. A dark backing
    // plate set back into the reveal gives the opening depth and parallax, and
    // stops the glass reading as an opaque brown panel when it catches no sky.
    if (kind === 'glass') {
      put('interior', plane(ww * 0.96, wh * 0.96),
        f.x - f.nx * 0.16, cy - 0.03, f.z - f.nz * 0.16, 0, f.ry, 0)
    }
    // head / lintel, oversailing so it casts onto the glass
    facePut('concrete', f, 0, cy + wh / 2 + 0.1, ww + T * 2 + 0.2, 0.19, P + 0.05, (P + 0.05) / 2, 1.4)
    // sill, deeper still and slightly wider — the drip edge
    facePut('concrete', f, 0, cy - wh / 2 - 0.07, ww + T * 2 + 0.3, 0.13, P + 0.11, (P + 0.11) / 2, 1.4)
    // jambs
    for (const s of [-1, 1]) {
      facePut(b.mat, f, s * (ww / 2 + T / 2), cy, T, wh + 0.04, P, P / 2, 1.4)
    }
    if (kind === 'board') return
    // frame on about half of them
    if (rng() < 0.5) {
      facePut('wood', f, 0, cy, ww - 0.03, 0.055, 0.05, 0.055, 1)
      facePut('wood', f, 0, cy, 0.05, wh - 0.03, 0.05, 0.055, 1)
    }
    const r = rng()
    if (r < 0.28) {
      // shutters folded back against the facade, one hanging crooked. Half of
      // them are painted: faded teal and blue joinery is the traditional
      // complement to the tan render and the only cool note on the facades.
      const sm = rng() < 0.5 ? 'wood' : (rng() < 0.6 ? 'paintTeal' : 'paintBlue')
      for (const s of [-1, 1]) {
        facePut(sm, f, s * (ww * 0.5 + T + 0.24), cy, ww * 0.46, wh * 0.92, 0.05,
          P * 0.55, 1, s > 0 ? 0.05 : 0)
      }
    } else if (r < 0.44) {
      // cloth pinned over the opening, sagging and blowing out at the bottom
      const cb = ['cloth', 'clothB', 'clothC', 'clothD'][(rng() * 4) | 0]
      put(cb, sagPlane(ww * 0.92, wh * (0.55 + rng() * 0.3), 0.09, 0.035, 900 + (cy * 31 + off * 7) | 0),
        f.x + f.nx * 0.055, cy + wh * 0.16, f.z + f.nz * 0.055, 0.12, f.ry, 0)
    }
  }

  // Lean-to shed propped against a blank wall. A 12m face of bare render with
  // nothing standing against it is the single emptiest thing a frame can
  // contain; a shed gives the wall scale, an occluder, and a shadow that is not
  // the building's own.
  function leanTo(b, dir, off) {
    const f = faceOf(b, dir, off)
    const W = 3.5, D = 2.1, hi = 2.5, lo = 2.0
    const tilt = Math.atan2(hi - lo, D)
    const cx = f.x + f.nx * (D / 2), cz = f.z + f.nz * (D / 2)
    const rx0 = dir === 'z+' || dir === 'x-' ? -tilt : tilt
    put('corrugated', bx(W, 0.07, D + 0.3, 1.1), cx, (hi + lo) / 2 + 0.05, cz, rx0, f.ry, 0)
    for (const s of [-1, 1]) {
      const pxp = cx + f.tx * s * (W / 2 - 0.12) + f.nx * (D / 2 - 0.05)
      const pzp = cz + f.tz * s * (W / 2 - 0.12) + f.nz * (D / 2 - 0.05)
      put('wood', cyl(0.07, 0.08, lo, 6), pxp, lo / 2, pzp)
      put('darkMetal', bx(0.05, 0.05, D * 0.9), pxp, lo - 0.12, pzp, 0, f.ry, 0)
    }
    // back wall of loose planks + a couple of stored boxes
    facePut('wood', f, 0, 1.0, W - 0.4, 1.9, 0.07, 0.28, 1.2)
    put('wood', bx(0.8, 0.8, 0.7, 1), cx - f.tx * 0.9 - f.nx * 0.3, 0.4, cz - f.tz * 0.9 - f.nz * 0.3,
      0, f.ry + 0.3, 0)
    put('wood', bx(0.6, 0.55, 0.55, 1), cx - f.tx * 0.9 - f.nx * 0.3, 1.08,
      cz - f.tz * 0.9 - f.nz * 0.3, 0, f.ry - 0.2, 0)
    put('paintBlue', bx(0.44, 0.62, 0.44, 1), cx + f.tx * 1.0 - f.nx * 0.2, 0.31,
      cz + f.tz * 1.0 - f.nz * 0.2, 0, f.ry + 0.5, 0)
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity
    for (const [ta, na] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      const wx = cx + f.tx * ta * W / 2 + f.nx * na * D / 2
      const wz = cz + f.tz * ta * W / 2 + f.nz * na * D / 2
      x0 = Math.min(x0, wx); x1 = Math.max(x1, wx)
      z0 = Math.min(z0, wz); z1 = Math.max(z1, wz)
    }
    addCollider(x0, 0, z0, x1, 1.95, z1)
    contact(cx, cz, W + 2.2, 1)
    bank(cx + f.nx * 0.4, cz + f.nz * 0.4, W, 0.24, f.ry, 1.4)
  }

  // Voussoir arch over an opening. Every mass in the compound is an
  // axis-aligned box; a radial arch is the cheapest non-rectilinear vocabulary
  // available and it lands on the one element the eye always goes to — the
  // door. Euler order is YXZ, so the rz term rotates each stone about the face
  // normal, which is what makes it radial rather than a corbelled staircase.
  function archHead(f, tOff, y0, w, name) {
    const n = 9, r = w / 2 + 0.14
    for (let i = 0; i < n; i++) {
      const a = Math.PI * (0.045 + 0.91 * (i / (n - 1)))
      const t = tOff - Math.cos(a) * r
      const y = y0 + Math.sin(a) * r
      const g = bx(0.24, 0.4, 0.34, 1.2)
      put(name, g, f.x + f.tx * t + f.nx * 0.17, y, f.z + f.tz * t + f.nz * 0.17,
        0, f.ry, Math.PI / 2 - a)
    }
    // keystone
    put('concrete', bx(0.28, 0.5, 0.36, 1.2),
      f.x + f.tx * tOff + f.nx * 0.19, y0 + r + 0.04, f.z + f.tz * tOff + f.nz * 0.19,
      0, f.ry, 0)
  }

  function acUnit(b, dir, off, cy) {
    const f = faceOf(b, dir, off)
    facePut('metal', f, 0, cy, 0.74, 0.52, 0.46, 0.24, 1)
    facePut('darkMetal', f, 0, cy, 0.62, 0.4, 0.05, 0.46, 1)
    facePut('darkMetal', f, 0.32, cy - 0.42, 0.05, 0.3, 0.05, 0.2)   // bracket
    facePut('darkMetal', f, -0.32, cy - 0.42, 0.05, 0.3, 0.05, 0.2)
    // condensate trail: every AC unit in a hot country paints one down the wall
    put('stain', plane(0.62, cy * 0.85),
      f.x + f.tx * 0.12 + f.nx * 0.04, (cy - 0.35) * 0.5,
      f.z + f.tz * 0.12 + f.nz * 0.04, 0, f.ry, 0)
  }

  // exterior stair: solid stepped masses climbing one face. Risers stay under
  // the controller's 0.42 step height so the roofs are actually reachable.
  function exteriorStair(b, sp) {
    const f = faceOf(b, sp.dir, 0)
    const rise = 0.35, tread = 0.34, wide = 1.15
    const n = Math.max(3, Math.round(sp.top / rise))
    const dirSign = sp.run ?? 1
    for (let i = 0; i < n; i++) {
      const h = (i + 1) * rise
      const t = sp.off + dirSign * (i + 0.5) * tread
      facePut('concDark', f, t, h / 2, tread, h, wide, wide / 2 + 0.02, 1.6)
      const cx = f.x + f.tx * t + f.nx * (wide / 2 + 0.02)
      const cz = f.z + f.tz * t + f.nz * (wide / 2 + 0.02)
      addCollider(cx - 0.6, 0, cz - 0.6, cx + 0.6, h, cz + 0.6)
    }
    // top landing + a thin handrail so the silhouette is not just a wedge
    const tl = sp.off + dirSign * (n + 0.6) * tread
    facePut('concDark', f, tl, sp.top / 2, tread * 2.2, sp.top, wide, wide / 2 + 0.02, 1.6)
    const lx = f.x + f.tx * tl + f.nx * (wide / 2 + 0.02)
    const lz = f.z + f.tz * tl + f.nz * (wide / 2 + 0.02)
    addCollider(lx - 0.6, 0, lz - 0.6, lx + 0.6, sp.top, lz + 0.6)
    for (let i = 0; i <= n; i += 3) {
      const t = sp.off + dirSign * (i + 0.5) * tread
      facePut('darkMetal', f, t, (i + 1) * rise + 0.5, 0.05, 1.0, 0.05, wide + 0.02)
    }
    facePut('darkMetal', f, sp.off + dirSign * n * tread * 0.5, sp.top * 0.5 + 0.95,
      n * tread, 0.05, 0.05, wide + 0.02, 0, 0)
  }

  function building(b) {
    const R = b.ry || 0
    const T3 = 3.2
    putBox(b.mat, b.w, b.h, b.d, b.x, b.z, { tile: T3, ry: R, bevel: 0.06 })
    rotCollider(b.x, b.z, b.w, b.d, b.h + (b.parapet ? 0.6 : 0), R)

    // secondary masses: upper setbacks and ground wings
    for (const m of b.mass || []) {
      const [mx, mz] = bw(b, m.u, m.v)
      const mr = R + (m.ry || 0)
      const my = m.y || 0
      putBox(m.mat || b.mat, m.w, m.h, m.d, mx, mz, { tile: T3, ry: mr, bevel: 0.055, y: my })
      rotCollider(mx, mz, m.w, m.d, m.h, mr, my)
      // coping cap: every mass terminates in a shadow line, not a raw edge
      putBox('concrete', m.w + 0.2, 0.13, m.d + 0.2, mx, mz, { tile: 2, ry: mr, y: my + m.h, bevel: 0.04 })
      if (!my) {
        // string course where a ground wing meets the main mass
        putBox('concrete', m.w + 0.14, 0.1, m.d + 0.14, mx, mz, { tile: 2, ry: mr, y: m.h * 0.62 })
      }
    }

    // parapet with a different height on every edge, coped, sometimes broken
    if (b.parapet) {
      const t = 0.24
      const P = b.par || [0.5, 0.5, 0.5, 0.5]
      const edge = (ph, w, d, u, v) => {
        if (ph <= 0.01) return
        const [ex, ez] = bw(b, u, v)
        putBox(b.mat, w, ph, d, ex, ez, { y: b.h, tile: T3, ry: R, bevel: 0.035 })
        putBox('concDark', w + 0.12, 0.09, d + 0.12, ex, ez, { y: b.h + ph, tile: 2, ry: R })
      }
      edge(P[0], b.w, t, 0, -b.d / 2 + t / 2)
      edge(P[1], b.w, t, 0, b.d / 2 - t / 2)
      edge(P[2], t, b.d - 2 * t, -b.w / 2 + t / 2, 0)
      edge(P[3], t, b.d - 2 * t, b.w / 2 - t / 2, 0)
      // a broken edge leaves a stub and a spill of rubble on the parapet
      if (P.some((p) => p <= 0.01)) {
        const [sx, sz] = bw(b, -b.w / 2 + t / 2, -b.d / 2 + 1.1)
        putBox(b.mat, t, 0.34, 1.6, sx, sz, { y: b.h, tile: T3, ry: R })
      }
    }

    // cornice band under the parapet and a storey string course
    putBox('concDark', b.w + 0.22, 0.14, b.d + 0.22, b.x, b.z, { y: b.h - 0.16, tile: 2, ry: R, bevel: 0.03 })
    if (b.stories === 2) {
      putBox('concrete', b.w + 0.18, 0.16, b.d + 0.18, b.x, b.z, { y: 3.1, tile: 2, ry: R, bevel: 0.03 })
    }
    // plinth: buildings meet the ground on a base course, never a raw edge
    putBox('concDark', b.w + 0.16, 0.34, b.d + 0.16, b.x, b.z, { tile: 2, ry: R, bevel: 0.04 })

    // Blank faces — the ones with no window array — are the largest flat areas
    // in the level, and they are the ones sitting in shade. Relief alone will
    // not save them because there is no key light to model it, so they get a
    // full kit: pilasters that pick up the sky gradient, an expressed block
    // course, a recessed panel band, a service pipe run with brackets, a vent
    // grille and a run-off wash. All of it survives in ambient.
    for (const dir of ['z+', 'z-', 'x+', 'x-']) {
      if ((b.faces || []).includes(dir)) continue
      if (b.door && b.door.dir === dir) continue
      if ((b.noBlank || []).includes(dir)) continue // face carries hand-placed detail
      const span = (dir === 'z+' || dir === 'z-') ? b.w : b.d
      if (span < 3.6 || b.h < 2.6) continue
      const f = faceOf(b, dir, 0)
      const np = Math.max(2, Math.round(span / 3.6))
      const gapT = span / np
      for (let i = 0; i < np; i++) {
        const t = -span / 2 + gapT * (i + 0.5)
        facePut(b.mat, f, t, 0.34 + (b.h - 0.62) / 2, 0.52, b.h - 0.62, 0.2, 0.1, 2.6)
        facePut('concDark', f, t, b.h - 0.34, 0.66, 0.12, 0.24, 0.12, 1.4) // pilaster cap
      }
      facePut('concDark', f, 0, 0.78, span - 0.2, 0.42, 0.1, 0.05, 1.1)   // block course
      facePut('concrete', f, 0, b.h * 0.66, span - 0.5, 0.13, 0.09, 0.045, 2) // string course
      if (rng() < 0.75) {
        const py2 = b.h * 0.36
        facePut('darkMetal', f, 0, py2, span - 1.0, 0.08, 0.08, 0.15)
        for (const t of [-span * 0.3, 0, span * 0.3]) {
          facePut('metal', f, t, py2, 0.14, 0.17, 0.06, 0.09)
        }
        facePut('darkMetal', f, span * 0.34, py2 - 0.9, 0.08, 1.8, 0.08, 0.15) // drop leg
      }
      if (rng() < 0.6) {
        facePut('darkMetal', f, -span * 0.28, b.h * 0.74, 0.62, 0.46, 0.06, 0.075)
        facePut('metal', f, -span * 0.28, b.h * 0.74, 0.68, 0.52, 0.04, 0.055)
      }
      const st = -span / 2 + gapT * (1 + ((rng() * Math.max(1, np - 1)) | 0))
      put('stain', plane(Math.min(1.7, gapT - 0.7), b.h * 0.62),
        f.x + f.tx * st + f.nx * 0.055, b.h * 0.6,
        f.z + f.tz * st + f.nz * 0.055, 0, f.ry, 0)
    }

    // windows
    for (const dir of b.faces || []) {
      const horiz = dir === 'z+' || dir === 'z-'
      const along = horiz ? b.w : b.d
      const n = Math.max(1, Math.floor((along - 1.8) / 2.4))
      const step = along / n
      const stories = b.stories === 2 ? [1.6, 4.6] : [1.55]
      for (let i = 0; i < n; i++) {
        const off = -along / 2 + step * (i + 0.5)
        for (const cy of stories) {
          if (b.door && b.door.dir === dir && cy < 3 && Math.abs(off - b.door.off) < 1.35) continue
          const k = rng()
          const kind = k < 0.16 ? 'board' : k < 0.46 ? 'room' : k < 0.86 ? 'glass' : 'dark'
          opening(b, dir, off, cy, 1.0, 1.3, kind)
        }
      }
    }
    // door: jambs, a threshold, and a leaf hanging open on some
    if (b.door) {
      opening(b, b.door.dir, b.door.off, 1.15, 1.15, 2.3, 'room')
      const f = faceOf(b, b.door.dir, b.door.off)
      const dx = f.x + f.nx * 0.26, dz = f.z + f.nz * 0.26
      if (rng() < 0.6) archHead(f, b.door.off, 2.34, 1.45, b.mat)
      facePut('concrete', f, 0, 0.07, 1.5, 0.14, 0.52, 0.26, 1.2)
      if (rng() < 0.55) {
        facePut('wood', f, 0.42, 1.18, 1.0, 2.2, 0.06, 0.55, 1, 0.7)
      }
      doorSpots.push([dx, dz])
    }
    for (const ac of b.ac || []) acUnit(b, ac.dir, ac.off, ac.y)
    for (const ln of b.lean || []) leanTo(b, ln.dir, ln.off)

    // downpipe + a horizontal service run: facades need something vertical
    {
      const pd = (b.faces && b.faces[0]) || 'z+'
      const f = faceOf(b, pd, 0)
      const span = (pd === 'z+' || pd === 'z-') ? b.w : b.d
      const t0 = span * 0.38
      facePut('darkMetal', f, t0, b.h * 0.5, 0.09, b.h - 0.3, 0.09, 0.11)
      for (let i = 0; i < 3; i++) {
        facePut('metal', f, t0, 0.8 + i * (b.h - 1.4) / 2, 0.2, 0.06, 0.06, 0.15)
      }
      facePut('darkMetal', f, t0 - 0.26, 0.34, 0.5, 0.09, 0.09, 0.11, 0, 0.6)
    }

    // roof access hut
    if (b.hut) {
      const [hx, hz] = bw(b, b.hut.u, b.hut.v)
      putBox(b.mat, b.hut.w, b.hut.h, b.hut.d, hx, hz, { y: b.h, tile: 2.2, ry: R, bevel: 0.04 })
      putBox('concrete', b.hut.w + 0.18, 0.1, b.hut.d + 0.18, hx, hz, { y: b.h + b.hut.h, tile: 2, ry: R })
      const hf = faceOf({ x: hx, z: hz, w: b.hut.w, d: b.hut.d, ry: R }, b.hut.dir, 0)
      put('interior', plane(0.8, 1.7), hf.x + hf.nx * 0.02, b.h + 0.87, hf.z + hf.nz * 0.02, 0, hf.ry, 0)
      rotCollider(hx, hz, b.hut.w, b.hut.d, b.hut.h, R, b.h)
    }
    if (b.stair) exteriorStair(b, b.stair)

    // rooftop clutter (local frame so it rides a rotated building)
    const ry = b.h
    const rput = (name, geo, u, y, v, rx2 = 0, ry2 = 0, rz2 = 0) => {
      const [wx, wz] = bw(b, u, v)
      put(name, geo, wx, y, wz, rx2, ry2 + R, rz2)
    }
    for (const item of b.roof || []) {
      if (item === 'tank') {
        rput('metal', cyl(0.55, 0.55, 0.95, 12), b.w * 0.22, ry + 0.475, -b.d * 0.18)
        rput('darkMetal', cyl(0.04, 0.04, 0.8, 6), b.w * 0.22 + 0.5, ry + 0.2, -b.d * 0.18, 0, 0, 1.2)
        rput('darkMetal', bx(1.5, 0.09, 0.09), b.w * 0.22, ry + 0.04, -b.d * 0.18)
      } else if (item === 'antenna') {
        rput('darkMetal', cyl(0.02, 0.02, 2.5, 5), -b.w * 0.3, ry + 1.25, b.d * 0.28)
        rput('darkMetal', bx(0.5, 0.02, 0.02), -b.w * 0.3, ry + 2.2, b.d * 0.28)
        rput('darkMetal', bx(0.34, 0.02, 0.02), -b.w * 0.3, ry + 1.85, b.d * 0.28)
      } else if (item === 'ac') {
        rput('metal', bx(0.9, 0.5, 0.7, 1), -b.w * 0.2, ry + 0.25, -b.d * 0.1, 0, 0.4, 0)
      } else if (item === 'vents') {
        for (let i = 0; i < 3; i++) {
          rput('corrugated', bx(0.5, 0.45, 0.5), -b.w * 0.25 + i * 1.1, ry + 0.22, b.d * 0.2, 0, rng(), 0)
        }
      } else if (item === 'pipe') {
        rput('darkMetal', cyl(0.05, 0.05, b.d * 0.7, 6), b.w / 2 - 0.15, ry + 0.1, 0, Math.PI / 2, 0, 0)
      } else if (item === 'dish') {
        const du = b.w * 0.34, dv = -b.d * 0.32
        rput('darkMetal', cyl(0.05, 0.05, 0.9, 6), du, ry + 0.45, dv)
        const bowl = new THREE.SphereGeometry(0.44, 12, 7, 0, Math.PI * 2, 0, Math.PI * 0.44)
        rput('metal', bowl, du, ry + 0.95, dv, 2.3, 0.6, 0)
        rput('darkMetal', cyl(0.025, 0.025, 0.42, 5), du + 0.2, ry + 1.05, dv + 0.18, 1.2, 0, 0.5)
      }
    }
    // damaged corner: exposed brick + jagged cap + rebar
    if (b.damage) {
      const sx = b.damage.includes('e') ? 1 : -1
      const sz = b.damage.includes('s') ? 1 : -1
      const cx = b.x + sx * (b.w / 2 - 0.01), cz = b.z + sz * (b.d / 2 - 0.01)
      // Brick patches on both faces at the top corner. Bare rectangles read as
      // stickers, so each one is recessed behind a broken lip of the render
      // that failed around it — the lip is what sells it as spalled masonry.
      put('brick', bx(0.08, 1.5, 1.6, 1.6), cx + sx * 0.01, b.h - 0.9, cz - sz * 0.5)
      put('brick', bx(1.6, 1.3, 0.08, 1.6), cx - sx * 0.55, b.h - 0.75, cz + sz * 0.01)
      put('brick', bx(0.08, 0.8, 0.9, 1.6), cx + sx * 0.01, b.h - 2.0, cz - sz * 0.3)
      for (let i = 0; i < 5; i++) {
        const t = -0.7 + i * 0.36
        put(b.mat, bx(0.1, 0.16 + rng() * 0.3, 0.3 + rng() * 0.24, 1.4),
          cx + sx * 0.06, b.h - 1.66 + rng() * 0.16, cz - sz * (0.5 + t * 0.55),
          0, 0, (rng() - 0.5) * 0.2)
        put(b.mat, bx(0.3 + rng() * 0.26, 0.14 + rng() * 0.3, 0.1, 1.4),
          cx - sx * (0.5 + t * 0.55), b.h - 1.42 + rng() * 0.16, cz + sz * 0.06,
          0, 0, (rng() - 0.5) * 0.2)
      }
      // jagged rubble cap on the parapet corner
      put('plasterC', bx(0.8, 0.5, 0.6), cx - sx * 0.3, b.h + 0.1, cz - sz * 0.25, 0.15, 0.3, -0.12)
      put('plasterC', bx(0.5, 0.4, 0.45), cx - sx * 0.7, b.h + 0.2, cz - sz * 0.6, -0.1, 0.5, 0.2)
      // rebar
      for (let i = 0; i < 4; i++) {
        put('darkMetal', cyl(0.014, 0.014, 0.6 + rng() * 0.5, 4),
          cx - sx * (0.1 + rng() * 0.5), b.h + 0.3, cz - sz * (0.1 + rng() * 0.5),
          (rng() - 0.5) * 0.7, 0, (rng() - 0.5) * 0.7)
      }
      b._dmgBase = [cx - sx * 0.4, cz - sz * 0.4]
      // plaster dust + rubble wash on the ground directly under the break
      contact(cx + sx * 0.9, cz + sz * 0.9, 4.4)
    }
  }

  for (const b of BLD) building(b)

  // Shack: barrel-vaulted corrugated roof. One curved silhouette in a level
  // built entirely from boxes reads out of all proportion to what it costs.
  {
    // rz lays the cylinder axis along x; the 0.4 local-x scale flattens the
    // arch to a 1m rise over a 5m span instead of a half pipe
    const vault = new THREE.CylinderGeometry(2.5, 2.5, 5.6, 14, 1, true, 0, Math.PI)
    put('corrugated', vault, 32, 2.55, -14, 0, 0, Math.PI / 2, 0.4, 1, 1)
    for (const s of [-1, 1]) {
      put('corrugated', new THREE.CircleGeometry(2.5, 14, 0, Math.PI),
        32 + s * 2.8, 2.55, -14, 0, s > 0 ? Math.PI / 2 : -Math.PI / 2, 0, 1, 0.4, 1)
    }
    put('darkMetal', bx(5.8, 0.1, 0.1), 32, 2.5, -16.4)
    put('darkMetal', bx(5.8, 0.1, 0.1), 32, 2.5, -11.6)
    put('interior', plane(1.0, 1.9), 32 - 1, 0.98, -12 + 0.02)
    contact(32, -14, 8.0)
  }

  // warehouse big sliding door + rails (west face toward road)
  {
    const b = BLD[3]
    put('interior', plane(3.4, 3.6), b.x - b.w / 2 + -0.02, 1.85, b.z + 0.8, 0, -Math.PI / 2, 0)
    put('corrugated', bx(0.1, 3.7, 3.0), b.x - b.w / 2 - 0.08, 1.9, b.z - 2.4)
    put('darkMetal', bx(0.16, 0.12, 7.4), b.x - b.w / 2 - 0.1, 3.85, b.z - 0.6)
    // high slit windows on the road face
    for (let i = 0; i < 3; i++) {
      put('interior', plane(1.5, 0.6), b.x - b.w / 2 - 0.02, 4.4, b.z - 2.6 + i * 2.4, 0, -Math.PI / 2, 0)
    }
  }

  // B2 shop awning: sloped corrugated sheet on poles over the door
  {
    const b = BLD[2]
    const ax = b.x + (b.awning ? b.awning.off : 0), az = b.z + b.d / 2
    put('corrugated', bx(3.4, 0.05, 1.7), ax, 2.62, az + 0.85, 0.24, 0, 0)
    for (const s of [-1.45, 1.45]) {
      put('darkMetal', cyl(0.03, 0.03, 2.42, 5), ax + s, 1.21, az + 1.55)
    }
    // cloth valance off the front lip — a soft edge against all that metal
    put('cloth', sagPlane(3.4, 0.62, 0.1, 0.045, 133), ax, 2.15, az + 1.66, 0.1, 0, 0)
    contact(ax, az + 1.2, 5.4, 1)
  }

  // shared sagging-cable helper (poles, laundry, the collapsed arch)
  const sagWire = (bucket, a, b2, sag, r = 0.015) => {
    const mid = new V3((a.x + b2.x) / 2, Math.min(a.y, b2.y) - sag, (a.z + b2.z) / 2)
    raw(bucket, new THREE.TubeGeometry(new THREE.CatmullRomCurve3([a, mid, b2]), 12, r, 4, false))
  }

  // ------------------------------------------------- framing + tall verticals
  // Every previous frame was one flat mid-ground band read straight out to a
  // uniform horizon. These are the near-field occluders and the hard verticals
  // that give the compound a foreground / mid / far read.
  {
    // 1) half-collapsed gate arch straddling the spawn approach
    const az0 = 27.5
    for (const [gx, gh] of [[-7.4, 4.5], [3.4, 4.2]]) {
      putBox('plasterC', 0.78, gh, 0.78, gx, az0, { tile: 2.6, bevel: 0.05 })
      putBox('concDark', 0.98, 0.32, 0.98, gx, az0, { tile: 2, bevel: 0.04 })
      putBox('concDark', 0.94, 0.2, 0.94, gx, az0, { y: gh - 0.2, tile: 2, bevel: 0.03 })
      boxCollider(gx, az0, 0.95, gh, 0.95)
    }
    put('concrete', bx(6.6, 0.62, 1.0, 2.4), -4.35, 4.74, az0, 0, 0, -0.035)
    put('concrete', bx(1.6, 0.55, 0.95, 2.4), 2.8, 4.36, az0, 0, 0, 0.055)
    put('plasterC', bx(0.9, 0.5, 0.85), -0.85, 4.5, az0 - 0.05, 0.12, 0.25, -0.38)
    for (let i = 0; i < 6; i++) {
      put('darkMetal', cyl(0.013, 0.013, 0.5 + rng() * 0.7, 4),
        -1.0 + rng() * 0.9, 4.55, az0 - 0.4 + rng() * 0.8,
        (rng() - 0.5) * 1.1, 0, (rng() - 0.5) * 1.1)
    }
    // Cloth strung under the surviving span, cropping the top of frame. These
    // are the closest objects to camera at spawn, so they carry a real catenary
    // sag, a wind wave, a hem bar and grommets rather than being flat card.
    const banner = (bucket, x, y, z, w, h, ry2, seed) => {
      put(bucket, sagPlane(w, h, 0.22, 0.075, seed), x, y, z, 0, ry2, 0)
      put('darkMetal', cyl(0.022, 0.022, w * 1.02, 5), x, y + h / 2 + 0.02, z,
        0, ry2, Math.PI / 2)
      for (let i = 0; i < 4; i++) {
        const t = -w * 0.4 + (w * 0.8 * i) / 3
        put('darkMetal', cyl(0.026, 0.026, 0.02, 6),
          x + Math.cos(ry2) * t, y + h / 2 - 0.05, z - Math.sin(ry2) * t, Math.PI / 2, 0, 0)
      }
    }
    banner('cloth', -5.5, 3.35, az0 + 0.12, 3.2, 2.0, 0.05, 41)
    banner('clothC', -1.85, 3.6, az0 - 0.08, 1.5, 1.3, -0.12, 77)
    sagWire('darkMetal', new V3(-7.0, 4.3, az0), new V3(3.0, 4.05, az0), 0.55)

    // 2) leaning telegraph pole with a snapped span, right of the spawn lane
    put('wood', cyl(0.12, 0.145, 7.6, 7), 7.9, 3.7, 29.2, 0, 0, 0.25)
    put('wood', bx(1.5, 0.11, 0.11, 1.5), 6.95, 6.9, 29.2, 0, 0, 0.25)
    put('darkMetal', cyl(0.03, 0.03, 0.14, 5), 6.4, 7.05, 29.2)
    boxCollider(7.6, 29.2, 0.5, 6.6, 0.5)
    sagWire('darkMetal', new V3(6.5, 6.95, 29.2), new V3(5.1, 6.62, 40), 0.7)
    sagWire('darkMetal', new V3(7.4, 6.9, 29.2), new V3(9.6, 0.15, 25.4), 1.5)

    // 3) industrial stack beside the warehouse — the tallest thing in the map
    {
      const sx = 25.6, sz = -38.6
      putBox('concDark', 3.2, 0.7, 3.2, sx, sz, { tile: 2, bevel: 0.06 })
      put('brick', cyl(0.95, 1.35, 15.6, 12), sx, 8.5, sz)
      for (const y of [3.4, 7.4, 11.4]) put('darkMetal', cyl(1.06, 1.06, 0.18, 12), sx, y, sz)
      put('darkMetal', cyl(1.02, 1.02, 0.4, 12), sx, 16.45, sz)
      for (let i = 0; i < 9; i++) { // access rungs
        put('darkMetal', bx(0.5, 0.04, 0.04), sx, 1.4 + i * 1.5, sz + 1.34)
      }
      boxCollider(sx, sz, 2.9, 16.4, 2.9)
    }

    // 4) derrick mast with a jib — vertical travel for the eye on the west side
    {
      const mx = -36.5, mz = -28.5, mh = 12.4
      for (const [ox, oz] of [[-0.85, -0.85], [0.85, -0.85], [-0.85, 0.85], [0.85, 0.85]]) {
        put('darkMetal', bx(0.13, mh, 0.13), mx + ox, mh / 2, mz + oz, 0, 0, ox * 0.006)
      }
      for (let lvl = 0; lvl < 6; lvl++) {
        const y = 1.3 + lvl * 2.0
        for (const [ox, oz, ry2] of [[0, -0.85, 0], [0, 0.85, 0], [-0.85, 0, Math.PI / 2], [0.85, 0, Math.PI / 2]]) {
          put('darkMetal', bx(2.4, 0.06, 0.045), mx + ox, y, mz + oz, 0, ry2, 0.72)
          put('darkMetal', bx(2.4, 0.06, 0.045), mx + ox, y, mz + oz, 0, ry2, -0.72)
        }
        put('darkMetal', bx(1.75, 0.05, 0.05), mx, y, mz - 0.85, 0, 0, 0)
      }
      // jib arm reaching out over the compound
      put('darkMetal', bx(6.4, 0.16, 0.16), mx + 3.0, mh + 0.5, mz, 0, 0, 0.12)
      put('darkMetal', bx(6.4, 0.1, 0.1), mx + 3.0, mh + 0.98, mz, 0, 0, 0.12)
      for (let i = 0; i < 5; i++) {
        put('darkMetal', bx(0.05, 0.55, 0.05), mx + 0.6 + i * 1.25, mh + 0.78, mz, 0, 0, 0.12)
      }
      sagWire('darkMetal', new V3(mx + 6.1, mh + 1.2, mz), new V3(mx + 5.9, 3.4, mz), 0.05, 0.02)
      put('darkMetal', bx(0.3, 0.5, 0.22), mx + 5.9, 3.2, mz, 0, 0.4, 0)
      boxCollider(mx, mz, 2.2, mh, 2.2)
    }

    // 5) water tower on legs, east flank
    {
      const tx = 39.6, tz = -2.4
      for (const [ox, oz] of [[-1.3, -1.3], [1.3, -1.3], [-1.3, 1.3], [1.3, 1.3]]) {
        put('darkMetal', bx(0.16, 8.2, 0.16), tx + ox, 4.1, tz + oz, 0, 0, -ox * 0.02)
        boxCollider(tx + ox, tz + oz, 0.45, 8.2, 0.45)
      }
      for (const [ox, oz, ry2] of [[0, -1.3, 0], [0, 1.3, 0], [-1.3, 0, Math.PI / 2], [1.3, 0, Math.PI / 2]]) {
        put('darkMetal', bx(3.0, 0.06, 0.05), tx + ox, 4.2, tz + oz, 0, ry2, 0.78)
        put('darkMetal', bx(3.0, 0.06, 0.05), tx + ox, 4.2, tz + oz, 0, ry2, -0.78)
      }
      put('metal', cyl(2.05, 2.05, 3.0, 14), tx, 9.6, tz)
      put('metal', cyl(0.2, 2.05, 1.5, 14), tx, 11.85, tz)
      put('darkMetal', cyl(2.12, 2.12, 0.16, 14), tx, 8.2, tz)
      put('darkMetal', cyl(0.06, 0.06, 8.0, 5), tx + 2.1, 4.2, tz)
      for (let i = 0; i < 16; i++) put('darkMetal', bx(0.44, 0.035, 0.035), tx + 2.1, 0.7 + i * 0.5, tz)
    }

    // 6) stripped car chassis breaking the road's centreline symmetry
    {
      const L = local(-4.2, 6.6, 0.62)
      L('burnt', bx(1.7, 0.28, 3.9, 1.5), 0, 0.5, 0)
      L('burnt', bx(1.5, 0.5, 1.5, 1.5), 0, 0.85, -0.6)
      L('burnt', bx(0.07, 0.62, 1.7, 1.5), -0.8, 0.9, 0.5, 0, 0, -0.16)
      L('burnt', bx(1.6, 0.1, 0.9, 1.5), 0, 0.72, 1.7, -0.3, 0, 0)
      for (const [sx, sz] of [[-0.82, -1.3], [0.82, 1.25]]) {
        const wg = cyl(0.3, 0.3, 0.2, 10); wg.scale(1, 0.86, 1)
        L('burnt', wg, sx, 0.26, sz, 0, 0, Math.PI / 2)
      }
      L('darkMetal', cyl(0.045, 0.045, 1.5, 5), 0.55, 0.16, 1.0, 0, 0.3, Math.PI / 2)
      addCollider(-6.0, 0, 4.6, -2.4, 1.15, 8.6)
      cover.push(new V3(-6.4, 0, 6.6))
    }
  }

  // ------------------------------------------------------- courtyard walls
  // Low compound walls set off the world grid. The plan used to read as graph
  // paper because every edge in the map was axis-aligned.
  {
    const yard = (x, z, len, ry2, h, gap) => {
      const t = 0.34
      const segs = gap ? [[-len / 2, -gap / 2], [gap / 2, len / 2]] : [[-len / 2, len / 2]]
      for (const [a, b2] of segs) {
        const L = b2 - a, c = (a + b2) / 2
        const cx = x + c * Math.cos(ry2), cz = z - c * Math.sin(ry2)
        putBox('plasterC', L, h, t, cx, cz, { tile: 3, ry: ry2, bevel: 0.04 })
        putBox('concDark', L + 0.1, 0.11, t + 0.14, cx, cz, { y: h, tile: 2, ry: ry2 })
        putBox('concDark', L + 0.04, 0.3, t + 0.1, cx, cz, { tile: 1.4, ry: ry2 }) // splash plinth
        rotCollider(cx, cz, L, t + 0.05, h, ry2, 0, 3)
        for (let q = 0; q < 3; q++) {
          const tq = -L / 2 + L * (q + 0.5) / 3
          contact(cx + tq * Math.cos(ry2), cz - tq * Math.sin(ry2), 2.6)
        }
        bank(cx, cz + 0.5, L * 0.7, 0.2, ry2, 1.1)
      }
      // gate piers either side of the gap
      if (gap) {
        for (const s of [-1, 1]) {
          const c = (s * gap) / 2
          const cx = x + c * Math.cos(ry2), cz = z - c * Math.sin(ry2)
          putBox('plasterC', 0.5, h + 0.5, 0.5, cx, cz, { tile: 2.4, ry: ry2, bevel: 0.04 })
          boxCollider(cx, cz, 0.6, h + 0.5, 0.6)
        }
      }
    }
    yard(-16.2, 20.4, 8.4, 0.34, 1.95, 1.8)
    yard(18.6, 4.6, 8.0, -0.27, 2.15, 2.0)
    yard(13.6, 7.8, 5.4, 0.19, 1.6, 0)
    yard(-32.5, -9.5, 7.0, -0.42, 1.8, 1.6)
    cover.push(new V3(-16.2, 0, 22.0), new V3(18.6, 0, 6.0), new V3(-32.5, 0, -7.8))
  }

  // --------------------------------------------------------------- ruin B6
  // partially collapsed house: standing west/north walls, low remnants,
  // fallen slabs, rebar, rubble spilling east
  {
    const x = -30, z = 2, w = 10, d = 9
    putBox('concrete', w, 0.22, d, x, z, { tile: 2.5 })  // floor slab
    boxCollider(x, z, w, 0.22, d)                        // step-up onto it
    // west wall, full height with a jagged top
    putBox('plasterC', 0.38, 4.6, d, x - w / 2 + 0.19, z, { tile: 3 })
    put('plasterC', bx(0.42, 0.6, 1.6), x - w / 2 + 0.19, 4.85, z - 2.6, 0, 0, 0.1)
    put('plasterC', bx(0.42, 0.45, 1.1), x - w / 2 + 0.19, 4.75, z + 1.4, 0.08, 0, -0.08)
    addCollider(x - w / 2, 0, z - d / 2, x - w / 2 + 0.4, 5.2, z + d / 2)
    // north wall: tall section decaying eastward in steps
    putBox('plasterC', 6.4, 4.2, 0.38, x - w / 2 + 3.2, z - d / 2 + 0.19, { tile: 3 })
    putBox('plasterC', 2.2, 2.3, 0.38, x - w / 2 + 7.5, z - d / 2 + 0.19, { tile: 3 })
    putBox('plasterC', 1.4, 1.1, 0.38, x - w / 2 + 9.3, z - d / 2 + 0.19, { tile: 3 })
    addCollider(x - w / 2, 0, z - d / 2, x + w / 2, 4.4, z - d / 2 + 0.4)
    // window hole in the standing north wall
    put('interior', plane(1.1, 1.4), x - w / 2 + 3.0, 1.8, z - d / 2 + 0.4)
    // south wall: low remnant (cover)
    putBox('plasterC', 6, 1.05, 0.38, x - 1, z + d / 2 - 0.19, { tile: 3 })
    addCollider(x - 4, 0, z + d / 2 - 0.4, x + 2, 1.05, z + d / 2)
    // east: broken low stub
    putBox('plasterC', 0.38, 0.8, 4, x + w / 2 - 0.19, z - 2, { tile: 3 })
    addCollider(x + w / 2 - 0.4, 0, z - 4, x + w / 2, 0.8, z)
    // fallen roof slabs
    put('concrete', bx(3.4, 0.22, 2.6, 2.5), x + 1, 0.7, z - 0.5, 0.28, 0.4, 0.12)
    put('concrete', bx(2.8, 0.2, 2.2, 2.5), x + 2.6, 0.45, z + 2, -0.18, -0.3, 0.3)
    addCollider(x - 0.8, 0, z - 1.8, x + 3.8, 1.0, z + 3.2)
    // rebar out of broken wall tops + slab edges
    for (let i = 0; i < 7; i++) {
      put('darkMetal', cyl(0.013, 0.013, 0.5 + rng() * 0.6, 4),
        x - w / 2 + 6.2 + rng() * 3.5, 1.6 + rng() * 1.2, z - d / 2 + 0.19,
        (rng() - 0.5) * 0.9, 0, (rng() - 0.5) * 0.9)
    }
    for (let i = 0; i < 4; i++) {
      put('darkMetal', cyl(0.013, 0.013, 0.7, 4),
        x + 2.4 + rng(), 0.9 + rng() * 0.3, z + 1 + rng() * 1.5,
        1.2 + (rng() - 0.5), 0, (rng() - 0.5))
    }
    // rubble spill collider east of the break (instanced chunks land here)
    addCollider(-25.5, 0, 1.8, -22.2, 0.8, 5.2)
  }

  // ------------------------------------------------------------ watchtower
  {
    const x = 35, z = 33
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      put('darkMetal', bx(0.18, 5.8, 0.18), x + sx * 1.15, 2.9, z + sz * 1.15)
      boxCollider(x + sx * 1.15, z + sz * 1.15, 0.5, 5.8, 0.5)
    }
    // X braces on all 4 faces, 2 levels
    for (let lvl = 0; lvl < 2; lvl++) {
      const y = 1.5 + lvl * 2.6
      for (const [ox, oz, ry] of [[0, -1.15, 0], [0, 1.15, 0], [-1.15, 0, Math.PI / 2], [1.15, 0, Math.PI / 2]]) {
        put('darkMetal', bx(2.9, 0.07, 0.05), x + ox, y, z + oz, 0, ry, 0.72)
        put('darkMetal', bx(2.9, 0.07, 0.05), x + ox, y, z + oz, 0, ry, -0.72)
      }
    }
    put('wood', bx(3.3, 0.15, 3.3, 2), x, 5.85, z)
    // cabin: half-height walls + corner posts + roof
    for (const [ox, oz, w, d] of [[0, -1.55, 3.2, 0.1], [0, 1.55, 3.2, 0.1], [-1.55, 0, 0.1, 3.2], [1.55, 0, 0.1, 3.2]]) {
      put('corrugated', bx(w, 1.05, d), x + ox, 6.45, z + oz)
    }
    for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      put('darkMetal', bx(0.1, 2.3, 0.1), x + sx * 1.55, 7.05, z + sz * 1.55)
    }
    put('corrugated', bx(3.9, 0.08, 3.9), x, 8.25, z, 0.05, 0, 0.03)
    // ladder on the north face
    for (const s of [-0.28, 0.28]) put('darkMetal', bx(0.05, 5.9, 0.05), x + s, 2.95, z - 1.45)
    for (let i = 0; i < 13; i++) put('darkMetal', bx(0.62, 0.04, 0.04), x, 0.45 + i * 0.44, z - 1.45)
  }

  // ---------------------------------------------------------- market stalls
  function stall(cx, cz, withGoods) {
    const L = local(cx, cz, (rng() - 0.5) * 0.24)
    for (const [sx, sz] of [[-1.25, -0.95], [1.25, -0.95], [-1.25, 0.95], [1.25, 0.95]]) {
      L('wood', bx(0.09, 2.25, 0.09), sx, 1.125, sz)
    }
    L('corrugated', bx(2.95, 0.05, 2.35), 0, 2.3, 0, 0.13, 0, 0.02)
    L('wood', bx(2.4, 0.95, 0.6, 1.5), 0, 0.475, 0.75)
    boxCollider(cx, cz + 0.75, 2.6, 0.95, 0.8)
    // blue plastic tarp lashed over one side — a saturated cool accent and a
    // soft edge in a stall built entirely from straight metal and timber
    L('clothD', sagPlane(2.5, 1.5, 0.14, 0.05, 311), -1.22, 1.5, 0.05, 0, Math.PI / 2, 0)
    if (withGoods) {
      L('wood', bx(0.55, 0.4, 0.4), -0.6, 0.2, -0.3, 0, 0.3, 0)
      L('wood', bx(0.5, 0.35, 0.45), 0.4, 0.175, -0.4, 0, -0.2, 0)
      L('paintRed', bx(0.4, 0.5, 0.4, 1), 1.0, 0.25, -0.35, 0, 0.4, 0)
    }
    contact(cx, cz, 5.2)
  }
  stall(9, 4, true)
  stall(9, 10, false)

  // ------------------------------------------------------- poles and wires
  {
    const poleZ = [-38, -22, -6, 10, 26, 40]
    const px = 4.6
    // A utility pole is mostly hardware, and the near one at spawn is the
    // largest object in that frame: taper, two crossarms with knee braces,
    // ceramic insulators the wires actually terminate on, climbing steps and a
    // concrete collar at the base.
    for (let i = 0; i < poleZ.length; i++) {
      const pz = poleZ[i]
      put('wood', cyl(0.1, 0.155, 7.0, 8), px, 3.5, pz)
      put('wood', bx(1.3, 0.11, 0.12, 1.5), px, 6.55, pz)
      put('wood', bx(0.92, 0.09, 0.1, 1.5), px, 5.8, pz)
      for (const s of [-1, 1]) {
        put('darkMetal', bx(0.52, 0.032, 0.032), px + s * 0.26, 6.32, pz, 0, 0, s * 0.78)
        put('metal', cyl(0.036, 0.048, 0.15, 6), px + s * 0.5, 6.69, pz)
        put('metal', cyl(0.056, 0.056, 0.035, 6), px + s * 0.5, 6.77, pz)
        put('metal', cyl(0.032, 0.042, 0.12, 6), px + s * 0.36, 5.93, pz)
      }
      for (let k = 0; k < 7; k++) {
        put('darkMetal', bx(0.3, 0.035, 0.035), px + (k % 2 ? 0.11 : -0.11), 1.25 + k * 0.62, pz)
      }
      putBox('concDark', 0.52, 0.28, 0.52, px, pz, { tile: 1.2, bevel: 0.04 })
      contact(px, pz, 2.8)
      boxCollider(px, pz, 0.4, 7, 0.4)
      // transformer can on two of them, guy wire down to a ground anchor
      if (i === 2 || i === 4) {
        put('metal', cyl(0.19, 0.19, 0.62, 10), px + 0.3, 5.0, pz)
        put('darkMetal', cyl(0.2, 0.2, 0.05, 10), px + 0.3, 5.34, pz)
        for (const s of [-0.08, 0.08]) put('metal', cyl(0.03, 0.038, 0.14, 6), px + 0.3 + s, 5.42, pz)
        put('darkMetal', bx(0.06, 0.5, 0.06), px + 0.16, 5.0, pz)
        sagWire('darkMetal', new V3(px - 0.14, 6.2, pz), new V3(px - 2.5, 0.18, pz + 1.5), 0.04, 0.014)
        putBox('concDark', 0.34, 0.22, 0.34, px - 2.5, pz + 1.5, { tile: 1, bevel: 0.03 })
      }
    }
    const wire = (a, b, sag) => {
      const mid = new V3((a.x + b.x) / 2, Math.min(a.y, b.y) - sag, (a.z + b.z) / 2)
      const curve = new THREE.CatmullRomCurve3([a, mid, b])
      raw('darkMetal', new THREE.TubeGeometry(curve, 12, 0.016, 4, false))
    }
    for (let i = 0; i < poleZ.length - 1; i++) {
      for (const s of [-0.5, 0.5]) {
        wire(new V3(px + s, 6.62, poleZ[i]), new V3(px + s, 6.62, poleZ[i + 1]), 0.85 + rng() * 0.25)
      }
    }
    // drop line into B5 (corner building) + dangling cables off buildings
    wire(new V3(px + 0.5, 6.62, 10), new V3(20.4, 5.6, 10.5), 1.1)
    wire(new V3(px - 0.5, 6.62, -22), new V3(7.6, 3.9, -24.8), 0.9)
    const dangle = (x, y0, z, len, dx, dz) => {
      const curve = new THREE.CatmullRomCurve3([
        new V3(x, y0, z), new V3(x + dx, y0 - len * 0.55, z + dz), new V3(x + dx * 0.6, y0 - len, z + dz * 0.6),
      ])
      raw('darkMetal', new THREE.TubeGeometry(curve, 8, 0.014, 4, false))
    }
    dangle(-20.05, 6.4, -17.5, 2.6, 0.25, 0.15)
    dangle(8.05, 5.4, -35.5, 2.0, 0.2, -0.1)
    dangle(-34.7, 4.4, 3, 1.6, 0.25, 0.1)
  }

  // -------------------------------------------------------------- vehicles
  // burnt-out car on the road
  {
    const L = local(-3.5, -2, 0.45)
    L('burnt', bx(1.75, 0.55, 4.1, 1.5), 0, 0.62, 0)
    L('burnt', bx(1.6, 0.52, 1.9, 1.5), 0, 1.15, -0.2)
    L('burnt', bx(1.7, 0.16, 1.05, 1.5), 0, 0.98, 1.62, -0.28, 0, 0)
    L('burnt', bx(0.06, 0.5, 1.05, 1.5), 0.98, 0.75, -0.5, 0, 0.85, 0)  // door ajar
    for (const [sx, sz] of [[-0.85, -1.35], [0.85, -1.35], [-0.85, 1.35], [0.85, 1.35]]) {
      const wg = cyl(0.3, 0.3, 0.2, 10)
      wg.scale(1, 0.86, 1)
      L('burnt', wg, sx, 0.28, sz, 0, 0, Math.PI / 2)
    }
    L('interior', plane(1.5, 0.42), 0, 1.18, 0.78)
    L('interior', plane(1.5, 0.42), 0, 1.18, -1.14, 0, Math.PI, 0)
    L('interior', plane(1.65, 0.4), 0.81, 1.15, -0.2, 0, Math.PI / 2, 0)
    L('interior', plane(1.65, 0.4), -0.81, 1.15, -0.2, 0, -Math.PI / 2, 0)
    addCollider(-5.3, 0, -4.2, -1.7, 1.45, 0.2)
    cover.push(new V3(-3.4, 0, 1.5), new V3(-3.8, 0, -5.4))
  }
  // abandoned flatbed truck straddling the road shoulder
  {
    const L = local(5.5, -16, 0.25)
    L('darkMetal', bx(1.9, 0.32, 6.2), 0, 0.72, 0)
    // faded teal cab: the palette needs a cool note somewhere in the mid-ground
    L('paintTeal', bx(2.2, 1.5, 1.8, 1.5), 0, 1.68, -2.0)
    L('paintTeal', bx(2.05, 0.75, 1.25, 1.5), 0, 1.28, -3.4)
    L('paintRed', bx(2.24, 0.28, 0.24, 1.5), 0, 0.95, -4.02)
    L('wood', bx(2.3, 0.16, 4.1, 1.5), 0, 1.0, 0.95)
    for (const s of [-1.14, 1.14]) L('wood', bx(0.06, 0.5, 4.1, 1.5), s, 1.33, 0.95)
    L('wood', bx(2.3, 0.5, 0.06, 1.5), 0, 1.33, 3.0)
    for (const [sx, sz] of [[-0.98, -2.9], [0.98, -2.9], [-0.98, 1.6], [0.98, 1.6], [-0.98, 2.75], [0.98, 2.75]]) {
      L('darkMetal', cyl(0.42, 0.42, 0.3, 12), sx, 0.42, sz, 0, 0, Math.PI / 2)
    }
    L('wood', bx(0.9, 0.85, 0.9, 1), 0.35, 1.5, 0.4, 0, 0.3, 0)
    L('wood', bx(0.8, 0.7, 0.8, 1), -0.45, 1.43, 1.7, 0, -0.2, 0)
    L('interior', plane(1.9, 0.6), 0, 1.85, -2.93, 0, Math.PI, 0)
    L('interior', plane(1.5, 0.55), 1.11, 1.8, -2.0, 0, Math.PI / 2, 0)
    L('interior', plane(1.5, 0.55), -1.11, 1.8, -2.0, 0, -Math.PI / 2, 0)
    addCollider(3.5, 0, -19.5, 7.5, 2.5, -12.5)
    cover.push(new V3(5.4, 0, -20.9), new V3(5.4, 0, -11.3))
    contact(5.5, -16, 8.4)
  }
  contact(-3.5, -2, 7.0)   // burnt car
  contact(-4.2, 6.6, 6.0)  // stripped chassis

  // ---------------------------------------------------------- sand drifts
  // half-buried squashed spheres: against walls, road edges, corners
  {
    const drift = (x, z) => {
      const sx = 2 + rng() * 2.5, sy = 0.55 + rng() * 0.45, sz = 1.3 + rng() * 1.3
      put('drift', new THREE.SphereGeometry(1, 9, 6), x, -sy * 0.62, z, 0, rng() * Math.PI, 0, sx, sy, sz)
    }
    for (const x of [-40, -31, -22, -13, 8, 16, 26, 36]) drift(x, -43.5)
    for (const x of [-36, -26, -14, 8, 18, 30, 40]) drift(x, 43.5)
    for (const z of [-38, -27, -9, 3, 15, 33]) drift(43.5, z)
    for (const z of [-30, -19, 10, 20, 38]) drift(-43.5, z)
    for (const [x, z] of [[-6.6, -33], [2.6, -20], [-6.6, -5], [2.6, 9], [-6.6, 24], [2.6, 38],
      [-32.5, -15], [20, -29.5], [31.9, 17.8], [-25.8, 19.5], [7.6, -42], [-18.9, -33]]) drift(x, z)
  }

  // ------------------------------------------------------ instanced props
  const _im = new THREE.Matrix4(), _iq = new THREE.Quaternion(), _ie = new THREE.Euler(0, 0, 0, 'YXZ')
  const _ip = new THREE.Vector3(), _is = new THREE.Vector3(), _ic = new THREE.Color()
  function instanced(geo, mat, items, opts = {}) {
    const m = new THREE.InstancedMesh(geo, mat, items.length)
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      _ie.set(it.rx || 0, it.ry || 0, it.rz || 0)
      _iq.setFromEuler(_ie)
      const s = it.s ?? 1
      _im.compose(_ip.set(it.x, it.y, it.z), _iq, _is.set(it.sx ?? s, it.sy ?? s, it.sz ?? s))
      m.setMatrixAt(i, _im)
      m.setColorAt(i, _ic.setScalar(it.tint ?? 1))
    }
    m.instanceMatrix.needsUpdate = true
    if (m.instanceColor) m.instanceColor.needsUpdate = true
    m.castShadow = opts.shadow !== false
    m.receiveShadow = true
    m.computeBoundingSphere()
    m.userData.surface = opts.surface || 'concrete'
    scene.add(m)
    if (opts.solid !== false) G.world.solids.push(m)
    return m
  }

  // hescos
  {
    const items = []
    // Identical cubes at one orientation phase-align their texture across a
    // cluster and read as copy-paste. Yaw in 90-degree steps (so the cells stay
    // upright) plus scale jitter breaks the repeat without breaking the stack.
    const hesco = (x, z, y = 0) => {
      const sxj = 0.94 + rng() * 0.12, syj = 0.9 + rng() * 0.16, szj = 0.94 + rng() * 0.12
      items.push({
        x, y: y + 0.675 * syj, z,
        ry: ((rng() * 4) | 0) * Math.PI / 2 + (rng() - 0.5) * 0.14,
        rz: (rng() - 0.5) * 0.035,
        sx: sxj, sy: syj, sz: szj, tint: 0.86 + rng() * 0.28,
      })
      if (!y) { boxCollider(x, z, 1.4, 1.35, 1.4); contact(x, z, 3.0) }
    }
    for (const z of [-3.3, -1.8, -0.3, 1.2]) hesco(3.4, z)
    for (const z of [33, 34.5, 36]) hesco(-8.2, z)
    hesco(27, -27); hesco(28.5, -27)
    hesco(-10, -12); hesco(-11.5, -12)
    // reinforcement banked against the inner face of the boundary wall, so the
    // wall reads as fortified rather than as a level-edge primitive
    for (const [rx2, rz2, dx, dz] of [
      [-30.5, -43.7, 1.5, 0], [17.5, 43.7, 1.5, 0], [-43.7, 19, 0, 1.5], [43.7, -20, 0, 1.5],
    ]) {
      for (let k = 0; k < 3; k++) hesco(rx2 + dx * k, rz2 + dz * k)
      hesco(rx2 + dx * 0.5, rz2 + dz * 0.5, 1.32)
    }
    instanced(new THREE.BoxGeometry(1.35, 1.35, 1.35), T.hesco(), items, { surface: 'sand' })
    cover.push(new V3(3.4, 0, -4.9), new V3(5.0, 0, -1.0), new V3(-9.7, 0, 31.6),
      new V3(27.7, 0, -28.9), new V3(-10.7, 0, -13.6))
  }

  // sandbag emplacements (stacked capsules)
  {
    const items = []
    const bag = (x, y, z, dirYaw) => items.push({
      x: x + (rng() - 0.5) * 0.05, y, z: z + (rng() - 0.5) * 0.05,
      rx: Math.PI / 2 + (rng() - 0.5) * 0.1, ry: dirYaw + (rng() - 0.5) * 0.16,
      rz: (rng() - 0.5) * 0.1, tint: 0.9 + rng() * 0.2,
    })
    const bagRow = (x0, z0, x1, z1, rows = 3) => {
      const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz)
      const yaw = Math.atan2(dx, dz)
      for (let r = 0; r < rows; r++) {
        const y = 0.14 + r * 0.23
        const step = 0.48
        const n = Math.floor((len - (r % 2) * 0.24) / step)
        for (let i = 0; i <= n; i++) {
          const t = (i * step + (r % 2) * 0.24) / len
          if (t > 1) break
          bag(x0 + dx * t, y, z0 + dz * t, yaw)
        }
      }
    }
    const bagArc = (cx, cz, r, a0, a1, rows = 3) => {
      for (let rr = 0; rr < rows; rr++) {
        const y = 0.14 + rr * 0.23
        const n = Math.max(3, Math.floor(((a1 - a0) * r) / 0.48) - (rr % 2))
        for (let i = 0; i <= n; i++) {
          const a = a0 + ((a1 - a0) * i) / n
          bag(cx + Math.cos(a) * r, y, cz + Math.sin(a) * r, -a)
        }
      }
    }
    // nest mid-map covering the north lane
    bagArc(0, 12, 2.2, Math.PI * 1.08, Math.PI * 1.92)
    addCollider(-2.3, 0, 9.5, 2.3, 0.82, 11.2)
    contact(0, 10.4, 6.4)
    // straight line west
    bagRow(-16, 8, -12, 8)
    addCollider(-16.3, 0, 7.6, -11.7, 0.82, 8.4)
    contact(-14, 8, 5.8)
    contact(20.2, -7, 5.4); contact(35, 30.6, 4.6)
    // L corner nest east of road
    bagRow(18.6, -8, 21.4, -8)
    bagRow(20.2, -7.6, 20.2, -5.2)
    addCollider(18.3, 0, -8.4, 21.7, 0.82, -7.6)
    addCollider(19.8, 0, -8.0, 20.6, 0.82, -5.0)
    // watchtower base
    bagRow(33.8, 30.6, 36.2, 30.6)
    addCollider(33.5, 0, 30.2, 36.5, 0.82, 31.0)
    instanced(new THREE.CapsuleGeometry(0.16, 0.42, 3, 8), T.sandbag(), items, { surface: 'sand' })
    cover.push(new V3(0, 0, 8.6), new V3(-14, 0, 6.9), new V3(19.2, 0, -9.4), new V3(35, 0, 29.5))
  }

  // jersey barriers (base + top merged, instanced)
  {
    const jGeo = mergeGeometries([
      bx(0.64, 0.35, 2.0, 1.5),
      bx(0.3, 0.55, 2.0, 1.5).translate(0, 0.42, 0),
    ], false).translate(0, 0.175, 0)
    const items = [
      { x: -4.5, z: 20, ry: 0.06 }, { x: -1, z: 23, ry: -0.1 }, { x: -4, z: 26, ry: 0.15 },
      { x: -5.5, z: -37.5, ry: 0.12 }, { x: -6.2, z: -40.5, ry: 1.5 },
    ]
    for (const it of items) {
      it.y = 0
      it.tint = 0.9 + rng() * 0.18
      const swap = Math.abs(Math.sin(it.ry)) > 0.5
      boxCollider(it.x, it.z, swap ? 2.1 : 0.8, 0.95, swap ? 0.8 : 2.1)
      contact(it.x, it.z, 3.1)
    }
    instanced(jGeo, T.concrete('#837a6a'), items, { surface: 'concrete' })
    cover.push(new V3(-4.6, 0, 18.4), new V3(-0.9, 0, 21.5), new V3(-5.5, 0, -34.9))
  }

  // wooden crates
  {
    const items = []
    // per-instance non-uniform scale + a few degrees of tilt, so a stack is not
    // three copies of one cube with the grain in phase
    const crate = (x, y, z, s = 1) => items.push({
      x, y: y + 0.475 * s, z, ry: rng() * Math.PI,
      rx: (rng() - 0.5) * 0.05, rz: (rng() - 0.5) * 0.05,
      sx: s * (0.86 + rng() * 0.3), sy: s * (0.88 + rng() * 0.26), sz: s * (0.86 + rng() * 0.3),
      tint: 0.8 + rng() * 0.4,
    })
    crate(10.6, 0, -30.8); crate(11.7, 0, -31.4, 0.9); crate(10.9, 0, -31.9, 0.8)
    crate(11.1, 0.95, -31.2, 0.85)
    addCollider(9.9, 0, -32.5, 12.3, 1.8, -30.2)
    contact(11.1, -31.3, 4.2)
    crate(23, 0, -23.6); crate(23.9, 0, -24.3, 0.85); crate(23.3, 0.95, -23.9, 0.7)
    addCollider(22.3, 0, -24.9, 24.5, 1.7, -22.9)
    contact(23.4, -24, 3.8)
    crate(18.3, 0, 9.3); crate(18.7, 0, 10.2, 0.8)
    addCollider(17.7, 0, 8.7, 19.3, 1.0, 10.8)
    contact(18.5, 9.7, 3.4)
    // near-camera clutter flanking the spawn approach: the first 10m used to be
    // bare sand, which advertises the ground texture at its worst angle
    crate(6.6, 0, 33.4); crate(7.5, 0, 32.6, 0.85); crate(6.9, 0.9, 33.2, 0.72)
    addCollider(6.0, 0, 32.0, 8.1, 1.7, 34.0)
    contact(7.0, 33.0, 4.0)
    crate(-6.4, 0, 30.6, 0.9); crate(-7.2, 0, 31.4, 0.75)
    addCollider(-7.7, 0, 30.0, -5.9, 1.0, 32.0)
    contact(-6.8, 31.0, 3.4)
    crate(-13.5, 0, 14.6, 0.95); crate(-14.3, 0, 15.3, 0.8); crate(-13.8, 0.9, 14.9, 0.7)
    addCollider(-14.9, 0, 14.0, -12.9, 1.7, 15.9)
    contact(-13.9, 14.9, 3.6)
    instanced(new THREE.BoxGeometry(0.95, 0.95, 0.95), T.wood(), items, { surface: 'wood' })
    cover.push(new V3(13.0, 0, -31.2), new V3(23.1, 0, -25.6), new V3(16.9, 0, 10.6),
      new V3(8.9, 0, 33.2), new V3(-12.2, 0, 15.4))
  }

  // oil drums (some tipped)
  {
    const items = []
    const drum = (x, z, tipped) => items.push(tipped
      ? { x, y: 0.32, z, rx: Math.PI / 2, ry: rng() * Math.PI, tint: 0.8 + rng() * 0.4 }
      : { x, y: 0.46, z, ry: rng() * Math.PI, rz: (rng() - 0.5) * 0.06, tint: 0.8 + rng() * 0.4 })
    drum(30.1, -11.3); drum(30.8, -10.7); drum(30.3, -10.2); drum(31.1, -11.5)
    drum(29.4, -12.2, true); drum(31.8, -10.0, true)
    addCollider(29.6, 0, -12.0, 31.5, 0.95, -10.0)
    contact(30.5, -11, 4.6)
    drum(-9.5, -24.6); drum(-9.0, -24.0); drum(-9.9, -23.9)
    addCollider(-10.3, 0, -25.1, -8.6, 0.95, -23.5)
    contact(-9.5, -24.2, 3.6)
    drum(2.8, 17, true); drum(-7.3, -8); drum(-19, 15)
    boxCollider(-7.3, -8, 0.75, 0.95, 0.75)
    boxCollider(-19, 15, 0.75, 0.95, 0.75)
    // near-camera: a toppled pair by the spawn lane and one at the arch
    drum(9.2, 28.4, true); drum(8.6, 29.1); drum(-8.4, 26.2, true)
    boxCollider(8.6, 29.1, 0.75, 0.95, 0.75)
    contact(8.9, 28.7, 3.4); contact(-8.4, 26.2, 2.6)
    instanced(new THREE.CylinderGeometry(0.31, 0.31, 0.92, 12), T.rust(), items, { surface: 'metal' })
    cover.push(new V3(29.6, 0, -9.3), new V3(-10.3, 0, -26.1))
  }

  // tires
  {
    const items = []
    const flat = (x, y, z) => items.push({ x, y, z, rx: Math.PI / 2, ry: rng() * Math.PI, tint: 0.85 + rng() * 0.3 })
    const lean = (x, z, ry) => items.push({ x, y: 0.42, z, ry, rx: 0.14, tint: 0.85 + rng() * 0.3 })
    flat(-17, 0.13, -3); flat(-17.05, 0.39, -2.95); flat(-16.95, 0.65, -3.05)
    flat(-16.1, 0.13, -1.9); flat(-16.15, 0.39, -1.85)
    addCollider(-17.5, 0, -3.5, -16.5, 0.8, -2.5)
    addCollider(-16.6, 0, -2.4, -15.6, 0.55, -1.4)
    contact(-16.8, -2.6, 3.4)
    flat(3.1, 0.13, 7.6); flat(-11.8, 0.13, 30.4); flat(14, 0.13, -18.5); flat(-33, 0.13, 26)
    // half-buried in the foreground band, where the drifts have banked
    flat(5.4, 0.1, 35.2); flat(-9.6, 0.1, 24.8); flat(11.4, 0.1, 26.6)
    lean(21, 3.5, 1.5); lean(-19.6, -25.9, 0.4); lean(-9.2, 34.6, 2.2)
    for (const [tx2, tz2] of [[3.1, 7.6], [-11.8, 30.4], [14, -18.5], [-33, 26],
      [5.4, 35.2], [-9.6, 24.8], [11.4, 26.6], [21, 3.5], [-19.6, -25.9], [-9.2, 34.6]]) {
      contact(tx2, tz2, 1.7)
    }
    instanced(new THREE.TorusGeometry(0.33, 0.13, 10, 20), T.rubber(), items, { surface: 'dirt', shadow: false })
    cover.push(new V3(-17.1, 0, -1.6))
  }

  // rubble chunks (ruin spill + scattered)
  {
    const items = []
    const chunk = (x, y, z, s) => items.push({
      x, y, z, rx: rng() * Math.PI, ry: rng() * Math.PI, rz: rng() * Math.PI,
      s, tint: 0.75 + rng() * 0.45,
    })
    // pile east of the ruin
    for (let i = 0; i < 26; i++) {
      const a = rng() * Math.PI * 2, r = rng() * 1.9
      const s = 0.45 + rng() * 0.95
      chunk(-23.8 + Math.cos(a) * r, 0.1 + (1.9 - r) * 0.22 * rng() + s * 0.08, 3.5 + Math.sin(a) * r * 0.85, s)
    }
    // inside the ruin
    for (let i = 0; i < 10; i++) chunk(-31 + rng() * 6, 0.12, -1 + rng() * 6, 0.35 + rng() * 0.7)
    // base of B5 damaged corner
    const dmg = BLD[4]._dmgBase || [20.9, 6.9]
    for (let i = 0; i < 8; i++) chunk(dmg[0] + (rng() - 0.5) * 2.4, 0.1, dmg[1] + (rng() - 0.5) * 2.4, 0.3 + rng() * 0.6)
    // scattered along walls + road edges
    for (let i = 0; i < 30; i++) {
      const side = (rng() * 4) | 0
      const t = -40 + rng() * 80
      const off = 1.4 + rng() * 3
      const p = side === 0 ? [t, -44 + off] : side === 1 ? [t, 44 - off] : side === 2 ? [-44 + off, t] : [44 - off, t]
      if (Math.abs(p[0] + 2) < 5.4 && Math.abs(p[1]) > 40) continue // keep gates clear
      chunk(p[0], 0.08, p[1], 0.25 + rng() * 0.55)
    }
    for (let i = 0; i < 14; i++) {
      chunk(-6.9 + rng() * 0.8 + (rng() < 0.5 ? 0 : 9.4), 0.06, -42 + rng() * 84, 0.2 + rng() * 0.4)
    }
    instanced(new THREE.DodecahedronGeometry(0.3, 0), T.concrete('#98907f'), items,
      { surface: 'concrete', shadow: false })
  }

  // loose bricks
  {
    const items = []
    const brick = (x, z, y = 0.06) => items.push({
      x, y, z, ry: rng() * Math.PI, rz: (rng() - 0.5) * 0.3, tint: 0.75 + rng() * 0.5,
    })
    for (let i = 0; i < 26; i++) brick(-25 + rng() * 5, 1 + rng() * 6, 0.06 + (rng() < 0.3 ? 0.12 : 0))
    for (let i = 0; i < 12; i++) brick(-15 + rng() * 6, -33 + rng() * 2.5)
    for (let i = 0; i < 16; i++) {
      const b = BLD[(rng() * BLD.length) | 0]
      brick(b.x - b.w / 2 - 0.5 - rng() * 1.5, b.z - b.d / 2 + rng() * b.d)
    }
    instanced(new THREE.BoxGeometry(0.25, 0.115, 0.125), T.simple('#9a6a4e', 0.92), items,
      { surface: 'brick', shadow: false })
  }

  // scrap metal sheets
  {
    const items = []
    for (let i = 0; i < 22; i++) {
      const spots = [[30 + rng() * 5, -17 + rng() * 6], [7 + rng() * 6, -34 + rng() * 3],
        [-2 + rng() * 6, -28 + rng() * 40], [-36 + rng() * 8, -30 + rng() * 14]]
      const [x, z] = spots[(rng() * spots.length) | 0]
      items.push({
        x, y: 0.04 + rng() * 0.04, z, ry: rng() * Math.PI,
        rx: (rng() - 0.5) * 0.24, rz: (rng() - 0.5) * 0.24, tint: 0.7 + rng() * 0.5,
      })
    }
    instanced(new THREE.BoxGeometry(0.55, 0.02, 0.75), T.metal('#7d8078'), items,
      { surface: 'metal', shadow: false })
  }

  // pallets (merged, decorative)
  {
    put('wood', bx(1.2, 0.09, 1.2, 1.2), 8.45, 0.62, -35, 0, 0, -1.32)
    put('wood', bx(1.2, 0.09, 1.2, 1.2), -13, 0.6, -33.2, 1.3, 0.2, 0)
    for (let i = 0; i < 3; i++) put('wood', bx(1.2, 0.1, 1.2, 1.2), 13, 0.05 + i * 0.11, -31.6, 0, rng() * 0.2, 0)
    put('wood', bx(1.2, 0.09, 1.2, 1.2), 10.7, 0.05, 2.9, 0, 0.5, 0)
  }

  // ------------------------------------------------- bullet pockmark decals
  {
    const items = []
    const cluster = (dir, fixed, lo, hi, n, yLo = 0.5, ySpan = 1.8) => {
      for (let i = 0; i < n; i++) {
        const t = lo + (hi - lo) * (0.5 + (rng() - 0.5) * (0.55 + rng() * 0.45))
        const y = yLo + rng() * rng() * ySpan
        let x, z, ry
        if (dir === 'x+') { x = fixed + 0.03; z = t; ry = Math.PI / 2 }
        else if (dir === 'x-') { x = fixed - 0.03; z = t; ry = -Math.PI / 2 }
        else if (dir === 'z+') { x = t; z = fixed + 0.03; ry = 0 }
        else { x = t; z = fixed - 0.03; ry = Math.PI }
        items.push({ x, y, z, ry, rz: rng() * Math.PI, s: 0.55 + rng() * 0.85 })
      }
    }
    cluster('x-', 20.5, 7, 16, 12)      // B5 west face onto road
    cluster('x+', -20, -23.5, -16.5, 12) // B1 east face
    cluster('x-', 8, -41, -34, 10)      // warehouse face
    cluster('z+', -44.4, 4, 14, 10)     // north wall inner, by the gate
    cluster('z-', 20, -25.5, -19, 8)    // B4 north face
    cluster('x+', -24.99, -3.8, -0.2, 6, 0.15, 0.55) // ruin low stub
    const geo = new THREE.PlaneGeometry(0.34, 0.34)
    const m = new THREE.InstancedMesh(geo, T.pock(), items.length)
    for (let i = 0; i < items.length; i++) {
      const it = items[i]
      _ie.set(0, it.ry, it.rz)
      _iq.setFromEuler(_ie)
      _im.compose(_ip.set(it.x, it.y, it.z), _iq, _is.set(it.s, it.s, it.s))
      m.setMatrixAt(i, _im)
    }
    m.instanceMatrix.needsUpdate = true
    m.castShadow = false
    m.receiveShadow = false
    m.computeBoundingSphere()
    scene.add(m)
  }

  // -------------------------------------------------------------- dry scrub
  // The only soft, non-rectilinear silhouette anywhere in the level. Clustered
  // against walls and in lee corners because that is where wind-blown seed and
  // debris actually collect — a uniform scatter reads as procedural noise.
  {
    const sg = mergeGeometries([
      new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0),
      new THREE.PlaneGeometry(1, 1).rotateY(Math.PI / 2).translate(0, 0.5, 0),
    ], false)
    const items = []
    const okSpot = (x, z, pad) => {
      if (Math.abs(x + 2) < 4.6 + pad) return false          // asphalt
      if (Math.hypot(x, z - 32) < 4.5) return false          // player spawn
      for (const b of feat.buildings) {
        if (Math.abs(x - b.x) < b.w / 2 + pad && Math.abs(z - b.z) < b.d / 2 + pad) return false
      }
      return true
    }
    for (let i = 0; i < 520 && items.length < 104; i++) {
      let x, z
      if (rng() < 0.5) {
        const side = (rng() * 4) | 0
        const t = -42 + rng() * 84
        const off = 1.2 + rng() * rng() * 9
        const p = side === 0 ? [t, -44 + off] : side === 1 ? [t, 44 - off]
          : side === 2 ? [-44 + off, t] : [44 - off, t]
        x = p[0]; z = p[1]
      } else {
        x = -43 + rng() * 86; z = -43 + rng() * 86
      }
      if (!okSpot(x, z, 1.3)) continue
      const s = 0.45 + rng() * 0.8
      items.push({ x, y: 0, z, ry: rng() * Math.PI, sx: s * (0.8 + rng() * 0.5), sy: s, sz: s, tint: 0.72 + rng() * 0.5 })
    }
    instanced(sg, T.scrub(), items, { shadow: false, solid: false, surface: 'dirt' })
  }

  // ------------------------------------------------ ground-contact fillets
  // Every collected contact(): a soft dust/AO wash where a prop meets the sand.
  // Objects whose bases end on a clean straight line read as pasted onto a
  // photograph; this is one instanced draw for the whole level.
  {
    // remaining hand-placed structures: towers, piers, stacks, masts
    for (const [x, z, r] of [
      [35, 33, 6.2], [25.6, -38.6, 6.0], [-36.5, -28.5, 5.4], [39.6, -2.4, 7.4],
      [7.9, 29.2, 2.6], [-7.4, 27.5, 2.4], [3.4, 27.5, 2.4],
      [-7.2, -45, 2.4], [3.2, -45, 2.4], [-7.2, 45, 2.4], [3.2, 45, 2.4],
      [-24.5, 3.5, 7.0], [32, -14, 7.2], [-4.35, 27.5, 4.2],
    ]) contact(x, z, r)
    const cm = instanced(new THREE.PlaneGeometry(1, 1), T.contact(), contactItems,
      { shadow: false, solid: false, surface: 'sand' })
    cm.renderOrder = 1
  }

  // ------------------------------------------------------- distant context
  // silhouette city blocks + landmarks outside the walls; fog does the rest
  {
    const drng = mulberry32(4242)
    const dm = ['distant', 'distantB', 'distantC']
    // The skyline used to be untextured boxes in one narrow height band and one
    // value: a greybox ring behind an art-passed compound. Three fixes carry
    // almost all of it — UVs that tile per-metre so the window grid is at
    // building scale instead of stretched, three tint steps so the ring is not
    // one tone, and roof silhouette (only the silhouette reads at 80-140m).
    for (let i = 0; i < 46; i++) {
      const a = (i / 46) * Math.PI * 2 + drng() * 0.2
      const r = 62 + drng() * 84
      let x = Math.cos(a) * r, z = Math.sin(a) * r
      const mx = Math.max(Math.abs(x), Math.abs(z))
      if (mx < 54) { x *= 54 / mx; z *= 54 / mx }
      const w = 5 + drng() * 13, d = 5 + drng() * 13
      const t = drng()
      const h = 3.5 + t * t * 27           // 2.5x+ height range, skewed low
      const nm = dm[(drng() * 3) | 0]
      const ry2 = drng() * Math.PI
      put(nm, bx(w, h, d, 6), x, h / 2, z, 0, ry2, 0)
      put(nm, bx(w + 0.5, 0.7, d + 0.5, 6), x, h + 0.35, z, 0, ry2, 0) // parapet lip
      if (drng() < 0.45) {
        const w2 = w * (0.45 + drng() * 0.25), d2 = d * (0.45 + drng() * 0.25)
        const h2 = h * (0.35 + drng() * 0.4)
        put(nm, bx(w2, h2, d2, 6), x + w * 0.32, h2 / 2, z + d * 0.28, 0, ry2 + drng() * 0.5, 0)
      }
      // roof greebles: headhouse, tank, mast, dish
      const g = drng()
      if (g < 0.4) put(nm, bx(2.2, 2.4, 2.0, 6), x - w * 0.22, h + 1.9, z + d * 0.2, 0, ry2, 0)
      if (g > 0.25) {
        put('darkMetal', cyl(0.9, 0.9, 1.5, 7), x + w * 0.24, h + 2.4, z - d * 0.2)
        for (const [ox, oz] of [[-0.7, -0.7], [0.7, -0.7], [-0.7, 0.7], [0.7, 0.7]]) {
          put('darkMetal', bx(0.14, 1.7, 0.14), x + w * 0.24 + ox, h + 0.85, z - d * 0.2 + oz)
        }
      }
      if (drng() < 0.5) {
        put('darkMetal', cyl(0.05, 0.05, 3.4 + drng() * 3.5, 4), x + w * 0.1, h + 2.6, z - d * 0.3)
      }
    }
    // ---- landmarks: the skyline needs focal masses, not just a height band
    // minaret
    put('distant', cyl(1.5, 1.9, 19, 8), -70, 9.5, -95)
    put('distant', cyl(2.1, 2.1, 1.6, 8), -70, 19.6, -95)
    put('distant', new THREE.SphereGeometry(1.5, 8, 6), -70, 20.6, -95, 0, 0, 0, 1, 1.25, 1)
    put('darkMetal', cyl(0.05, 0.05, 3.2, 4), -70, 23.2, -95)
    // second minaret, nearer and off-axis
    put('distantB', cyl(1.2, 1.5, 15, 8), 58, 7.5, 78)
    put('distantB', cyl(1.7, 1.7, 1.2, 8), 58, 15.6, 78)
    put('distantB', new THREE.SphereGeometry(1.5, 8, 6), 58, 16.5, 78, 0, 0, 0, 0.85, 1.1, 0.85)
    // water tower
    put('distant', cyl(2.6, 2.6, 3.4, 8), 92, 12, -66)
    put('distant', bx(1.0, 10.5, 1.0), 92, 5.2, -66)
    // grain silo battery: a big cylindrical mass to break the box vocabulary
    for (let i = 0; i < 4; i++) {
      put('distantC', cyl(3.0, 3.0, 24, 10), -104 + i * 6.4, 12, 62)
      put('distantC', cyl(3.2, 3.2, 1.2, 10), -104 + i * 6.4, 24.4, 62)
    }
    put('distantC', bx(27, 5, 8, 6), -94, 27.5, 62)
    // lattice comms tower, tapering
    {
      const tx = 74, tz = -34
      for (let lvl = 0; lvl < 8; lvl++) {
        const y0 = lvl * 4.2, sp = 2.6 - lvl * 0.24
        for (const [ox, oz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          put('darkMetal', bx(0.3, 4.3, 0.3), tx + ox * sp, y0 + 2.1, tz + oz * sp)
        }
        for (const [ox, oz, r2] of [[0, -sp, 0], [0, sp, 0], [-sp, 0, Math.PI / 2], [sp, 0, Math.PI / 2]]) {
          put('darkMetal', bx(sp * 2.2, 0.16, 0.14), tx + ox, y0 + 2.1, tz + oz, 0, r2, 0.9)
          put('darkMetal', bx(sp * 2.2, 0.16, 0.14), tx + ox, y0 + 2.1, tz + oz, 0, r2, -0.9)
        }
      }
      put('darkMetal', cyl(0.12, 0.12, 7, 5), tx, 37, tz)
    }
  }

  // -------------------------------------------------------- merge + commit
  for (const [, b] of buckets) {
    if (!b.geos.length) continue
    const merged = mergeGeometries(b.geos, false)
    for (const g of b.geos) g.dispose()
    b.geos.length = 0
    let mat = b.mat
    if (b.opts.ao !== false) {
      // baked contact AO: darken verts near the ground + undersides
      const pos = merged.attributes.position, nrm = merged.attributes.normal
      const col = new Float32Array(pos.count * 3)
      for (let i = 0; i < pos.count; i++) {
        const y = Math.max(pos.getY(i), 0)
        let v = 1 - 0.32 * Math.exp(-y / 0.85)
        if (nrm.getY(i) < -0.6) v *= 0.7
        col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = v
      }
      merged.setAttribute('color', new THREE.BufferAttribute(col, 3))
      mat = mat.clone()
      mat.vertexColors = true
    }
    const mesh = new THREE.Mesh(merged, mat)
    mesh.castShadow = b.opts.shadow !== false
    mesh.receiveShadow = true
    mesh.userData.surface = b.opts.surface || 'concrete'
    scene.add(mesh)
    if (b.opts.solid !== false) G.world.solids.push(mesh)
  }

  // ------------------------------------------------------- spawns + verify
  G.world.playerSpawn = new V3(0, 0, 32)
  G.world.enemySpawns = [
    new V3(-38, 0, -38), new V3(30, 0, -40), new V3(-40, 0, -10),
    new V3(40, 0, -24), new V3(39, 0, 18), new V3(-38, 0, 32), new V3(-1, 0, -40),
  ]
  G.world.coverPoints = cover
  cover.push(new V3(-21.5, 0, 3.4), new V3(-28, 0, 7.8), new V3(9, 0, 6.4))

  // dev sanity: spawns/cover must sit on open ground
  const check = (p, pad, label) => {
    for (const c of G.world.colliders) {
      if (c.max.y < 0.5) continue
      if (p.x > c.min.x - pad && p.x < c.max.x + pad &&
          p.z > c.min.z - pad && p.z < c.max.z + pad) {
        console.warn(`map: ${label} (${p.x},${p.z}) overlaps collider`, c)
      }
    }
  }
  check(G.world.playerSpawn, 0.5, 'playerSpawn')
  for (const p of G.world.enemySpawns) check(p, 0.5, 'enemySpawn')
  for (const p of cover) check(p, 0.2, 'coverPoint')

  return { update() {} }
}
