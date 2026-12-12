// Boot shim: index.html loads this tiny module first. It checks for WebGL 2,
// gives the browser one frame to paint the #boot overlay, then imports the
// game (procedural texture generation and shader compiles block the main
// thread for a few seconds on slower machines). On success the overlay fades
// out once real frames are on screen; on failure it explains what went wrong
// instead of leaving a blank dark page.
const boot = document.getElementById('boot')

function fail(html) {
  boot.classList.add('failed')
  const msg = document.createElement('div')
  msg.className = 'err'
  msg.innerHTML = html
  boot.appendChild(msg)
}

function hasWebGL2() {
  try {
    const c = document.createElement('canvas')
    return !!(window.WebGL2RenderingContext && c.getContext('webgl2'))
  } catch (e) {
    return false
  }
}

const nextFrame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)))

if (!hasWebGL2()) {
  fail('YOUR BROWSER OR GRAPHICS DRIVER DOES NOT PROVIDE WEBGL 2, WHICH ASHFALL NEEDS.<br><br>' +
    'TRY A CURRENT CHROME, EDGE, FIREFOX OR SAFARI, AND CHECK THAT HARDWARE ACCELERATION IS ' +
    'TURNED ON IN THE BROWSER SETTINGS.')
} else {
  nextFrame()
    .then(() => import('./main.js'))
    .then(nextFrame)
    .then(nextFrame)
    .then(() => {
      boot.classList.add('done')
      setTimeout(() => boot.remove(), 600)
    })
    .catch((err) => {
      console.error(err)
      fail('ASHFALL FAILED TO START.<br><br>' +
        'RELOAD THE PAGE TO TRY AGAIN. IF IT KEEPS HAPPENING, YOUR GRAPHICS DRIVER MAY BE ' +
        'BLOCKING WEBGL.<br><br><span style="opacity:.6">' +
        String(err && err.message || err).replace(/[<>&]/g, '') + '</span>')
    })
}
