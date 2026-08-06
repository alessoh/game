import * as THREE from 'three'

// Sky dome, fog, ambient. Golden-hour desert look.
export function initSky(G) {
  const { scene } = G

  const uniforms = {
    uTopColor: { value: new THREE.Color('#3f6fa8') },
    uHorizonColor: { value: new THREE.Color('#e8b06a') },
    uSunDir: { value: new THREE.Vector3(0.5, 0.35, -0.6).normalize() },
    uSunColor: { value: new THREE.Color('#fff3d6') },
  }
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(700, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms,
      vertexShader: /* glsl */`
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */`
        uniform vec3 uTopColor, uHorizonColor, uSunDir, uSunColor;
        varying vec3 vDir;
        void main() {
          float h = clamp(vDir.y, 0.0, 1.0);
          vec3 col = mix(uHorizonColor, uTopColor, pow(h, 0.55));
          float sunAmt = max(dot(normalize(vDir), normalize(uSunDir)), 0.0);
          col += uSunColor * (pow(sunAmt, 350.0) * 3.0 + pow(sunAmt, 24.0) * 0.35);
          gl_FragColor = vec4(col, 1.0);
        }`,
    }))
  scene.add(sky)

  scene.fog = new THREE.FogExp2('#c9a271', 0.0055)

  const hemi = new THREE.HemisphereLight('#9db6d8', '#8a6f4d', 0.55)
  scene.add(hemi)

  G.sky = { uniforms, sunDir: uniforms.uSunDir.value }
  return { update() {} }
}
