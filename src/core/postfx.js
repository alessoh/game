import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js'

// ---------------------------------------------------------------------------
// Screen-space sun glare / god rays. Radial march from each fragment toward
// the sun's screen position, accumulating only bright pixels (brightness mask
// doubles as occlusion: buildings/viewmodel are dark, so they cast no rays).
// The pass is fully disabled (skipped by the composer) when the camera faces
// away from the sun, so it costs nothing most of the time.
// ---------------------------------------------------------------------------
const SunGlareShader = {
  uniforms: {
    tDiffuse: { value: null },
    uSunPos: { value: new THREE.Vector2(0.5, 0.5) }, // sun position in uv space
    uIntensity: { value: 0 },
    uAspect: { value: 1 },
    uTint: { value: new THREE.Color(1.0, 0.78, 0.5) },
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform vec2 uSunPos;
    uniform float uIntensity, uAspect;
    uniform vec3 uTint;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
    }
    float lum(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

    void main() {
      vec3 base = texture2D(tDiffuse, vUv).rgb;

      // March toward the sun, at most ~55% of the screen, jittered to hide
      // banding from the low tap count.
      const int STEPS = 12;
      vec2 toSun = uSunPos - vUv;
      float len = max(length(toSun), 1e-4);
      vec2 delta = toSun / len * min(len, 0.55) / float(STEPS);
      vec2 pos = vUv + delta * hash(vUv * 617.0);

      float w = 1.0;
      float wsum = 0.0;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < STEPS; i++) {
        pos += delta;
        vec3 s = texture2D(tDiffuse, pos).rgb;
        acc += s * max(lum(s) - 0.55, 0.0) * w;
        wsum += w;
        w *= 0.86;
      }
      acc /= wsum;

      // Concentrate streaks near the sun so the whole frame never washes out.
      vec2 d = (vUv - uSunPos) * vec2(uAspect, 1.0);
      float dist = length(d);
      float focus = 0.35 + 0.65 / (1.0 + dist * 2.6);

      // Small warm halo directly around the sun, masked by scene brightness at
      // the sun position so it dies when the sun is behind geometry.
      float occ = smoothstep(0.45, 0.85, lum(texture2D(tDiffuse, uSunPos).rgb));
      float halo = (exp(-dist * dist * 46.0) * 0.30 + exp(-dist * 7.0) * 0.06) * occ;

      vec3 col = base + (acc * focus + uTint * halo) * uTint * uIntensity * 2.2;
      gl_FragColor = vec4(col, 1.0);
    }`,
}

// ---------------------------------------------------------------------------
// Final grade. CoD-campaign filmic look:
//   edge-only chromatic aberration -> 4-tap unsharp -> low-health radial blur
//   -> contrast + lifted-black S-curve -> teal-shadow / warm-highlight split
//   toning -> saturation with warm-tone (skin/sand) protection -> asymmetric
//   vignette -> damage red pulse + low-health desaturation -> animated grain.
// ---------------------------------------------------------------------------
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.40 },
    uGrain: { value: 0.032 },
    uCA: { value: 0.0022 },
    uSaturation: { value: 1.12 },
    uWarmth: { value: 0.035 },
    uContrast: { value: 1.05 },
    uDamage: { value: 0 },     // 0..1 red pulse when player is hurt
    uLowHealth: { value: 0 },  // 0..1 ramps in only at very low health
    uSharpen: { value: 0.22 },
    uResolution: { value: new THREE.Vector2(1920, 1080) }, // drawing-buffer px
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uTime, uVignette, uGrain, uCA, uSaturation, uWarmth, uContrast;
    uniform float uDamage, uLowHealth, uSharpen;
    uniform vec2 uResolution;
    varying vec2 vUv;

    const vec3 LW = vec3(0.299, 0.587, 0.114);

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec2 uv = vUv;
      vec2 c = uv - 0.5;
      float r2 = dot(c, c);

      // --- chromatic aberration: zero across the center, only at frame edges
      float ca = uCA * smoothstep(0.10, 0.48, r2) * 2.4;
      vec3 col;
      col.r = texture2D(tDiffuse, uv + c * ca).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - c * ca).b;

      // --- subtle 4-tap unsharp mask (runs before FXAA softens the frame)
      vec2 px = 1.0 / uResolution;
      vec3 nb = texture2D(tDiffuse, uv + vec2(px.x, 0.0)).rgb
              + texture2D(tDiffuse, uv - vec2(px.x, 0.0)).rgb
              + texture2D(tDiffuse, uv + vec2(0.0, px.y)).rgb
              + texture2D(tDiffuse, uv - vec2(0.0, px.y)).rgb;
      col = max(col + (col - nb * 0.25) * uSharpen, 0.0);

      // --- low-health radial (zoom) blur, edges only
      if (uLowHealth > 0.003) {
        vec2 dir = c * uLowHealth * 0.045;
        vec3 b = texture2D(tDiffuse, uv - dir).rgb
               + texture2D(tDiffuse, uv - dir * 2.2).rgb
               + texture2D(tDiffuse, uv - dir * 3.6).rgb;
        col = mix(col, (col + b) * 0.25,
                  min(uLowHealth * 1.2, 1.0) * smoothstep(0.02, 0.35, r2));
      }

      // --- filmic curve: contrast, gentle S-curve, lifted blacks
      col = (col - 0.5) * uContrast + 0.5;
      col = clamp(col, 0.0, 1.0);
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.22);
      col = col * 0.965 + 0.028;

      // --- split toning: teal shadows, golden highlights (+ global warmth)
      float luma = dot(col, LW);
      float shadowM = 1.0 - smoothstep(0.0, 0.45, luma);
      float highM = smoothstep(0.45, 0.95, luma);
      col += shadowM * vec3(-0.026, 0.008, 0.040);
      col += highM * vec3(0.045, 0.018, -0.032);
      col.r += uWarmth * luma;
      col.b -= uWarmth * 0.7 * luma;

      // --- saturation with skin/sand protection: warm midtones (r>g>b) get
      //     much less of the boost so faces and dust never look radioactive
      luma = dot(col, LW);
      vec3 nrm = col / max(luma, 1e-3);
      float warmMask = smoothstep(0.05, 0.35, nrm.r - nrm.g)
                     * smoothstep(0.02, 0.30, nrm.g - nrm.b);
      float satAmt = mix(uSaturation, 1.0 + (uSaturation - 1.0) * 0.35, warmMask);
      col = mix(vec3(luma), col, satAmt);

      // --- asymmetric vignette: soft, slightly heavier toward the bottom
      vec2 vc = vec2(c.x, c.y * 1.16 + 0.025);
      float vr = dot(vc, vc);
      col *= 1.0 - uVignette * smoothstep(0.16, 0.82, vr);

      // --- damage feedback: red edge pulse + desaturation when nearly dead
      float dl = dot(col, LW);
      col = mix(col, vec3(dl) * vec3(1.03, 0.95, 0.90), uLowHealth * 0.45);
      col = mix(col, vec3(0.45, 0.02, 0.02), uDamage * smoothstep(0.05, 0.5, r2));

      // --- animated fine grain, weighted into shadows
      float g = hash(floor(vUv * uResolution)
                     + vec2(fract(uTime * 0.973) * 271.0, fract(uTime * 0.531) * 173.0))
                - 0.5;
      col += g * uGrain * (0.35 + 0.65 * (1.0 - dl));

      gl_FragColor = vec4(col, 1.0);
    }`,
}

export function initPostFX(G) {
  const { renderer, scene, camera, vmScene, vmCamera } = G
  const size = renderer.getSize(new THREE.Vector2())
  const target = new THREE.WebGLRenderTarget(size.x, size.y, {
    samples: 4,
    type: THREE.HalfFloatType,
  })
  const composer = new EffectComposer(renderer, target)
  // Sync target to the real drawing-buffer size (setSize applies pixel ratio).
  composer.setSize(size.x, size.y)

  const worldPass = new RenderPass(scene, camera)
  composer.addPass(worldPass)

  // Weapon overlay: render on top of world, fresh depth, keep color.
  const vmPass = new RenderPass(vmScene, vmCamera)
  vmPass.clear = false
  vmPass.clearDepth = true
  composer.addPass(vmPass)

  // Bloom runs in LINEAR HDR (before tone mapping): threshold 1.7 catches
  // only the ~5x-HDR sun disc, muzzle flashes, and hot emissives — ordinary
  // sunlit surfaces (sun 3.1 x albedo) stay below it.
  const bloom = new UnrealBloomPass(size, 0.5, 0.25, 1.7)
  composer.addPass(bloom)

  const sunGlare = new ShaderPass(SunGlareShader)
  sunGlare.enabled = false
  composer.addPass(sunGlare)

  // ACES tone mapping + sRGB encoding. In three r185 material-level tone
  // mapping only auto-applies when rendering straight to the canvas, so a
  // composer chain MUST do it explicitly or the frame reaches the screen
  // linear and crushed-dark. Grade runs after this on display-referred [0,1].
  const output = new OutputPass()
  composer.addPass(output)

  const grade = new ShaderPass(GradeShader)
  composer.addPass(grade)

  const fxaa = new ShaderPass(FXAAShader)
  const setRes = (w, h) => {
    const pr = renderer.getPixelRatio()
    fxaa.material.uniforms.resolution.value.set(1 / (w * pr), 1 / (h * pr))
    grade.uniforms.uResolution.value.set(w * pr, h * pr)
    sunGlare.uniforms.uAspect.value = w / h
  }
  setRes(size.x, size.y)
  composer.addPass(fxaa)

  G.events.on('resize', ({ w, h }) => {
    composer.setSize(w, h)
    setRes(w, h)
  })

  let damage = 0
  G.events.on('playerHit', () => { damage = Math.min(1, damage + 0.55) })

  G.composer = composer
  G.postfx = { bloom, grade, sunGlare }

  // Reused temporaries — no per-frame allocation.
  const _fwd = new THREE.Vector3()
  const _sun = new THREE.Vector3()

  return {
    update(dt) {
      if (!G.photoFrozen) grade.uniforms.uTime.value = G.time

      // Damage pulse: decaying hit flash + a floor that rises as health drops.
      damage = Math.max(0, damage - dt * 1.6)
      const healthFrac = G.player ? Math.max(0, Math.min(1, G.player.health / 100)) : 1
      const lowHealth = (1 - healthFrac) * 0.5
      grade.uniforms.uDamage.value = Math.min(1, damage + lowHealth * lowHealth)

      // Very-low-health desaturation + radial blur, eased in below ~35% HP.
      const veryLow = Math.max(0, Math.min(1, (0.35 - healthFrac) / 0.35))
      grade.uniforms.uLowHealth.value = veryLow * veryLow

      // Sun glare: only when the camera actually faces near the sun.
      let intensity = 0
      if (G.sky && G.sky.sunDir) {
        _sun.copy(G.sky.sunDir).normalize()
        camera.getWorldDirection(_fwd) // also refreshes matrixWorldInverse
        const facing = _fwd.dot(_sun)
        if (facing > 0.25 && _sun.y > 0.005) {
          _sun.multiplyScalar(400).add(camera.position).project(camera)
          const edgeX = 1 - Math.min(1, Math.max(0, (Math.abs(_sun.x) - 1) / 0.5))
          const edgeY = 1 - Math.min(1, Math.max(0, (Math.abs(_sun.y) - 1) / 0.5))
          const face = THREE.MathUtils.smoothstep(facing, 0.35, 0.88)
          intensity = 0.5 * face * edgeX * edgeY
          if (intensity > 0.004) {
            sunGlare.uniforms.uSunPos.value.set(_sun.x * 0.5 + 0.5, _sun.y * 0.5 + 0.5)
          }
        }
      }
      sunGlare.uniforms.uIntensity.value = intensity
      sunGlare.enabled = intensity > 0.004
    },
    render() { composer.render() },
  }
}
