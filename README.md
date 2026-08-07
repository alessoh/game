# ASHFALL

A cinematic browser first-person shooter in the style of a modern Call of Duty
campaign — built entirely with **Three.js**, zero downloaded assets. Every
texture is generated procedurally in-browser, every sound is synthesized with
WebAudio, and the whole game ships as a static Vite build.

**Play:** [ashfall-fps.vercel.app](https://ashfall-fps.vercel.app) ·
**Engine:** Three.js r185 · **Bundle:** ~247KB gzipped

> **Note:** the Vercel project currently has *Vercel Authentication* enabled, so
> the link asks for a login. Turn it off at **Vercel → project `ashfall` →
> Settings → Deployment Protection → Vercel Authentication → Disabled** to make
> it publicly playable.

## The game

Golden-hour desert compound. Waves of hostile contacts. Classic arena-survival
FPS loop with modern-military feel:

- Full FPS controller — sprint, tactical slide, crouch, jump, ADS, head-bob,
  recoil, health regen
- Suppressed AR viewmodel with procedural reload/fire/sprint animation and a
  functional red-dot sight
- Squad-based enemy AI: cover movement, flanking, burst fire, hit reactions,
  staged death animations
- Cinematic rendering: ACES tonemapping, HDR bloom, film grade, FXAA,
  atmospheric dust, dynamic 4K shadows
- CoD-style HUD: compass tape, radar, hitmarkers, kill feed, damage direction,
  wave banners
- Layered synthesized audio: gunshots with street-echo convolution, bullet
  whip-bys, positional enemy fire, ambient wind
- **Gemini-powered mission briefings** (optional): a Vercel serverless function
  asks Google Gemini for fresh radio chatter each wave; falls back to canned
  lines offline

## Controls

| Input | Action |
|---|---|
| WASD | Move |
| Shift | Sprint |
| Ctrl / C (while sprinting) | Slide / crouch |
| Space | Jump |
| Mouse 1 | Fire |
| Mouse 2 | Aim down sight |
| R | Reload |
| Esc | Pause |

## Development

```bash
npm install
npm run dev      # dev server on :5173
npm run build    # static build to dist/
```

Optional Gemini briefings: set `GEMINI_API_KEY` (and optionally
`GEMINI_MODEL`) in your Vercel project environment.

`?photo=1` starts the game in photo mode and exposes `window.__photo`
(camera placement, frozen enemy spawns, JPEG capture) — used for automated
visual QA.

## Architecture

Small hand-rolled module system around a shared context `G` — see
[CONTRACT.md](CONTRACT.md). Renderer, world, player, AI, FX, audio, and UI are
isolated modules communicating only through events, which let the codebase be
built and iterated by parallel AI agents without merge conflicts.

## How it was built

Every subsystem was written by a parallel AI agent working against the frozen
module contract, then put through repeated rounds of adversarial visual review:
harsh "art director" critic agents graded 1600×900 in-engine frames against
modern Call of Duty campaign stills, and fixer agents applied their punch lists.

The critics were genuinely useful because they measured rather than vibed. The
most valuable finding of the whole project came from one of them: the colour
grade was clamping to `[0,1]` *before* its additive warm tinting, which pinned
the red channel across 13–38% of every frame. That single-channel blowout — not
the textures, which everyone had blamed — was why sand and sky read as flat
plastic.

Final critic scores on the last reviewed round were **3.5 / 4 / 3 out of 10**
against a CoD reference, and their verdict was unanimous that a real Call of
Duty frame wins a blind comparison. Substantial work landed after those scores
(the grade shoulder, the sky IBL probe, the environment detail pass, character
bulk), but the honest summary stands: this is a strong browser FPS, not a
$300M console production, and it does not clear that bar.

## Credits

Built with [Claude Code](https://claude.com/claude-code). No third-party art,
audio, or model assets — `three` is the only runtime dependency.
