// One visit uses the existing GL probe page and its #1130 hooks, including both
// openings on the same page for the Glacial to Tropic replay (#1851).
import { worldIdForLook } from '../../shared/recipes.ts'

export const start = planet => planet === 'ice'
  ? { seed: 406384, vehicle: 'hovercraft' } : { seed: 4, vehicle: 'buggy' }

// Walk every directed edge once, starting and finishing in the hovercraft.
// Both directions matter, especially jet to hovercraft with bots present (#1846).
export function vehicleRoute() {
  const kinds = ['hovercraft', 'jet', 'buggy', 'cyber', 'omega', 'rey']
  const edges = new Map(kinds.map(k => [k, kinds.filter(other => other !== k)]))
  const path = []
  function walk(from) {
    const next = edges.get(from)
    while (next.length) walk(next.shift())
    path.push(from)
  }
  walk('hovercraft')
  return path.reverse()
}

async function verifyLanding(page, world, seed, vehicle) {
  const state = await page.evaluate(() => {
    const { params, game, player } = window.mira
    return { look: params.get('terrain.look').value, seed: params.get('world.seed').value,
      level: game.quality.governor.level, vehicle: player.kind }
  })
  if (worldIdForLook(state.look) !== world || state.seed !== seed || state.level !== 4 || state.vehicle !== vehicle)
    throw Error(`Expected ${world} ${seed} Cinematic ${vehicle}, saw ${JSON.stringify(state)}`)
}

export async function visit(page, planet, expectedBackend, errors) {
  const route = []
  let { seed, vehicle } = start(planet)
  let world = planet
  const wait = (test, arg) => page.waitForFunction(test, arg, { timeout: 120_000 })
  async function stage(name, run, settle = 0) {
    console.log(`Ledger ${world} ${seed} / ${name}`)
    const before = await page.evaluate(name => {
      if (name === 'second world') window.__originLook = window.mira.params.get('terrain.look').value
      window.__phase = name
      return window.mira.game.performance.draws
    }, name)
    await run()
    if (settle) await page.waitForTimeout(settle)
    await wait(draws => {
      const { game, shell } = window.mira
      return shell.playing && !shell.transitioning && !shell.qualityVeil && game.performance.draws >= draws + 5
    }, before)
    route.push({ world, seed, stage: name })
  }
  await verifyLanding(page, world, seed, vehicle)
  await stage('entry', () => page.evaluate(() => {
    window.mira.game.quality.setAuto(false)
    window.mira.params.set('daydream.seconds', 0)
  }), 26_000)

  if (planet === 'ice') {
    world = 'archipelago'
    seed = 803437
    // Keep the special phase name and origin look used by installShaderProbe.exposed().
    await stage('second world', async () => {
      const look = await page.evaluate(() => {
        window.mira.shell.openMenu()
        return window.__originLook
      })
      await page.waitForTimeout(3000)
      await page.evaluate(({ world, seed }) => {
        const { shell } = window.mira
        shell.galaxyWorlds.find(w => w.id === world).seed = seed
        shell.tapWorld(world)
      }, { world, seed })
      await wait(was => window.mira.params.get('terrain.look').value !== was &&
        window.mira.shell.playing && !window.mira.shell.transitioning, look)
      await verifyLanding(page, world, seed, vehicle)
    })
    await stage('drive', async () => {
      const position = () => page.evaluate(() => window.mira.player.body.translation())
      const from = await position()
      await page.keyboard.down('KeyW')
      try { await page.waitForTimeout(30_000) } finally { await page.keyboard.up('KeyW') }
      const to = await position()
      const distance = Math.hypot(to.x - from.x, to.z - from.z)
      if (!(distance > 1)) throw Error('No second-world drive')
      console.log(`Tropic drive ${Math.round(distance)} m`)
    })

    await stage('bots leave', async () => {
      await page.evaluate(() => {
        const { params } = window.mira
        params.set('bots.keepCount', true)
        params.set('bots.count', 0)
      })
      await wait(() => !window.mira.bots.vehicles.length && !window.mira.bots.leaving.size && !window.mira.bots.arriving)
    })
    // The timed drive can end in dense trees. Rey correctly refuses a switch
    // there if the new hull cannot fit. Stage the fleet at the same pad every run.
    await stage('return to pad', () => page.evaluate(() => {
      const { terrain, player, game } = window.mira
      const pad = terrain.spawnPoint(0)
      player.teleport(pad.position, pad.heading)
      game.input.external.brakes = true
    }), 1500)
    await stage('bots arrive', async () => {
      await page.evaluate(() => {
        window.mira.params.set('bots.fleet', 1)
        window.mira.params.set('bots.count', 4)
      })
      await wait(() => {
        const { bots, materialize } = window.mira
        return bots.vehicles.length === 4 && bots.vehicles.some(v => v.kind === 'jet') &&
          bots.vehicles.every(v => !materialize.isMaterializing(v))
      })
    })

    const ridden = new Set()
    for (const kind of vehicleRoute().slice(1)) {
      await stage(`switch ${vehicle} to ${kind}`, async () => {
        await page.evaluate(kind => {
          const s = window.mira
          // Another vehicle can occupy the pad. Try the other arrival slots
          // only for a refused placement, always requiring a real switch.
          const from = s.player.kind
          for (let slot = 0; slot < 12; slot++) {
            if (slot) {
              const pad = s.terrain.spawnPoint(slot)
              s.player.teleport(pad.position, pad.heading)
            }
            if (!s.swapVehicle(kind)) break
            if (s.player.kind === kind) return
            if (from !== 'rey' || s.player.kind !== from) break
          }
          throw Error('Could not switch from ' + from + ' to ' + kind)
        }, kind)
        await wait(kind => {
          const { player, materialize } = window.mira
          return player.kind === kind && !materialize.isMaterializing(player) && !player.boarding && !player.object.userData.transferring
        }, kind)
      }, 1000)
      vehicle = kind
      if (ridden.has(kind)) continue
      ridden.add(kind)
      await stage('ride ' + kind, async () => {
        await page.evaluate(() => window.mira.params.set('camera.mode', 1))
        await wait(() => !!window.mira.camera.hiddenTarget)
      }, 1000)
      await stage('orbit ' + kind, async () => {
        await page.evaluate(() => window.mira.params.set('camera.mode', 0))
        await wait(() => !window.mira.camera.hiddenTarget)
      })
    }
    await water(page, stage, wait)
    await pressure(page, stage, wait)
  } else {
    await stage('drive', async () => {
      await page.keyboard.down('KeyW')
      try { await page.waitForTimeout(8000) } finally { await page.keyboard.up('KeyW') }
    })
  }
  const { rows, openings, gpuErrors, backend } = await page.evaluate(() => {
    const { rows, openings } = window.__shaderProbe.snapshot()
    return { rows, openings, gpuErrors: window.__gpuErrors,
      backend: window.mira.game.renderer.backend.device ? 'webgpu' : 'webgl' }
  })
  console.log(`Ledger ${planet} finished on ${backend}, ${rows.length} probe events, ${errors.length + gpuErrors.length} errors`)
  if (errors.length || gpuErrors.length) throw Error([...errors, ...gpuErrors].slice(0, 3).join('\n'))
  if (backend !== expectedBackend || openings.length < (planet === 'ice' ? 2 : 1)) throw Error('Lost backend or reveal evidence')
  return { route, rows, openings }
}

async function water(page, stage, wait) {
  // As in water-surface-browser, choose a reproducible patch of open water.
  // Ride follows the hull below the waterline. A cinematic pose can be
  // clamped above it, so verify the rendered lens and the body together.
  let sea
  const atDepth = below => {
    const { game, player, terrain } = window.mira
    return [player.body.translation(), game.camera.position].every(({ x, y, z }) => {
      const depth = terrain.liquidHeightAt(x, z) - y
      return terrain.liquidKindAt(x, z) === 'water' && (below ? depth > 1 : depth < 0)
    })
  }
  await stage('water entry', async () => {
    sea = await page.evaluate(() => {
      const { terrain, player, params } = window.mira
      params.set('camera.mode', 1)
      for (let k = 0; k < 400; k++) {
        const x = Math.sin(k * 12.9) * 0.4 * terrain.size, z = Math.cos(k * 7.3) * 0.4 * terrain.size
        if (terrain.liquidKindAt(x, z) !== 'water') continue
        const y = terrain.liquidHeightAt(x, z)
        if (!(y - terrain.heightAt(x, z) > 16)) continue
        player.teleport({ x, y: y + 2, z }, 0)
        return { x, y, z }
      }
      throw Error('No open water')
    })
    await wait(atDepth, false)
  }, 1500)
  await stage('submerged', async () => {
    await page.evaluate(({ x, y, z }) => window.mira.player.teleport({ x, y: y - 10, z }, 0), sea)
    await wait(atDepth, true)
    console.log('Depths in metres', await page.evaluate(() => {
      const { game, player, terrain } = window.mira
      return [player.body.translation(), game.camera.position].map(({ x, y, z }) => terrain.liquidHeightAt(x, z) - y)
    }))
  }, 1500)
  await stage('surface', async () => {
    await page.evaluate(({ x, y, z }) => window.mira.player.teleport({ x, y: y + 2, z }, 0), sea)
    await wait(atDepth, false)
    await page.evaluate(() => window.mira.params.set('camera.mode', 0))
  }, 1500)
}

async function pressure(page, stage, wait) {
  // Supply slow frames to the real sampler on a draw. The game still decides what
  // to shed and applies the resulting change through its own governor path.
  await stage('auto', async () => {
    await page.evaluate(() => {
      const q = window.mira.game.quality, g = q.governor, sample = g.sample.bind(g)
      g.sample = () => {
        if (window.__pressure !== true) return null
        for (let i = 0; i < 1000; i++) {
          const change = sample(80, true, 0)
          if (change) { window.__pressure = false; return change }
        }
        window.__pressure = 'no step'
        return null
      }
      q.setAuto(true)
    })
    await wait(() => {
      const g = window.mira.game.quality.governor
      return g.auto && !g.levelPinned
    })
  })
  for (let i = 1; i <= 3; i++) {
    await stage('pressure ' + i, async () => {
      const before = await page.evaluate(() => {
        window.__pressure = true
        return window.mira.game.quality.governor.changes
      })
      await wait(() => window.__pressure !== true)
      const step = await page.evaluate(() => {
        const g = window.mira.game.quality.governor
        return { changes: g.changes, level: g.level, rung: g.rung, kind: g.settings.kind }
      })
      if (!(step.changes > before)) throw Error('Governor did not respond to pressure')
      console.log('Auto ' + JSON.stringify(step))
    }, 1500)
  }
}
