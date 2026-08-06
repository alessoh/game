import * as THREE from 'three'
import { mulberry32 } from '../core/utils.js'

// The combat arena. Registers:
//   G.world.colliders — AABBs {min,max} the player collides with
//   G.world.solids    — meshes bullets/AI raycasts hit
//   G.world.enemySpawns / G.world.playerSpawn / G.world.coverPoints
export function initMap(G) {
  const { scene, textures } = G
  const rng = mulberry32(7)

  const addCollider = (min, max) => G.world.colliders.push({ min, max })
  const solid = (mesh) => { G.world.solids.push(mesh); return mesh }

  // Ground
  const ground = new THREE.Mesh(
    new THREE.PlaneGeometry(240, 240, 1, 1), textures.sand(28))
  ground.rotation.x = -Math.PI / 2
  ground.receiveShadow = true
  scene.add(solid(ground))

  // helper to place an axis-aligned box building/prop with collider
  function box(w, h, d, x, z, mat, { y = 0, collide = true, shadow = true } = {}) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat)
    m.position.set(x, y + h / 2, z)
    m.castShadow = shadow
    m.receiveShadow = true
    scene.add(solid(m))
    if (collide) addCollider(
      new THREE.Vector3(x - w / 2, y, z - d / 2),
      new THREE.Vector3(x + w / 2, y + h, z + d / 2))
    return m
  }

  // Perimeter walls (keep player in ~90x90 arena)
  const wallMat = textures.concrete('#7e7668')
  box(90, 5, 1.2, 0, -45, wallMat)
  box(90, 5, 1.2, 0, 45, wallMat)
  box(1.2, 5, 90, -45, 0, wallMat)
  box(1.2, 5, 90, 45, 0, wallMat)

  // Buildings — simple blocks for the skeleton; builder agent replaces
  // with detailed structures (windows, parapets, damage, interiors).
  const plaster = textures.plaster()
  const plaster2 = textures.plaster('#a6947a')
  box(14, 7, 10, -22, -20, plaster)
  box(10, 5, 12, 18, -24, plaster2)
  box(12, 6, 8, 24, 16, plaster)
  box(8, 4, 8, -20, 22, plaster2)
  box(16, 8, 10, 0, -38, plaster)

  // Cover: crates, barriers, sandbags (blocks for now)
  const crate = textures.metal('#6b6355')
  const cover = []
  const spots = [
    [6, -6], [-8, 4], [4, 10], [-4, -12], [12, 2], [-14, -6], [8, -16], [-2, 18],
  ]
  for (const [x, z] of spots) {
    const s = 1.1 + rng() * 0.6
    box(s * 1.6, s, s * 1.1, x, z, crate)
    cover.push(new THREE.Vector3(x, 0, z))
  }

  G.world.playerSpawn = new THREE.Vector3(0, 0, 30)
  G.world.enemySpawns = [
    new THREE.Vector3(-30, 0, -30), new THREE.Vector3(30, 0, -30),
    new THREE.Vector3(-34, 0, 0), new THREE.Vector3(34, 0, -10),
    new THREE.Vector3(0, 0, -40),
  ]
  G.world.coverPoints = cover

  return { update() {} }
}
