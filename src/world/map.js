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
  defBucket('olive', T.metal('#666a54'), { surface: 'metal' })
  defBucket('darkMetal', T.darkMetal(), { surface: 'metal' })
  defBucket('corrugated', T.corrugated(), { surface: 'metal' })
  defBucket('burnt', T.burnt(), { surface: 'metal' })
  defBucket('interior', T.interiorDark(), { ao: false, shadow: false, surface: 'concrete' })
  defBucket('drift', T.sand(6), { ao: false, shadow: false, surface: 'sand' })
  defBucket('distant', T.distant(), { ao: false, shadow: false, surface: 'concrete' })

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
  const cyl = (r0, r1, h, seg = 10) => new THREE.CylinderGeometry(r0, r1, h, seg)
  const plane = (w, h) => new THREE.PlaneGeometry(w, h)

  // y = base height (feet), not center
  function putBox(name, w, h, d, x, z, o = {}) {
    put(name, bx(w, h, d, o.tile ?? 0), x, (o.y ?? 0) + h / 2, z,
      o.rx ?? 0, o.ry ?? 0, o.rz ?? 0)
  }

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
      { x: -33, z: -28, r: 1.8 }, { x: 28, z: 28, r: 1.6 },
    ],
    oil: [
      { x: 30.5, z: -11, r: 1.4 }, { x: -9.5, z: -24.5, r: 1.2 },
      { x: 5.5, z: -16, r: 1.6 }, { x: -3, z: -2, r: 1.2 },
    ],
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

  // -------------------------------------------------- perimeter walls/gates
  // road gap x -6.8..2.8 in the north + south walls, closed with metal gates
  {
    const H = 4.2, TH = 1.2
    const wallSeg = (x, z, w, d) => {
      putBox('concDark', w, H, d, x, z, { tile: 3.4 })
      putBox('concDark', w + (d > w ? 0 : 0.3), 0.22, d + (d > w ? 0.3 : 0), x, z, { y: H, tile: 3.4 }) // coping
      boxCollider(x, z, w + 0.01, H + 0.3, d + 0.01)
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

  function opening(b, dir, off, cy, ww, wh, kind) {
    let x, z, ry, nx = 0, nz = 0
    if (dir === 'z+') { x = b.x + off; z = b.z + b.d / 2; ry = 0; nz = 1 }
    else if (dir === 'z-') { x = b.x + off; z = b.z - b.d / 2; ry = Math.PI; nz = -1 }
    else if (dir === 'x+') { x = b.x + b.w / 2; z = b.z + off; ry = Math.PI / 2; nx = 1 }
    else { x = b.x - b.w / 2; z = b.z + off; ry = -Math.PI / 2; nx = -1 }
    const px = x + nx * 0.02, pz = z + nz * 0.02
    put(kind === 'board' ? 'wood' : 'interior', plane(ww, wh), px, cy, pz, 0, ry, 0)
    // sill + lintel give the opening depth
    const along = Math.abs(nz) > 0
    const sw = along ? ww + 0.22 : 0.18, sd = along ? 0.18 : ww + 0.22
    put('concrete', bx(sw, 0.08, sd, 1.2), x + nx * 0.07, cy - wh / 2 - 0.04, z + nz * 0.07)
    put('concrete', bx(along ? ww + 0.14 : 0.12, 0.1, along ? 0.12 : ww + 0.14, 1.2),
      x + nx * 0.045, cy + wh / 2 + 0.05, z + nz * 0.045)
  }

  function acUnit(b, dir, off, cy) {
    const n = dir === 'x+' ? [1, 0] : dir === 'x-' ? [-1, 0] : dir === 'z+' ? [0, 1] : [0, -1]
    const x = b.x + (n[0] ? n[0] * (b.w / 2 + 0.24) : off)
    const z = b.z + (n[1] ? n[1] * (b.d / 2 + 0.24) : off)
    const ry = n[0] ? Math.PI / 2 : 0
    put('metal', bx(0.74, 0.52, 0.46, 1), x, cy, z, 0, ry, 0)
    put('darkMetal', bx(0.62, 0.4, 0.05), x + n[0] * 0.23, cy, z + n[1] * 0.23, 0, ry, 0)
  }

  function building(b) {
    putBox(b.mat, b.w, b.h, b.d, b.x, b.z, { tile: 3.2 })
    boxCollider(b.x, b.z, b.w, b.h + (b.parapet ? 0.6 : 0), b.d)
    if (b.parapet) {
      const t = 0.22, ph = 0.5
      putBox(b.mat, b.w, ph, t, b.x, b.z - b.d / 2 + t / 2, { y: b.h, tile: 3.2 })
      putBox(b.mat, b.w, ph, t, b.x, b.z + b.d / 2 - t / 2, { y: b.h, tile: 3.2 })
      putBox(b.mat, t, ph, b.d - 2 * t, b.x - b.w / 2 + t / 2, b.z, { y: b.h, tile: 3.2 })
      putBox(b.mat, t, ph, b.d - 2 * t, b.x + b.w / 2 - t / 2, b.z, { y: b.h, tile: 3.2 })
    }
    if (b.stories === 2) {
      putBox('concrete', b.w + 0.18, 0.16, b.d + 0.18, b.x, b.z, { y: 3.1, tile: 2 })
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
          const kind = rng() < 0.22 ? 'board' : 'dark'
          opening(b, dir, off, cy, 1.0, 1.3, kind)
        }
      }
    }
    // door
    if (b.door) {
      opening(b, b.door.dir, b.door.off, 1.15, 1.15, 2.3, 'dark')
      const n = b.door.dir === 'x+' ? [1, 0] : b.door.dir === 'x-' ? [-1, 0] : b.door.dir === 'z+' ? [0, 1] : [0, -1]
      const dx = b.x + (n[0] ? n[0] * (b.w / 2 + 0.26) : b.door.off)
      const dz = b.z + (n[1] ? n[1] * (b.d / 2 + 0.26) : b.door.off)
      put('concrete', bx(n[0] ? 0.52 : 1.5, 0.14, n[0] ? 1.5 : 0.52, 1.2), dx, 0.07, dz)
      doorSpots.push([dx, dz])
    }
    for (const ac of b.ac || []) acUnit(b, ac.dir, ac.off, ac.y)
    // rooftop clutter
    const rx = b.x, rz2 = b.z, ry = b.h
    for (const item of b.roof || []) {
      if (item === 'tank') {
        put('metal', cyl(0.55, 0.55, 0.95, 12), rx + b.w * 0.22, ry + 0.475, rz2 - b.d * 0.18)
        put('darkMetal', cyl(0.04, 0.04, 0.8, 6), rx + b.w * 0.22 + 0.5, ry + 0.2, rz2 - b.d * 0.18, 0, 0, 1.2)
      } else if (item === 'antenna') {
        put('darkMetal', cyl(0.02, 0.02, 2.5, 5), rx - b.w * 0.3, ry + 1.25, rz2 + b.d * 0.28)
        put('darkMetal', bx(0.5, 0.02, 0.02), rx - b.w * 0.3, ry + 2.2, rz2 + b.d * 0.28)
      } else if (item === 'ac') {
        put('metal', bx(0.9, 0.5, 0.7, 1), rx - b.w * 0.2, ry + 0.25, rz2 - b.d * 0.1, 0, 0.4, 0)
      } else if (item === 'vents') {
        for (let i = 0; i < 3; i++) {
          put('corrugated', bx(0.5, 0.45, 0.5), rx - b.w * 0.25 + i * 1.1, ry + 0.22, rz2 + b.d * 0.2, 0, rng(), 0)
        }
      } else if (item === 'pipe') {
        put('darkMetal', cyl(0.05, 0.05, b.d * 0.7, 6), rx + b.w / 2 - 0.15, ry + 0.1, rz2, Math.PI / 2, 0, 0)
      }
    }
    // damaged corner: exposed brick + jagged cap + rebar
    if (b.damage) {
      const sx = b.damage.includes('e') ? 1 : -1
      const sz = b.damage.includes('s') ? 1 : -1
      const cx = b.x + sx * (b.w / 2 - 0.01), cz = b.z + sz * (b.d / 2 - 0.01)
      // brick patches on both faces at the top corner
      put('brick', bx(0.08, 1.5, 1.6, 1.6), cx + sx * 0.01, b.h - 0.9, cz - sz * 0.5)
      put('brick', bx(1.6, 1.3, 0.08, 1.6), cx - sx * 0.55, b.h - 0.75, cz + sz * 0.01)
      put('brick', bx(0.08, 0.8, 0.9, 1.6), cx + sx * 0.01, b.h - 2.0, cz - sz * 0.3)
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
    }
  }

  const BLD = [
    { x: -26, z: -20, w: 12, d: 9, h: 6.6, mat: 'plasterA', stories: 2, parapet: true,
      faces: ['x+', 'z+', 'z-'], door: { dir: 'x+', off: -1.6 },
      ac: [{ dir: 'x+', off: 2.4, y: 2.3 }, { dir: 'x+', off: 0.6, y: 5.2 }],
      roof: ['tank', 'antenna'] },
    { x: -17.5, z: -13, w: 5, d: 5, h: 3.2, mat: 'plasterB', stories: 1, parapet: true,
      faces: ['z+', 'x+'], door: { dir: 'z+', off: 0.8 }, roof: ['vents'] },
    { x: 14, z: -25, w: 13, d: 8, h: 4.2, mat: 'plasterB', stories: 1, parapet: true,
      faces: ['z+', 'x-', 'x+'], door: { dir: 'z+', off: -2.2 },
      ac: [{ dir: 'z+', off: 3.6, y: 2.6 }], roof: ['ac', 'antenna'], awning: { off: -2.2 } },
    { x: 16, z: -37.5, w: 16, d: 9, h: 5.6, mat: 'concrete', stories: 1, parapet: true,
      faces: ['z+'], roof: ['vents', 'pipe'], bigDoor: true },
    { x: 26, z: 12, w: 11, d: 11, h: 6.9, mat: 'plasterA', stories: 2, parapet: true,
      faces: ['x-', 'z-', 'z+'], door: { dir: 'x-', off: 2.2 },
      ac: [{ dir: 'x-', off: -1.6, y: 2.4 }, { dir: 'x-', off: -3.4, y: 5.4 }],
      roof: ['tank', 'ac'], damage: 'nw' },
    { x: -22, z: 24, w: 8, d: 8, h: 3.8, mat: 'plasterB', stories: 1, parapet: true,
      faces: ['z-', 'x+'], door: { dir: 'z-', off: 1.2 }, roof: ['vents', 'antenna'] },
    { x: 32, z: -14, w: 5, d: 4, h: 2.6, mat: 'corrugated', stories: 1, parapet: false,
      faces: [], door: null },
    { x: -14, z: -37, w: 9, d: 7, h: 4.6, mat: 'brick', stories: 1, parapet: true,
      faces: ['z+', 'x+'], door: { dir: 'z+', off: -1.8 }, roof: ['pipe'] },
  ]
  for (const b of BLD) building(b)

  // shack roof overhang + door hole (corrugated shack is its own look)
  put('darkMetal', bx(5.4, 0.06, 4.4), 32, 2.66, -14, 0, 0, 0.03)
  put('interior', plane(1.0, 1.9), 32 - 1, 0.98, -12 + 0.02)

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
    if (withGoods) {
      L('wood', bx(0.55, 0.4, 0.4), -0.6, 0.2, -0.3, 0, 0.3, 0)
      L('wood', bx(0.5, 0.35, 0.45), 0.4, 0.175, -0.4, 0, -0.2, 0)
    }
  }
  stall(9, 4, true)
  stall(9, 10, false)

  // ------------------------------------------------------- poles and wires
  {
    const poleZ = [-38, -22, -6, 10, 26, 40]
    const px = 4.6, topY = 6.8
    for (const pz of poleZ) {
      put('wood', cyl(0.11, 0.13, 7.0, 7), px, 3.5, pz)
      put('wood', bx(1.3, 0.1, 0.1, 1.5), px, 6.55, pz)
      put('darkMetal', cyl(0.03, 0.03, 0.14, 5), px - 0.5, 6.68, pz)
      put('darkMetal', cyl(0.03, 0.03, 0.14, 5), px + 0.5, 6.68, pz)
      boxCollider(px, pz, 0.4, 7, 0.4)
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
    L('olive', bx(2.2, 1.5, 1.8, 1.5), 0, 1.68, -2.0)
    L('olive', bx(2.05, 0.75, 1.25, 1.5), 0, 1.28, -3.4)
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
  }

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
    const hesco = (x, z) => {
      items.push({ x, y: 0.675, z, ry: (rng() - 0.5) * 0.12, tint: 0.92 + rng() * 0.16 })
      boxCollider(x, z, 1.4, 1.35, 1.4)
    }
    for (const z of [-3.3, -1.8, -0.3, 1.2]) hesco(3.4, z)
    for (const z of [33, 34.5, 36]) hesco(-8.2, z)
    hesco(27, -27); hesco(28.5, -27)
    hesco(-10, -12); hesco(-11.5, -12)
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
    // straight line west
    bagRow(-16, 8, -12, 8)
    addCollider(-16.3, 0, 7.6, -11.7, 0.82, 8.4)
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
    }
    instanced(jGeo, T.concrete('#837a6a'), items, { surface: 'concrete' })
    cover.push(new V3(-4.6, 0, 18.4), new V3(-0.9, 0, 21.5), new V3(-5.5, 0, -34.9))
  }

  // wooden crates
  {
    const items = []
    const crate = (x, y, z, s = 1) => items.push({
      x, y: y + 0.475 * s, z, ry: rng() * Math.PI, s, tint: 0.85 + rng() * 0.3,
    })
    crate(10.6, 0, -30.8); crate(11.7, 0, -31.4, 0.9); crate(10.9, 0, -31.9, 0.8)
    crate(11.1, 0.95, -31.2, 0.85)
    addCollider(9.9, 0, -32.5, 12.3, 1.8, -30.2)
    crate(23, 0, -23.6); crate(23.9, 0, -24.3, 0.85); crate(23.3, 0.95, -23.9, 0.7)
    addCollider(22.3, 0, -24.9, 24.5, 1.7, -22.9)
    crate(18.3, 0, 9.3); crate(18.7, 0, 10.2, 0.8)
    addCollider(17.7, 0, 8.7, 19.3, 1.0, 10.8)
    instanced(new THREE.BoxGeometry(0.95, 0.95, 0.95), T.wood(), items, { surface: 'wood' })
    cover.push(new V3(13.0, 0, -31.2), new V3(23.1, 0, -25.6), new V3(16.9, 0, 10.6))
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
    drum(-9.5, -24.6); drum(-9.0, -24.0); drum(-9.9, -23.9)
    addCollider(-10.3, 0, -25.1, -8.6, 0.95, -23.5)
    drum(2.8, 17, true); drum(-7.3, -8); drum(-19, 15)
    boxCollider(-7.3, -8, 0.75, 0.95, 0.75)
    boxCollider(-19, 15, 0.75, 0.95, 0.75)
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
    flat(3.1, 0.13, 7.6); flat(-11.8, 0.13, 30.4); flat(14, 0.13, -18.5); flat(-33, 0.13, 26)
    lean(21, 3.5, 1.5); lean(-19.6, -25.9, 0.4)
    instanced(new THREE.TorusGeometry(0.33, 0.13, 8, 14), T.rubber(), items, { surface: 'dirt', shadow: false })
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

  // ------------------------------------------------------- distant context
  // silhouette city blocks + landmarks outside the walls; fog does the rest
  {
    const drng = mulberry32(4242)
    for (let i = 0; i < 34; i++) {
      const a = (i / 34) * Math.PI * 2 + drng() * 0.18
      let r = 62 + drng() * 82
      let x = Math.cos(a) * r, z = Math.sin(a) * r
      const mx = Math.max(Math.abs(x), Math.abs(z))
      if (mx < 54) { x *= 54 / mx; z *= 54 / mx }
      const w = 5 + drng() * 12, d = 5 + drng() * 12, h = 3.5 + drng() * 9.5
      put('distant', bx(w, h, d), x, h / 2, z, 0, drng() * Math.PI, 0)
      if (drng() < 0.4) {
        put('distant', bx(w * 0.6, h * 0.55, d * 0.6), x + w * 0.4, h * 0.27, z + d * 0.3, 0, drng(), 0)
      }
    }
    // minaret on the skyline
    put('distant', cyl(1.5, 1.9, 19, 8), -70, 9.5, -95)
    put('distant', cyl(2.1, 2.1, 1.6, 8), -70, 19.6, -95)
    const dome = new THREE.SphereGeometry(1.5, 8, 6)
    put('distant', dome, -70, 20.6, -95, 0, 0, 0, 1, 1.25, 1)
    // water tower
    put('distant', cyl(2.6, 2.6, 3.4, 8), 92, 12, -66)
    put('distant', bx(1.0, 10.5, 1.0), 92, 5.2, -66)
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
