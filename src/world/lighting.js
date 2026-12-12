import * as THREE from 'three'

// Sun + shadows + bounce fill. The sun direction is G.sky.sunDir (the same
// Vector3 instance the sky shader renders its disc from), so the visible sun
// and the shadow direction always agree.
export function initLighting(G) {
  const { scene } = G

  const dir = G.sky?.sunDir ?? new THREE.Vector3(0.80, 0.325, 0.45).normalize()

  // ------------------------------------------------------------------- sun
  // Warm gold key light. This has to dominate: with the old 3.1 against 1.9
  // units of omnidirectional fill the on-screen key:fill ratio collapsed to
  // 1.12:1 and buildings had no form at all. Real golden-hour desert runs
  // 8:1 to 15:1 in linear. At 5.4 against 0.45 of environment and 0.22 of
  // hemisphere, a fully sun-facing plaster wall lands ~235 on screen and its
  // shade side ~120 (albedo 0.6), which is ~10:1 in linear.
  //
  // Nudged up from 5.0 because the sun dropped from 29 to 19.5 degrees: a
  // horizontal sand plane loses a third of its N.L at the shallower angle, and
  // the ground is most of the frame. Vertical surfaces gain, which is exactly
  // the raking-light read we want.
  const sun = new THREE.DirectionalLight('#ffd9a3', 5.4)
  const SUN_DIST = 150
  sun.position.copy(dir).multiplyScalar(SUN_DIST)
  sun.castShadow = true
  sun.shadow.mapSize.set(4096, 4096)
  // At 19.5 degrees the light sits only ~50m off the ground at SUN_DIST and
  // the box is much more oblique to it, so the old near=30/far=320 no longer
  // encloses the arena: the near corner of the ortho box now sits ~74 units
  // from the light and the far ground corner ~246, with tall casters between.
  // Kept to a 275-unit span rather than opening it wide, because shadow.bias
  // is expressed in NORMALISED depth — widening the range silently scales the
  // world-space offset with it and re-introduces the peter-panning the
  // normalBias comment below is about.
  sun.shadow.camera.near = 25
  sun.shadow.camera.far = 300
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
  const bounce = new THREE.DirectionalLight('#d89a58', 0.13)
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
    // PMREMGenerator allocates its cube target with depthBuffer: false, so
    // ordering inside the probe is PURE PAINTER'S ALGORITHM: renderOrder, then
    // distance, then object id. Nothing depth-tests. Both meshes are spheres
    // centred on the camera, so whichever draws last simply wins every texel
    // it covers — which is why the explicit renderOrder below is load-bearing
    // and not decoration.
    const skyProbe = new THREE.Mesh(G.sky.mesh.geometry, G.sky.mesh.material)
    skyProbe.renderOrder = 0
    probeScene.add(skyProbe)

    // Lower hemisphere: the sand dome the sky shader doesn't draw. Without it
    // the probe's downward directions carry only the sky's below-horizon dust
    // colour and undersides read wrong.
    //
    // This used to be a FULL SphereGeometry with scale.y = -1, which does not
    // make a hemisphere — a sphere is symmetric under that flip. So it was a
    // complete opaque sphere of one flat brown drawn AFTER the sky into a
    // depth-less target: the probe was 100% uniform #8a6a44 in every
    // direction. The "sky IBL" was a flat brown ball. Everything the frames
    // were accused of — no hue travel down a shade wall, no cool fill against
    // the warm key, mean chroma stuck at 0.5-0.7 with two hues in the entire
    // image — follows from that one line.
    //
    // Real lower hemisphere via thetaStart, drawn after the sky so it covers
    // the sky's below-horizon dust, and the bounce is directional: hot and
    // saturated on the sun-facing azimuth, cool and dim opposite, darkening
    // toward nadir. A constant colour gives every downward normal identical
    // bounce, which is the directionless fill this probe exists to avoid.
    const sandDome = new THREE.Mesh(
      new THREE.SphereGeometry(690, 24, 8, 0, Math.PI * 2, Math.PI * 0.5, Math.PI * 0.5),
      new THREE.ShaderMaterial({
        side: THREE.BackSide,
        toneMapped: false,
        uniforms: {
          uSunXZ: { value: new THREE.Vector2(dir.x, dir.z).normalize() },
          uHot: { value: new THREE.Color('#c08f52') },
          uCool: { value: new THREE.Color('#61503f') },
        },
        vertexShader: /* glsl */`
          varying vec3 vP;
          void main() {
            vP = position;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: /* glsl */`
          uniform vec2 uSunXZ;
          uniform vec3 uHot, uCool;
          varying vec3 vP;
          void main() {
            vec3 d = normalize(vP);
            float az = dot(normalize(vec2(d.x, d.z) + 1e-5), uSunXZ);
            vec3 c = mix(uCool, uHot, pow(max(az, 0.0), 1.5));
            c *= mix(1.0, 0.45, smoothstep(0.0, 0.85, -d.y)); // darker toward nadir
            gl_FragColor = vec4(c, 1.0);
          }`,
      }))
    sandDome.renderOrder = 1 // must paint over the sky's below-horizon dust
    probeScene.add(sandDome)

    const probe = pmrem.fromScene(probeScene, 0, 1, 1000)
    scene.environment = probe.texture
    // Balance point, set by A/B capture rather than by argument. 0.45 was
    // chosen to protect key:fill contrast, but with the probe fixed it put
    // shade-side facades back into near-black and buried the pilasters, pipe
    // runs and vents the environment pass had just added — the exact defect
    // the probe exists to prevent. At 0.95 those faces read with full surface
    // detail; the shadow term and GTAO carry the contrast instead, which is
    // where contrast should come from (both are occludable; ambient is not).
    scene.environmentIntensity = 0.95
    pmrem.dispose()
    sandDome.geometry.dispose()
    sandDome.material.dispose()
  }

  G.sun = sun

  // ------------------------------------------- texel-snapped shadow follow
  // Quantize the shadow camera target to shadow-texel-sized steps in light
  // space, so shadow edges don't shimmer as the player moves.
  // read live: the Quality setting changes the shadow map size at runtime
  const texel = () => (S * 2) / sun.shadow.mapSize.x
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
        const tx = texel()
        tmp.x = Math.round(tmp.x / tx) * tx
        tmp.y = Math.round(tmp.y / tx) * tx
        tmp.applyQuaternion(lightQ)
        sun.target.position.copy(tmp)
        sun.position.copy(dir).multiplyScalar(SUN_DIST).add(sun.target.position)
      }
    },
  }
}
