import * as THREE from 'three'

// Sun + shadows + bounce fill. The sun direction is G.sky.sunDir (the same
// Vector3 instance the sky shader renders its disc from), so the visible sun
// and the shadow direction always agree.
export function initLighting(G) {
  const { scene } = G

  const dir = G.sky?.sunDir ?? new THREE.Vector3(0.76, 0.48, 0.42).normalize()

  // ------------------------------------------------------------------- sun
  // Warm gold key light. With ACES tonemapping at exposure 1.12 this puts
  // sunlit plaster around 0.85-0.9 on screen: bright, not clipped.
  const sun = new THREE.DirectionalLight('#ffd9a3', 3.1)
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
  sun.shadow.normalBias = 0.035
  scene.add(sun)
  scene.add(sun.target)

  // ----------------------------------------------------------- sand bounce
  // Weak upward warm light: fakes GI bounce off the sand onto undersides.
  const bounce = new THREE.DirectionalLight('#d89a58', 0.4)
  bounce.position.set(0, -30, 0) // below ground, shining straight up
  scene.add(bounce)
  scene.add(bounce.target)

  // Faint warm ambient floor so no face ever crushes to black; the blue
  // shadow tint still comes from the (stronger) hemisphere light in sky.js.
  const ambient = new THREE.AmbientLight('#836b52', 0.25)
  scene.add(ambient)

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
