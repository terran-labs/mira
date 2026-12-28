import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { params, worldSeed } from '../../shared/params'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { createWorld, initPhysics } from '../../src/core/physics'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { createVehicle } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { changedGround } from '../../src/world/terrain/groundTiles'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { cavernPoolAt, CLEAR_LANE_HALF, clearLaneDistance, hasSpringFan, springBed, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { POOL_RINGS, POOL_SIDES, springSurfaces } from '../../src/world/terrain/caves/springBed'
import { mineralSpring } from '../../src/world/terrain/caves/mineralSpring'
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
    const volume = buildCavernVolume(data, cave)
    const { rock, collider } = volume
    expect(rock.springIndices?.length).toBeGreaterThan(0)
    // A positive neighbour would put lava orange along the cold shoreline.
    expect(rock.glow.some(g => g < 0)).toBe(true)
    expect(rock.glow.every(g => g <= 0)).toBe(true)
    expect(Buffer.from(new Uint8Array(collider.vertices.buffer)).equals(Buffer.from(new Uint8Array(rock.positions.buffer)))).toBe(true)
    expect(Buffer.from(new Uint8Array(collider.indices.buffer)).equals(Buffer.from(new Uint8Array(rock.indices.buffer)))).toBe(true)
    const sample = rockSampler(rock)
    const floor = sample(x - cave.centreX, z - cave.centreZ, surface, true, 1)!.y
    expect(floor).toBeLessThan(surface)
    expect(cavernPoolAt([cave], x, z, -Infinity)).toBe(cave)
    // Follow a wheel from the centre to dry rock once the near mesh arrives.
    // Wet tyres and spray must switch at the solid floor's waterline.
    const water = mineralSpring(cave, volume)
    if (id === 'swamp') {
      // A reflected point must fade on the same triangle as the shore,
      // including the closing sector and both sides of each diagonal.
      const depth = springSurfaces.get(cave)!.depth!
      const p = rock.springPositions!, flow = rock.springFlow!, faces = rock.springIndices!
      const count = POOL_SIDES * (2 * POOL_RINGS - 1)
      for (let k = 0; k < count * 3; k += 3) {
        const a = faces[k], b = faces[k+1], d = faces[k+2]
        const x = (p[3*a] + p[3*b] + p[3*d]) / 3
        const z = (p[3*a+2] + p[3*b+2] + p[3*d+2]) / 3
        const signed = (flow[4*a+3] + flow[4*b+3] + flow[4*d+3]) / 3
        expect(depth(x, z)).toBeCloseTo(signed, 4)
      }
    }
    water.geometry.dispose()
    const { fallX, fallZ } = cave.mineralPool!
    const distance = Math.hypot(fallX - x, fallZ - z)
    let dry = false
    for (let d = 0; d < 9; d += 0.1) {
      const wx = x - d * (fallX - x) / distance, wz = z - d * (fallZ - z) / distance
      const hit = sample(wx - cave.centreX, wz - cave.centreZ, surface, true, 1)!
      const wet = hit.y < surface
      expect(!!cavernPoolAt([cave], wx, wz, -Infinity)).toBe(wet)
      if (!wet) { dry = true; break }
      expect(springBed(cave, wx, wz, surface)).toBeCloseTo(hit.y, 5)
    }
    expect(dry).toBe(true)
    // On Mire the shelf reached the wall's first steep triangle inside
    // the turn. Check the solid approach on both sides of the waterline.
    const read = (wx: number, wz: number) => sample(wx - cave.centreX, wz - cave.centreZ, surface, true, 1)?.y
    const local = { s: 0, t: 0 }
    const dx = (fallX - x) / distance, dz = (fallZ - z) / distance
    let steepest = 0
    for (let i = -100; i <= 150; i++) for (let j = -100; j <= 100; j++) {
      const wx = x + 0.1 * (i * dx - j * dz), wz = z + 0.1 * (i * dz + j * dx)
      const { s, t } = toLocal(cave, wx, wz, local)
      if (clearLaneDistance(cave, s, t) >= CLEAR_LANE_HALF) continue
      const h = read(wx, wz)
      if (h === undefined || h > surface + 0.05) continue
      const a = read(wx + 0.04, wz), b = read(wx, wz + 0.04)
      if (a === undefined || b === undefined || Math.min(h, a, b) >= surface) continue
      steepest = Math.max(steepest, Math.hypot(a - h, b - h) / 0.04)
    }
    expect(steepest).toBeLessThanOrEqual(1 / 8)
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

it('keeps the Mire mirror and wet edge through distant brush strokes before and after the mesh arrives', () => {
  vi.unstubAllGlobals()
  const seed = 562949
  applyPlanet('swamp', seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed('swamp') })
  snapSeaLevel()
  function ground(a: number) {
    const sculpt = a ? [{ t: SCULPT.raise, x: -320, z: -320, r: 18, a }] : []
    const data = generateTerrain(seed, currentTerrainSettings(), { sculpt })
    sealSeam(data)
    applyRealHoleOpenings(data)
    return data
  }
  const old = ground(0), sampler = new HeightSampler(old)
  const hall = (data: typeof old) => data.caverns!.find(c => Math.hypot(c.x - 639, c.z - 399) < 3)!
  const c = hall(old)
  const { x, z, surface, fallX, fallZ } = c.mineralPool!
  const camera = new PerspectiveCamera()
  camera.position.set(x + 900, surface + 2, z + 900)
  const world = createWorld(9.81), look = createTerrainMaterial(), rock = createCaveRock(look)
  const caves = new Caverns(new Scene(), world, sampler, camera, look, rock)
  function stroke(a: number) {
    const edited = ground(a), changed = changedGround(sampler.data, edited)!
    expect(changed.empty).toBe(false)
    sampler.data = edited
    caves.rebuild(changed)
    expect(hall(edited)).not.toBe(c)
    return hall(edited)
  }
  function shore(placement: typeof c) {
    const depth = springSurfaces.get(placement)?.depth
    expect(depth).toBeDefined()
    const length = Math.hypot(fallX - x, fallZ - z)
    return Array.from({ length: 91 }, (_, i) => {
      const wx = x - i * 0.1 * (fallX - x) / length, wz = z - i * 0.1 * (fallZ - z) / length
      return {
        reflection: depth!(wx - placement.centreX, wz - placement.centreZ),
        floor: springBed(placement, wx, wz, surface),
        wet: !!cavernPoolAt([placement], wx, wz, -Infinity),
      }
    })
  }
  try {
    caves.update()
    const first = stroke(3)
    expect(springSurfaces.get(first)?.depth).toBeUndefined()
    camera.position.set(x, surface + 2, z)
    caves.syncColliders(x, z)
    const mesh = caves.wonderMeshes().find(w => w.spring)?.spring
    expect(mesh).toBeDefined()
    const before = shore(c)
    expect(before[0].wet).toBe(true)
    expect(before.some(p => !p.wet)).toBe(true)
    expect(shore(first)).toEqual(before)

    const second = stroke(6)
    expect(caves.wonderMeshes().some(w => w.spring === mesh)).toBe(true)
    expect(shore(second)).toEqual(before)
  } finally {
    caves.dispose()
    rock.dispose()
    look.dispose()
    world.free()
  }
}, 20_000)
