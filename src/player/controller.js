import * as THREE from 'three'
import { clamp, damp, lerp } from '../core/utils.js'

// First-person controller: pointer lock, WASD, sprint (ramped), crouch,
// tactical slide, jump/land impacts, capsule-vs-AABB collision with step-up,
// figure-8 head bob + breathing sway, view roll, FOV handling, recoil decay.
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
  let crouchQueued = false // edge-trigger for slide detection

  // Crouch / slide is C only. Left Ctrl used to be bound too, but a slide is
  // crouch-while-sprinting-forward, i.e. Ctrl+W, which the browser treats as
  // "close tab" (pointer lock does not stop it outside fullscreen). Ctrl+S/D/A
  // while strafing also fired save / bookmark / select-all.
  // C while sprinting forward at speed = slide (stand back up after);
  // otherwise C toggles crouch.
  window.addEventListener('keydown', (e) => {
    if (e.repeat) return
    keys[e.code] = true
    if (e.code === 'KeyC') crouchQueued = true // resolved in update()
  })
  G.events.on('gameReset', () => { P.crouchToggle = false })

  // Leave guard: closing or reloading the tab mid-run asks for confirmation.
  window.addEventListener('beforeunload', (e) => {
    if (G.state === 'playing' || G.state === 'paused') {
      e.preventDefault()
      e.returnValue = ''
    }
  })
  window.addEventListener('keyup', (e) => { keys[e.code] = false })
  window.addEventListener('blur', () => { for (const k in keys) keys[k] = false })

  // Invariant: 'playing' implies pointer lock (outside photo mode / automated
  // test browsers). Entering 'playing' requests the lock; if the browser
  // refuses (Chrome blocks re-locking for ~1s after the user leaves with Esc,
  // and an Esc keypress is not a user gesture) we drop straight back to
  // 'paused' instead of running the fight with a dead mouse.
  const lockExempt = () => G.photoMode || navigator.webdriver
  let unlockedT = 0
  function lockFailed() {
    if (G.state !== 'playing' || lockExempt()) return
    if (document.pointerLockElement === canvas) return
    G.setState('paused')
    G.events.emit('pointerlockFailed')
  }
  function requestLock() {
    if (document.pointerLockElement === canvas) return
    try {
      const p = canvas.requestPointerLock()
      if (p && p.catch) p.catch(lockFailed)
    } catch (e) { lockFailed() }
  }
  G.events.on('stateChange', ({ to }) => {
    unlockedT = 0
    if (to === 'playing' && !lockExempt()) requestLock()
  })
  canvas.addEventListener('click', () => {
    if (G.state === 'playing' && document.pointerLockElement !== canvas) requestLock()
  })
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas
    G.events.emit('pointerlock', { locked })
    if (!locked && G.state === 'playing' && !G.photoMode) G.setState('paused')
  })
  document.addEventListener('pointerlockerror', lockFailed)
  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== canvas) return
    if (G.state !== 'playing') return
    const sens = (G.settings.sensitivity ?? 1) * 0.0021 * lerp(1, 0.55, G.view.adsFrac)
    P.yaw -= e.movementX * sens
    P.pitch -= e.movementY * sens
    P.pitch = clamp(P.pitch, -Math.PI / 2 + 0.02, Math.PI / 2 - 0.02)
  })

  // --- movement tuning (CoD-like: heavy but responsive, no ice-skating)
  const WALK = 4.6, SPRINT = 7.0, CROUCH = 2.4
  const ACCEL = 70, AIR_ACCEL = 10
  const FRICTION_IDLE = 13   // no input: plant feet fast
  const FRICTION_MOVE = 8    // steering: keep slight momentum
  const JUMP_V = 5.2, GRAVITY = 15.5
  const STEP_H = 0.42        // step-up onto crates/sandbags
  const SLIDE_V = 8.3        // slide launch speed
  const SLIDE_MAX_T = 0.9

  const fwd = new THREE.Vector3(), right = new THREE.Vector3(), wish = new THREE.Vector3()
  const hv = new THREE.Vector3() // scratch: horizontal velocity
  const pushN = new THREE.Vector3() // scratch: collision normal

  function collide(pos, r, h) {
    // resolve capsule (feet..feet+h, radius r) against AABBs; returns onGround.
    // Iterated so corner/multi-box contacts converge without jitter.
    let onGround = false
    for (let iter = 0; iter < 3; iter++) {
      let any = false
      for (const c of G.world.colliders) {
        if (pos.y + h <= c.min.y || pos.y >= c.max.y) continue
        const cx = clamp(pos.x, c.min.x, c.max.x)
        const cz = clamp(pos.z, c.min.z, c.max.z)
        const dx = pos.x - cx, dz = pos.z - cz
        const d2 = dx * dx + dz * dz
        if (d2 >= r * r) continue
        any = true
        // land on / step up onto the top face (feet near top, not moving up)
        const topPen = c.max.y - pos.y
        if (topPen <= STEP_H && P.vel.y <= 0.01) {
          pos.y = c.max.y
          if (P.vel.y < 0) P.vel.y = 0
          onGround = true
          continue
        }
        // head bump: box bottom clipped from below while inside its footprint
        if (d2 < 1e-8 && pos.y < c.min.y) {
          pos.y = c.min.y - h
          if (P.vel.y > 0) P.vel.y = 0
          continue
        }
        if (d2 > 1e-8) {
          // push out along the closest-point normal (face or corner)
          const d = Math.sqrt(d2)
          const push = r - d
          pos.x += (dx / d) * push
          pos.z += (dz / d) * push
          // kill only the velocity component going into the wall (slide along)
          pushN.set(dx / d, 0, dz / d)
          const into = P.vel.dot(pushN)
          if (into < 0) P.vel.addScaledVector(pushN, -into)
        } else {
          // center inside footprint: push out along smallest horizontal axis
          const px = Math.min(pos.x - c.min.x + r, c.max.x - pos.x + r)
          const pz = Math.min(pos.z - c.min.z + r, c.max.z - pos.z + r)
          if (px < pz) pos.x += (pos.x - (c.min.x + c.max.x) / 2 > 0 ? px : -px)
          else pos.z += (pos.z - (c.min.z + c.max.z) / 2 > 0 ? pz : -pz)
        }
      }
      if (!any) break
    }
    // ground plane
    if (pos.y <= 0) { pos.y = 0; if (P.vel.y < 0) P.vel.y = 0; onGround = true }
    return onGround
  }

  // animation / feel state
  let bobT = 0, bobAmpSmooth = 0
  let breathT = 0, shakeT = 0
  let landBob = 0, wasGround = true
  let crouchFrac = 0, crouchRamp = 0
  let sprintRamp = 0
  let roll = 0
  let fovKick = 0
  let stepSmooth = 0 // absorbs step-up snaps so the camera glides
  let sliding = false, slideT = 0, slideFrac = 0

  return {
    update(dt) {
      // watchdog for browsers whose requestPointerLock returns no promise
      // (wall-clock, since dt is clamped and a hitch must not delay it)
      if (G.state === 'playing' && !lockExempt() && document.pointerLockElement !== canvas) {
        if (!unlockedT) unlockedT = performance.now()
        else if (performance.now() - unlockedT > 600) lockFailed()
      } else unlockedT = 0

      if (G.state !== 'playing' || !P.alive) { P.moving = false; P.speedFrac = 0 }

      const inputActive = G.state === 'playing' && P.alive
      const f = (keys.KeyW ? 1 : 0) - (keys.KeyS ? 1 : 0)
      const s = (keys.KeyD ? 1 : 0) - (keys.KeyA ? 1 : 0)
      const frozen = !!G.photoFrozen

      if (!frozen) {
        const hSpeedPrev = Math.hypot(P.vel.x, P.vel.z)

        // --- tactical slide trigger: crouch pressed while sprinting at speed
        if (crouchQueued && inputActive && !sliding && P.onGround &&
            sprintRamp > 0.4 && hSpeedPrev > WALK + 0.4 && f > 0) {
          sliding = true
          slideT = 0
          // launch along current motion, boosted
          hv.set(P.vel.x, 0, P.vel.z)
          if (hv.lengthSq() > 0.01) hv.normalize()
          else hv.set(-Math.sin(P.yaw), 0, -Math.cos(P.yaw))
          const v0 = Math.min(Math.max(hSpeedPrev * 1.12, SLIDE_V), SLIDE_V + 0.5)
          P.vel.x = hv.x * v0; P.vel.z = hv.z * v0
          fovKick += 3.2
          G.events.emit('slide', { speed: v0 })
        } else if (crouchQueued && inputActive && !sliding) {
          P.crouchToggle = !P.crouchToggle // not fast enough to slide: crouch
        }
        crouchQueued = false

        const crouchHeld = inputActive && P.crouchToggle
        P.crouched = (sliding || crouchHeld) && P.onGround
        const wantSprint = inputActive && keys.ShiftLeft && f > 0 && !P.crouched &&
          G.view.adsFrac < 0.3 && !sliding
        // sprint ramps in over ~150ms, drops out faster
        sprintRamp = clamp(sprintRamp + (wantSprint ? dt / 0.15 : -dt / 0.1), 0, 1)
        P.sprinting = wantSprint

        fwd.set(-Math.sin(P.yaw), 0, -Math.cos(P.yaw))
        right.set(Math.cos(P.yaw), 0, -Math.sin(P.yaw))
        wish.set(0, 0, 0)
        if (inputActive && !sliding) {
          wish.addScaledVector(fwd, f).addScaledVector(right, s)
          if (wish.lengthSq() > 1) wish.normalize()
        }

        const sprintEase = sprintRamp * sprintRamp * (3 - 2 * sprintRamp)
        const targetSpeed = P.crouched ? CROUCH : lerp(WALK, SPRINT, sprintEase)

        // --- horizontal velocity
        hv.set(P.vel.x, 0, P.vel.z)
        if (sliding) {
          slideT += dt
          // friction ramps out: glide first, dig in at the end (~2m total)
          const rampT = clamp(slideT / 0.75, 0, 1)
          const fr = lerp(1.8, 10, rampT * rampT * (3 - 2 * rampT))
          const sp = hv.length()
          if (sp > 0 && P.onGround) {
            hv.multiplyScalar(Math.max(sp - sp * fr * dt, 0) / sp)
          }
          // slight steer while sliding
          if (inputActive) {
            wish.set(0, 0, 0).addScaledVector(right, s)
            hv.addScaledVector(wish, 5 * dt)
          }
          if (slideT > SLIDE_MAX_T || hv.length() < 1.6) sliding = false
        } else if (P.onGround) {
          const sp = hv.length()
          if (sp > 0) {
            // heavier stop when feet plant (no input) — no ice-skating
            const fr = wish.lengthSq() > 0.01 ? FRICTION_MOVE : FRICTION_IDLE
            hv.multiplyScalar(Math.max(sp - sp * fr * dt, 0) / sp)
          }
          // extra brake when reversing direction: snappy strafe response
          const into = hv.dot(wish)
          if (into < 0) hv.addScaledVector(wish, -into * 6 * dt)
          hv.addScaledVector(wish, ACCEL * dt)
          const len = hv.length()
          if (len > targetSpeed) {
            // above cap (e.g. slide exit): bleed down smoothly, don't clamp hard
            hv.setLength(Math.max(targetSpeed, len - 22 * dt))
          }
        } else {
          const before = hv.length()
          hv.addScaledVector(wish, AIR_ACCEL * dt)
          const cap = Math.max(SPRINT, before) // keep slide-jump momentum
          if (hv.length() > cap) hv.setLength(cap)
        }
        P.vel.x = hv.x; P.vel.z = hv.z

        if (inputActive && keys.Space && P.onGround) {
          if (sliding) sliding = false // slide-jump keeps momentum via air cap
          P.vel.y = JUMP_V
          P.onGround = false
          G.events.emit('jump')
        }
        P.vel.y -= GRAVITY * dt

        const fallSpeed = Math.max(0, -P.vel.y) // impact speed if we land now
        const yBefore = P.pos.y
        P.pos.addScaledVector(P.vel, dt)
        const groundNow = collide(P.pos, P.radius, P.crouched ? 1.2 : P.height)
        // absorb step-up snap so the camera glides up stairs/crates
        if (groundNow && wasGround) {
          const stepDelta = P.pos.y - yBefore
          if (stepDelta > 0.03) stepSmooth = Math.min(stepSmooth + stepDelta, STEP_H)
        }
        P.onGround = groundNow
        if (groundNow && !wasGround) {
          // landing impact scales with fall speed
          landBob = clamp(fallSpeed * 0.019, 0.03, 0.17)
          fovKick -= clamp(fallSpeed * 0.32, 0.8, 4.5) // tiny punch-in pulse
          if (fallSpeed > 8) {
            G.view.shake = Math.min(1, G.view.shake + (fallSpeed - 8) * 0.05)
          }
          G.events.emit('land', { force: landBob })
        }
        wasGround = groundNow
        if (!P.onGround) sliding = false

        const hSpeed = Math.hypot(P.vel.x, P.vel.z)
        P.moving = hSpeed > 0.5
        P.speedFrac = clamp(hSpeed / SPRINT, 0, 1)
      }

      const adt = frozen ? 0 : dt // freeze all camera animation for photo mode

      // recoil/shake decay must run even when another module drives the camera
      // (menus set G.cameraOverride) so residual impulses never carry into the
      // next deploy. Impulse lands instantly (weapons adds), recovery is a
      // smooth exponential with a linear drain so it settles fully.
      G.view.recoilPitch = damp(G.view.recoilPitch, 0, 7.5, adt)
      G.view.recoilPitch -= Math.sign(G.view.recoilPitch) *
        Math.min(Math.abs(G.view.recoilPitch), 0.25 * adt)
      G.view.recoilYaw = damp(G.view.recoilYaw, 0, 9.5, adt)
      G.view.recoilYaw -= Math.sign(G.view.recoilYaw) *
        Math.min(Math.abs(G.view.recoilYaw), 0.2 * adt)
      G.view.shake = Math.max(0, G.view.shake - adt * 2.4)

      // --- camera composition (skipped when another module drives the camera,
      // e.g. the main-menu orbit cam sets G.cameraOverride = true)
      if (G.cameraOverride) return

      // crouch: ~120ms eased transition (slide sinks lower)
      crouchRamp = clamp(crouchRamp + (P.crouched ? adt / 0.12 : -adt / 0.12), 0, 1)
      crouchFrac = crouchRamp * crouchRamp * (3 - 2 * crouchRamp)
      slideFrac = damp(slideFrac, sliding ? 1 : 0, 14, adt)
      const eyeY = lerp(lerp(P.eyeHeight, 1.12, crouchFrac), 0.92, slideFrac)

      // head bob: figure-8, sprint cadence faster + punchier than walk
      const sprintBlend = sprintRamp * P.speedFrac
      const cadence = P.crouched ? 6.2 : lerp(8.1, 11.7, sprintBlend)
      const gate = P.moving && P.onGround && !sliding ? 1 : 0
      bobT += adt * cadence * gate
      const ampWant = gate *
        (P.crouched ? 0.011 : lerp(0.017, 0.028, sprintBlend)) *
        P.speedFrac * G.view.bobScale * lerp(1, 0.22, G.view.adsFrac)
      bobAmpSmooth = damp(bobAmpSmooth, ampWant, 10, adt)
      const bobX = Math.sin(bobT) * bobAmpSmooth * lerp(1.15, 0.85, sprintBlend)
      const bobY = Math.sin(bobT * 2) * bobAmpSmooth * 0.6 // double freq = figure-8
      landBob = damp(landBob, 0, 7, adt)
      stepSmooth = damp(stepSmooth, 0, 16, adt)

      // breathing sway: only when still, gone when ADS
      breathT += adt
      const idle = (1 - clamp(P.speedFrac * 3, 0, 1)) * (1 - G.view.adsFrac)
      const breathY = Math.sin(breathT * 1.9) * 0.0042 * idle
      const breathPitch = Math.sin(breathT * 1.9 + 0.7) * 0.0011 * idle

      shakeT += adt
      const sh = G.view.shake * G.view.shake
      const shakeX = (Math.sin(shakeT * 91) + Math.sin(shakeT * 47)) * 0.004 * sh
      const shakeY = (Math.cos(shakeT * 83) + Math.sin(shakeT * 59)) * 0.004 * sh

      // view roll: lean into strafes (~0.6°), harder into the slide
      const rollWant =
        s * -0.0105 * (inputActive ? 1 : 0) * lerp(1, 0.35, G.view.adsFrac) +
        slideFrac * -0.05 +
        Math.sin(bobT) * 0.0032 * P.speedFrac
      roll = damp(roll, rollWant, 12, adt)

      const cam = G.camera
      cam.position.set(
        P.pos.x + bobX * Math.cos(P.yaw),
        P.pos.y + eyeY + bobY + breathY - landBob - stepSmooth,
        P.pos.z + bobX * -Math.sin(P.yaw),
      )
      cam.rotation.set(
        P.pitch + G.view.recoilPitch + shakeY + breathPitch - landBob * 0.55,
        P.yaw + G.view.recoilYaw + shakeX,
        roll,
      )

      // FOV: sprint widens (ramped), slide kicks wider, landings punch in,
      // ADS narrows (weapons sets fovTarget)
      fovKick = damp(fovKick, 0, 8, adt)
      const sprintFov = 8 * (sprintRamp * sprintRamp * (3 - 2 * sprintRamp)) *
        (1 - G.view.adsFrac)
      const want = G.view.fovTarget + sprintFov + slideFrac * 4 + fovKick
      cam.fov = damp(cam.fov, want, 14, adt || dt)
      cam.updateProjectionMatrix()

      // keep viewmodel camera in sync rotation-wise (weapons positions the rig)
      G.vmCamera.position.set(0, 0, 0)
      G.vmCamera.rotation.set(0, 0, 0)
    },
  }
}
