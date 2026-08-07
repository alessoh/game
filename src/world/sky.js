import * as THREE from 'three'
import { mulberry32 } from '../core/utils.js'

// Golden-hour desert atmosphere: shader sky (gradient + Mie-ish sun scatter +
// FBM cloud streaks + soft sun disc + horizon heat-shimmer), drifting dust
// motes around the camera, distant smoke columns, warm exponential fog and a
// strong hemisphere fill so shadowed faces stay readable.
//
// Sun sits behind-right of the player spawn (+Z looking toward -Z) at ~29
// degrees elevation, so the main arena view gets raking golden side-light.
export function initSky(G) {
  const { scene, renderer } = G

  // ---------------------------------------------------------------- sun dir
  const sunDir = new THREE.Vector3(0.76, 0.48, 0.42).normalize()

  // shared uniforms (one object per uniform, shared across materials)
  const uTime = { value: 60 }
  const uScale = { value: 700 } // px scale for point sprites, set per frame
  const uCamPos = { value: new THREE.Vector3() }

  const uniforms = {
    uTime,
    uSunDir: { value: sunDir },
    uSunColor: { value: new THREE.Color('#fff1cf') },
    uTopColor: { value: new THREE.Color('#3d70b8') },      // real zenith blue: the hue travel from here down to the gold horizon is what sells "outdoors"
    uHorizonColor: { value: new THREE.Color('#e8a95e') },  // warm gold
    uHazeColor: { value: new THREE.Color('#f3c88b') },     // bright dust haze
    uCloudShadowColor: { value: new THREE.Color('#8d715d') },
  }

  // ------------------------------------------------------------------- sky
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(700, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms,
      vertexShader: /* glsl */`
        varying vec3 vDir;
        void main() {
          vDir = position; // sphere follows the camera, so this is a world dir
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform float uTime;
        uniform vec3 uSunDir, uSunColor, uTopColor, uHorizonColor, uHazeColor, uCloudShadowColor;
        varying vec3 vDir;

        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x),
            mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x),
            f.y);
        }
        float fbm(vec2 p) {
          float a = 0.5, r = 0.0;
          for (int i = 0; i < 4; i++) {
            r += a * vnoise(p);
            p = p * 2.17 + vec2(31.4, 17.7);
            a *= 0.5;
          }
          return r;
        }

        void main() {
          vec3 d = normalize(vDir);
          vec3 s = normalize(uSunDir);
          float y = d.y;

          float up = max(y, 0.0);
          float cosS = clamp(dot(d, s), -1.0, 1.0);

          // base gradient: warm horizon -> blue zenith. Steep, because a 75-deg
          // vertical FOV only reaches ~37 deg of elevation at the top of frame:
          // the blue has to have arrived well before that or the sky reads grey.
          vec3 col = mix(uHorizonColor, uTopColor, pow(smoothstep(0.0, 0.60, up), 1.30));
          // dust haze band hugging the horizon
          col = mix(col, uHazeColor, exp(-up * 8.5) * 0.9);

          // Mie-ish forward scatter around the sun + golden horizon glow sun-side
          float g1 = pow(max(cosS, 0.0), 6.0);
          float g2 = pow(max(cosS, 0.0), 40.0);
          col += uSunColor * (g1 * 0.22 + g2 * 0.55);
          col += uHazeColor * pow(max(cosS, 0.0), 2.5) * exp(-up * 5.0) * 0.55;

          // ---- clouds: low golden streaks + high cirrus (layered FBM) ----
          float streak = 0.0, cirrus = 0.0;
          if (y > 0.008) {
            vec2 pLow = d.xz / (y + 0.09) + vec2(uTime * 0.006, uTime * 0.0022);
            float nLow = fbm(pLow * vec2(0.55, 1.9));
            float mLow = smoothstep(0.015, 0.09, y) * (1.0 - smoothstep(0.16, 0.40, y));
            streak = smoothstep(0.52, 0.80, nLow) * mLow;

            vec2 pHi = d.xz / (y + 0.28) + vec2(-uTime * 0.0035, uTime * 0.0015);
            float nHi = fbm(pHi * vec2(2.6, 0.9) + 7.3);
            cirrus = smoothstep(0.72, 0.92, nHi) * smoothstep(0.18, 0.45, y) * 0.5;
          }
          vec3 streakCol = mix(uCloudShadowColor, uSunColor * 1.35,
                               min(pow(max(cosS, 0.0), 2.0) * 0.85 + 0.1, 1.0));
          col = mix(col, streakCol, streak * 0.6);
          vec3 cirrusCol = mix(vec3(0.98, 0.93, 0.86), uSunColor, 0.35);
          // sparse defined streaks, not a full-sky veil: at 0.45 this washed a
          // near-white smudge across the whole upper sky.
          col = mix(col, cirrusCol, cirrus * 0.16);

          // sun disc, soft limb, slightly eaten by streaks crossing it
          float disc = smoothstep(0.99940, 0.99985, cosS);
          col += uSunColor * disc * 5.0 * (1.0 - streak * 0.75);

          // below the horizon: settle into warm dust, never a hard line
          col = mix(col, uHazeColor * 0.62, smoothstep(0.0, -0.1, y));

          // Triangular-PDF dither at the source. The gradient is smooth enough
          // that 8-bit quantisation posterises it into contour rings; breaking
          // it here is far cheaper than trying to hide it in the grade's grain.
          float dth = hash12(gl_FragCoord.xy) + hash12(gl_FragCoord.yx + 17.0) - 1.0;
          col += dth * (1.0 + col * 2.0) * 0.00392;

          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }))
  sky.frustumCulled = false
  sky.renderOrder = 1 // after opaques: early-z kills covered sky pixels
  scene.add(sky)

  // ------------------------------------------------------------------- fog
  // Aerial perspective. Three things matter and the old flat FogExp2 had none
  // of them: (1) the fog colour is derived from the SAME horizon/haze uniforms
  // the sky shader renders, so distant ground dissolves into the sky instead of
  // stepping against it by 80 luminance; (2) density is height-attenuated so
  // haze pools in the first ~15m and thins with altitude; (3) it is warm
  // looking into the sun and cool looking away, which is most of the depth read.
  const FOG_H = 15.0 // e-folding height of the haze layer, metres
  const FOG_Y0 = 2.0 // below this the haze is at full density
  const fogBase = new THREE.Color().lerpColors(
    uniforms.uHorizonColor.value, uniforms.uHazeColor.value, 0.9)
  scene.fog = new THREE.FogExp2(0x000000, 0.0090)
  scene.fog.color.copy(fogBase)

  {
    // Per-channel tint ratios relative to fogBase, baked as constants: the sun
    // never moves in this map, so none of this needs a per-frame uniform (and
    // built-in materials have no hook to receive one anyway).
    const warm = fogBase.clone().lerp(new THREE.Color('#ffd9a8'), 0.5)
    const cool = fogBase.clone().lerp(new THREE.Color('#aeb8d2'), 0.5)
    const v3 = (c) => `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`
    const ratio = (c) => `vec3(${(c.r / fogBase.r).toFixed(4)}, ` +
      `${(c.g / fogBase.g).toFixed(4)}, ${(c.b / fogBase.b).toFixed(4)})`
    const SUN = v3({ r: sunDir.x, g: sunDir.y, b: sunDir.z })

    THREE.ShaderChunk.fog_pars_vertex = /* glsl */`
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogViewPos;
#endif`

    THREE.ShaderChunk.fog_vertex = /* glsl */`
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogViewPos = mvPosition.xyz;
#endif`

    THREE.ShaderChunk.fog_pars_fragment = /* glsl */`
#ifdef USE_FOG
  uniform vec3 fogColor;
  varying float vFogDepth;
  varying vec3 vFogViewPos;
  #ifdef FOG_EXP2
    uniform float fogDensity;
  #else
    uniform float fogNear;
    uniform float fogFar;
  #endif
#endif`

    // viewMatrix is rigid, so its inverse rotation is its transpose and
    // `v * mat3(viewMatrix)` reconstructs the world offset with no inverse().
    THREE.ShaderChunk.fog_fragment = /* glsl */`
#ifdef USE_FOG
  vec3 fogRay = vFogViewPos * mat3( viewMatrix );
  float fogDist = length( fogRay );
  vec3 fogDir = fogRay / max( fogDist, 1e-4 );
  float fogWorldY = cameraPosition.y + fogRay.y;

  float fogH = 0.5 * ( exp( -max( cameraPosition.y - ${FOG_Y0.toFixed(1)}, 0.0 ) * ${(1 / FOG_H).toFixed(5)} )
                     + exp( -max( fogWorldY        - ${FOG_Y0.toFixed(1)}, 0.0 ) * ${(1 / FOG_H).toFixed(5)} ) );

  #ifdef FOG_EXP2
    float fogD = fogDensity * fogH * fogDist;
    float fogFactor = 1.0 - exp( - fogD * fogD );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth ) * fogH;
  #endif

  float fogSun = pow( max( dot( fogDir, ${SUN} ), 0.0 ), 1.6 );
  vec3 fogTint = mix( ${ratio(cool)}, ${ratio(warm)}, fogSun );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor * fogTint, fogFactor );
#endif`
  }

  // -------------------------------------------------------- hemisphere fill
  // Cool sky fill against the warm key. Kept deliberately weak: at 1.25 this
  // plus the ambient was 1.9 units of omnidirectional fill against 3.1 of key,
  // which is why every building read as a flat cardboard cutout. The warm/cool
  // key-shadow split is what remains, and it is most of the golden-hour read.
  const hemi = new THREE.HemisphereLight('#8eb3de', '#c2925e', 0.40)
  scene.add(hemi)

  // ------------------------------------------------------------ dust motes
  // World-anchored field that wraps around the camera. All motion in the
  // vertex shader: zero per-frame CPU work beyond uniform updates.
  const motes = (() => {
    const N = 220
    const rng = mulberry32(9001)
    const pos = new Float32Array(N * 3)
    const seed = new Float32Array(N)
    for (let i = 0; i < N; i++) {
      pos[i * 3 + 0] = rng() * 34
      pos[i * 3 + 1] = rng() * 13
      pos[i * 3 + 2] = rng() * 34
      seed[i] = rng()
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime, uScale, uCamPos },
      vertexShader: /* glsl */`
        uniform float uTime, uScale;
        uniform vec3 uCamPos;
        attribute float aSeed;
        varying float vFade;
        void main() {
          vec3 span = vec3(34.0, 13.0, 34.0);
          vec3 drift = vec3(0.55, 0.05, 0.30) * uTime;
          vec3 sway = vec3(
            sin(uTime * (0.35 + aSeed * 0.6) + aSeed * 61.0),
            sin(uTime * (0.22 + aSeed * 0.4) + aSeed * 47.0) * 0.55,
            cos(uTime * (0.30 + aSeed * 0.5) + aSeed * 83.0)) * 0.45;
          vec3 local = mod(position + drift + sway - uCamPos, span) - span * 0.5;
          vec3 world = uCamPos + local + vec3(0.0, 0.5, 0.0);
          vec4 mv = viewMatrix * vec4(world, 1.0);
          float dist = max(-mv.z, 0.001);
          vFade = smoothstep(0.35, 1.6, dist) * (1.0 - smoothstep(9.0, 15.5, dist));
          gl_PointSize = uScale * (0.010 + aSeed * 0.014) / dist;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        varying float vFade;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.08, d);
          gl_FragColor = vec4(vec3(1.0, 0.85, 0.62), a * 0.085 * vFade);
        }`,
    })
    const pts = new THREE.Points(geo, mat)
    pts.frustumCulled = false
    pts.renderOrder = 3
    return pts
  })()
  scene.add(motes)

  // --------------------------------------------------------- smoke columns
  // Three slow columns rising from distant wrecks beyond the arena walls,
  // visible over the skyline. Fully GPU-animated, fogged to sit in depth.
  const smoke = (() => {
    const origins = [[-58, 0, -88], [46, 0, -112], [88, 0, -44]]
    const PER = 26
    const N = origins.length * PER
    const rng = mulberry32(7777)
    const pos = new Float32Array(N * 3)
    const seed = new Float32Array(N)
    let k = 0
    for (const [ox, oy, oz] of origins) {
      for (let i = 0; i < PER; i++, k++) {
        pos[k * 3 + 0] = ox
        pos[k * 3 + 1] = oy
        pos[k * 3 + 2] = oz
        seed[k] = rng()
      }
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime, uScale,
        uFogColor: { value: scene.fog.color },
        uFogDensity: { value: scene.fog.density },
      },
      vertexShader: /* glsl */`
        uniform float uTime, uScale, uFogDensity;
        attribute float aSeed;
        varying float vLife, vFogF, vAlpha;
        void main() {
          float life = fract(aSeed + uTime / 60.0);
          float h = life * 36.0;
          float ang = aSeed * 6.2831 + uTime * 0.12 + life * 2.5;
          float rad = 0.7 + life * 3.4;
          vec3 world = position
            + vec3(cos(ang) * rad, h, sin(ang) * rad)
            + vec3(0.42, 0.0, 0.23) * h * (0.4 + 0.6 * life); // wind shear
          vec4 mv = viewMatrix * vec4(world, 1.0);
          float dist = max(-mv.z, 0.001);
          gl_PointSize = min(uScale * (2.6 + life * 10.0) / dist, 220.0);
          vLife = life;
          vAlpha = smoothstep(0.0, 0.10, life) * (1.0 - smoothstep(0.5, 1.0, life));
          // same height-attenuated haze the world fog uses, or the columns
          // (which rise 36m at ~100m out) would be erased by the denser fog
          float hf = 0.5 * (exp(-max(cameraPosition.y - 2.0, 0.0) / 15.0)
                          + exp(-max(world.y - 2.0, 0.0) / 15.0));
          float fd = uFogDensity * hf * dist;
          vFogF = 1.0 - exp(-fd * fd);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform vec3 uFogColor;
        varying float vLife, vFogF, vAlpha;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = smoothstep(0.5, 0.10, d) * vAlpha * 0.34;
          vec3 col = mix(vec3(0.155, 0.135, 0.115), vec3(0.44, 0.385, 0.33), vLife);
          col = mix(col, uFogColor, vFogF);
          gl_FragColor = vec4(col, a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    })
    const pts = new THREE.Points(geo, mat)
    pts.frustumCulled = false
    pts.renderOrder = 2
    return pts
  })()
  scene.add(smoke)

  // ---------------------------------------------------------------- update
  // `mesh` is exposed so lighting.js can bake the sky into an IBL probe —
  // ambient has to come from the actual sky the player sees, or shade sides
  // drift out of key with the background.
  G.sky = { uniforms, sunDir, mesh: sky }

  const sizeV2 = new THREE.Vector2()
  let t = uTime.value
  const DEG2RAD = Math.PI / 180

  return {
    update(dt) {
      if (!G.photoFrozen) t += dt
      uTime.value = t
      const cam = G.camera
      sky.position.copy(cam.position)
      uCamPos.value.copy(cam.position)
      // point-sprite pixel scale (device px), tracks resize + ADS fov changes
      const hPx = renderer.getSize(sizeV2).y * renderer.getPixelRatio()
      uScale.value = (hPx * 0.5) / Math.tan(cam.fov * 0.5 * DEG2RAD)
    },
  }
}
