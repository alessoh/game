import * as THREE from 'three'

// Creates renderer, main scene/camera, and the weapon-overlay scene/camera.
// The viewmodel renders in its own scene so it never clips into walls.
export function initRenderer(G) {
  const renderer = new THREE.WebGLRenderer({
    antialias: false, // AA comes from the multisampled composer target + FXAA
    powerPreference: 'high-performance',
    preserveDrawingBuffer: G.photoMode, // photo mode reads pixels after render
  })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
  renderer.setSize(window.innerWidth, window.innerHeight)
  renderer.shadowMap.enabled = true
  // PCFSoftShadowMap is deprecated in r185 and silently fell back to PCF
  // (with a console warning), so this is what was actually rendering.
  renderer.shadowMap.type = THREE.PCFShadowMap
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.12
  renderer.outputColorSpace = THREE.SRGBColorSpace
  document.getElementById('app').appendChild(renderer.domElement)

  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(
    75, window.innerWidth / window.innerHeight, 0.08, 900)
  camera.rotation.order = 'YXZ'

  // Weapon viewmodel overlay
  const vmScene = new THREE.Scene()
  const vmCamera = new THREE.PerspectiveCamera(
    58, window.innerWidth / window.innerHeight, 0.01, 10)
  vmCamera.rotation.order = 'YXZ'

  G.renderer = renderer
  G.scene = scene
  G.camera = camera
  G.vmScene = vmScene
  G.vmCamera = vmCamera

  window.addEventListener('resize', () => {
    const w = window.innerWidth, h = window.innerHeight
    renderer.setSize(w, h)
    camera.aspect = w / h
    camera.updateProjectionMatrix()
    vmCamera.aspect = w / h
    vmCamera.updateProjectionMatrix()
    G.events.emit('resize', { w, h })
  })

  return { update() {} }
}
