import * as THREE from 'three'
import { damp, lerp, randRange, clamp } from '../core/utils.js'

// Weapon system: viewmodel rig (in G.vmScene), hitscan firing, ADS, reload.
// Emits: 'fire' {origin,dir,muzzleWorld}, 'hit' {point,normal,object,surface},
//        'enemyHit' {enemy,part,dmg,point}, 'reloadStart', 'reloadEnd',
//        'ammoChange' {mag,reserve}, 'adsChange' {frac}
export function initWeapons(G) {
  const W = {
    mag: 30, magSize: 30, reserve: 150,
    firing: false, reloading: false,
    rpm: 750,
    dmgBody: 26, dmgHead: 65,
    ads: false,
  }
  G.weapons = W

  // --- viewmodel lighting (vmScene has its own lights)
  const vmSun = new THREE.DirectionalLight('#ffdfae', 2.2)
  vmSun.position.set(0.6, 1.2, 0.4)
  G.vmScene.add(vmSun)
  G.vmScene.add(new THREE.HemisphereLight('#9db6d8', '#6d5a42', 0.7))

  // --- placeholder rifle (builder agent replaces with detailed model)
  const rig = new THREE.Group()
  const gun = new THREE.Group()
  const mDark = new THREE.MeshStandardMaterial({ color: '#26282a', roughness: 0.45, metalness: 0.7 })
  const mPoly = new THREE.MeshStandardMaterial({ color: '#3b3e40', roughness: 0.8, metalness: 0.1 })
  const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.07, 0.34), mDark)
  const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.011, 0.011, 0.3, 12), mDark)
  barrel.rotation.x = Math.PI / 2
  barrel.position.set(0, 0.01, -0.3)
  const magMesh = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.13, 0.07), mPoly)
  magMesh.position.set(0, -0.09, -0.02)
  magMesh.rotation.x = 0.15
  const stock = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.06, 0.16), mPoly)
  stock.position.set(0, -0.005, 0.24)
  gun.add(receiver, barrel, magMesh, stock)
  rig.add(gun)
  G.vmScene.add(rig)

  // muzzle flash quad in viewmodel + light
  const flashMat = new THREE.MeshBasicMaterial({
    color: '#ffd9a0', transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false,
  })
  const flash = new THREE.Mesh(new THREE.PlaneGeometry(0.14, 0.14), flashMat)
  flash.position.set(0, 0.01, -0.47)
  gun.add(flash)
  const flashLight = new THREE.PointLight('#ffc97a', 0, 8, 2)
  G.scene.add(flashLight)

  // pose targets
  const HIP = { pos: new THREE.Vector3(0.16, -0.15, -0.35), rot: new THREE.Euler(0, 0.03, 0) }
  const ADS = { pos: new THREE.Vector3(0, -0.088, -0.26), rot: new THREE.Euler(0, 0, 0) }
  const SPRINT = { pos: new THREE.Vector3(0.12, -0.2, -0.32), rot: new THREE.Euler(-0.35, 0.5, 0.15) }

  let adsFrac = 0, sprintFrac = 0
  let swayX = 0, swayY = 0
  let kick = 0, kickSide = 0
  let bobT = 0
  let cooldown = 0
  let reloadT = 0
  let flashT = 0
  let mouseDX = 0, mouseDY = 0

  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement === G.renderer.domElement) {
      mouseDX += e.movementX; mouseDY += e.movementY
    }
  })
  window.addEventListener('mousedown', (e) => {
    if (G.state !== 'playing') return
    if (e.button === 0) W.firing = true
    if (e.button === 2) W.ads = true
  })
  window.addEventListener('mouseup', (e) => {
    if (e.button === 0) W.firing = false
    if (e.button === 2) W.ads = false
  })
  window.addEventListener('contextmenu', (e) => e.preventDefault())
  window.addEventListener('keydown', (e) => {
    if (e.code === 'KeyR' && G.state === 'playing') startReload()
  })

  function startReload() {
    if (W.reloading || W.mag === W.magSize || W.reserve <= 0) return
    W.reloading = true
    reloadT = 0
    G.events.emit('reloadStart', { duration: 2.1 })
  }

  const ray = new THREE.Raycaster()
  const dirV = new THREE.Vector3()

  function fire() {
    if (W.mag <= 0) { startReload(); return }
    W.mag--
    G.events.emit('ammoChange', { mag: W.mag, reserve: W.reserve })

    // spread: tight when ADS, wider hip / moving
    const spread = lerp(0.02, 0.0022, adsFrac) * (1 + G.player.speedFrac * 1.6)
    dirV.set(randRange(-spread, spread), randRange(-spread, spread), -1)
      .unproject(G.camera).sub(G.camera.position).normalize()

    ray.set(G.camera.position, dirV)
    ray.far = 400

    // enemies first (hitboxes), then world
    const targets = [...G.world.enemyHitboxes, ...G.world.solids]
    const hits = ray.intersectObjects(targets, false)
    const muzzleWorld = new THREE.Vector3()
    flash.getWorldPosition(muzzleWorld)
    // convert vm-space muzzle to world-ish: use camera pos offset forward
    muzzleWorld.copy(G.camera.position).addScaledVector(dirV, 0.6)

    G.events.emit('fire', { origin: G.camera.position.clone(), dir: dirV.clone(), muzzleWorld })

    if (hits.length) {
      const h = hits[0]
      const ud = h.object.userData
      if (ud.enemy) {
        const part = ud.part || 'body'
        const dmg = part === 'head' ? W.dmgHead : W.dmgBody
        ud.enemy.hit(dmg, h.point, part === 'head')
        G.events.emit('enemyHit', { enemy: ud.enemy, part, dmg, point: h.point.clone() })
      } else {
        G.events.emit('hit', {
          point: h.point.clone(),
          normal: (h.face?.normal ?? new THREE.Vector3(0, 1, 0)).clone()
            .transformDirection(h.object.matrixWorld),
          object: h.object,
          surface: ud.surface || 'concrete',
        })
      }
    }

    // recoil
    G.view.recoilPitch += 0.011 * lerp(1, 0.55, adsFrac)
    G.view.recoilYaw += randRange(-0.004, 0.004)
    G.view.shake = Math.min(1, G.view.shake + 0.08)
    kick = 0.05
    kickSide = randRange(-0.008, 0.008)
    flashT = 0.045
    flashLight.position.copy(muzzleWorld)
  }

  return {
    update(dt) {
      const playing = G.state === 'playing' && G.player.alive

      // ADS
      const wantAds = playing && W.ads && !W.reloading && !G.player.sprinting
      adsFrac = damp(adsFrac, wantAds ? 1 : 0, 13, dt)
      G.view.adsFrac = adsFrac
      G.view.fovTarget = lerp(G.view.fovBase, 50, adsFrac)
      sprintFrac = damp(sprintFrac, G.player.sprinting ? 1 : 0, 10, dt)

      // reload
      if (W.reloading) {
        reloadT += dt
        if (reloadT >= 2.1) {
          const need = W.magSize - W.mag
          const take = Math.min(need, W.reserve)
          W.mag += take; W.reserve -= take
          W.reloading = false
          G.events.emit('reloadEnd', {})
          G.events.emit('ammoChange', { mag: W.mag, reserve: W.reserve })
        }
      }

      // firing
      cooldown -= dt
      if (playing && W.firing && !W.reloading && cooldown <= 0) {
        fire()
        cooldown = 60 / W.rpm
      }

      // --- viewmodel animation
      bobT += dt * lerp(8, 12, G.player.speedFrac) * (G.player.moving && G.player.onGround ? 1 : 0)
      const sway = 0.00015 * lerp(1, 0.3, adsFrac)
      swayX = damp(swayX, clamp(-mouseDX * sway, -0.03, 0.03), 10, dt)
      swayY = damp(swayY, clamp(-mouseDY * sway, -0.03, 0.03), 10, dt)
      mouseDX = 0; mouseDY = 0

      kick = damp(kick, 0, 14, dt)
      kickSide = damp(kickSide, 0, 12, dt)
      flashT -= dt
      flashMat.opacity = flashT > 0 ? 0.9 : 0
      flash.rotation.z = Math.random() * Math.PI
      flashLight.intensity = flashT > 0 ? 26 : damp(flashLight.intensity, 0, 30, dt)

      const pose = { pos: new THREE.Vector3(), rot: new THREE.Euler() }
      // blend hip -> ads
      pose.pos.lerpVectors(HIP.pos, ADS.pos, adsFrac)
      pose.rot.set(
        lerp(HIP.rot.x, ADS.rot.x, adsFrac),
        lerp(HIP.rot.y, ADS.rot.y, adsFrac),
        lerp(HIP.rot.z, ADS.rot.z, adsFrac))
      // blend toward sprint pose
      pose.pos.lerp(SPRINT.pos, sprintFrac)
      pose.rot.x = lerp(pose.rot.x, SPRINT.rot.x, sprintFrac)
      pose.rot.y = lerp(pose.rot.y, SPRINT.rot.y, sprintFrac)
      pose.rot.z = lerp(pose.rot.z, SPRINT.rot.z, sprintFrac)

      const bobAmp = 0.006 * G.player.speedFrac * lerp(1, 0.2, adsFrac)
      const bx = Math.sin(bobT * 0.5) * bobAmp
      const by = -Math.abs(Math.sin(bobT)) * bobAmp

      // reload dip
      let reloadDip = 0, reloadRoll = 0
      if (W.reloading) {
        const t = reloadT / 2.1
        reloadDip = Math.sin(Math.min(t * Math.PI, Math.PI)) * 0.09
        reloadRoll = Math.sin(Math.min(t * Math.PI, Math.PI)) * 0.5
      }

      rig.position.set(
        pose.pos.x + swayX + bx + kickSide,
        pose.pos.y + swayY + by - reloadDip,
        pose.pos.z + kick)
      rig.rotation.set(
        pose.rot.x + swayY * 2 + kick * 1.2 + reloadRoll * 0.3,
        pose.rot.y + swayX * 2,
        pose.rot.z + reloadRoll * 0.2)

      G.events.emit('adsChange', { frac: adsFrac })
    },
  }
}
