// Mission briefing text: tries the Gemini-backed /api/briefing endpoint,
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
  G.getBriefing = async (wave = 1) => {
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
  return { update() {} }
}
