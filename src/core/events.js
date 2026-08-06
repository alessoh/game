// Tiny event emitter shared by all modules via G.events.
export class Events {
  constructor() { this._m = new Map() }
  on(name, fn) {
    if (!this._m.has(name)) this._m.set(name, new Set())
    this._m.get(name).add(fn)
    return () => this.off(name, fn)
  }
  off(name, fn) { this._m.get(name)?.delete(fn) }
  emit(name, payload) {
    const set = this._m.get(name)
    if (!set) return
    for (const fn of set) fn(payload)
  }
}
