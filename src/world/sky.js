import * as THREE from 'three'
import { mulberry32 } from '../core/utils.js'

// Golden-hour desert atmosphere: shader sky (3-stop gradient + azimuthal
// asymmetry + Mie-ish sun scatter + FBM cloud streaks + soft sun disc),
// drifting dust motes around the camera, distant smoke columns, warm
// height-attenuated aerial perspective with drifting cloud-shadow breakup, and
// a weak neutral hemisphere fill so shadowed faces stay readable.
//
// Sun sits behind-right of the player spawn (+Z looking toward -Z) at ~19.5
// degrees elevation. That is the single most load-bearing number in the file:
// at the old 29 degrees the shadows were mid-afternoon length (1.8x caster
// height) under a full sunset palette, so the frame contradicted itself about
// what time it was, and the disc sat above the top of a 75-degree frame in
// every normal view so the scene had no visible light-source anchor. At 19.5
// degrees shadows run 2.8x caster height, the disc lands inside the frame when
// the player looks toward it, and the raking angle gives wall relief for free.
export function initSky(G) {
  const { scene, renderer } = G

  // ---------------------------------------------------------------- sun dir
  const sunDir = new THREE.Vector3(0.80, 0.325, 0.45).normalize()

  // shared uniforms (one object per uniform, shared across materials)
  const uTime = { value: 60 }
  const uScale = { value: 700 } // px scale for point sprites, set per frame
  const uCamPos = { value: new THREE.Vector3() }

  const uniforms = {
    uTime,
    uSunDir: { value: sunDir },
    uSunColor: { value: new THREE.Color('#fff1cf') },
    uTopColor: { value: new THREE.Color('#3d70b8') },      // real zenith blue: the hue travel from here down to the gold horizon is what sells "outdoors"
    // Gold -> blue interpolated directly passes through a dirty pink, because
    // red stays high while green and blue are still climbing. A pale cream
    // waypoint at ~mid elevation is what a real sky does and it is the whole
    // reason the magenta transition band disappears.
    uMidColor: { value: new THREE.Color('#e2d0ad') },
    uHorizonColor: { value: new THREE.Color('#dfa15b') },  // warm gold, sun side
    uHorizonCoolColor: { value: new THREE.Color('#a99c94') }, // desaturated grey, anti-sun side
    uHazeColor: { value: new THREE.Color('#f0c68d') },     // bright dust haze
    uBeltColor: { value: new THREE.Color('#d9a2a6') },     // Belt of Venus, opposite the sun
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
        uniform vec3 uSunDir, uSunColor, uTopColor, uMidColor, uHorizonColor;
        uniform vec3 uHorizonCoolColor, uHazeColor, uBeltColor, uCloudShadowColor;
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

          // ---- azimuthal asymmetry ----------------------------------------
          // A sky that is identical in every compass direction is the single
          // most reliable browser-demo tell there is. Real golden hour is hot
          // and desaturated toward the sun and cools to a grey-mauve 180
          // degrees opposite, so the horizon colour is a function of azimuth
          // and not of elevation alone.
          vec2 dxz = d.xz;
          float dxl = max(length(dxz), 1e-4);
          float az = dot(dxz / dxl, normalize(s.xz));
          float sunSide = smoothstep(-0.85, 0.85, az);
          vec3 horizon = mix(uHorizonCoolColor, uHorizonColor, sunSide);
          // the haze band has to travel with azimuth too, or it re-warms the
          // anti-sun horizon straight back to gold and the asymmetry vanishes
          vec3 haze = mix(mix(uHorizonCoolColor, uHazeColor, 0.18), uHazeColor, sunSide);

          // Base gradient: warm horizon -> pale cream -> blue zenith. Steep,
          // because a 75-deg vertical FOV only reaches ~37 deg of elevation at
          // the top of frame: the blue has to have arrived well before that or
          // the sky reads grey. The cream waypoint is what keeps the mid band
          // out of magenta — gold lerped straight to blue passes through a
          // dirty pink because red is still high while green and blue climb.
          // It travels with azimuth too: at full strength on the cool side it
          // is brighter than the horizon beneath it, which would put a bright
          // band at mid elevation exactly where the sky should be settling.
          vec3 midC = mix(mix(uHorizonCoolColor, uMidColor, 0.30), uMidColor, sunSide);
          float t = pow(smoothstep(0.0, 0.60, up), 1.30);
          vec3 col = mix(horizon, midC, smoothstep(0.0, 0.46, t));
          col = mix(col, uTopColor, smoothstep(0.34, 1.0, t));
          // dust haze band hugging the horizon
          col = mix(col, haze, exp(-up * 8.5) * 0.9);

          // Belt of Venus: faint warm-pink band low in the anti-sun sky.
          // (squared by multiply, not pow: pow() is undefined for a negative
          // base in GLSL and this one goes negative below 0.10 elevation)
          float bt = (up - 0.10) * 9.0;
          col += uBeltColor * exp(-bt * bt) * (1.0 - sunSide) * 0.10;

          // Mie-ish forward scatter around the sun + golden horizon glow sun-side
          float g1 = pow(max(cosS, 0.0), 6.0);
          float g2 = pow(max(cosS, 0.0), 40.0);
          col += uSunColor * (g1 * 0.20 + g2 * 0.50);
          col += uHazeColor * pow(max(cosS, 0.0), 2.5) * exp(-up * 5.0) * 0.48;

          // ---- clouds: low golden streaks + high cirrus (layered FBM) ----
          float streak = 0.0, cirrus = 0.0;
          if (y > 0.006) {
            vec2 pLow = d.xz / (y + 0.09) + vec2(uTime * 0.006, uTime * 0.0022);
            float nLow = fbm(pLow * vec2(0.55, 1.9));
            float mLow = smoothstep(0.010, 0.07, y) * (1.0 - smoothstep(0.30, 0.62, y));
            streak = smoothstep(0.47, 0.78, nLow) * mLow;

            vec2 pHi = d.xz / (y + 0.28) + vec2(-uTime * 0.0035, uTime * 0.0015);
            float nHi = fbm(pHi * vec2(2.6, 0.9) + 7.3);
            cirrus = smoothstep(0.56, 0.86, nHi) * smoothstep(0.14, 0.42, y) * 0.5;
          }
          vec3 streakCol = mix(uCloudShadowColor, uSunColor * 1.35,
                               min(pow(max(cosS, 0.0), 2.0) * 0.85 + 0.1, 1.0));
          col = mix(col, streakCol, streak * 0.7);
          vec3 cirrusCol = mix(vec3(0.98, 0.93, 0.86), uSunColor, 0.35);
          // Structure, not a veil. At 0.16 with a 0.72 threshold nothing
          // resolved at all and the sky was a bare ramp over 40% of the frame;
          // at 0.45 with a lower threshold the wisps actually read as cloud.
          col = mix(col, cirrusCol, cirrus * 0.45);

          // Sun disc: widened from 0.6 to ~1.0 degrees. The bloom pass smears
          // anything narrower into a structureless veil with no core, which is
          // why there was no readable light source anywhere in frame.
          float disc = smoothstep(0.99900, 0.99975, cosS);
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
  // Aerial perspective. Five things matter: (1) the fog colour is derived from
  // the SAME horizon/haze uniforms the sky shader renders, so distant ground
  // dissolves into the sky instead of stepping against it by 80 luminance;
  // (2) density is height-attenuated so haze pools low and thins with altitude;
  // (3) it is warm looking into the sun and cool looking away, which is most of
  // the depth read.
  // (4) the fog colour has to be as BRIGHT as the sky it dissolves into, not
  // merely the same hue. The sky shader adds Mie forward-scatter and a haze
  // glow on top of the horizon/haze mix, so a plain lerp of the two uniforms
  // landed ~35 luma UNDER the sky at the same elevation and distant geometry
  // could never converge no matter how thick the fog got — the skyline stepped
  // against the sky by ~60 luma instead of dissolving into it. So the fog
  // endpoints are now EVALUATED from the same mix the shader runs, warm and
  // cool ends separately, and cannot drift.
  // (5) FOG_H had to go up because at 15m the haze collapsed to half density
  // the moment the camera left the ground, which is exactly when the skyline
  // is in frame.
  const FOG_H = 42.0 // e-folding height of the haze layer, metres
  const FOG_Y0 = 6.0 // below this the haze is at full density

  // Evaluate the SAME horizon/haze mix the sky fragment shader runs, at ~2
  // degrees elevation, for the anti-sun and sun-facing azimuths. Hand-picking
  // a fog colour is what let the two drift 35 luma apart; deriving it means
  // they cannot. `sunSide` is the shader's azimuthal blend factor.
  const lerpC = (a, b, t) => a.clone().lerp(b, t)
  const goldC = uniforms.uHorizonColor.value
  const coolC = uniforms.uHorizonCoolColor.value
  const hazeC = uniforms.uHazeColor.value
  const skyAtHorizon = (sunSide) => lerpC(
    lerpC(coolC, goldC, sunSide),                                  // base gradient
    lerpC(lerpC(coolC, hazeC, 0.18), hazeC, sunSide),              // dust haze band
    0.76)                                                          // exp(-up*8.5)*0.9 at 2 deg
  const fogCool = skyAtHorizon(0.10)
  // Looking into the sun the shader also adds Mie forward scatter and the
  // horizon glow on top. That extra scatter is precisely what the old flat fog
  // colour was missing, and why the skyline stepped instead of dissolving.
  const fogWarm = skyAtHorizon(1.0)
    .add(uniforms.uSunColor.value.clone().multiplyScalar(0.19))
    .add(hazeC.clone().multiplyScalar(0.40))

  const fogBase = fogCool
  scene.fog = new THREE.FogExp2(0x000000, 0.0090)
  scene.fog.color.copy(fogBase)

  {
    // Per-channel tint ratios, baked as constants: the sun never moves in this
    // map, so none of this needs a per-frame uniform (and built-in materials
    // have no hook to receive one anyway).
    const warm = fogWarm
    const cool = fogCool
    const v3 = (c) => `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`
    const ratio = (c) => `vec3(${(c.r / fogBase.r).toFixed(4)}, ` +
      `${(c.g / fogBase.g).toFixed(4)}, ${(c.b / fogBase.b).toFixed(4)})`
    const SUN = v3({ r: sunDir.x, g: sunDir.y, b: sunDir.z })
    // Ground-plane projection of a world point along the sun direction, so the
    // cloud-shadow mask is consistent between the sand and the walls standing
    // on it (a shadow that slid as it climbed a wall would read as a texture).
    const SHEAR = `vec2(${(sunDir.x / sunDir.y).toFixed(4)}, ${(sunDir.z / sunDir.y).toFixed(4)})`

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
  float ashHash12( vec2 p ) {
    vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
    p3 += dot( p3, p3.yzx + 33.33 );
    return fract( ( p3.x + p3.y ) * p3.z );
  }
  float ashVnoise( vec2 p ) {
    vec2 i = floor( p ), f = fract( p );
    f = f * f * ( 3.0 - 2.0 * f );
    return mix(
      mix( ashHash12( i ), ashHash12( i + vec2( 1.0, 0.0 ) ), f.x ),
      mix( ashHash12( i + vec2( 0.0, 1.0 ) ), ashHash12( i + vec2( 1.0, 1.0 ) ), f.x ),
      f.y );
  }
#endif`

    // viewMatrix is rigid, so its inverse rotation is its transpose and
    // `v * mat3(viewMatrix)` reconstructs the world offset with no inverse().
    //
    // This chunk also carries the cloud-shadow breakup. It is the only hook
    // that sees a world position in every built-in material, and a multiply on
    // the shaded colour is a fair stand-in for occluding the key: the ground
    // was measuring 9 levels of standard deviation over a 460x180 patch — sand
    // with no light breakup at all, which is most of why it read as painted
    // vinyl. The mask is projected onto the ground plane along the sun so it
    // stays put as it climbs a wall, and runs before the fog mix so distant
    // geometry is not double-darkened once aerial perspective has taken over.
    THREE.ShaderChunk.fog_fragment = /* glsl */`
#ifdef USE_FOG
  vec3 fogRay = vFogViewPos * mat3( viewMatrix );
  float fogDist = length( fogRay );
  vec3 fogDir = fogRay / max( fogDist, 1e-4 );
  vec3 fogWorld = cameraPosition + fogRay;
  float fogWorldY = fogWorld.y;

  vec2 cloudP = ( fogWorld.xz - fogWorld.y * ${SHEAR} ) * 0.026;
  float cloudN = 0.5 * ashVnoise( cloudP ) + 0.25 * ashVnoise( cloudP * 2.17 + 11.3 );
  float cloudShadow = mix( 0.64, 1.0, smoothstep( 0.24, 0.54, cloudN ) );
  gl_FragColor.rgb *= cloudShadow;

  float fogH = 0.5 * ( exp( -max( cameraPosition.y - ${FOG_Y0.toFixed(1)}, 0.0 ) * ${(1 / FOG_H).toFixed(5)} )
                     + exp( -max( fogWorldY        - ${FOG_Y0.toFixed(1)}, 0.0 ) * ${(1 / FOG_H).toFixed(5)} ) );

  #ifdef FOG_EXP2
    float fogD = fogDensity * fogH * fogDist;
    float fogFactor = 1.0 - exp( - fogD * fogD );
  #else
    float fogFactor = smoothstep( fogNear, fogFar, vFogDepth ) * fogH;
  #endif

  // distance kills chroma as well as contrast, or far buildings keep their own
  // albedo and sit in FRONT of the sky instead of inside it
  float fogGrey = dot( gl_FragColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, vec3( fogGrey ), fogFactor * 0.35 );

  float fogSun = pow( max( dot( fogDir, ${SUN} ), 0.0 ), 1.6 );
  vec3 fogTint = mix( ${ratio(cool)}, ${ratio(warm)}, fogSun );
  gl_FragColor.rgb = mix( gl_FragColor.rgb, fogColor * fogTint, fogFactor );
#endif`
  }

  // -------------------------------------------------------- hemisphere fill
  // Cool sky fill against the warm key. Weaker still now that the PMREM probe
  // in lighting.js actually bakes the sky (it was baking a flat brown dome, so
  // this had to carry all of the hue direction on its own). The ground colour
  // is near-NEUTRAL rather than the old #c2925e: with five warm sources
  // stacked, every frame measured 0.48-0.68 mean chroma and contained exactly
  // two hues. Warm only reads as warm next to something that isn't.
  const hemi = new THREE.HemisphereLight('#8eb3de', '#9a8f84', 0.22)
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
  //
  // The previous version read as sensor dust, not smoke, and for a specific
  // reason: 26 sprites per column at 0.34 alpha each meant every individual
  // particle was resolvable, and each one was a mathematically perfect radial
  // gradient — a smooth circle. Worse, its colour was a dark grey that was
  // DARKER than the sky at every elevation, which is precisely what a dirty
  // sensor looks like. Three changes fix it: many more, much fainter sprites
  // so no single blob is countable; per-particle rotated value noise over
  // gl_PointCoord so the silhouette is ragged instead of circular; and real
  // lighting, so the sun-facing body goes bright cream and only the dense core
  // stays grey. Distant golden-hour smoke is brighter than the sky, not darker.
  const smoke = (() => {
    const origins = [[-58, 0, -88], [46, 0, -112], [88, 0, -44]]
    const PER = 70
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
        uSunDir: uniforms.uSunDir,
        uFogColor: { value: scene.fog.color },
        uFogDensity: { value: scene.fog.density },
      },
      vertexShader: /* glsl */`
        uniform float uTime, uScale, uFogDensity;
        uniform vec3 uSunDir;
        attribute float aSeed;
        varying float vLife, vFogF, vAlpha, vSun, vRot;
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
          gl_PointSize = min(uScale * (3.4 + life * 13.0) / dist, 240.0);
          vLife = life;
          vRot = aSeed * 6.2831;
          // sun-facing term: >0 when the smoke is between the camera and the
          // sun (backlit, hot rim), <0 when the sun is behind the camera
          // (front-lit, bright body)
          vSun = dot(normalize(world - cameraPosition), normalize(uSunDir));
          // Thin and ragged at the top: the column should dissipate, and the
          // old height term made the TOPS fade least, so they stood out most.
          float top = 1.0 - smoothstep(16.0, 36.0, world.y);
          vAlpha = smoothstep(0.0, 0.12, life) * (1.0 - smoothstep(0.45, 1.0, life))
                 * (0.35 + 0.65 * top);
          // same height-attenuated haze the world fog uses, or the columns
          // (which rise 36m at ~100m out) would be erased by the denser fog
          float hf = 0.5 * (exp(-max(cameraPosition.y - 6.0, 0.0) / 42.0)
                          + exp(-max(world.y - 6.0, 0.0) / 42.0));
          float fd = uFogDensity * hf * dist;
          vFogF = 1.0 - exp(-fd * fd);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */`
        uniform vec3 uFogColor;
        varying float vLife, vFogF, vAlpha, vSun, vRot;

        float sHash(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        float sNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          return mix(mix(sHash(i), sHash(i + vec2(1.0, 0.0)), f.x),
                     mix(sHash(i + vec2(0.0, 1.0)), sHash(i + vec2(1.0, 1.0)), f.x), f.y);
        }

        void main() {
          // per-particle rotation, so no two sprites share a silhouette
          vec2 q = gl_PointCoord - 0.5;
          float cr = cos(vRot), sr = sin(vRot);
          vec2 rq = vec2(q.x * cr - q.y * sr, q.x * sr + q.y * cr);
          float d = length(q);

          // ragged edge: two octaves of value noise eating into the falloff
          float n = sNoise(rq * 5.5 + vRot) * 0.62 + sNoise(rq * 12.0 - vRot) * 0.38;
          float edge = smoothstep(0.50, 0.06, d + (n - 0.5) * 0.30);
          float a = edge * vAlpha * 0.095;

          // lighting: front-lit body toward cream, forward-scatter rim when
          // backlit, dense grey only in the core of a fresh puff
          float front = 0.5 - 0.5 * vSun;
          float back = pow(max(vSun, 0.0), 3.0);
          float rim = smoothstep(0.06, 0.44, d);
          // tuned so lit SPANS its range rather than saturating: these
          // columns sit anti-sun from the arena, so front is ~0.9 there and a
          // heavier front term would clamp the whole sprite to flat cream and
          // trade one uniform blob for another
          float lit = clamp(0.10 + 0.55 * front + 0.45 * back * rim
                            + 0.22 * vLife + 0.18 * rim, 0.0, 1.0);
          vec3 core = vec3(0.26, 0.22, 0.19);
          vec3 bright = vec3(1.22, 1.00, 0.76);
          vec3 col = mix(core, bright, lit);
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
