import * as THREE from 'three'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js'
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js'
import { FXAAShader } from 'three/addons/shaders/FXAAShader.js'

// Final grade: vignette, film grain, subtle chromatic aberration, warm grade.
const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uVignette: { value: 0.42 },
    uGrain: { value: 0.035 },
    uCA: { value: 0.0016 },
    uSaturation: { value: 1.06 },
    uWarmth: { value: 0.03 },
    uContrast: { value: 1.04 },
    uDamage: { value: 0 }, // 0..1 red pulse when player is hurt
  },
  vertexShader: /* glsl */`
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse;
    uniform float uTime, uVignette, uGrain, uCA, uSaturation, uWarmth, uContrast, uDamage;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
    }

    void main() {
      vec2 uv = vUv;
      vec2 c = uv - 0.5;
      float r2 = dot(c, c);

      // chromatic aberration, stronger at edges
      float ca = uCA * (0.5 + 2.0 * r2);
      vec3 col;
      col.r = texture2D(tDiffuse, uv + c * ca).r;
      col.g = texture2D(tDiffuse, uv).g;
      col.b = texture2D(tDiffuse, uv - c * ca).b;

      // contrast + saturation + warmth
      col = (col - 0.5) * uContrast + 0.5;
      float l = dot(col, vec3(0.299, 0.587, 0.114));
      col = mix(vec3(l), col, uSaturation);
      col.r += uWarmth * l;
      col.b -= uWarmth * 0.7 * l;

      // vignette
      float vig = 1.0 - uVignette * smoothstep(0.12, 0.62, r2);
      col *= vig;

      // damage pulse: red edges
      col = mix(col, vec3(0.45, 0.02, 0.02), uDamage * smoothstep(0.05, 0.5, r2));

      // film grain
      float g = (hash(uv * vec2(1920.0, 1080.0) + fract(uTime) * 43.0) - 0.5) * uGrain;
      col += g;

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

  const worldPass = new RenderPass(scene, camera)
  composer.addPass(worldPass)

  // Weapon overlay: render on top of world, fresh depth, keep color.
  const vmPass = new RenderPass(vmScene, vmCamera)
  vmPass.clear = false
  vmPass.clearDepth = true
  composer.addPass(vmPass)

  const bloom = new UnrealBloomPass(size, 0.32, 0.6, 0.92)
  composer.addPass(bloom)

  const grade = new ShaderPass(GradeShader)
  composer.addPass(grade)

  const fxaa = new ShaderPass(FXAAShader)
  const setFxaaRes = () => {
    const pr = renderer.getPixelRatio()
    fxaa.material.uniforms.resolution.value.set(
      1 / (window.innerWidth * pr), 1 / (window.innerHeight * pr))
  }
  setFxaaRes()
  composer.addPass(fxaa)

  G.events.on('resize', ({ w, h }) => {
    composer.setSize(w, h)
    setFxaaRes()
  })

  let damage = 0
  G.events.on('playerHit', () => { damage = Math.min(1, damage + 0.55) })

  G.composer = composer
  G.postfx = { bloom, grade }

  return {
    update(dt) {
      grade.uniforms.uTime.value = G.time
      damage = Math.max(0, damage - dt * 1.6)
      const healthFrac = G.player ? Math.max(0, Math.min(1, G.player.health / 100)) : 1
      const lowHealth = (1 - healthFrac) * 0.5
      grade.uniforms.uDamage.value = Math.min(1, damage + lowHealth * lowHealth)
    },
    render() { composer.render() },
  }
}
