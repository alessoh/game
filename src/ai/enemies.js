import * as THREE from 'three'
import { randRange, clamp, damp } from '../core/utils.js'

// Enemy soldiers: spawn, seek player using cover-ish movement, shoot back.
// The skeleton uses articulated primitive humanoids; the builder agent
// upgrades model fidelity + animation while keeping this API:
//   G.enemies.spawnWave(count) / G.enemies.clear() / G.enemies.list
// Each enemy: { root, hp, alive, hit(dmg, point, headshot) }
// Hitboxes registered in G.world.enemyHitboxes with userData:{enemy, part}
export function initEnemies(G) {
  const list = []
  G.enemies = { list, spawnWave, clear }

  const bodyMat = new THREE.MeshStandardMaterial({ color: '#4a4438', roughness: 0.9 })
  const gearMat = new THREE.MeshStandardMaterial({ color: '#2e2a24', roughness: 0.85 })
  const skinMat = new THREE.MeshStandardMaterial({ color: '#8a6a52', roughness: 0.8 })

  function makeSoldier() {
    const root = new THREE.Group()
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.5, 4, 8), bodyMat)
    torso.position.y = 1.05
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 12, 10), skinMat)
    head.position.y = 1.62
    const helmet = new THREE.Mesh(
      new THREE.SphereGeometry(0.15, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), gearMat)
    helmet.position.y = 1.65
    const legL = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.6, 4, 8), gearMat)
    legL.position.set(-0.12, 0.45, 0)
    const legR = legL.clone()
    legR.position.x = 0.12
    const armL = new THREE.Mesh(new THREE.CapsuleGeometry(0.07, 0.45, 4, 8), bodyMat)
    armL.position.set(-0.3, 1.15, 0)
    const armR = armL.clone()
    armR.position.x = 0.3
    const rifle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.08, 0.55), gearMat)
    rifle.position.set(0.12, 1.2, -0.25)
    root.add(torso, head, helmet, legL, legR, armL, armR, rifle)
    root.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true } })
    return { root, head, torso, legL, legR, parts: { rifle } }
  }

  function spawnOne(pos) {
    const model = makeSoldier()
    const e = {
      root: model.root, model,
      hp: 100, alive: true,
      state: 'advance', // advance | strafe | shoot | dead
      stateT: 0,
      shootCd: randRange(0.6, 1.6),
      strafeDir: Math.random() < 0.5 ? -1 : 1,
      walkT: Math.random() * 10,
      deathT: 0,
      hit(dmg, point, headshot) {
        if (!e.alive) return
        e.hp -= dmg
        if (e.hp <= 0) {
          e.alive = false
          e.state = 'dead'
          e.deathT = 0
          unregisterHitboxes(e)
          G.events.emit('enemyKilled', { enemy: e, headshot, pos: e.root.position.clone() })
        }
      },
    }
    e.root.position.copy(pos)
    G.scene.add(e.root)
    // hitboxes
    model.head.userData = { enemy: e, part: 'head' }
    model.torso.userData = { enemy: e, part: 'body' }
    model.legL.userData = { enemy: e, part: 'body' }
    model.legR.userData = { enemy: e, part: 'body' }
    G.world.enemyHitboxes.push(model.head, model.torso, model.legL, model.legR)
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
    for (let i = 0; i < count; i++) {
      const base = spawns[i % spawns.length]
      const pos = base.clone()
      pos.x += randRange(-3, 3)
      pos.z += randRange(-3, 3)
      spawnOne(pos)
    }
  }

  function clear() {
    for (const e of list) { unregisterHitboxes(e); G.scene.remove(e.root) }
    list.length = 0
  }

  const toPlayer = new THREE.Vector3()
  const ray = new THREE.Raycaster()

  function canSeePlayer(e, eyePos, playerEye) {
    toPlayer.copy(playerEye).sub(eyePos)
    const dist = toPlayer.length()
    ray.set(eyePos, toPlayer.normalize())
    ray.far = dist
    const blocked = ray.intersectObjects(G.world.solids, false)
    return blocked.length === 0
  }

  return {
    update(dt) {
      if (G.state !== 'playing' || G.photoFrozen) return
      const pp = G.player.pos
      const playerEye = new THREE.Vector3(pp.x, pp.y + 1.5, pp.z)

      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i]
        if (!e.alive) {
          // death: fall over then remove
          e.deathT += dt
          e.root.rotation.x = Math.min(e.deathT * 3.5, Math.PI / 2)
          if (e.deathT > 4) { G.scene.remove(e.root); list.splice(i, 1) }
          continue
        }

        const ep = e.root.position
        toPlayer.copy(pp).sub(ep)
        toPlayer.y = 0
        const dist = toPlayer.length()
        const dirN = toPlayer.clone().normalize()

        // face player
        const targetYaw = Math.atan2(-dirN.x, -dirN.z) + Math.PI
        e.root.rotation.y = damp(e.root.rotation.y, targetYaw, 8, dt)

        e.stateT += dt
        const eyePos = new THREE.Vector3(ep.x, ep.y + 1.6, ep.z)
        const seen = canSeePlayer(e, eyePos, playerEye)

        let move = new THREE.Vector3()
        const SPEED = 2.6
        if (dist > 26 || !seen) {
          e.state = 'advance'
          move.copy(dirN)
        } else if (dist < 9) {
          move.copy(dirN).multiplyScalar(-0.6) // back off a bit
          move.addScaledVector(new THREE.Vector3(-dirN.z, 0, dirN.x), e.strafeDir)
        } else {
          if (e.stateT > 2.2) { e.strafeDir *= -1; e.stateT = 0 }
          move.addScaledVector(new THREE.Vector3(-dirN.z, 0, dirN.x), e.strafeDir * 0.8)
          move.addScaledVector(dirN, 0.25)
        }
        move.normalize().multiplyScalar(SPEED * dt)

        // avoid colliders crudely
        const nx = ep.x + move.x, nz = ep.z + move.z
        let blockedMove = false
        for (const c of G.world.colliders) {
          if (nx > c.min.x - 0.35 && nx < c.max.x + 0.35 &&
              nz > c.min.z - 0.35 && nz < c.max.z + 0.35 &&
              ep.y < c.max.y && c.max.y > 0.6) { blockedMove = true; break }
        }
        if (!blockedMove) { ep.x = nx; ep.z = nz }
        else {
          // slide along
          e.strafeDir *= -1
          ep.x += -move.z; ep.z += move.x
        }

        // walk cycle
        const speedNow = blockedMove ? 0.4 : 1
        e.walkT += dt * 7 * speedNow
        e.model.legL.rotation.x = Math.sin(e.walkT) * 0.5
        e.model.legR.rotation.x = -Math.sin(e.walkT) * 0.5

        // shooting
        e.shootCd -= dt
        if (seen && dist < 42 && e.shootCd <= 0) {
          e.shootCd = randRange(0.5, 1.4)
          // accuracy falls with distance + player speed
          const acc = clamp(0.72 - dist * 0.008 - G.player.speedFrac * 0.22, 0.12, 0.8)
          const hitPlayer = Math.random() < acc
          G.events.emit('enemyFire', {
            from: eyePos.clone(),
            to: playerEye.clone(),
            hit: hitPlayer,
          })
          if (hitPlayer && G.player.alive) {
            const dmg = Math.round(randRange(6, 14))
            G.events.emit('playerHit', {
              dmg,
              fromDir: dirN.clone().multiplyScalar(-1),
              from: eyePos.clone(),
            })
          }
        }
      }
    },
  }
}
