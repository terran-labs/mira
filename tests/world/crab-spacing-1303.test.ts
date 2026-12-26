import { Scene } from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { effectiveDayLength } from '../../src/world/sky/dayCycle'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SpaceCrabs, stepSpaceCrabAgent } from '../../src/world/terrain/SpaceCrabs'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

it('keeps beach crab shells apart through a day of walks and dances, even when the shore stops one partner', () => {
  const worlds = ['archipelago', 'desert', 'swamp'].map(id => ({ id, seed: canonicalSeed(id) }))
  worlds.push({ id: 'swamp', seed: 613097 })
  const start = 1_800_000_000, dt = 0.1
  let walked = false, danced = false
  for (const { id, seed } of worlds) {
    applyPlanet(id, seed, { nameSeed: canonicalNameSeed(id), source: 'preset', fresh: true })
    snapSeaLevel()
    const data = sharedTerrain(seed, currentTerrainSettings(), { sealed: true })
    const sampler = new HeightSampler(data), sea = seaLevel(), day = effectiveDayLength()
    const ground = { size: data.size, heightAt: (x: number, z: number) => sampler.heightAt(x, z) }
    const system = new SpaceCrabs({ scene: new Scene() } as Game, { data, ...ground }, { fillVehicles() {} })
    try {
      // As on coming into view, start on the shared clock. From then on check the actual
      // sideways steps, including turns and waits at the waterline, against every other shell.
      const crabs = system.crabs
      expect(crabs.length, `${id} ${seed}`).toBeGreaterThan(1)
      for (const crab of crabs) {
        const p = system['planFor'](crab, start)!
        crab.x = p.x
        crab.z = p.z
        crab.y = ground.heightAt(p.x, p.z)
      }
      for (let step = 0; step * dt < day; step++) {
        const t = start + step * dt
        for (let i = 0; i < crabs.length; i++) {
          const a = crabs[i], p = system['planFor'](a, t)!
          if (!Number.isFinite(p.x + p.z + p.vx + p.vz)) throw Error(`${id} ${seed} crab ${i} lost its route at ${t}`)
          stepSpaceCrabAgent(a, dt, sea, ground, [], [], p)
          if (a.moveVx || a.moveVz) {
            if (p.dance === 1) danced = true
            else if (!p.dance) walked = true
          }
          for (let j = 0; j < i; j++) {
            const b = crabs[j], dx = wrapDelta(a.x, b.x, data.size), dz = wrapDelta(a.z, b.z, data.size)
            const gap = 0.45 * (a.scale + b.scale)
            if (!(dx * dx + dz * dz >= gap * gap)) throw Error(`${id} ${seed} crabs ${j} and ${i} overlap at ${t}`)
          }
        }
      }
    } finally {
      system.dispose()
    }
  }
  expect(walked && danced).toBe(true)
})
