// Vercel serverless function: a terse radio briefing for each wave, written by
// Claude Haiku 5.5. Optional: without ANTHROPIC_API_KEY (local dev, keyless
// deploys) it answers { briefing: null } and the game uses its canned lines.
//
// Abuse / cost controls, in order of strength:
//   1. Only ?wave=1..50 is accepted and nothing else, so the CDN cache below
//      has at most 50 keys. Responses are cached at the edge for 5 minutes, so
//      the model is called at most ~50 times per 5 minutes however many
//      players (or scripts) hit the endpoint.
//   2. Cross-site browser calls are refused (Sec-Fetch-Site / Origin check);
//      the old Access-Control-Allow-Origin: * let any website spend the key.
//   3. A best-effort per-IP limit inside each warm function instance.
//   4. The key travels in a request header (set by the Anthropic SDK), never in a
//      URL that can land in logs; the old Gemini call put it in the query.
// For a hard global limit, add a Vercel Firewall rate-limit rule on /api/briefing.
import Anthropic from '@anthropic-ai/sdk'

const MODEL = 'claude-haiku-5-5'
const MAX_WAVE = 50

const SYSTEM = 'You write radio chatter for ASHFALL, a military first-person shooter set in a ' +
  'golden-hour desert compound called Sector 7. The player is callsign REAPER 2-1; mission control ' +
  'is OVERLORD. Reply with the briefing text only: two terse, gritty sentences, at most 40 words, ' +
  'no emoji, no quotation marks, no stage directions. Vary the flavour between intel chatter, ' +
  'weather and enemy movement, and let the tension rise with the wave number.'

// best-effort, per warm instance: 30 uncached requests per IP per 10 minutes
const WINDOW_MS = 10 * 60 * 1000
const PER_IP = 30
const hits = new Map()
function limited(ip) {
  const now = Date.now()
  const rec = hits.get(ip)
  if (!rec || now - rec.t > WINDOW_MS) { hits.set(ip, { t: now, n: 1 }); return false }
  rec.n++
  if (hits.size > 5000) hits.clear() // never grow without bound
  return rec.n > PER_IP
}

function sameSite(req) {
  const site = req.headers['sec-fetch-site']
  if (site) return site === 'same-origin' || site === 'none'
  const origin = req.headers.origin
  if (!origin) return true // non-browser client: covered by the cache + limits
  try {
    const allowed = (process.env.BRIEFING_ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)
    const host = new URL(origin).host
    return host === req.headers.host || allowed.includes(origin)
  } catch { return false }
}

let client = null

export default async function handler(req, res) {
  res.setHeader('Vary', 'Origin')
  const send = (status, body, cache) => {
    res.setHeader('Cache-Control', cache || 'no-store')
    res.status(status).json(body)
  }

  if (req.method !== 'GET') return send(405, { error: 'method not allowed' })
  if (!sameSite(req)) return send(403, { error: 'forbidden' })

  const keys = Object.keys(req.query || {})
  const wave = Number.parseInt(req.query?.wave, 10)
  if (keys.length !== 1 || keys[0] !== 'wave' || !(wave >= 1 && wave <= MAX_WAVE) ||
      String(wave) !== String(req.query.wave)) {
    return send(400, { error: 'expected ?wave=1..50' })
  }

  // No key configured: the game falls back to canned lines. Cache briefly so
  // a keyless deploy does not spin up a function per request.
  if (!process.env.ANTHROPIC_API_KEY) {
    return send(200, { briefing: null, source: 'fallback' }, 'public, s-maxage=60')
  }

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown'
  if (limited(ip)) return send(429, { briefing: null, source: 'rate-limited' })

  client ??= new Anthropic({ timeout: 8000, maxRetries: 1 })
  try {
    const msg = await client.messages.create({
      model: MODEL,
      max_tokens: 1024,
      output_config: { effort: 'low' },
      system: SYSTEM,
      messages: [{ role: 'user', content: `Briefing for wave ${wave}.` }],
    })
    if (msg.stop_reason === 'refusal') {
      return send(200, { briefing: null, source: 'fallback' }, 'public, s-maxage=60')
    }
    const text = msg.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join(' ')
      .replace(/["“”]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 240)
    if (!text) return send(200, { briefing: null, source: 'fallback' }, 'public, s-maxage=60')
    // each wave's line is shared at the edge for 5 minutes
    return send(200, { briefing: text, source: 'claude' },
      'public, s-maxage=300, stale-while-revalidate=600')
  } catch (err) {
    // log the class and status only; never the request or key
    if (err instanceof Anthropic.RateLimitError) console.error('briefing: rate limited by API')
    else if (err instanceof Anthropic.AuthenticationError) console.error('briefing: bad ANTHROPIC_API_KEY')
    else if (err instanceof Anthropic.APIConnectionError) console.error('briefing: connection error/timeout')
    else if (err instanceof Anthropic.APIError) console.error('briefing: API error', err.status)
    else console.error('briefing: unexpected error', err?.name)
    return send(200, { briefing: null, source: 'fallback' })
  }
}
