import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { params, worldSeed } from '../../shared/params'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { initPhysics } from '../../src/core/physics'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { createVehicle } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { cavernPoolAt, hasSpringFan } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { rockSampler } from '../../src/world/terrain/caves/formations/surface'
import { harness } from '../vehicles2/harness'

const original = params.snapshot('all')
beforeAll(initPhysics)
afterAll(() => { vi.unstubAllGlobals(); params.applySnapshot(original, 'preset'); snapSeaLevel() })

it.each([['desert', 558900, 242, -25], ['swamp', 562949, 639, 399]] as const)(
  'restores a buggy from the old deep pool on the solid %s floor, under the roof', (id, seed, mx, mz) => {
    applyPlanet(id, seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed(id) })
    snapSeaLevel()
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data)
    applyRealHoleOpenings(data)
    const cave = data.caverns!.find(c => Math.hypot(c.x - mx, c.z - mz) < 3)!
    expect(hasSpringFan(cave)).toBe(true)
    const { x, z, surface } = cave.mineralPool!
    const { rock, collider } = buildCavernVolume(data, cave)
    expect(rock.springIndices?.length).toBeGreaterThan(0)
    expect(Buffer.from(new Uint8Array(collider.vertices.buffer)).equals(Buffer.from(new Uint8Array(rock.positions.buffer)))).toBe(true)
    expect(Buffer.from(new Uint8Array(collider.indices.buffer)).equals(Buffer.from(new Uint8Array(rock.indices.buffer)))).toBe(true)
    const floor = rockSampler(rock)(x - cave.centreX, z - cave.centreZ, surface, true, 1)!.y
    expect(floor).toBeLessThan(surface)
    expect(cavernPoolAt([cave], x, z, -Infinity)).toBe(cave)
    const ground = new HeightSampler(data)
    const { game, terrain, world } = harness(9.81, false)
    Object.assign(terrain, { data, size: data.size, wrapSize: data.size })
    terrain.heightAt = (x, z) => ground.heightAt(x, z)
    terrain.supportBelow = (x, y, z) => supportBelowAt(data, x, y, z, ground.heightAt(x, z)).y
    terrain.liquidHeightAt = (x, z) => cavernPoolAt([cave], x, z, -Infinity) ? surface : -Infinity
    const player = createVehicle(game, terrain, 'buggy', new Vector3(x, surface + 2, z))
    const saved: ResumeSnapshot = {
      version: 1, savedAt: Date.now(), room: 'lobby', seed: worldSeed.value, wasHost: true, world: {}, kind: 'buggy',
      colors: { body: '#123456', accent: '#abcdef' }, p: [x, surface - 0.85 + player.restHeight(), z],
      q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
    }
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', new EventTarget())
    const session = new ResumeSession({ game, terrain, player, room: 'lobby', saved, storage: { setItem: () => {} }, toast: () => {} })
    try {
      expect(session.restoreOnEntry(true)).toBe(true)
      const p = player.body.translation()
      expect(Math.hypot(p.x - x, p.z - z)).toBeLessThan(0.001)
      expect(p.y - player.restHeight()).toBeGreaterThanOrEqual(floor - 0.001)
      expect(p.y - player.restHeight()).toBeLessThan(surface + 0.01)
    } finally {
      session.dispose()
      player.dispose()
      world.free()
    }
  }, 20000,
)
