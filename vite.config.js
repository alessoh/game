import { defineConfig } from 'vite'

// `--mode artifact` (npm run build:artifact) builds the self-contained copy
// published as a Claude artifact. It adds the page's search description and
// switches off the /api/briefing call (see src/core/briefing.js). The default
// build used by Vercel is unaffected.
const artifactMeta = {
  name: 'artifact-meta',
  transformIndexHtml: (html) => html.replace('</title>', '</title>\n  <meta name="claude:search" content="ASHFALL is a first-person shooter that runs in the browser. You hold a ruined desert compound against waves of enemy soldiers with a rifle, moving with WASD and aiming with the mouse. It has a dusty, cinematic dawn look with a military HUD, in the style of arcade wave-survival shooters." />'),
}

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: mode === 'artifact' ? [artifactMeta] : [],
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1500,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
}))
