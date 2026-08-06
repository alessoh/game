import * as THREE from 'three'

// Bullet hole decals, pooled and recycled oldest-first.
export function initDecals(G) {
  const MAX = 120
  const pool = []
  let idx = 0

  const tex = makeHoleTexture()
  const mat = new THREE.MeshBasicMaterial({
    map: tex, transparent: true, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -2,
  })
  const geo = new THREE.PlaneGeometry(0.09, 0.09)

  function makeHoleTexture() {
    const c = document.createElement('canvas')
    c.width = c.height = 64
    const ctx = c.getContext('2d')
    const g = ctx.createRadialGradient(32, 32, 1, 32, 32, 30)
    g.addColorStop(0, 'rgba(10,8,6,0.95)')
    g.addColorStop(0.4, 'rgba(20,16,12,0.6)')
    g.addColorStop(1, 'rgba(30,24,18,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 64, 64)
    return new THREE.CanvasTexture(c)
  }

  G.events.on('hit', ({ point, normal, object }) => {
    if (!object?.isMesh) return
    let d
    if (pool.length < MAX) {
      d = new THREE.Mesh(geo, mat)
      pool.push(d)
      G.scene.add(d)
    } else {
      d = pool[idx]
      idx = (idx + 1) % MAX
    }
    d.position.copy(point).addScaledVector(normal, 0.006)
    d.lookAt(point.clone().add(normal))
    d.rotation.z = Math.random() * Math.PI * 2
    d.visible = true
  })

  G.events.on('gameReset', () => {
    for (const d of pool) d.visible = false
  })

  return { update() {} }
}
