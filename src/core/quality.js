import * as THREE from 'three'

// Quality presets. The settings menu has offered LOW / MEDIUM / HIGH since the
// first build but nothing read G.settings.quality, so every machine ran the
// full pipeline. Measured at wave 1 (6 soldiers, 1280x720): 341 draw calls per
// frame on HIGH, of which GTAO's normal pre-pass is ~150 and the sun shadow
// pass ~125. The presets trade those first, then resolution.
export const PRESETS = {
  high:   { pixelRatio: 2,   msaa: 4, gtao: true,  shadow: 4096, bloom: true,  glare: true },
  medium: { pixelRatio: 1.5, msaa: 4, gtao: false, shadow: 2048, bloom: true,  glare: true },
  low:    { pixelRatio: 1,   msaa: 0, gtao: false, shadow: 1024, bloom: false, glare: false },
}

export function initQuality(G) {
  const size = new THREE.Vector2()

  function apply(name) {
    const q = PRESETS[name] || PRESETS.high
    const r = G.renderer
    const pr = Math.min(window.devicePixelRatio || 1, q.pixelRatio)
    if (r.getPixelRatio() !== pr) {
      r.setPixelRatio(pr)
      G.composer.setPixelRatio(pr)
    }

    // multisampling lives on the composer's ping-pong targets
    for (const t of [G.composer.renderTarget1, G.composer.renderTarget2]) {
      if (t.samples !== q.msaa) { t.samples = q.msaa; t.dispose() }
    }

    G.postfx.gtao.enabled = q.gtao
    G.postfx.bloom.enabled = q.bloom
    G.postfx.glareAllowed = q.glare

    const sh = G.sun?.shadow
    if (sh && sh.mapSize.x !== q.shadow) {
      sh.mapSize.set(q.shadow, q.shadow)
      if (sh.map) { sh.map.dispose(); sh.map = null }
    }

    // re-run the resize path so every pass picks up the new pixel ratio
    r.getSize(size)
    G.events.emit('resize', { w: size.x, h: size.y })
  }

  apply(G.settings.quality)
  G.events.on('qualityChange', ({ quality }) => apply(quality))
  return { update() {} }
}
