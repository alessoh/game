import * as THREE from 'three'

// Sun + shadows. Follows the player so the shadow frustum stays tight.
export function initLighting(G) {
  const { scene } = G

  const sun = new THREE.DirectionalLight('#ffdfae', 2.6)
  const dir = G.sky?.sunDir ?? new THREE.Vector3(0.5, 0.35, -0.6).normalize()
  sun.position.copy(dir).multiplyScalar(120)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  sun.shadow.camera.near = 10
  sun.shadow.camera.far = 320
  const S = 70
  sun.shadow.camera.left = -S
  sun.shadow.camera.right = S
  sun.shadow.camera.top = S
  sun.shadow.camera.bottom = -S
  sun.shadow.bias = -0.0004
  sun.shadow.normalBias = 0.02
  scene.add(sun)
  scene.add(sun.target)

  G.sun = sun

  return {
    update() {
      // keep the shadow box centered on the player
      const p = G.player?.pos
      if (p) {
        sun.target.position.set(p.x, 0, p.z)
        sun.position.copy(dir).multiplyScalar(120).add(sun.target.position)
      }
    },
  }
}
