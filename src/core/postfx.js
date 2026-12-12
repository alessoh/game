import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js'

// ---------------------------------------------------------------------------
// Screen-space sun glare. A radial march toward the sun's screen position,
// accumulating ONLY the sun disc and the hot sky immediately around it.
//
// This runs in linear HDR, before OutputPass, which is the trap the previous
// version fell into: its 0.55 brightness threshold was a LINEAR threshold, and
// sunlit sand sits near 0.5-0.7 linear, so every sand and sky pixel in frame
// qualified as a ray source. Combined with an unclamped accumulator fed by the
// 5.0-linear sun disc, a focus term that floored at 0.35 instead of decaying,
// and white-noise jitter with no temporal filter, it painted a hard-edged
// elliptical cloud of salt-and-pepper over two thirds of the frame — straight
// through the building that was occluding the sun.
//
// The rules now: every tap is clamped, the mask is a smoothstep that only the
// sun and its immediate corona clear, occlusion gates the WHOLE effect (not
// just the halo) from a 5-tap read at the sun, the falloff is a gaussian that
// genuinely reaches zero, and the jitter is an ordered dither so it cannot
// speckle. Net contribution is bounded to a fraction of a stop.
// ---------------------------------------------------------------------------
const SunGlareShader = {
  uniforms: {
    tDiffuse: { value: null },
    uSunPos: { value: new THREE.Vector2(0.5, 0.5) }, // sun position in uv space
    uIntensity: { value: 0 },
    uAspect: { value: 1 },
    uThreshold: { value: 1.15 }, // LINEAR: above the brightest sky, below the disc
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
    uniform float uIntensity, uAspect, uThreshold;
    uniform vec3 uTint;
    varying vec2 vUv;

    float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

    // 4x4 ordered (Bayer) dither from gl_FragCoord. White noise here is what
    // produced the salt-and-pepper; an ordered pattern spreads the march
    // phase evenly over every 4x4 block and cannot cluster.
    float bayer2(vec2 a) { a = floor(a); return fract(a.x * 0.5 + a.y * a.y * 0.75); }
    float bayer4(vec2 a) { return bayer2(a * 0.5) * 0.25 + bayer2(a); }

    void main() {
      vec3 base = texture2D(tDiffuse, vUv).rgb;

      vec2 d = (vUv - uSunPos) * vec2(uAspect, 1.0);
      float dist = length(d);

      // Occlusion: 5 taps across the sun disc (its uv radius is ~0.026 at a
      // 75-degree FOV, so all five land on it when it is clear). An unoccluded
      // disc reads ~5-6 linear; any building face reads well under 1.
      vec2 sp = clamp(uSunPos, vec2(0.0), vec2(1.0));
      float o = lum(texture2D(tDiffuse, sp).rgb)
              + lum(texture2D(tDiffuse, sp + vec2( 0.008, 0.0)).rgb)
              + lum(texture2D(tDiffuse, sp + vec2(-0.008, 0.0)).rgb)
              + lum(texture2D(tDiffuse, sp + vec2(0.0,  0.012)).rgb)
              + lum(texture2D(tDiffuse, sp + vec2(0.0, -0.012)).rgb);
      float occ = smoothstep(1.2, 3.2, o * 0.2);
      if (occ < 0.002) { gl_FragColor = vec4(base, 1.0); return; }

      const int STEPS = 20;
      vec2 toSun = uSunPos - vUv;
      float len = max(length(toSun), 1e-4);
      vec2 delta = toSun / len * min(len, 0.30) / float(STEPS);
      vec2 pos = vUv + delta * bayer4(gl_FragCoord.xy);

      float w = 1.0, wsum = 0.0;
      vec3 acc = vec3(0.0);
      for (int i = 0; i < STEPS; i++) {
        pos += delta;
        vec3 s = min(texture2D(tDiffuse, pos).rgb, vec3(3.0));
        acc += s * smoothstep(uThreshold, uThreshold * 2.4, lum(s)) * w;
        wsum += w;
        w *= 0.90;
      }
      acc /= wsum;

      // Gaussian falloff: dead by ~40% of screen width, so there is no hard
      // boundary anywhere and the effect cannot reach the frame edges.
      float focus = exp(-dist * dist * 14.0) * 0.9;
      float halo = exp(-dist * dist * 70.0) * 0.5 + exp(-dist * 9.0) * 0.10;

      vec3 col = base + uTint * (acc * focus + halo * 3.0) * uIntensity * occ;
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
    uVignette: { value: 0.18 },
    uGrain: { value: 0.018 },
    uCA: { value: 0.0006 },
    uSaturation: { value: 1.05 },
    uWarmth: { value: 0.012 },
    uContrast: { value: 1.14 },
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

    // Soft highlight shoulder. Monotonic, C1-continuous at the knee, and it
    // asymptotes to 1 without ever reaching it, so nothing in the frame can
    // pin a channel. This replaces a hard clamp(col,0,1) that sat BEFORE the
    // additive tinting: red was already at the ceiling by the time the warmth
    // and highlight tints were added, so 13-38% of every frame had a fully
    // clipped red channel while green and blue never clipped at all. That is
    // what destroyed the sand's shading detail and turned the mid-sky
    // magenta — red pinned at max while green and blue fell with elevation.
    vec3 shoulder(vec3 x, float k) {
      vec3 e = max(x - k, 0.0);
      return min(x, vec3(k)) + (1.0 - k) * (1.0 - exp(-e / (1.0 - k)));
    }

    void main() {
      vec2 uv = vUv;
      vec2 c = uv - 0.5;
      float r2 = dot(c, c);

      // --- chromatic aberration. Was ~8.5px of red-to-cyan separation at the
      // corner with onset at 45% of frame radius — six times a real lens, and
      // it read as a rendering bug on every tyre and crate near the edge.
      // Now ~1.4px at the extreme corner, exactly zero inside 72% radius.
      float ca = uCA * smoothstep(0.26, 0.52, r2) * 1.5;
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

      // --- filmic curve: contrast, S-curve, film toe (NOT a black lift)
      // The old "col * 0.965 + 0.028" put an unconditional +7/255 under every
      // pixel in frame and the shadow split-tone added another +10/255 of blue
      // on top, so the world region had no black point at all: 74% of pixels
      // inside a 76-value band with nothing below it. A toe instead of a lift.
      col = (col - 0.5) * uContrast + 0.5;
      col = max(col, 0.0);
      col = shoulder(col, 0.82); // now strictly inside [0,1): the S-curve below
                                 // is only monotonic on that domain anyway
      col = mix(col, col * col * (3.0 - 2.0 * col), 0.34);
      col = max(col - 0.014, 0.0) * (1.0 / 0.986);

      // --- split toning: teal shadows, golden highlights (+ global warmth)
      float luma = dot(col, LW);
      // Coolness gate: the highlight tint and the global warmth both subtract
      // blue, which is a large part of why the declared zenith blue never
      // survived to the frame. Anything already reading cool keeps its hue.
      vec3 hue = col / max(luma, 1e-3);
      float cool = smoothstep(0.0, 0.12, hue.b - hue.r);
      float shadowM = 1.0 - smoothstep(0.0, 0.45, luma);
      float highM = smoothstep(0.45, 0.95, luma);
      // Every tint is a HUE ROTATION AT CONSTANT LUMA, not an additive push.
      // Additive warmth on top of an already-hot red channel is what pinned it
      // at 255; renormalising to the pre-tint luma means a warm push has to
      // take brightness out of green and blue rather than add it to red, so a
      // tint can change colour but can never manufacture headroom pressure.
      // Shadow tone strengthened toward real cool so there is an actual
      // warm/cool axis in the frame instead of warm-and-slightly-less-warm.
      vec3 tint = shadowM * vec3(-0.030, 0.004, 0.030)
                + highM * vec3(0.018, 0.004, -0.014) * (1.0 - cool)
                + vec3(uWarmth, 0.0, -uWarmth * 0.7 * (1.0 - cool)) * luma;
      vec3 toned = max(col + tint, 0.0);
      col = toned * (luma / max(dot(toned, LW), 1e-4));

      // --- saturation with skin/sand protection: warm midtones (r>g>b) get
      //     much less of the boost so faces and dust never look radioactive
      luma = dot(col, LW);
      vec3 nrm = col / max(luma, 1e-3);
      float warmMask = smoothstep(0.05, 0.35, nrm.r - nrm.g)
                     * smoothstep(0.02, 0.30, nrm.g - nrm.b);
      float satAmt = mix(uSaturation, 1.0 + (uSaturation - 1.0) * 0.35, warmMask);
      col = mix(vec3(luma), col, satAmt);
      col = shoulder(max(col, 0.0), 0.93); // catch anything toning pushed over

      // --- asymmetric vignette: soft, genuinely heavier toward the BOTTOM.
      // The old +0.025 pushed the vignette centre DOWN in uv space, so the TOP
      // corners took 26% and the bottom 22% — backwards, and it was visibly
      // darkening the open sky at frame corners relative to the same elevation
      // mid-frame, which flattened the sky's own gradient into a painted dome.
      // Now ~9% bottom / ~6% top, and nothing measurable inside 60% radius.
      vec2 vc = vec2(c.x, c.y * 1.10 - 0.030);
      float vr = dot(vc, vc);
      col *= 1.0 - uVignette * smoothstep(0.26, 0.92, vr);

      // --- damage feedback: red edge pulse + desaturation when nearly dead
      float dl = dot(col, LW);
      col = mix(col, vec3(dl) * vec3(1.03, 0.95, 0.90), uLowHealth * 0.45);
      col = mix(col, vec3(0.45, 0.02, 0.02), uDamage * smoothstep(0.05, 0.5, r2));

      // --- animated fine grain, weighted into the lower midtones.
      // Two changes. The cell grid is a FIXED screen scale, not one cell per
      // drawing-buffer pixel: at DPR 1 that was a 1px hard-edged cell (the
      // signature of sensor noise, not film) and at DPR 2 it was sub-display-
      // pixel and would crawl under motion. 800x450 cells are ~2 device px at
      // any pixel ratio, and two octaves give the clumping real grain has.
      // Second, the luma weighting is inverted: grain now falls away above
      // luma 0.85, because open sky is the cleanest region in any real
      // photograph and it is ~40% of these compositions. The sky shader
      // dithers its own gradient at the source, so nothing needs grain to
      // hide banding up there.
      vec2 gc = floor(vUv * vec2(800.0, 450.0));
      float g = (hash(gc + vec2(fract(uTime * 0.973) * 271.0,
                                fract(uTime * 0.531) * 173.0)) * 0.65
               + hash(floor(vUv * vec2(400.0, 225.0))
                      + vec2(fract(uTime * 0.611) * 131.0,
                             fract(uTime * 0.409) * 97.0)) * 0.35) - 0.5;
      col += g * uGrain * (0.25 + 0.75 * (1.0 - smoothstep(0.35, 0.85, dl)));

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

  // Ground-truth AO on the world only — inserted before the viewmodel pass so
  // the gun (which lives in its own scene with its own depth) can never be
  // multiplied by world occlusion. Without this nothing in the frame was
  // grounded: building bases met the sand at a clean undarkened line, props
  // sat on the ground with no contact bed and read as decals, and window
  // reveals were flat rectangles instead of occluded recesses.
  // None of that was actually happening in the shipped frames: at 0.7m radius,
  // half resolution and a 6-tap denoise radius, the AO was a couple of percent
  // and then smeared flat — sand 2cm from a wall base measured identical to
  // sand 3m out. 0.7 scale resolves a contact line at 1600x900 (half res
  // cannot), the radius is now large enough to bite against these object
  // scales, and the denoise is tight enough that contact-scale occlusion
  // survives it. This only works because the environment fill came down: AO
  // multiplies the composite, and at 1.0 environmentIntensity there was
  // nothing to darken.
  const AO_SCALE = 0.7
  const gtao = new GTAOPass(scene, camera,
    Math.max(2, Math.round(size.x * AO_SCALE)),
    Math.max(2, Math.round(size.y * AO_SCALE)))
  gtao.output = GTAOPass.OUTPUT.Default
  gtao.blendIntensity = 1.0
  gtao.updateGtaoMaterial({
    radius: 1.6,            // metres: reaches wall-to-ground and prop bases
    distanceExponent: 1.0,
    thickness: 0.5,
    distanceFallOff: 1.0,
    scale: 1.5,
    samples: 8,
    screenSpaceRadius: false,
  })
  gtao.updatePdMaterial({ lumaPhi: 5, depthPhi: 2, normalPhi: 3, radius: 3, samples: 8 })
  composer.addPass(gtao)

  // Weapon overlay: render on top of world, fresh depth, keep color.
  const vmPass = new RenderPass(vmScene, vmCamera)
  vmPass.clear = false
  vmPass.clearDepth = true
  composer.addPass(vmPass)

  const sunGlare = new ShaderPass(SunGlareShader)
  sunGlare.enabled = false
  composer.addPass(sunGlare)

  // Bloom runs in LINEAR HDR (before tone mapping). At threshold 0.80 the
  // sky's whole haze band cleared it, so the entire horizon bloomed all the
  // way around the compass — a structureless white veil with no bright core
  // inside it, thickening an already-milky horizon and gluing the skyline
  // shut. 1.10 sits above the haze and below the sun disc and true speculars,
  // so only real light sources bloom; strength goes up and radius comes down
  // to give what does bloom an actual core. The sky-to-ground seam is now the
  // fog's job (it is brighter and reaches full density), which is where that
  // job belonged.
  const bloom = new UnrealBloomPass(size, 0.50, 0.50, 1.10)
  composer.addPass(bloom)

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
    // addPass/composer.setSize hand every pass the full drawing-buffer size;
    // put GTAO back to half res (it owns its own gbuffer at the same size).
    gtao.setSize(Math.max(2, Math.round(w * pr * AO_SCALE)),
                 Math.max(2, Math.round(h * pr * AO_SCALE)))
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
  G.postfx = { bloom, grade, sunGlare, gtao }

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

      // Sun glare: only when the camera is looking INTO the sun, and dead
      // before the sun leaves the frame. Gate reopened from 0.55 to 0.35 and
      // strength raised now that the sun sits at 19.5 degrees: at 29 degrees
      // the disc was above the top of a 75-degree frame in every normal view,
      // so the one pass that actually sells a lens never fired at all — the
      // effects that should have been invisible were the only ones running.
      let intensity = 0
      if (G.sky && G.sky.sunDir) {
        _sun.copy(G.sky.sunDir).normalize()
        camera.getWorldDirection(_fwd) // also refreshes matrixWorldInverse
        const facing = _fwd.dot(_sun)
        if (facing > 0.35 && _sun.y > 0.005) {
          _sun.multiplyScalar(400).add(camera.position).project(camera)
          // fade out as the sun approaches the frame edge, gone by |ndc| = 1
          const edgeX = 1 - Math.min(1, Math.max(0, (Math.abs(_sun.x) - 0.70) / 0.30))
          const edgeY = 1 - Math.min(1, Math.max(0, (Math.abs(_sun.y) - 0.70) / 0.30))
          const face = THREE.MathUtils.smoothstep(facing, 0.40, 0.88)
          intensity = 0.20 * face * edgeX * edgeY
          if (intensity > 0.002) {
            sunGlare.uniforms.uSunPos.value.set(_sun.x * 0.5 + 0.5, _sun.y * 0.5 + 0.5)
          }
        }
      }
      if (G.postfx.glareAllowed === false) intensity = 0 // LOW quality
      sunGlare.uniforms.uIntensity.value = intensity
      sunGlare.enabled = intensity > 0.002
    },
    render() { composer.render() },
  }
}
