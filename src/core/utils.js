// Shared math / random helpers.
export const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
export const lerp = (a, b, t) => a + (b - a) * t
// Frame-rate independent exponential smoothing. lambda ~ 8-20 feels snappy.
export const damp = (cur, target, lambda, dt) => lerp(cur, target, 1 - Math.exp(-lambda * dt))
export const randRange = (a, b) => a + Math.random() * (b - a)
export const degToRad = (d) => d * Math.PI / 180

// Deterministic RNG for repeatable map/scatter generation.
export function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// Field of view. Players think in horizontal FOV ("90-110" in every shooter's
// settings menu); three.js PerspectiveCamera.fov is VERTICAL. The setting is
// defined as horizontal FOV on a 16:9 screen, so the vertical value is the same
// on every display and wider screens simply see more (Hor+).
const FOV_REF_ASPECT = 16 / 9
export const hfovToVfov = (h, aspect = FOV_REF_ASPECT) =>
  2 * Math.atan(Math.tan(h * Math.PI / 360) / aspect) * 180 / Math.PI
export const vfovToHfov = (v, aspect = FOV_REF_ASPECT) =>
  2 * Math.atan(Math.tan(v * Math.PI / 360) * aspect) * 180 / Math.PI
