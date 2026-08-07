# ASHFALL

A cinematic browser first-person shooter in the style of a modern Call of Duty
campaign — built entirely with **Three.js**, zero downloaded assets. Every
texture is generated procedurally in-browser, every sound is synthesized with
WebAudio, and the whole game ships as a static Vite build.

**Play:** deploy link in the repo description · **Engine:** Three.js r185 ·
**Install size:** ~150KB gzipped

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
