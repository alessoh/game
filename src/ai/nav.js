// Grid navigation for enemy soldiers.
//
// Built once from G.world.colliders (the same AABBs the player collides with):
// every box taller than knee height is rasterised into a walkability grid,
// inflated by the soldier radius. Paths come from A* (8-connected, no corner
// cutting) and are then string-pulled with grid line-of-sight checks, so a
// soldier walks straight lines between the few corners it actually needs.
//
// Before this, soldiers steered straight at their goal and tried four fixed
// feeler angles when blocked; if none was open they stopped, which pinned
// flankers and chasers against buildings.

const CELL = 0.75        // metres per cell
const RADIUS = 0.35      // soldier radius (matches blockedAt's inflation)
const MIN_H = 0.6        // boxes lower than this are stepped over / ignored
const MAX_EXPAND = 6000  // A* node budget per query

export function createNav(colliders, bound) {
  const n = Math.ceil((bound * 2) / CELL)
  const blocked = new Uint8Array(n * n)
  const toCell = (v) => Math.floor((v + bound) / CELL)
  const toWorld = (i) => -bound + (i + 0.5) * CELL
  const inGrid = (x, z) => x >= 0 && z >= 0 && x < n && z < n
  const idx = (x, z) => z * n + x

  for (const c of colliders) {
    if (c.max.y < MIN_H) continue
    const x0 = Math.max(0, toCell(c.min.x - RADIUS)), x1 = Math.min(n - 1, toCell(c.max.x + RADIUS))
    const z0 = Math.max(0, toCell(c.min.z - RADIUS)), z1 = Math.min(n - 1, toCell(c.max.z + RADIUS))
    for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) blocked[idx(x, z)] = 1
  }
  // the outer ring is the arena edge
  for (let i = 0; i < n; i++) {
    blocked[idx(i, 0)] = blocked[idx(i, n - 1)] = blocked[idx(0, i)] = blocked[idx(n - 1, i)] = 1
  }

  const free = (x, z) => inGrid(x, z) && !blocked[idx(x, z)]

  // nearest free cell (spiral search) for starts/goals that land in a wall
  function nearestFree(cx, cz) {
    if (free(cx, cz)) return idx(cx, cz)
    for (let r = 1; r < 8; r++) {
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue
        if (free(cx + dx, cz + dz)) return idx(cx + dx, cz + dz)
      }
    }
    return -1
  }

  // grid line of sight (supercover walk) for string pulling
  // (endpoint cells are exempt: cover points and the player hug walls, so
  // they often sit inside the inflated margin themselves)
  function clearLine(ax, az, bx, bz) {
    let x = ax, z = az
    const dx = Math.abs(bx - ax), dz = Math.abs(bz - az)
    const sx = bx > ax ? 1 : -1, sz = bz > az ? 1 : -1
    let err = dx - dz
    for (let k = 0; k <= dx + dz; k++) {
      const end = (x === ax && z === az) || (x === bx && z === bz)
      if (!end && !free(x, z)) return false
      if (!inGrid(x, z)) return false
      if (x === bx && z === bz) return true
      const e2 = 2 * err
      const stepX = e2 > -dz, stepZ = e2 < dx
      // a diagonal step must not squeeze between two blocked cells
      if (stepX && stepZ && (!free(x + sx, z) || !free(x, z + sz))) return false
      if (stepX) { err -= dz; x += sx }
      if (stepZ) { err += dx; z += sz }
    }
    return true
  }

  // reusable A* buffers
  const g = new Float32Array(n * n)
  const came = new Int32Array(n * n)
  const stamp = new Uint32Array(n * n)
  const closed = new Uint32Array(n * n)
  let gen = 0
  const heap = [] // [f, cell] pairs, binary min-heap on f
  const push = (f, c) => {
    heap.push([f, c]); let i = heap.length - 1
    while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p }
  }
  const pop = () => {
    const top = heap[0], last = heap.pop()
    if (heap.length) {
      heap[0] = last; let i = 0
      for (;;) {
        const l = 2 * i + 1, r = l + 1; let m = i
        if (l < heap.length && heap[l][0] < heap[m][0]) m = l
        if (r < heap.length && heap[r][0] < heap[m][0]) m = r
        if (m === i) break
        ;[heap[m], heap[i]] = [heap[i], heap[m]]; i = m
      }
    }
    return top
  }
  const DIRS = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
    [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]]

  // Returns an array of world waypoints [{x, z}, ...] ending at the goal, or
  // null when no path exists within the node budget.
  function findPath(sx, sz, tx, tz) {
    const s = nearestFree(toCell(sx), toCell(sz))
    const t = nearestFree(toCell(tx), toCell(tz))
    if (s < 0 || t < 0) return null
    const tcx = t % n, tcz = (t / n) | 0
    if (s === t) return [{ x: tx, z: tz }]
    gen++
    heap.length = 0
    const h = (c) => {
      const dx = Math.abs((c % n) - tcx), dz = Math.abs(((c / n) | 0) - tcz)
      return (dx + dz) + (Math.SQRT2 - 2) * Math.min(dx, dz) // octile
    }
    stamp[s] = gen; g[s] = 0; came[s] = -1
    push(h(s), s)
    let expanded = 0, found = false
    while (heap.length) {
      const [, c] = pop()
      if (closed[c] === gen) continue
      closed[c] = gen
      if (c === t) { found = true; break }
      if (++expanded > MAX_EXPAND) break
      const cx = c % n, cz = (c / n) | 0
      for (const [dx, dz, cost] of DIRS) {
        const nx = cx + dx, nz = cz + dz
        if (!free(nx, nz)) continue
        if (dx && dz && (!free(cx + dx, cz) || !free(cx, cz + dz))) continue // no corner cutting
        const nc = idx(nx, nz)
        if (closed[nc] === gen) continue
        const ng = g[c] + cost
        if (stamp[nc] !== gen || ng < g[nc]) {
          stamp[nc] = gen; g[nc] = ng; came[nc] = c
          push(ng + h(nc), nc)
        }
      }
    }
    if (!found) return null
    // walk back, then string-pull
    const cells = []
    for (let c = t; c !== -1; c = came[c]) cells.push(c)
    cells.reverse()
    const out = []
    let anchor = 0
    for (let i = 2; i < cells.length; i++) {
      const a = cells[anchor], b = cells[i]
      if (!clearLine(a % n, (a / n) | 0, b % n, (b / n) | 0)) {
        anchor = i - 1
        const w = cells[anchor]
        out.push({ x: toWorld(w % n), z: toWorld((w / n) | 0) })
      }
    }
    out.push({ x: tx, z: tz })
    return out
  }

  // straight-line check in world space (used to skip pathing when the goal
  // is directly reachable)
  function walkable(ax, az, bx, bz) {
    return clearLine(toCell(ax), toCell(az), toCell(bx), toCell(bz))
  }

  return { findPath, walkable, cell: CELL, size: n }
}
