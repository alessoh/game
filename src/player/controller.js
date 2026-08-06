import * as THREE from 'three'
import { clamp, damp, lerp } from '../core/utils.js'

// First-person controller: pointer lock, WASD, sprint, crouch, jump,
// capsule-vs-AABB collision, head bob, FOV handling, recoil composition.
export function initController(G) {
  const P = {
    pos: new THREE.Vector3(0, 0, 0), // feet position
    vel: new THREE.Vector3(),
    yaw: 0, pitch: 0,
    eyeHeight: 1.62,
    radius: 0.35,
    height: 1.78,
    onGround: true,
    crouched: false,
    sprinting: false,
    moving: false,
    speedFrac: 0, // 0..1 of run speed, for bob/HUD
    health: 100,
    alive: true,
  }
  G.player = P

  // View state that other modules write into (weapons adds recoil/ADS).
  G.view = {
    fovBase: 75,
    fovTarget: 75,
    recoilPitch: 0, recoilYaw: 0, // impulse values, decayed here
    adsFrac: 0,       // weapons writes 0..1
    shake: 0,         // trauma 0..1, decays
    bobScale: 1,
  }

  const keys = {}
  const canvas = G.renderer.domElement

  window.addEventListener('keydown', (e) => {
    if (e.repeat) return
    keys[e.code] = true
    if (e.code === 'KeyC') P.crouchToggle = !P.crouchToggle
  })
  window.addEventListener('keyup', (e) => { keys[e.code] = false })
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false })

  canvas.addEventListener('click', () => {
    if (G.state === 'playing' && document.pointerLockElement !== canvas) {
      canvas.requestPointerLock()
    }
  })
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas
    G.events.emit('pointerlock', { locked })
    if (!locked && G.state === 'playing' && !G.photoMode) G.setState('paused')
  })
  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== canvas) return
    if (G.state !== 'playing') return
    const sens = (G.settings.sensitivity ?? 1) * 0.0021 * lerp(1, 0.55, G.view.adsFrac)
    P.yaw -= e.movementX * sens
    P.pitch -= e.movementY * sens
    P.pitch = clamp(P.pitch, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02)
  })

  // --- movement tuning (CoD-like: fast, snappy, slight air control)
  const WALK = 4.6, SPRINT = 7.0, CROUCH = 2.4
  const ACCEL = 55, AIR_ACCEL = 9, FRICTION = 11
  const JUMP_V = 5.2, GRAVITY = 15.5

  const fwd = new THREE.Vector3(), right = new THREE.Vector3(), wish = new THREE.Vector3()

  function collide(pos, r, h) {
    // resolve against AABB colliders; returns onGround
    let onGround = false
    for (const c of G.world.colliders) {
      // vertical overlap of capsule (feet..head) with box
      if (pos.y + h < c.min.y || pos.y > c.max.y) continue
      const cx = clamp(pos.x, c.min.x, c.max.x)
      const cz = clamp(pos.z, c.min.z, c.max.z)
      const dx = pos.x - cx, dz = pos.z - cz
      const d2 = dx * dx + dz * dz
      if (d2 < r * r) {
        // standing on top?
        const footIn = pos.y - c.max.y
        if (footIn > -0.45 && P.vel.y <= 0 && pos.y >= c.max.y - 0.45) {
          pos.y = c.max.y
          P.vel.y = 0
          onGround = true
          continue
        }
        // push out horizontally
        const d = Math.sqrt(d2) || 0.0001
        const push = (r - d)
        if (d2 > 0.000001) {
          pos.x += (dx / d) * push
          pos.z += (dz / d) * push
        } else {
          // center inside box: push along smallest axis
          const px = Math.min(pos.x - c.min.x + r, c.max.x - pos.x + r)
          const pz = Math.min(pos.z - c.min.z + r, c.max.z - pos.z + r)
          if (px < pz) pos.x += (pos.x - (c.min.x + c.max.x) / 2 > 0 ? px : -px)
          else pos.z += (pos.z - (c.min.z + c.max.z) / 2 > 0 ? pz : -pz)
        }
        // wall hit kills horizontal velocity into the wall
        const n = new THREE.Vector3(dx / d, 0, dz / d)
        const into = P.vel.dot(n)
        if (into < 0) P.vel.addScaledVector(n, -into)
      }
    }
    // ground plane
    if (pos.y <= 0) { pos.y = 0; if (P.vel.y < 0) P.vel.y = 0; onGround = true }
    return onGround
  }

  let bobT = 0
  let landBob = 0, wasGround = true
  let crouchFrac = 0

  return {
    update(dt) {
      if (G.state !== 'playing' || !P.alive) { P.moving = false; P.speedFrac = 0 }

      const inputActive = G.state === 'playing' && P.alive
      const f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0)
      const s = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0)

      P.crouched = inputActive && (keys.ControlLeft || keys.KeyC === true || P.crouchToggle) && P.onGround
      P.sprinting = inputActive && keys.ShiftLeft && f > 0 && !P.crouched && G.view.adsFrac < 0.3

      fwd.set(-Math.sin(P.yaw), 0, -Math.cos(P.yaw))
      right.set(Math.cos(P.yaw), 0, -Math.sin(P.yaw))
      wish.set(0, 0, 0)
      if (inputActive) {
        wish.addScaledVector(fwd, f).addScaledVector(right, s)
        if (wish.lengthSq() > 1) wish.normalize()
      }

      const targetSpeed = P.crouched ? CROUCH : (P.sprinting ? SPRINT : WALK)

      // horizontal velocity
      const hv = new THREE.Vector3(P.vel.x, 0, P.vel.z)
      if (P.onGround) {
        // friction
        const sp = hv.length()
        if (sp > 0) {
          const drop = sp * FRICTION * dt
          hv.multiplyScalar(Math.max(sp - drop, 0) / sp)
        }
        hv.addScaledVector(wish, ACCEL * dt)
        if (hv.length() > targetSpeed) hv.setLength(targetSpeed)
      } else {
        hv.addScaledVector(wish, AIR_ACCEL * dt)
        if (hv.length() > SPRINT) hv.setLength(SPRINT)
      }
      P.vel.x = hv.x; P.vel.z = hv.z

      if (inputActive && keys.Space && P.onGround) {
        P.vel.y = JUMP_V
        P.onGround = false
        G.events.emit('jump')
      }
      P.vel.y -= GRAVITY * dt

      P.pos.addScaledVector(P.vel, dt)
      const groundNow = collide(P.pos, P.radius, P.crouched ? 1.2 : P.height)
      P.onGround = groundNow
      if (groundNow && !wasGround) {
        landBob = clamp(-P.velLandY * 0.02, 0.02, 0.14)
        G.events.emit('land', { force: landBob })
      }
      P.velLandY = P.vel.y
      wasGround = groundNow

      const hSpeed = Math.hypot(P.vel.x, P.vel.z)
      P.moving = hSpeed > 0.5
      P.speedFrac = clamp(hSpeed / SPRINT, 0, 1)

      // --- camera composition (skipped when another module drives the camera,
      // e.g. the main-menu orbit cam sets G.cameraOverride = true)
      if (G.cameraOverride) return
      crouchFrac = damp(crouchFrac, P.crouched ? 1 : 0, 12, dt)
      const eyeY = lerp(P.eyeHeight, 1.12, crouchFrac)

      bobT += dt * lerp(7.5, 11.5, P.speedFrac) * (P.moving && P.onGround ? 1 : 0)
      const bobAmp = 0.021 * P.speedFrac * G.view.bobScale * lerp(1, 0.25, G.view.adsFrac)
      const bobY = Math.abs(Math.sin(bobT)) * bobAmp
      const bobX = Math.sin(bobT * 0.5) * bobAmp * 1.1
      landBob = damp(landBob, 0, 7, dt)

      // recoil decay
      G.view.recoilPitch = damp(G.view.recoilPitch, 0, 9, dt)
      G.view.recoilYaw = damp(G.view.recoilYaw, 0, 9, dt)
      G.view.shake = Math.max(0, G.view.shake - dt * 2.2)
      const sh = G.view.shake * G.view.shake
      const shakeX = (Math.sin(G.time * 91) + Math.sin(G.time * 47)) * 0.004 * sh
      const shakeY = (Math.cos(G.time * 83) + Math.sin(G.time * 59)) * 0.004 * sh

      const cam = G.camera
      cam.position.set(P.pos.x + bobX * Math.cos(P.yaw), P.pos.y + eyeY + bobY - landBob, P.pos.z + bobX * -Math.sin(P.yaw))
      cam.rotation.set(
        P.pitch + G.view.recoilPitch + shakeY,
        P.yaw + G.view.recoilYaw + shakeX,
        Math.sin(bobT * 0.5) * 0.0035 * P.speedFrac + s * -0.008,
      )

      // FOV: sprint widens, ADS narrows (weapons sets fovTarget)
      const sprintFov = P.sprinting ? 8 : 0
      const want = (G.view.fovTarget + sprintFov)
      cam.fov = damp(cam.fov, want, 14, dt)
      cam.updateProjectionMatrix()

      // keep viewmodel camera in sync rotation-wise (weapons positions the rig)
      G.vmCamera.position.set(0, 0, 0)
      G.vmCamera.rotation.set(0, 0, 0)
    },
  }
}
