import * as THREE from 'three'
import { randRange } from '../core/utils.js'

// Combat FX: tracers, impact sparks/dust, blood puffs, shell casings.
// Skeleton implementation with pooled sprites; builder agent upgrades.
export function initParticles(G) {
  const { scene } = G

  // --- tracers: glowing stretched quads
  const tracers = []
  const tracerMat = new THREE.MeshBasicMaterial({
    color: '#ffd28a', transparent: true, opacity: 0.9,
    blending: THREE.AdditiveBlending, depthWrite: false,
  })
  const tracerGeo = new THREE.CylinderGeometry(0.008, 0.008, 1, 4, 1, true)
  tracerGeo.rotateX(Math.PI / 2) // align with -Z

  function spawnTracer(from, to, speed = 300) {
    const m = new THREE.Mesh(tracerGeo, tracerMat)
    const dir = to.clone().sub(from)
    const len = dir.length()
    dir.normalize()
    m.position.copy(from)
    m.lookAt(to)
    m.scale.set(1, 1, 2.2)
    scene.add(m)
    tracers.push({ m, dir, speed, remaining: len, traveled: 0 })
  }

  // --- impact particles: simple pooled sprites
  const puffTex = makePuffTexture()
  const impacts = []
  function spawnImpact(point, normal, color = '#c9b8a0', count = 7, spread = 1.6, size = 0.05) {
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({
        map: puffTex, color, transparent: true, opacity: 0.85, depthWrite: false,
      })
      const s = new THREE.Sprite(mat)
      s.position.copy(point)
      s.scale.setScalar(size * randRange(0.7, 1.6))
      scene.add(s)
      const vel = normal.clone().multiplyScalar(randRange(0.5, spread))
      vel.x += randRange(-0.8, 0.8)
      vel.y += randRange(0, 1.2)
      vel.z += randRange(-0.8, 0.8)
      impacts.push({ s, vel, life: randRange(0.25, 0.6), t: 0, grow: randRange(1.5, 4) })
    }
  }

  function makePuffTexture() {
    const c = document.createElement('canvas')
    c.width = c.height = 64
    const ctx = c.getContext('2d')
    const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30)
    g.addColorStop(0, 'rgba(255,255,255,1)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 64, 64)
    const t = new THREE.CanvasTexture(c)
    return t
  }

  G.events.on('fire', ({ muzzleWorld, dir }) => {
    const to = muzzleWorld.clone().addScaledVector(dir, 120)
    spawnTracer(muzzleWorld.clone().addScaledVector(dir, 1.2), to, 340)
  })
  G.events.on('hit', ({ point, normal, surface }) => {
    const col = surface === 'metal' ? '#ffca7a' : '#c9b8a0'
    spawnImpact(point, normal, col)
  })
  G.events.on('enemyHit', ({ point }) => {
    spawnImpact(point, new THREE.Vector3(0, 1, 0), '#7a1512', 6, 1.2, 0.06)
  })
  G.events.on('enemyFire', ({ from, to, hit }) => {
    const target = to.clone()
    if (!hit) {
      target.x += randRange(-1.5, 1.5)
      target.y += randRange(-0.8, 1.2)
      target.z += randRange(-1.5, 1.5)
    }
    spawnTracer(from, target, 260)
  })

  return {
    update(dt) {
      for (let i = tracers.length - 1; i >= 0; i--) {
        const t = tracers[i]
        const step = t.speed * dt
        t.m.position.addScaledVector(t.dir, step)
        t.traveled += step
        if (t.traveled >= t.remaining) {
          scene.remove(t.m)
          tracers.splice(i, 1)
        }
      }
      for (let i = impacts.length - 1; i >= 0; i--) {
        const p = impacts[i]
        p.t += dt
        if (p.t >= p.life) {
          scene.remove(p.s)
          p.s.material.dispose()
          impacts.splice(i, 1)
          continue
        }
        p.vel.y -= 3.5 * dt
        p.s.position.addScaledVector(p.vel, dt)
        p.s.scale.multiplyScalar(1 + p.grow * dt)
        p.s.material.opacity = 0.85 * (1 - p.t / p.life)
      }
    },
  }
}
