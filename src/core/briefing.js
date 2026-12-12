// Mission briefing text: tries the Claude-backed /api/briefing endpoint,
// falls back to canned lines offline / keyless. Consumed via
// G.getBriefing(wave) -> Promise<string>.
const CANNED = [
  'REAPER 2-1, SECTOR 7 IS HOT. HOSTILE CONTACTS CONVERGING ON YOUR POSITION FROM THE NORTH WALL. WEAPONS FREE.',
  'OVERLORD COPIES. DUST STORM INBOUND FROM THE RIDGE — VISIBILITY DROPPING. CLEAR THE COMPOUND BEFORE IT HITS.',
  'INTEL REPORTS A SECOND WAVE STAGING BEHIND THE RUINED BLOCK. WATCH YOUR FLANKS, REAPER.',
  'THEY KNOW YOU ARE HERE, 2-1. EXPECT COORDINATED PUSHES THROUGH THE MAIN STREET. GOOD HUNTING.',
  'LAST TRANSMISSION FROM SECTOR 7 WENT DARK AT DAWN. YOU ARE THE RESPONSE. ELIMINATE ALL HOSTILES.',
]

export function initBriefing(G) {
  const cache = new Map() // wave -> Promise<string>, one request per wave per session
  G.getBriefing = (wave = 1) => {
    wave = Math.max(1, Math.min(50, wave | 0))
    if (!cache.has(wave)) cache.set(wave, fetchBriefing(wave))
    return cache.get(wave)
  }
  async function fetchBriefing(wave) {
    try {
      const ctl = new AbortController()
      const t = setTimeout(() => ctl.abort(), 2500)
      const r = await fetch(`/api/briefing?wave=${wave}`, { signal: ctl.signal })
      clearTimeout(t)
      if (r.ok) {
        const { briefing } = await r.json()
        if (briefing) return briefing
      }
    } catch { /* offline or keyless — fall through */ }
    return CANNED[(wave - 1) % CANNED.length]
  }
  // waves 2+: a fresh radio line as each wave starts (wave 1 is read on the
  // deploy screen by menus.js). HUD displays it via the 'radio' event.
  G.events.on('waveStart', ({ n }) => {
    if (n < 2) return
    G.getBriefing(n).then((text) => {
      if (G.state === 'playing' && G.run?.wave === n) G.events.emit('radio', { text })
    })
  })
  return { update() {} }
}
