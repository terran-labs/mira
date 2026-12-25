/**
 * A world's caves built a piece at a time (#819). An unbuilt cave is a hole in its hill with no floor,
 * so the bugs this would catch are ones a player would drive into:
 *  - a cave still missing when the entry cover lifts, or after a world is rebuilt in play;
 *  - a vehicle set down beside a cave that is not built yet, and dropped through it;
 *  - the last world's caves turning up in the next one;
 *  - a cave that comes out different for having been built with pauses.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { createWorld, initPhysics } from '../../src/core/physics'
import '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { type CavernVolume, buildCavernVolume, createCavernVolumeStepper } from '../../src/world/terrain/caves/cavernVolume'
import { daylightIn, daylightSteps } from '../../src/world/terrain/caves/daylight'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

let data: TerrainData
const savedCaves = terrainCaves.value
beforeAll(async () => {
  await initPhysics()
  applyPlanet('archipelago', 751482, { fresh: true, nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  data = generateTerrain(751482, currentTerrainSettings())
  sealSeam(data)
})
afterAll(() => { params.set(terrainCaves.def.id, savedCaves) })

/** The caves as the terrain builds them. `hidden`: no frame of the world is being drawn. */
function open(hidden: { now: boolean }, defer = true) {
  const scene = new THREE.Scene(), world = createWorld(9.81), look = createTerrainMaterial(), rock = createCaveRock(look)
  const caverns = new Caverns(scene, world, new HeightSampler(data), new THREE.PerspectiveCamera(), look, rock, true, defer)
  caverns.holdFarFlush = () => hidden.now
  return { caverns, world, scene, close() { caverns.dispose(); rock.dispose(); look.dispose(); world.free() } }
}
/** Every cave's drawn surface, by where it stands. */
function surfaces(scene: THREE.Scene): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  scene.traverse(o => {
    const mesh = o as THREE.Mesh
    if (!mesh.name.endsWith('-2m')) return
    const key = `${mesh.name} ${mesh.position.x} ${mesh.position.z}`, a = mesh.geometry.getAttribute('position').array as Float32Array
    expect(out.has(key), `${key} twice`).toBe(false)
    out.set(key, Buffer.from(a.buffer, a.byteOffset, a.byteLength))
  })
  return out
}
const pause = async () => {}

describe('caves built in pieces', () => {
  it('gives the same solved cave, bit for bit, however often it stops', () => {
    const cave = data.caverns!.find(c => c.solved)!
    expect(cave).toBeDefined()
    const whole = buildCavernVolume(data, cave, 1), stepper = createCavernVolumeStepper(data, cave, 1)
    let paused: CavernVolume | null = null
    for (let stops = 0; !paused; stops++) { paused = stepper.step(0); expect(stops).toBeLessThan(1e5) }
    for (const part of ['ground', 'rock', 'collider'] as const) {
      const a = whole[part] as unknown as Record<string, ArrayBufferView | undefined>, b = paused[part] as unknown as typeof a
      expect(Object.keys(b)).toEqual(Object.keys(a))
      for (const [name, v] of Object.entries(a)) {
        const w = b[name]
        if (!v || !w) { expect(w).toBe(v); continue }
        expect(Buffer.from(w.buffer, w.byteOffset, w.byteLength).equals(Buffer.from(v.buffer, v.byteOffset, v.byteLength)), `${part}.${name}`).toBe(true)
      }
    }
  })

  it('walks the daylight in turns to the same distances', () => {
    // A hill with a hollow under a roof, open at one side.
    const nx = 40, ny = 30, nz = 40, field = new Float32Array(nx * ny * nz), ground = new Float32Array(nx * nz).fill(24.4)
    for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      field[(z * ny + y) * nx + x] = y > 24 || (y > 6 && y < 16 && Math.abs(z - 20) < 8 && x < 34) || (x < 6 && y > 6) ? -1 : 1
    }
    const walk = daylightSteps(field, nx, ny, nz, ground, 0, 1)
    let turns = 0, end = walk.next()
    while (!end.done) { turns++; end = walk.next() }
    expect(turns).toBeGreaterThanOrEqual(ny)
    expect([...end.value]).toEqual([...daylightIn(field, nx, ny, nz, ground, 0, 1)])
    expect(end.value.some(d => d > 5)).toBe(true)
  })

  it('leaves the caves to the warm-up while the world is unseen, and the warm-up builds every one', async () => {
    const all = open({ now: false }, false), some = open({ now: true })
    try {
      const count = data.caverns!.length
      expect(count).toBeGreaterThan(3)
      some.caverns.update()
      expect(some.caverns.stats.count).toBe(1)
      await some.caverns.warmCpuDuringBatch(pause)
      expect(some.caverns.stats.count).toBe(count)
      expect(some.caverns.stats.far).toBe(all.caverns.stats.far)
      const a = surfaces(all.scene), b = surfaces(some.scene)
      expect([...b.keys()].sort()).toEqual([...a.keys()].sort())
      for (const [key, v] of a) expect(b.get(key)!.equals(v), key).toBe(true)
    } finally { all.close(); some.close() }
  })

  it('has every cave before the first frame drawn, with the warm-up skipped or stopped halfway', async () => {
    const hidden = { now: true }, w = open(hidden), count = data.caverns!.length
    try {
      let turns = 0
      const stopped = w.caverns.warmCpuDuringBatch(async () => { if (++turns > 1) throw new Error('entry given up') })
      await expect(stopped).rejects.toThrow('entry given up')
      expect(w.caverns.stats.count).toBeLessThan(count)
      hidden.now = false
      w.caverns.update()
      expect(w.caverns.stats.count).toBe(count)
      // A world rebuilt in play has no warm-up at all.
      w.caverns.rebuild()
      w.caverns.update()
      expect(w.caverns.stats.count).toBe(count)
      expect(surfaces(w.scene).size).toBe(count * 2)
    } finally { w.close() }
  })

  it('drops the caves still to come of a world replaced halfway', async () => {
    const w = open({ now: true }), count = data.caverns!.length
    try {
      let turns = 0
      await w.caverns.warmCpuDuringBatch(async () => { if (++turns === 2) w.caverns.rebuild() })
      expect(turns).toBe(2)
      expect(w.caverns.stats.count).toBe(1)
      expect(surfaces(w.scene).size).toBe(2)
      await w.caverns.warmCpuDuringBatch(pause)
      expect(w.caverns.stats.count).toBe(count)
      expect(surfaces(w.scene).size).toBe(count * 2)
    } finally { w.close() }
  })

  it('builds the cave a vehicle is set down beside at once, also when it is the one half built', async () => {
    for (const turnsFirst of [0, 1]) {
      const w = open({ now: true }), pending = (w.caverns as unknown as { pendingFar: { centreX: number; centreZ: number }[] }).pendingFar
      try {
        const cave = pending[0], count = data.caverns!.length
        if (turnsFirst) (w.caverns as unknown as { buildPendingFar(ms: number): boolean }).buildPendingFar(0)
        const bodies = w.world.colliders.len()
        w.caverns.syncColliders(cave.centreX, cave.centreZ)
        expect(pending.includes(cave)).toBe(false)
        expect(w.world.colliders.len()).toBeGreaterThan(bodies)
        expect(w.caverns.stats.count).toBeLessThan(count)
        await w.caverns.warmCpuDuringBatch(pause)
        expect(w.caverns.stats.count).toBe(count)
        expect(surfaces(w.scene).size).toBe(count * 2)
      } finally { w.close() }
    }
  })

  it('goes on to the other caves after one that fails, and does not try it again', () => {
    const w = open({ now: true }), count = data.caverns!.length
    try {
      const inside = w.caverns as unknown as { addFarEntry(...a: unknown[]): unknown; pendingFar: unknown[] }
      const add = inside.addFarEntry
      inside.addFarEntry = () => { throw new Error('bad cave') }
      expect(() => w.caverns.flushDeferredFar()).toThrow('bad cave')
      inside.addFarEntry = add
      expect(inside.pendingFar.length).toBe(count - 2)
      w.caverns.flushDeferredFar()
      expect(w.caverns.stats.count).toBe(count - 1)
    } finally { w.close() }
  })
})
