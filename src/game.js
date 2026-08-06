import { clamp } from './core/utils.js'

// Game orchestration: state machine, waves, score, player health/regen.
export function initGame(G) {
  const run = {
    wave: 0, kills: 0, score: 0,
    aliveEnemies: 0,
    intermission: 0,
    regenDelay: 0,
  }
  G.run = run

  function resetRun() {
    run.wave = 0
    run.kills = 0
    run.score = 0
    run.intermission = 1.5
    G.player.health = 100
    G.player.alive = true
    G.player.pos.copy(G.world.playerSpawn)
    G.player.vel.set(0, 0, 0)
    G.player.yaw = 0 // face -Z, into the arena
    G.player.pitch = 0
    G.weapons.mag = G.weapons.magSize
    G.weapons.reserve = 150
    G.enemies.clear()
    G.events.emit('gameReset')
    G.events.emit('ammoChange', { mag: G.weapons.mag, reserve: G.weapons.reserve })
    G.events.emit('scoreChange', { score: 0 })
  }

  G.events.on('gameStart', resetRun)

  G.events.on('enemyKilled', ({ headshot }) => {
    run.kills++
    run.score += headshot ? 150 : 100
    G.events.emit('scoreChange', { score: run.score })
  })

  G.events.on('playerHit', ({ dmg }) => {
    if (!G.player.alive) return
    G.player.health -= dmg
    run.regenDelay = 4
    if (G.player.health <= 0) {
      G.player.health = 0
      G.player.alive = false
      G.events.emit('playerDied')
      G.setState('dead')
    }
  })

  return {
    update(dt) {
      if (G.state !== 'playing') return

      // health regen (CoD style)
      run.regenDelay -= dt
      if (run.regenDelay <= 0 && G.player.alive) {
        G.player.health = clamp(G.player.health + 28 * dt, 0, 100)
      }

      // wave logic
      const alive = G.enemies.list.filter((e) => e.alive).length
      run.aliveEnemies = alive
      if (alive === 0) {
        if (run.intermission <= 0 && run.wave > 0) {
          G.events.emit('waveClear', { n: run.wave })
          run.intermission = 5
        }
        run.intermission -= dt
        if (run.intermission <= 0) {
          run.wave++
          const count = Math.min(4 + run.wave * 2, 18)
          G.enemies.spawnWave(count)
          G.events.emit('waveStart', { n: run.wave })
        }
      }
    },
  }
}
