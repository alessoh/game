import * as THREE from 'three'

// Sun + shadows + bounce fill. The sun direction is G.sky.sunDir (the same
// Vector3 instance the sky shader renders its disc from), so the visible sun
// and the shadow direction always agree.
export function initLighting(G) {
  const { scene } = G

  const dir = G.sky?.sunDir ?? new THREE.Vector3(0.76, 0.48, 0.42).normalize()

  // ------------------------------------------------------------------- sun
  // Warm gold key light. This has to dominate: with the old 3.1 against 1.9
  // units of omnidirectional fill the on-screen key:fill ratio collapsed to
  // 1.12:1 and buildings had no form at all. Real golden-hour desert runs
  // 8:1 to 15:1 in linear. At 5.0 against 0.4 of hemisphere fill, a fully
  // sun-facing plaster wall lands ~215 on screen and its shade side ~55-75,
  // i.e. roughly four stops of separation through ACES at exposure 1.12.
  const sun = new THREE.DirectionalLight('#ffd9a3', 5.0)
  const SUN_DIST = 150
  sun.position.copy(dir).multiplyScalar(SUN_DIST)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  sun.shadow.camera.near = 30
  sun.shadow.camera.far = 320
  const S = 72 // half-extent: covers the whole 90x90 arena as it follows the player
  sun.shadow.camera.left = -S
  sun.shadow.camera.right = S
  sun.shadow.camera.top = S
  sun.shadow.camera.bottom = -S
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.bias = -0.00022
  // 3.5cm of normal bias at a 3.5cm texel visibly detaches shadows from their
  // casters (peter-panning), which is half of why nothing looked grounded.
  sun.shadow.normalBias = 0.026
  scene.add(sun)
  scene.add(sun.target)

  // ----------------------------------------------------------- sand bounce
  // Weak upward warm light: fakes GI bounce off the sand onto undersides.
  // Only downward-facing normals see it, so it costs no contrast on walls.
  const bounce = new THREE.DirectionalLight('#d89a58', 0.16)
  bounce.position.set(0, -30, 0) // below ground, shining straight up
  scene.add(bounce)
  scene.add(bounce.target)

  // No AmbientLight. An omnidirectional floor is pure form-killer: it lifts the
  // shade side of every surface by exactly as much as the lit side and cannot
  // be occluded by anything. The blue shadow tint comes from the hemisphere
  // light in sky.js (which at least has a direction), and the sky-side of that
  // is what keeps shadows readable rather than black.

  // ------------------------------------------------------------- sky IBL
  // The hemisphere light alone was not enough fill: a wall facing away from
  // the sun has normal.y ~ 0, so it sampled the hemisphere's equator and came
  // back nearly black — whole buildings rendered as silhouettes.
  //
  // The fix is image-based lighting rather than more omnidirectional fill: bake
  // the actual sky shader into a PMREM probe, so ambient carries DIRECTION.
  // A shade-side wall facing open sky picks up cool blue, one facing the sand
  // dome picks up warm bounce, and the key:fill contrast that gives buildings
  // their form survives intact. Baked once at boot (the sun never moves).
  if (G.sky?.mesh) {
    const pmrem = new THREE.PMREMGenerator(G.renderer)
    const probeScene = new THREE.Scene()
    // Reuse the live sky geometry/material — same gradient, clouds and disc.
    probeScene.add(new THREE.Mesh(G.sky.mesh.geometry, G.sky.mesh.material))
    // Lower hemisphere: the sand dome the sky shader doesn't draw. Without it
    // the probe returns black below the horizon and undersides go dead.
    const sandDome = new THREE.Mesh(
      new THREE.SphereGeometry(690, 16, 8),
      new THREE.MeshBasicMaterial({ color: '#8a6a44', side: THREE.BackSide }))
    sandDome.scale.y = -1 // flip so the visible half sits below the horizon
    probeScene.add(sandDome)

    const probe = pmrem.fromScene(probeScene, 0, 1, 1000)
    scene.environment = probe.texture
    scene.environmentIntensity = 1.0
    pmrem.dispose()
    sandDome.geometry.dispose()
    sandDome.material.dispose()
  }

  G.sun = sun

  // ------------------------------------------- texel-snapped shadow follow
  // Quantize the shadow camera target to shadow-texel-sized steps in light
  // space, so shadow edges don't shimmer as the player moves.
  const texel = (S * 2) / 4096
  const lookM = new THREE.Matrix4().lookAt(
    dir, new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 1, 0))
  const lightQ = new THREE.Quaternion().setFromRotationMatrix(lookM)
  const lightQInv = lightQ.clone().invert()
  const tmp = new THREE.Vector3()

  return {
    update() {
      const p = G.player?.pos
      if (p) {
        tmp.set(p.x, 0, p.z).applyQuaternion(lightQInv)
        tmp.x = Math.round(tmp.x / texel) * texel
        tmp.y = Math.round(tmp.y / texel) * texel
        tmp.applyQuaternion(lightQ)
        sun.target.position.copy(tmp)
        sun.position.copy(dir).multiplyScalar(SUN_DIST).add(sun.target.position)
      }
    },
  }
}
