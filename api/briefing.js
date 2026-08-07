// Vercel serverless function: generates a dynamic mission briefing with
// Google Gemini. Optional — the game falls back to canned briefings when no
// GEMINI_API_KEY is configured, so local dev and keyless deploys still work.
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Cache-Control', 'no-store')

  const key = process.env.GEMINI_API_KEY
  if (!key) {
    res.status(200).json({ briefing: null, source: 'fallback' })
    return
  }

  const wave = Math.max(1, Math.min(50, parseInt(req.query?.wave, 10) || 1))
  const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash'

  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contents: [{
            parts: [{
              text: `You are the mission control AI for ASHFALL, a military FPS set in a golden-hour desert compound ("Sector 7"). Write a terse, gritty 2-sentence radio briefing for the player ("Reaper 2-1") about to face wave ${wave} of hostile contacts. No emoji, no quotes, max 40 words, all-caps callsigns. Vary the flavor: intel chatter, weather, enemy movement.`,
            }],
          }],
          generationConfig: { temperature: 1.1, maxOutputTokens: 100 },
        }),
      })
    if (!r.ok) throw new Error('gemini http ' + r.status)
    const data = await r.json()
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim()
    res.status(200).json({ briefing: text || null, source: text ? 'gemini' : 'fallback' })
  } catch {
    res.status(200).json({ briefing: null, source: 'fallback' })
  }
}
