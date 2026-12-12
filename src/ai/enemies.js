import * as THREE from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { randRange, clamp, damp, lerp } from '../core/utils.js'
import { createNav } from './nav.js'

// Enemy soldiers: articulated primitive humanoids (1.78m, ~7.5 heads) with
// gear silhouettes, procedural locomotion/combat animation, and cover-based AI.
// Public API (frozen — see CONTRACT.md):
//   G.enemies.spawnWave(count) / G.enemies.clear() / G.enemies.list
//   enemy: { root, hp, alive, hit(dmg, point, headshot) }
//   hitboxes in G.world.enemyHitboxes with userData {enemy, part:'head'|'body'}
//   events: 'enemyFire' {from,to,hit} (per round), 'playerHit' {dmg,fromDir,from},
//           'enemyKilled' {enemy,headshot,pos}
export function initEnemies(G) {
  const list = []
  G.enemies = { list, spawnWave, clear }

  // ------------------------------------------------------------- materials
  // One shared material for every soldier: vertex colors carry the camo
  // variant tints, a procedural fabric/camo canvas texture adds detail.
  const fabricTex = makeFabricTexture()
  const mat = new THREE.MeshStandardMaterial({
    map: fabricTex, vertexColors: true, roughness: 0.88, metalness: 0.05,
  })

  // Fresnel silhouette rim. With a low sun the camera-facing side of a soldier
  // sits in shadow while the sand behind is at full brightness, so a tan figure
  // collapses into the ground's own value band and reads as an amorphous blob.
  // Albedo alone cannot fix that — the edge needs its own light. Baked into the
  // material so it costs nothing extra and never touches world lighting.
  const RIM_COLOR = new THREE.Color('#ffe0b0')
  function addRim(m) {
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uRimColor = { value: RIM_COLOR }
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uRimColor;')
        .replace('#include <opaque_fragment>', `#include <opaque_fragment>
          float rimF = 1.0 - abs(dot(normalize(normal), normalize(vViewPosition)));
          gl_FragColor.rgb += uRimColor * pow(rimF, 3.2) * 0.4 * gl_FragColor.a;`)
    }
    m.customProgramCacheKey = () => 'ashfallSoldierRim'
    return m
  }
  addRim(mat)

  function makeFabricTexture() {
    const c = document.createElement('canvas')
    c.width = c.height = 256
    const x = c.getContext('2d')
    x.fillStyle = '#cfc9bd'
    x.fillRect(0, 0, 256, 256)
    // camo blotches (darker)
    for (let i = 0; i < 90; i++) {
      x.fillStyle = `rgba(${60 + Math.random() * 40 | 0},${55 + Math.random() * 35 | 0},${45 + Math.random() * 30 | 0},${0.06 + Math.random() * 0.1})`
      x.beginPath()
      x.ellipse(Math.random() * 256, Math.random() * 256,
        8 + Math.random() * 26, 6 + Math.random() * 18, Math.random() * Math.PI, 0, Math.PI * 2)
      x.fill()
    }
    // lighter sun-bleached patches
    for (let i = 0; i < 40; i++) {
      x.fillStyle = `rgba(235,228,210,${0.05 + Math.random() * 0.07})`
      x.beginPath()
      x.ellipse(Math.random() * 256, Math.random() * 256,
        6 + Math.random() * 20, 5 + Math.random() * 14, Math.random() * Math.PI, 0, Math.PI * 2)
      x.fill()
    }
    // speckle noise
    for (let i = 0; i < 2600; i++) {
      x.fillStyle = Math.random() < 0.5 ? 'rgba(30,28,24,0.10)' : 'rgba(240,236,225,0.08)'
      x.fillRect(Math.random() * 256, Math.random() * 256, 1.4, 1.4)
    }
    // subtle fabric weave
    x.globalAlpha = 0.05
    for (let y = 0; y < 256; y += 3) {
      x.fillStyle = y % 6 ? '#4a463e' : '#efe9da'
      x.fillRect(0, y, 256, 1)
    }
    x.globalAlpha = 1
    const t = new THREE.CanvasTexture(c)
    t.wrapS = t.wrapT = THREE.RepeatWrapping
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 4
    return t
  }

  // ------------------------------------------------------------- geometry
  // Camo variants. The whole figure sits in a mid-to-dark band well under the
  // sand (which measures around #e8c896), so a soldier still reads as a dark
  // shape against bright ground at 30m+ — but the band is COMPRESSED. The old
  // split (near-black gear on #8d7d59 cloth) blew the trousers to white under
  // the low key while every piece of kit collapsed into one black bar, so a
  // soldier read as a horizontal slab on two glowing stilts. Gear comes up,
  // cloth comes down, and pouches get their own lighter step so the kit still
  // separates into forms inside the dark mass.
  const VARIANTS = [
    { cloth: '#7a6c4e', gear: '#55503f', pouch: '#6b6350', dark: '#332f27', helmet: '#5a5344' },
    { cloth: '#6b7150', gear: '#4d5340', pouch: '#616a4e', dark: '#2f3328', helmet: '#525a44' },
    { cloth: '#756c5e', gear: '#565047', pouch: '#6b6459', dark: '#34302b', helmet: '#585149' },
  ]
  const WRAP = '#403c36', WRAP2 = '#4a453e', GLOVE = '#413c34', BOOT = '#39322a'
  const SHADE = '#2b2822'   // recessed detail: brow band under the helmet, boot welt
  const RIFLE_D = '#34363b', RIFLE_M = '#5e6068', RIFLE_L = '#73767e', LENS = '#2c4a52'
  const RIFLE_X = 0.105     // rifle rides outboard of the body centreline

  const box = (w, h, d) => new THREE.BoxGeometry(w, h, d)
  const cyl = (r, h, seg = 10) => new THREE.CylinderGeometry(r, r, h, seg)

  const UV_REF = 0.5   // metres of surface per full camo texture tile
  const _bakeM = new THREE.Matrix4()
  const _bakeQ = new THREE.Quaternion()
  const _bakeE = new THREE.Euler()
  const _bakeP = new THREE.Vector3()
  const _bakeS = new THREE.Vector3()
  // Merge a list of primitive parts (each with its own transform + color)
  // into one vertex-colored geometry — one draw call per body segment.
  function bake(parts) {
    const geos = []
    for (const p of parts) {
      const g = p.g
      _bakeE.set(p.r ? p.r[0] : 0, p.r ? p.r[1] : 0, p.r ? p.r[2] : 0)
      _bakeQ.setFromEuler(_bakeE)
      _bakeP.set(p.p[0], p.p[1], p.p[2])
      _bakeS.set(p.s ? p.s[0] : 1, p.s ? p.s[1] : 1, p.s ? p.s[2] : 1)
      _bakeM.compose(_bakeP, _bakeQ, _bakeS)
      g.applyMatrix4(_bakeM)
      // Normalize texel density. BoxGeometry emits 0..1 UVs per face regardless
      // of physical size, so without this a 5cm belt pouch and a 36cm chest
      // plate each display the ENTIRE camo texture — giant blobs on the small
      // parts, fine speckle on the big ones. Rescale each part's UVs against a
      // 0.5m reference so one texel covers the same real-world distance.
      const uv = g.attributes.uv
      if (uv) {
        g.computeBoundingBox()
        const bb = g.boundingBox
        const su = Math.max(0.06, (bb.max.x - bb.min.x + bb.max.z - bb.min.z) * 0.5 / UV_REF)
        const sv = Math.max(0.06, (bb.max.y - bb.min.y) / UV_REF)
        for (let k = 0; k < uv.count; k++) uv.setXY(k, uv.getX(k) * su, uv.getY(k) * sv)
      }
      const col = new THREE.Color(p.c)
      col.multiplyScalar(1 + randRange(-0.05, 0.05)) // subtle per-part shade
      const n = g.attributes.position.count
      const arr = new Float32Array(n * 3)
      for (let k = 0; k < n; k++) {
        arr[k * 3] = col.r; arr[k * 3 + 1] = col.g; arr[k * 3 + 2] = col.b
      }
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3))
      geos.push(g)
    }
    const out = mergeGeometries(geos, false)
    for (const g of geos) g.dispose()
    return out
  }

  // Capsule between two points (for limbs), optionally TAPERED (radius r at a,
  // r2 at b). Constant-radius capsules gave every soldier two identical pipes
  // with a hard step at the knee and no gluteal/calf mass — the main reason the
  // figures read as action figures rather than people carrying 20kg of kit.
  // Init-time only.
  function limb(a, b, r, c, r2 = r) {
    const av = new THREE.Vector3(a[0], a[1], a[2])
    const bv = new THREE.Vector3(b[0], b[1], b[2])
    const d = bv.clone().sub(av)
    const len = d.length()
    let g
    if (Math.abs(r2 - r) < 1e-4) {
      g = new THREE.CapsuleGeometry(r, Math.max(0.02, len - r), 3, 8)
    } else {
      const L = Math.max(0.02, len - (r + r2) * 0.5)
      const body = new THREE.CylinderGeometry(r2, r, L, 10, 1)
      const capA = new THREE.SphereGeometry(r, 10, 6); capA.translate(0, -L / 2, 0)
      const capB = new THREE.SphereGeometry(r2, 10, 6); capB.translate(0, L / 2, 0)
      g = mergeGeometries([body, capA, capB])
      body.dispose(); capA.dispose(); capB.dispose()
    }
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize())
    const e = new THREE.Euler().setFromQuaternion(q)
    return { g, p: [(av.x + bv.x) / 2, (av.y + bv.y) / 2, (av.z + bv.z) / 2], r: [e.x, e.y, e.z], c }
  }

  // Model is authored facing +Z, feet at y=0, ~1.78m tall.
  // Pivots: pelvis 0.98, waist 1.08, shoulders/arms 1.44, neck/head 1.58,
  //         hips 0.94, knees 0.50.
  function buildVariant(V) {
    const S = {}
    S.pelvis = bake([
      { g: box(0.355, 0.19, 0.225), p: [0, -0.015, 0], c: V.cloth },             // hips
      // Rounded seat/glute mass. A hard box stepped straight into two vertical
      // pipes and read as a rectangular diaper slab; the ellipsoid gives the
      // hip-to-thigh transition a curve instead of a 90-degree corner.
      { g: new THREE.SphereGeometry(0.5, 12, 8), p: [0, -0.07, -0.012], s: [0.36, 0.21, 0.27], c: V.cloth },
      { g: box(0.372, 0.062, 0.24), p: [0, 0.075, 0], c: V.dark },               // belt
      { g: box(0.185, 0.105, 0.085), p: [0, 0.02, -0.152], c: V.pouch },         // butt pack
      { g: box(0.08, 0.098, 0.055), p: [-0.112, 0, 0.118], c: V.pouch },         // belt pouches
      { g: box(0.08, 0.098, 0.055), p: [0.112, 0, 0.118], c: V.pouch },
      { g: cyl(0.042, 0.115, 10), p: [0.152, -0.015, -0.05], c: V.dark },        // canteen
    ])
    const torsoParts = () => [
      { g: box(0.315, 0.17, 0.215), p: [0, 0.06, 0], c: V.cloth },               // lower torso
      { g: box(0.385, 0.3, 0.24), p: [0, 0.26, 0], c: V.cloth },                 // chest
      // Carrier must be WIDER and DEEPER than the chest — side plates and
      // cummerbund sit outside the ribcage, and the plates give the torso real
      // thickness so it occludes instead of reading as a flat panel.
      { g: box(0.44, 0.3, 0.325), p: [0, 0.255, 0], c: V.gear },                 // plate carrier
      { g: box(0.4, 0.085, 0.3), p: [0, 0.105, 0], c: V.dark },                  // cummerbund
      { g: box(0.09, 0.125, 0.06), p: [-0.108, 0.17, 0.178], c: V.pouch },       // mag pouches
      { g: box(0.09, 0.125, 0.06), p: [0, 0.17, 0.178], c: V.pouch },
      { g: box(0.09, 0.125, 0.06), p: [0.108, 0.17, 0.178], c: V.pouch },
      { g: box(0.15, 0.075, 0.05), p: [0, 0.325, 0.172], c: V.pouch },           // admin pouch
      { g: box(0.075, 0.14, 0.055), p: [-0.13, 0.3, -0.168], c: V.pouch },       // radio
      { g: cyl(0.008, 0.17, 6), p: [-0.146, 0.44, -0.158], r: [0.1, 0, 0.1], c: V.dark }, // antenna
      { g: box(0.155, 0.1, 0.285), p: [-0.165, 0.4, 0], c: V.gear },             // pauldron ridges
      { g: box(0.155, 0.1, 0.285), p: [0.165, 0.4, 0], c: V.gear },
      // Sling across the chest. A diagonal line over the carrier is one of the
      // cheapest and strongest "this figure is carrying a weapon" cues there is,
      // and it breaks the carrier's flat front into two shapes.
      { g: box(0.042, 0.42, 0.03), p: [0.03, 0.25, 0.168], r: [0, 0, 0.55], c: V.dark },
      { g: cyl(0.062, 0.14, 10), p: [0, 0.45, 0.008], c: WRAP },                 // neck
      { g: box(0.285, 0.055, 0.235), p: [0, 0.4, 0.005], c: V.dark },            // collar
    ]
    S.torso = bake(torsoParts())
    S.torsoPack = bake([
      ...torsoParts(),
      { g: box(0.3, 0.34, 0.17), p: [0, 0.21, -0.235], c: V.gear },              // backpack
      { g: cyl(0.055, 0.26, 8), p: [0, 0.4, -0.245], r: [0, 0, Math.PI / 2], c: V.dark }, // bedroll
    ])
    S.head = bake([
      // balaclava/shemagh-wrapped head — no uncanny primitive face, but the face
      // plane gets its own darker mass so there is a brow/eye value break under
      // the helmet lip instead of one undifferentiated lump.
      { g: new THREE.SphereGeometry(0.105, 12, 10), p: [0, 0.072, 0.005], s: [0.94, 1.05, 1], c: WRAP },
      { g: box(0.178, 0.1, 0.175), p: [0, 0.012, 0.012], c: WRAP2 },             // shemagh wrap
      { g: box(0.145, 0.115, 0.06), p: [0, 0, -0.082], c: WRAP2 },               // drape behind
      { g: new THREE.SphereGeometry(0.075, 12, 8), p: [0, 0.058, 0.042], s: [1.15, 0.55, 1], c: SHADE }, // brow/eye band
    ])
    S.helmet = bake([
      // ops-core-ish dome with side rails, NVG mount, goggles pushed up
      { g: new THREE.SphereGeometry(0.133, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.58), p: [0, 0.078, 0], s: [1, 0.95, 1.1], c: V.helmet },
      { g: box(0.022, 0.032, 0.105), p: [-0.126, 0.072, 0.005], c: V.dark },     // rails
      { g: box(0.022, 0.032, 0.105), p: [0.126, 0.072, 0.005], c: V.dark },
      { g: box(0.038, 0.055, 0.024), p: [0, 0.105, 0.128], c: RIFLE_D },         // NVG mount
      // goggles: narrower, with a lighter lens face and a frame above it so they
      // read as an object sitting on the shell, not a letterbox slot cut into it
      { g: box(0.112, 0.045, 0.04), p: [0, 0.122, 0.104], r: [0.35, 0, 0], c: LENS },
      { g: box(0.118, 0.026, 0.046), p: [0, 0.145, 0.098], r: [0.35, 0, 0], c: V.dark },
      { g: box(0.028, 0.03, 0.14), p: [-0.12, 0.112, 0.015], c: V.dark },        // goggle straps
      { g: box(0.028, 0.03, 0.14), p: [0.12, 0.112, 0.015], c: V.dark },
      // Chinstrap + nape retention: the cheapest single change that makes a
      // helmet read as WORN instead of balanced on top of the head.
      { g: box(0.016, 0.15, 0.022), p: [-0.1, 0.012, 0.042], r: [-0.45, 0, 0.36], c: V.dark },
      { g: box(0.016, 0.15, 0.022), p: [0.1, 0.012, 0.042], r: [-0.45, 0, -0.36], c: V.dark },
      { g: box(0.14, 0.032, 0.055), p: [0, -0.05, 0.05], r: [0.3, 0, 0], c: V.dark }, // chin cup
      { g: box(0.21, 0.032, 0.05), p: [0, 0.005, -0.078], c: V.dark },           // nape band
      { g: box(0.135, 0.032, 0.05), p: [0, 0.045, -0.1], c: V.dark },            // occipital pad
    ])
    // Silhouette variant: boonie hat instead of a helmet. Structural variation,
    // not another few units of tint — a squad where every outline is congruent
    // reads as one asset stamped eight times.
    S.hat = bake([
      { g: cyl(0.113, 0.1, 12), p: [0, 0.062, 0], c: V.cloth },                  // crown
      { g: new THREE.SphereGeometry(0.113, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.5), p: [0, 0.11, 0], s: [1, 0.55, 1], c: V.cloth },
      { g: cyl(0.155, 0.016, 16), p: [0, 0.022, 0.008], r: [-0.08, 0, 0], c: V.cloth }, // brim
      { g: cyl(0.117, 0.03, 12), p: [0, 0.038, 0], c: V.dark },                  // hat band
    ])
    // Both arms posed two-handed on the rifle + the rifle itself, as one
    // rigid assembly pivoted at the shoulders (hands never leave the gun).
    S.arms = bake([
      limb([0.205, 0.03, -0.005], [0.198, -0.175, 0.105], 0.073, V.cloth, 0.06), // R upper arm
      limb([0.198, -0.175, 0.105], [0.128, -0.14, 0.252], 0.058, V.cloth, 0.046), // R forearm
      { g: box(0.056, 0.056, 0.05), p: [0.124, -0.138, 0.262], r: [-0.2, 0, 0], c: V.dark }, // R cuff
      // Hand ON the grip, not buried in the receiver: the old R hand sat 5.5cm
      // behind and 2.5cm above the pistol grip, fully inside the receiver box,
      // so nobody in the squad was actually holding their weapon.
      { g: box(0.052, 0.085, 0.062), p: [RIFLE_X + 0.014, -0.132, 0.303], r: [-0.2, 0, 0], c: GLOVE },
      limb([-0.205, 0.03, -0.005], [-0.2, -0.16, 0.16], 0.073, V.cloth, 0.06),   // L upper arm
      limb([-0.2, -0.16, 0.16], [0.062, -0.102, 0.442], 0.058, V.cloth, 0.046),  // L forearm
      { g: box(0.056, 0.054, 0.05), p: [0.055, -0.104, 0.432], c: V.dark },      // L cuff
      { g: box(0.058, 0.072, 0.078), p: [RIFLE_X - 0.006, -0.1, 0.472], c: GLOVE }, // L hand clamps the handguard
      { g: box(0.138, 0.11, 0.19), p: [-0.205, 0.02, 0], c: V.gear },            // shoulder caps
      { g: box(0.138, 0.11, 0.19), p: [0.205, 0.02, 0], c: V.gear },
      // Rifle: two value steps lighter than the carrier (it used to be darker
      // than the gear and vanished into it), thicker barrel so the front of the
      // weapon is not sub-pixel at 30m, and mounted outboard so the stock and
      // barrel break the body outline.
      { g: box(0.042, 0.082, 0.185), p: [RIFLE_X, -0.09, 0.05], c: RIFLE_M },    // stock
      { g: box(0.05, 0.082, 0.3), p: [RIFLE_X, -0.078, 0.26], c: RIFLE_D },      // receiver
      { g: box(0.036, 0.055, 0.1), p: [RIFLE_X, -0.01, 0.245], c: RIFLE_D },     // optic
      { g: box(0.038, 0.14, 0.07), p: [RIFLE_X, -0.168, 0.222], r: [0.14, 0, 0], c: RIFLE_D }, // mag
      { g: box(0.03, 0.09, 0.052), p: [RIFLE_X, -0.142, 0.312], r: [-0.2, 0, 0], c: RIFLE_D }, // grip
      { g: box(0.05, 0.058, 0.23), p: [RIFLE_X, -0.07, 0.5], c: RIFLE_L },       // handguard
      { g: cyl(0.016, 0.16, 8), p: [RIFLE_X, -0.066, 0.68], r: [Math.PI / 2, 0, 0], c: RIFLE_M }, // barrel
      { g: box(0.03, 0.036, 0.08), p: [RIFLE_X, -0.066, 0.775], c: RIFLE_M },    // muzzle device
    ])
    // Tapered thighs on ±0.105 hips (see makeSoldier): wide at the hip where a
    // real thigh is thickest, narrowing into the knee, so the legs touch at the
    // crotch and open into a clear ~10cm gap at the knees. Constant-radius pipes
    // did the opposite and gave a hard 15cm->12cm step at the knee.
    const thigh = () => [
      limb([0, -0.01, 0], [0, -0.43, 0.008], 0.099, V.cloth, 0.073),
      { g: box(0.115, 0.1, 0.055), p: [0, -0.39, 0.068], c: V.gear },            // knee pad
    ]
    S.upperLeg = bake(thigh())
    S.upperLegH = bake([
      ...thigh(),
      // Holster inner face sits INSIDE the thigh surface (was 1.5cm clear of it,
      // hovering beside the leg), and the thigh strap wraps the leg axis instead
      // of being a 19cm plank sticking out either side of a 15cm thigh.
      { g: box(0.062, 0.175, 0.1), p: [0.098, -0.165, 0.02], c: V.dark },        // drop holster
      { g: cyl(0.093, 0.032, 12), p: [0, -0.225, 0], c: V.dark },                // holster leg strap
      { g: cyl(0.098, 0.028, 12), p: [0, -0.1, 0], c: V.dark },                  // upper strap
    ])
    S.lowerLeg = bake([
      limb([0, -0.01, 0], [0, -0.12, 0.004], 0.062, V.cloth, 0.074),             // calf swell
      limb([0, -0.12, 0.004], [0, -0.4, -0.005], 0.074, V.cloth, 0.047),         // down to the ankle
      { g: box(0.12, 0.105, 0.175), p: [0, -0.44, 0.022], c: BOOT },             // boot
      { g: box(0.108, 0.07, 0.105), p: [0, -0.458, 0.128], c: BOOT },            // toe
      { g: box(0.122, 0.03, 0.178), p: [0, -0.478, 0.024], c: SHADE },           // welt (contact shade)
    ])
    return S
  }
  const geoSets = VARIANTS.map(buildVariant)

  function mkMesh(g) {
    const m = new THREE.Mesh(g, mat)
    m.castShadow = true
    m.receiveShadow = true
    return m
  }

  // Contact occlusion under the boots. The sun shadow lands off to the side, so
  // without this the feet read as pasted onto the ground plane with a hard,
  // uniformly-lit seam. Shared geometry + shared material: one extra draw per
  // soldier, no per-frame work.
  const contactGeo = new THREE.PlaneGeometry(0.8, 0.8).rotateX(-Math.PI / 2)
  const contactMat = (() => {
    const c = document.createElement('canvas')
    c.width = c.height = 64
    const x = c.getContext('2d')
    const g = x.createRadialGradient(32, 32, 2, 32, 32, 31)
    g.addColorStop(0, 'rgba(255,255,255,0.9)')
    g.addColorStop(0.42, 'rgba(255,255,255,0.42)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    x.fillStyle = g
    x.fillRect(0, 0, 64, 64)
    return new THREE.MeshBasicMaterial({
      map: new THREE.CanvasTexture(c), color: '#241c12',
      transparent: true, opacity: 0.5, depthWrite: false,
    })
  })()

  // Hit proxies: an invisible box per hit part, sized to the render mesh's
  // bounding box and parented to it so it follows every animated bone. Rifle
  // rays used to test the full baked soldier geometry (hundreds of triangles
  // per part); a box is 12 triangles, and invisible meshes are never drawn
  // (the Raycaster ignores .visible). Box geometry is cached per source
  // geometry, so every soldier of a variant shares it.
  const hitMat = new THREE.MeshBasicMaterial({ visible: false })
  const proxyGeo = new Map()
  function hitProxy(mesh) {
    let g = proxyGeo.get(mesh.geometry)
    if (!g) {
      mesh.geometry.computeBoundingBox()
      const bb = mesh.geometry.boundingBox
      const sz = bb.getSize(new THREE.Vector3())
      const c = bb.getCenter(new THREE.Vector3())
      g = new THREE.BoxGeometry(sz.x, sz.y, sz.z).translate(c.x, c.y, c.z)
      proxyGeo.set(mesh.geometry, g)
    }
    const m = new THREE.Mesh(g, hitMat)
    m.visible = false
    mesh.add(m)
    return m
  }

  function makeSoldier(vi, pack, hat) {
    const S = geoSets[vi]
    const root = new THREE.Group()
    const pelvis = new THREE.Group(); pelvis.position.y = 0.98
    const pelvisMesh = mkMesh(S.pelvis)
    const torso = new THREE.Group(); torso.position.y = 0.1
    const torsoMesh = mkMesh(pack ? S.torsoPack : S.torso)
    const headG = new THREE.Group(); headG.position.y = 0.5
    const headMesh = mkMesh(S.head); headMesh.castShadow = false
    const helmetMesh = mkMesh(hat ? S.hat : S.helmet)
    const arms = new THREE.Group(); arms.position.set(0, 0.36, 0.03)
    const armsMesh = mkMesh(S.arms)
    const muzzle = new THREE.Object3D(); muzzle.position.set(RIFLE_X, -0.066, 0.83)
    const contact = new THREE.Mesh(contactGeo, contactMat)
    contact.position.y = 0.02
    contact.renderOrder = -1
    const hipL = new THREE.Group(); hipL.position.set(-0.105, -0.04, 0)
    const hipR = new THREE.Group(); hipR.position.set(0.105, -0.04, 0)
    const ulL = mkMesh(S.upperLeg)
    const ulR = mkMesh(S.upperLegH)
    const kneeL = new THREE.Group(); kneeL.position.y = -0.44
    const kneeR = new THREE.Group(); kneeR.position.y = -0.44
    const llL = mkMesh(S.lowerLeg)
    const llR = mkMesh(S.lowerLeg)
    root.add(pelvis, contact)
    pelvis.add(pelvisMesh, torso, hipL, hipR)
    torso.add(torsoMesh, headG, arms)
    headG.add(headMesh, helmetMesh)
    arms.add(armsMesh, muzzle)
    hipL.add(ulL, kneeL); kneeL.add(llL)
    hipR.add(ulR, kneeR); kneeR.add(llR)
    return {
      root, pelvis, torso, headG, helmetMesh, arms, muzzle, contact,
      hipL, hipR, kneeL, kneeR,
      meshes: [pelvisMesh, torsoMesh, headMesh, helmetMesh, armsMesh, ulL, ulR, llL, llR],
      hitHead: [headMesh, helmetMesh].map(hitProxy),
      hitBody: [pelvisMesh, torsoMesh, ulL, ulR, llL, llR].map(hitProxy),
    }
  }

  // ------------------------------------------------------------- muzzle FX
  const flashTex = makeFlashTexture()
  const flashes = []
  for (let i = 0; i < 8; i++) {
    const sm = new THREE.SpriteMaterial({
      map: flashTex, color: '#ffd9a2', transparent: true,
      blending: THREE.AdditiveBlending, depthWrite: false,
    })
    const sp = new THREE.Sprite(sm)
    sp.visible = false
    G.scene.add(sp)
    flashes.push({ sp, t: 0 })
  }
  const flashLights = []
  for (let i = 0; i < 2; i++) {
    const L = new THREE.PointLight('#ffbf70', 0, 10, 2)
    G.scene.add(L)
    flashLights.push(L)
  }
  let flashIdx = 0, lightIdx = 0

  function makeFlashTexture() {
    const c = document.createElement('canvas')
    c.width = c.height = 64
    const x = c.getContext('2d')
    const g = x.createRadialGradient(32, 32, 1, 32, 32, 30)
    g.addColorStop(0, 'rgba(255,255,245,1)')
    g.addColorStop(0.25, 'rgba(255,205,120,0.9)')
    g.addColorStop(0.6, 'rgba(255,140,50,0.35)')
    g.addColorStop(1, 'rgba(255,110,30,0)')
    x.fillStyle = g
    x.fillRect(0, 0, 64, 64)
    x.globalCompositeOperation = 'lighter'
    x.fillStyle = 'rgba(255,220,150,0.8)'
    x.beginPath(); x.ellipse(32, 32, 30, 4, 0, 0, Math.PI * 2); x.fill()
    x.beginPath(); x.ellipse(32, 32, 4, 30, 0, 0, Math.PI * 2); x.fill()
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    return t
  }

  function muzzleFlash(p) {
    flashIdx = (flashIdx + 1) % flashes.length
    const f = flashes[flashIdx]
    f.sp.position.copy(p)
    f.sp.material.rotation = Math.random() * Math.PI * 2
    f.sp.scale.setScalar(randRange(0.4, 0.65))
    f.sp.visible = true
    f.t = 0.055
    lightIdx = (lightIdx + 1) % flashLights.length
    const L = flashLights[lightIdx]
    L.position.copy(p)
    L.intensity = 24
  }

  // ------------------------------------------------------------- spawning
  const claims = [] // cover point claim counts (parallel to G.world.coverPoints)

  function syncClaims() {
    const cps = G.world.coverPoints || []
    while (claims.length < cps.length) claims.push(0)
  }

  function releaseCover(e) {
    if (e.coverIdx >= 0) {
      claims[e.coverIdx] = Math.max(0, (claims[e.coverIdx] || 0) - 1)
      e.coverIdx = -1
    }
  }

  function pickCover(e, pp) {
    syncClaims()
    const cps = G.world.coverPoints || []
    const ep = e.root.position
    const myD = Math.hypot(pp.x - ep.x, pp.z - ep.z)
    let best = -1, bestScore = 1e9
    for (let i = 0; i < cps.length; i++) {
      if ((claims[i] || 0) >= 2) continue
      const cp = cps[i]
      const d2p = Math.hypot(cp.x - pp.x, cp.z - pp.z)
      if (d2p < 6) continue                 // don't hug the player
      if (d2p > myD + 4) continue           // must make progress
      const de = Math.hypot(cp.x - ep.x, cp.z - ep.z)
      if (de < 1 && e.coverIdx === i) continue
      const score = de + Math.abs(d2p - 13) * 1.6 + (claims[i] || 0) * 10 + Math.random() * 2
      if (score < bestScore) { bestScore = score; best = i }
    }
    if (best < 0) return false
    releaseCover(e)
    e.coverIdx = best
    claims[best] = (claims[best] || 0) + 1
    const cp = cps[best]
    const ox = cp.x - pp.x, oz = cp.z - pp.z
    const l = Math.hypot(ox, oz) || 1
    e.targetPos.set(cp.x + ox / l * 1.25, 0, cp.z + oz / l * 1.25)
    return true
  }

  function spawnOne(pos, flank) {
    const vi = (Math.random() * 3) | 0
    const pack = Math.random() < 0.35
    const model = makeSoldier(vi, pack, !pack && Math.random() < 0.38)
    const h = randRange(0.94, 1.07)     // height variation (reads at 25m)
    const bulk = randRange(0.94, 1.06)  // build variation
    model.root.scale.set(bulk, h, bulk)
    const e = {
      root: model.root, model,
      hp: 100, alive: true,
      state: 'toCover', stateT: 0,
      targetPos: new THREE.Vector3(), coverIdx: -1,
      flank, flankSign: Math.random() < 0.5 ? -1 : 1, flankT: 0,
      seen: false, losT: Math.random() * 0.2, unseenT: 10, freshBurst: true,
      fireCd: randRange(0.8, 1.8), burstLeft: 0, burstT: 0, cadence: 0.1, missBurst: false,
      speed: 0, gaitT: Math.random() * 10, aimF: 0, crouchF: 0,
      strafeDir: Math.random() < 0.5 ? -1 : 1, weaveT: 0,
      recoil: 0, flinchX: 0, flinchZ: 0, helmetTilt: 0, staggerT: 0, suppressT: 0,
      phase: 'duck', phaseT: randRange(0.7, 1.3), cycles: 0,
      deathT: 0, deathSide: Math.random() < 0.5 ? -1 : 1, headshotKill: false,
      photoYaw: 0,
      d0: null, corpseMat: null, shadowOff: false,
      eyeH: 1.62 * h, shoulderH: 1.44 * h,
      hit(dmg, point, headshot) {
        if (!e.alive) return
        e.hp -= dmg
        e.staggerT = 0.32
        // flinch away from the shot
        _a.copy(point)
        e.root.worldToLocal(_a)
        e.flinchX = -0.3
        e.flinchZ = _a.x > 0 ? 0.26 : -0.26
        if (headshot) e.helmetTilt = Math.min(0.6, e.helmetTilt + 0.45)
        if (e.hp <= 0) {
          e.alive = false
          e.deathT = 0
          e.headshotKill = !!headshot
          // snapshot the live pose so the death anim blends from it (no pop
          // when killed mid-crouch/mid-aim)
          const M = e.model
          e.d0 = {
            arms: M.arms.rotation.x,
            kneeL: M.kneeL.rotation.x, kneeR: M.kneeR.rotation.x,
            hipL: M.hipL.rotation.x, hipR: M.hipR.rotation.x,
            pelvisY: M.pelvis.position.y, pelvisX: M.pelvis.rotation.x,
            pelvisZ: M.pelvis.rotation.z,
            torsoX: M.torso.rotation.x, torsoY: M.torso.rotation.y,
            torsoZ: M.torso.rotation.z,
          }
          releaseCover(e)
          unregisterHitboxes(e)
          e.model.contact.visible = false   // feet leave the ground on the fall
          // per-corpse material clone so the fade-out doesn't touch live soldiers
          // Material.copy() does not carry onBeforeCompile, so a bare clone
          // would drop the rim and make corpses pop a shade darker on death.
          e.corpseMat = addRim(mat.clone())
          e.corpseMat.transparent = true
          for (const m of e.model.meshes) m.material = e.corpseMat
          if (e.headshotKill) {
            e.model.helmetMesh.rotation.x = -0.55
            e.model.helmetMesh.position.set(0, 0.03, -0.03)
          }
          G.events.emit('enemyKilled', { enemy: e, headshot, pos: e.root.position.clone() })
        }
      },
    }
    e.root.position.copy(pos)
    // face the player on spawn
    e.root.rotation.y = Math.atan2(G.player.pos.x - pos.x, G.player.pos.z - pos.z)
    G.scene.add(e.root)
    for (const m of model.hitHead) m.userData = { enemy: e, part: 'head' }
    for (const m of model.hitBody) m.userData = { enemy: e, part: 'body' }
    G.world.enemyHitboxes.push(...model.hitHead, ...model.hitBody)
    if (flank) e.state = 'flankMove'
    else if (!pickCover(e, G.player.pos)) e.state = 'engage'
    list.push(e)
    return e
  }

  function unregisterHitboxes(e) {
    const hb = G.world.enemyHitboxes
    for (let i = hb.length - 1; i >= 0; i--) {
      if (hb[i].userData.enemy === e) hb.splice(i, 1)
    }
  }

  function spawnWave(count) {
    const spawns = G.world.enemySpawns
    if (!spawns || !spawns.length) return
    computeArenaBound()
    // the map's colliders are static, so the nav grid is built once, lazily
    if (!nav || nav.bound !== arenaBound) {
      nav = createNav(G.world.colliders, arenaBound)
      nav.bound = arenaBound
    }
    for (let i = 0; i < count; i++) {
      const base = spawns[i % spawns.length]
      const pos = base.clone()
      pos.x += randRange(-3, 3)
      pos.z += randRange(-3, 3)
      spawnOne(pos, Math.random() < 0.3) // ~30% take a wide flank path
    }
  }

  function removeEnemy(i) {
    const e = list[i]
    releaseCover(e)
    G.scene.remove(e.root)
    if (e.corpseMat) e.corpseMat.dispose()
    list.splice(i, 1)
  }

  function clear() {
    for (const e of list) {
      releaseCover(e)
      unregisterHitboxes(e)
      G.scene.remove(e.root)
      if (e.corpseMat) e.corpseMat.dispose()
    }
    list.length = 0
    claims.fill(0)
    for (const f of flashes) { f.t = 0; f.sp.visible = false }
    for (const L of flashLights) L.intensity = 0
  }

  // ------------------------------------------------------------- AI helpers
  const RUN = 4.6, WALK = 2.3
  const FEELERS = [0.7, -0.7, 1.35, -1.35]
  const ray = new THREE.Raycaster()
  const _a = new THREE.Vector3()
  const _b = new THREE.Vector3()
  const _pe = new THREE.Vector3()   // player eye
  const _eye = new THREE.Vector3()  // enemy eye
  const _mzl = new THREE.Vector3()  // muzzle world
  const _camF = new THREE.Vector3()

  const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a))
  const dampAngle = (cur, target, lambda, dt) =>
    cur + wrapAngle(target - cur) * (1 - Math.exp(-lambda * dt))

  function canSee(eye, target) {
    _b.copy(target).sub(eye)
    const d = _b.length()
    ray.set(eye, _b.multiplyScalar(1 / d))
    ray.far = Math.max(0.1, d - 0.2)
    return ray.intersectObjects(G.world.solids, false).length === 0
  }

  // Play-area bound derived from the map's own data (spawns + cover), so the
  // AI never assumes a wall layout the environment module may change.
  let arenaBound = 43
  let nav = null

  // Next steering direction toward `goal` along a grid path. Walks straight
  // when the goal is in the open; otherwise follows cached A* waypoints,
  // re-planning every ~0.7s or when the goal moves more than 2m. Returns
  // null when no path exists, so the caller keeps its old local steering.
  const _dir = { x: 0, z: 0 }
  function navStep(e, ep, goal, dt) {
    if (!nav) return null
    if (nav.walkable(ep.x, ep.z, goal.x, goal.z)) {
      e.path = null
      const dx = goal.x - ep.x, dz = goal.z - ep.z, l = Math.hypot(dx, dz) || 1
      _dir.x = dx / l; _dir.z = dz / l
      return _dir
    }
    e.pathT = (e.pathT || 0) - dt
    const moved = e.pathGoal ? Math.hypot(goal.x - e.pathGoal.x, goal.z - e.pathGoal.z) : 1e9
    if (!e.path || e.pathT <= 0 || moved > 2) {
      e.path = nav.findPath(ep.x, ep.z, goal.x, goal.z)
      e.pathI = 0
      e.pathT = 0.6 + Math.random() * 0.25 // staggered so squads don't re-plan on one frame
      e.pathGoal = { x: goal.x, z: goal.z }
    }
    const path = e.path
    if (!path) return null
    while (e.pathI < path.length - 1 &&
      Math.hypot(path[e.pathI].x - ep.x, path[e.pathI].z - ep.z) < 0.6) e.pathI++
    const w = path[e.pathI]
    const dx = w.x - ep.x, dz = w.z - ep.z, l = Math.hypot(dx, dz) || 1
    _dir.x = dx / l; _dir.z = dz / l
    return _dir
  }
  function computeArenaBound() {
    let m = 24
    for (const p of G.world.enemySpawns || []) m = Math.max(m, Math.abs(p.x), Math.abs(p.z))
    for (const p of G.world.coverPoints || []) m = Math.max(m, Math.abs(p.x), Math.abs(p.z))
    arenaBound = m + 3
  }

  function blockedAt(x, z) {
    if (Math.abs(x) > arenaBound || Math.abs(z) > arenaBound) return true
    for (const c of G.world.colliders) {
      if (c.max.y < 0.6) continue
      if (x > c.min.x - 0.35 && x < c.max.x + 0.35 &&
          z > c.min.z - 0.35 && z < c.max.z + 0.35) return true
    }
    return false
  }

  function fireRound(e, dist, wave) {
    e.model.muzzle.getWorldPosition(_mzl)
    e.recoil = Math.min(1, e.recoil + 0.55)
    muzzleFlash(_mzl)
    // accuracy: distance + player speed + player ADS state, ramps with wave
    let acc = 0.34 - dist * 0.0045 - G.player.speedFrac * 0.22 + Math.min(0.18, wave * 0.02)
    if (G.view && G.view.adsFrac > 0.5) acc += 0.09 // ADS player holds still
    if (e.crouchF > 0.3) acc += 0.05                // braced
    acc = clamp(acc, 0.05, 0.6)
    // e.seen gate: if the player broke LOS mid-burst the rounds keep flying
    // (suppressive fire) but can no longer land through the wall
    const hit = !e.missBurst && e.seen && G.player.alive && Math.random() < acc
    const to = _a.copy(_pe)
    if (hit) {
      to.x += randRange(-0.06, 0.06)
      to.y += randRange(-0.08, 0.05)
      to.z += randRange(-0.06, 0.06)
    } else {
      // near-miss: offset perpendicular and extend past the player → tracer whip-by
      _b.copy(_pe).sub(_mzl).normalize()
      const side = Math.random() < 0.5 ? -1 : 1
      const off = randRange(0.35, 1.1) * side
      to.x += -_b.z * off
      to.z += _b.x * off
      to.y += randRange(-0.3, 0.55)
      _b.copy(to).sub(_mzl).normalize()
      to.copy(_mzl).addScaledVector(_b, dist + randRange(6, 14))
    }
    G.events.emit('enemyFire', { from: _mzl.clone(), to: to.clone(), hit })
    if (hit) {
      const dmg = Math.round(clamp(randRange(5, 10) + wave * 0.35, 4, 18))
      _b.set(e.root.position.x - _pe.x, 0, e.root.position.z - _pe.z).normalize()
      G.events.emit('playerHit', { dmg, fromDir: _b.clone(), from: _mzl.clone() })
    }
  }

  // ------------------------------------------------------------- animation
  function applyPose(e, dt, dist, yawToPlayer) {
    const M = e.model
    const spd = clamp(e.speed / RUN, 0, 1)
    const gaitAmp = clamp(e.speed / 1.4, 0, 1) * lerp(0.55, 1, spd)
    if (e.speed > 0.05) e.gaitT += dt * lerp(6.5, 11.5, spd)
    const g = e.gaitT
    const sinG = Math.sin(g)
    const cr = e.crouchF, aim = e.aimF

    e.recoil = damp(e.recoil, 0, 9, dt)
    e.flinchX = damp(e.flinchX, 0, 8, dt)
    e.flinchZ = damp(e.flinchZ, 0, 8, dt)
    e.helmetTilt = damp(e.helmetTilt, 0, 2.2, dt)

    // pelvis: stride bounce + hip sway + crouch drop
    M.pelvis.position.y = 0.98 - Math.abs(sinG) * 0.055 * gaitAmp - 0.34 * cr
    M.pelvis.rotation.z = sinG * 0.055 * gaitAmp
    M.pelvis.rotation.x = 0.04 * spd + 0.1 * cr

    // legs: opposed hip swing, knees flex during their swing phase
    const swing = gaitAmp * 0.62
    M.hipL.rotation.x = -swing * sinG - cr * 0.95
    M.hipR.rotation.x = swing * sinG - cr * 0.95
    M.hipL.rotation.z = -0.045   // slight stance width keeps the legs separated
    M.hipR.rotation.z = 0.045
    M.kneeL.rotation.x = 0.08 + Math.max(0, Math.sin(g + 0.9)) * gaitAmp * 1.0 + cr * 1.3
    M.kneeR.rotation.x = 0.08 + Math.max(0, Math.sin(g + Math.PI + 0.9)) * gaitAmp * 1.0 + cr * 1.3

    // torso: forward lean, counter-sway, aim twist, flinch/recoil overlays
    M.torso.rotation.x = 0.07 + 0.16 * spd + 0.3 * cr + e.flinchX - e.recoil * 0.03
    M.torso.rotation.z = -sinG * 0.07 * gaitAmp + e.flinchZ
    M.torso.rotation.y = sinG * 0.1 * gaitAmp * (1 - aim) + aim * 0.12

    // head tracks the player even while moving
    const headYaw = clamp(wrapAngle(yawToPlayer - e.root.rotation.y), -1, 1)
    M.headG.rotation.y = damp(M.headG.rotation.y, headYaw, 8, dt)
    const dyEye = _pe.y - _eye.y
    M.headG.rotation.x = clamp(-Math.atan2(dyEye, dist), -0.35, 0.35) * (0.3 + 0.7 * aim)

    // helmet pop-tilt from headshots
    M.helmetMesh.rotation.x = -e.helmetTilt

    // arms+rifle: low-ready ↔ aimed at player, breathing bob, recoil jolt
    const shoulderY = e.root.position.y + e.shoulderH * (1 - 0.24 * cr)
    const aimPitch = clamp(-Math.atan2(_pe.y - shoulderY, dist), -0.55, 0.6)
    const readyX = 0.52 + sinG * 0.05 * gaitAmp + 0.15 * cr
    M.arms.rotation.x = lerp(readyX, aimPitch, aim) - e.recoil * 0.07
    M.arms.rotation.y = lerp(0.06, -0.04, aim)
    M.arms.position.z = 0.03 - e.recoil * 0.045
    M.arms.position.y = 0.36 + Math.abs(sinG) * 0.01 * gaitAmp
  }

  // staged death: knees buckle → torso folds → falls to the side → settle,
  // corpse persists 8s then fades and sinks away
  function applyDeath(e, dt, i) {
    e.deathT += dt
    const t = e.deathT
    const M = e.model
    const side = e.deathSide
    const s01 = (a, b) => clamp((t - a) / (b - a), 0, 1)
    const easeOut = (x) => 1 - (1 - x) * (1 - x)
    const k1 = easeOut(s01(0, 0.28))          // knees buckle
    const k2 = easeOut(s01(0.22, 0.6))        // torso folds, pelvis drops
    const k3f = s01(0.5, 1.05); const k3 = k3f * k3f // accelerating side fall
    const settle = t > 1.05
      ? Math.sin((t - 1.05) * 16) * Math.exp(-(t - 1.05) * 5.5) * 0.09
      : 0
    // blend from the snapshotted live pose so death never pops
    const bl = easeOut(s01(0, 0.22))
    const d0 = e.d0

    M.kneeL.rotation.x = lerp(d0.kneeL, 0.1 + k1 * 1.7 + k2 * 0.2, bl)
    M.kneeR.rotation.x = lerp(d0.kneeR, 0.1 + k1 * 1.45, bl)
    M.hipL.rotation.x = lerp(d0.hipL, -k2 * 0.5 - k3 * 0.4, bl)
    M.hipR.rotation.x = lerp(d0.hipR, k1 * 0.3 - k3 * 0.15, bl)
    M.pelvis.position.y = lerp(d0.pelvisY, 0.98 - k1 * 0.34 - k2 * 0.3 - k3 * 0.16, bl)
    M.pelvis.rotation.x = lerp(d0.pelvisX, k2 * 0.25, bl)
    M.pelvis.rotation.z = lerp(d0.pelvisZ, 0, bl)
    M.torso.rotation.x = lerp(d0.torsoX, 0.07 + k2 * 0.75 - k3 * 0.25, bl)
    M.torso.rotation.z = lerp(d0.torsoZ, side * k3 * 0.25, bl)
    M.torso.rotation.y = lerp(d0.torsoY, 0, bl)
    M.headG.rotation.x = k2 * 0.35
    M.headG.rotation.y = damp(M.headG.rotation.y, side * 0.3, 6, dt)
    M.arms.rotation.x = lerp(d0.arms, 1, Math.min(1, k1 * 0.4 + k2))
    M.arms.position.z = 0.03
    e.root.rotation.z = side * (1.42 * k3 + settle)
    e.root.position.y = 0.04 * k3

    if (t > 8) {
      const f = s01(8, 9.5)
      if (!e.shadowOff) {
        e.shadowOff = true
        for (const m of e.model.meshes) m.castShadow = false
      }
      if (e.corpseMat) e.corpseMat.opacity = 1 - f
      e.root.position.y = 0.04 - f * 0.55
      if (f >= 1) removeEnemy(i)
    }
  }

  // static aimed stance for automated screenshots
  function applyPhotoPose(e) {
    const ep = e.root.position
    const dx = _pe.x - ep.x, dz = _pe.z - ep.z
    const dist = Math.hypot(dx, dz) || 1
    // Three-quarter view, never dead-on: facing the lens square foreshortens the
    // shoulders and points the rifle at the camera, where it reads as a dot.
    // Off-axis shows carrier depth and the full rifle profile.
    e.root.rotation.y = Math.atan2(dx, dz) + e.photoYaw
    const M = e.model
    M.pelvis.position.y = 0.98
    M.pelvis.rotation.set(0.03, 0, 0)
    M.hipL.rotation.x = -0.06
    M.hipR.rotation.x = 0.1
    M.hipL.rotation.z = -0.09    // stance width — opens the leg gap
    M.hipR.rotation.z = 0.09
    M.kneeL.rotation.x = 0.1
    M.kneeR.rotation.x = 0.14
    M.torso.rotation.set(0.09, -e.photoYaw * 0.55 + 0.12, 0)
    const aimPitch = clamp(-Math.atan2(_pe.y - (ep.y + e.shoulderH), dist), -0.55, 0.6)
    M.arms.rotation.set(aimPitch, -0.04, 0)
    M.arms.position.set(0, 0.36, 0.03)
    M.headG.rotation.set(
      clamp(-Math.atan2(_pe.y - (ep.y + e.eyeH), dist), -0.3, 0.3), -e.photoYaw, 0)
    M.helmetMesh.rotation.x = 0
  }

  // Photo-mode staging. spawnWave drops soldiers on G.world.enemySpawns, which
  // the map puts at the arena perimeter (±38-40m) — 50m+ from any screenshot
  // camera and behind buildings, which is why seven review shots contained one
  // 15px smudge between them. When frozen, restage the live roster into the
  // camera's forward cone at legible range with clear line of sight. Runs only
  // when the camera has actually moved, so successive shots are stable.
  const _camPos = new THREE.Vector3()
  const _camDir = new THREE.Vector3()
  const _slot = new THREE.Vector3()
  const _lastStage = new THREE.Vector3(1e9, 1e9, 1e9)
  let _lastStageYaw = 1e9

  function stageForPhoto() {
    G.camera.updateMatrixWorld()   // controller writes .position/.rotation directly
    _camPos.copy(G.camera.position)
    G.camera.getWorldDirection(_camDir)
    const baseYaw = Math.atan2(_camDir.x, _camDir.z)
    if (_camPos.distanceToSquared(_lastStage) < 0.01 &&
        Math.abs(wrapAngle(baseYaw - _lastStageYaw)) < 0.01) return
    _lastStage.copy(_camPos)
    _lastStageYaw = baseYaw

    const live = list.filter((e) => e.alive)
    for (let i = 0; i < live.length; i++) {
      const e = live[i]
      // fan across the forward 60-degree cone, nearest soldier first so at
      // least one figure fills real frame height
      const spread = live.length > 1 ? (i / (live.length - 1) - 0.5) * 1.05 : 0
      // nearest slot ~9m: a 1.78m soldier there fills ~250px of a 1600px frame,
      // which is the range a reviewer needs to judge gear and silhouette at all
      const want = 9 + (i % 4) * 4.5
      let placed = false
      for (let att = 0; att < 12 && !placed; att++) {
        const yaw = baseYaw + spread + (att % 2 ? 0.14 : -0.14) * ((att / 2) | 0)
        const d = want - ((att / 4) | 0) * 2.5
        if (d < 7) break
        const x = _camPos.x + Math.sin(yaw) * d
        const z = _camPos.z + Math.cos(yaw) * d
        if (blockedAt(x, z)) continue
        _slot.set(x, 1.5, z)
        if (!canSee(_slot, _pe)) continue
        e.root.position.set(x, 0, z)
        placed = true
      }
      if (!placed) {
        e.root.position.set(
          _camPos.x + Math.sin(baseYaw + spread) * 11, 0,
          _camPos.z + Math.cos(baseYaw + spread) * 11)
      }
      e.photoYaw = (i % 2 ? 0.52 : -0.52) + (i % 3) * 0.06
    }
  }

  // ------------------------------------------------------------- update
  return {
    update(dt) {
      // muzzle flash pool decay — runs in every state so a pause/death
      // mid-flash never leaves a sprite or light stuck on
      for (const f of flashes) {
        if (f.t > 0) { f.t -= dt; if (f.t <= 0) f.sp.visible = false }
      }
      for (const L of flashLights) {
        if (L.intensity > 0) L.intensity = Math.max(0, L.intensity - dt * 260)
      }

      if (G.state !== 'playing') return
      const pp = G.player.pos
      _pe.set(pp.x, pp.y + 1.5, pp.z)

      if (G.photoFrozen) {
        stageForPhoto()
        for (const e of list) if (e.alive) applyPhotoPose(e)
        return
      }

      const wave = (G.run && G.run.wave) || 1
      const pAds = G.view ? (G.view.adsFrac || 0) : 0
      if (pAds > 0.5) G.camera.getWorldDirection(_camF)

      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i]
        if (!e.alive) { applyDeath(e, dt, i); continue }

        const ep = e.root.position
        const dx = pp.x - ep.x, dz = pp.z - ep.z
        const dist = Math.hypot(dx, dz)
        const invD = 1 / Math.max(dist, 0.001)
        const dirPX = dx * invD, dirPZ = dz * invD
        const yawToPlayer = Math.atan2(dirPX, dirPZ)

        // --- perception (staggered LOS checks)
        _eye.set(ep.x, ep.y + e.eyeH * (1 - 0.26 * e.crouchF), ep.z)
        e.losT -= dt
        if (e.losT <= 0) {
          e.losT = 0.12 + Math.random() * 0.12
          e.seen = canSee(_eye, _pe)
        }
        if (e.seen) {
          if (e.unseenT > 1.6) e.freshBurst = true // re-acquired: sight-in burst misses
          e.unseenT = 0
        } else e.unseenT += dt

        // --- suppression: player aiming right at us → duck behind cover
        if (pAds > 0.5) {
          _a.set(ep.x - G.camera.position.x, ep.y + 1.25 - G.camera.position.y, ep.z - G.camera.position.z)
          const l = _a.length()
          if (l < 50 && _a.dot(_camF) / l > 0.995) e.suppressT = 0.9
        }
        e.suppressT -= dt

        // --- state machine
        e.stateT += dt
        let wantSpeed = 0, wantAim = false, wantCrouch = false
        let moveX = 0, moveZ = 0
        let faceYaw = e.root.rotation.y
        let goal = null // set by states that travel to a point (path-planned below)

        switch (e.state) {
          case 'toCover': {
            const tx = e.targetPos.x - ep.x, tz = e.targetPos.z - ep.z
            const td = Math.hypot(tx, tz)
            if (td < 0.6) {
              e.state = 'atCover'; e.stateT = 0
              e.phase = 'duck'; e.phaseT = randRange(0.6, 1.2); e.cycles = 0
            } else {
              moveX = tx / td; moveZ = tz / td
              wantSpeed = td > 3 ? RUN : WALK   // short sprints between cover
              faceYaw = Math.atan2(moveX, moveZ)
              goal = e.targetPos
            }
            if (dist < 8 || e.stateT > 8) { e.state = 'engage'; e.stateT = 0 }
            break
          }
          case 'atCover': {
            faceYaw = yawToPlayer
            e.phaseT -= dt
            if (e.phase === 'duck') {
              wantCrouch = true
              if (e.suppressT > 0) e.phaseT = Math.max(e.phaseT, 0.35) // pinned
              if (e.phaseT <= 0) { e.phase = 'pop'; e.phaseT = randRange(0.9, 1.5) }
            } else {
              wantAim = true
              if (e.suppressT > 0.5) { // player drew a bead on us mid-pop
                e.phase = 'duck'; e.phaseT = randRange(0.6, 1.1); e.cycles++
              } else if (e.phaseT <= 0) {
                e.phase = 'duck'; e.phaseT = randRange(0.8, 1.6)
                e.cycles++
                if (e.cycles >= 2 + ((Math.random() * 2) | 0)) {
                  if (pickCover(e, pp)) { e.state = 'toCover'; e.stateT = 0 }
                  else { e.state = 'engage'; e.stateT = 0 }
                }
              }
            }
            if (dist < 7) { releaseCover(e); e.state = 'engage'; e.stateT = 0 }
            break
          }
          case 'flankMove': {
            e.flankT -= dt
            if (e.flankT <= 0) {
              e.flankT = 2.2
              const ang = Math.atan2(ep.x - pp.x, ep.z - pp.z) + e.flankSign * 0.85
              const r = Math.max(9, dist * 0.7)
              e.targetPos.set(pp.x + Math.sin(ang) * r, 0, pp.z + Math.cos(ang) * r)
            }
            const tx = e.targetPos.x - ep.x, tz = e.targetPos.z - ep.z
            const td = Math.hypot(tx, tz) || 1
            moveX = tx / td; moveZ = tz / td
            wantSpeed = RUN * 0.92
            faceYaw = Math.atan2(moveX, moveZ)
            goal = e.targetPos
            if ((dist < 12 && e.seen) || e.stateT > 12) { e.state = 'engage'; e.stateT = 0 }
            break
          }
          default: { // engage: stand-up fight, weave, keep spacing
            faceYaw = yawToPlayer
            wantAim = e.seen
            if (e.stateT > e.weaveT) {
              e.strafeDir *= -1
              e.weaveT = e.stateT + randRange(1.2, 2.4)
            }
            let adv = 0
            if (dist > 20) adv = 0.85
            else if (dist < 9) adv = -0.7
            moveX = -dirPZ * e.strafeDir * 0.8 + dirPX * adv
            moveZ = dirPX * e.strafeDir * 0.8 + dirPZ * adv
            const ml = Math.hypot(moveX, moveZ) || 1
            moveX /= ml; moveZ /= ml
            wantSpeed = WALK
            if (!e.seen && e.stateT > 2.5) {
              moveX = dirPX; moveZ = dirPZ
              wantSpeed = RUN * 0.8
              goal = pp // hunt the player around buildings, not into them
            }
            // caught in the open with the player's sights on us: drop low
            if (e.suppressT > 0 && dist > 9) {
              wantCrouch = true
              wantSpeed = Math.min(wantSpeed, WALK * 0.45)
            }
            if (e.stateT > 6 && dist > 16 && pickCover(e, pp)) {
              e.state = 'toCover'; e.stateT = 0
            }
            break
          }
        }

        // --- path planning: route around buildings toward the goal
        if (goal && wantSpeed > 0.01) {
          const d = navStep(e, ep, goal, dt)
          if (d) {
            moveX = d.x; moveZ = d.z
            if (e.state === 'toCover' || e.state === 'flankMove') faceYaw = Math.atan2(moveX, moveZ)
          }
        } else e.path = null

        // --- stagger from being shot
        e.staggerT -= dt
        if (e.staggerT > 0) wantSpeed *= 0.25

        // --- steering: separation from squadmates + collider feelers
        if (wantSpeed > 0.01) {
          let sx = 0, sz = 0
          for (const o of list) {
            if (o === e || !o.alive) continue
            const ox = ep.x - o.root.position.x, oz = ep.z - o.root.position.z
            const od = Math.hypot(ox, oz)
            if (od < 1.7 && od > 0.001) {
              const w = (1.7 - od) / (1.7 * od)
              sx += ox * w; sz += oz * w
            }
          }
          moveX += sx * 1.3; moveZ += sz * 1.3
          const ml = Math.hypot(moveX, moveZ)
          if (ml > 0.001) { moveX /= ml; moveZ /= ml } else wantSpeed = 0
          if (wantSpeed > 0 && blockedAt(ep.x + moveX * 0.7, ep.z + moveZ * 0.7)) {
            let found = false
            for (const a of FEELERS) {
              const ca = Math.cos(a), sa = Math.sin(a)
              const rx = moveX * ca + moveZ * sa
              const rz = moveZ * ca - moveX * sa
              if (!blockedAt(ep.x + rx * 0.7, ep.z + rz * 0.7)) {
                moveX = rx; moveZ = rz; found = true; break
              }
            }
            if (!found) { moveX = 0; moveZ = 0; wantSpeed = 0 }
          }
        }
        e.speed = damp(e.speed, wantSpeed, 6, dt)
        if (e.speed > 0.02) {
          const step = e.speed * dt
          const nx = ep.x + moveX * step, nz = ep.z + moveZ * step
          if (!blockedAt(nx, nz)) { ep.x = nx; ep.z = nz }
          else e.speed = 0
        }

        // --- facing
        e.root.rotation.y = dampAngle(e.root.rotation.y, faceYaw, 7, dt)

        // --- aim/crouch blending
        e.aimF = damp(e.aimF, wantAim ? 1 : 0, wantAim ? 8 : 5, dt)
        e.crouchF = damp(e.crouchF, wantCrouch ? 1 : 0, 8, dt)

        // --- fire control: 2-4 round bursts with realistic cadence
        if (e.burstLeft > 0) {
          e.burstT -= dt
          if (e.burstT <= 0) {
            fireRound(e, dist, wave)
            e.burstLeft--
            e.burstT = e.cadence
            if (e.burstLeft === 0) {
              e.missBurst = false
              e.fireCd = randRange(0.7, 1.6) * Math.max(0.55, 1 - wave * 0.04)
            }
          }
        } else if (e.seen && wantAim && e.aimF > 0.65 && dist < 46 && G.player.alive) {
          e.fireCd -= dt
          if (e.fireCd <= 0) {
            e.burstLeft = 2 + ((Math.random() * 3) | 0)
            e.cadence = randRange(0.085, 0.12)
            e.burstT = 0.02
            e.missBurst = e.freshBurst // first burst after spotting whips past
            e.freshBurst = false
          }
        }

        // --- pose
        applyPose(e, dt, dist, yawToPlayer)
      }
    },
  }
}
