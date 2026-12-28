import { Mesh, PerspectiveCamera, Quaternion, Scene } from 'three/webgpu'
import { afterEach, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import type { Game } from '../../src/core/Game'
import { drain } from '../../src/core/sliced'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import { frogPads } from '../../src/world/creatures/mireFauna/bank'
import { manateeSteps } from '../../src/world/creatures/mireFauna/manatees'
import { lilySteps } from '../../src/world/creatures/mireFauna/waterLife'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { homeGround } from './homeGround'
import { sharedTerrain } from '../world/sharedTerrain'

function marsh(seed: number) {
  applyPlanet('swamp', seed, { resetWorld: true, fresh: true, nameSeed: 1 })
  snapSeaLevel()
  const { made: data } = homeGround(sharedTerrain(seed, currentTerrainSettings()))
  const game = { scene: new Scene(), camera: new PerspectiveCamera(), isPaused: false } as unknown as Game
  return { game, data, sampler: new HeightSampler(data), liquidHeightAt: () => 0 }
}
afterEach(() => { applyPlanet('volcanic', 1); snapSeaLevel() })

it('leaves each frog on its own pad when an earlier one goes, including for a new visitor', () => {
  const ctx = { ...marsh(1), grove: { grottos: [], waterAt: () => 0 } }
  const cups = [1,2,3,4].map(x => ({
    p: { x, y: 2, z: 0, kind: 'ripple' as const, scale: 1, yaw: 0, radius: 4 },
    leaves: Array.from({length: 4}, () => ({ x: 0, y: 1, z: 0, scale: 1, rest: new Quaternion(), tilt: new Quaternion() })),
  }))
  const seats = () => frogPads(ctx, cups[0].p, cups.map(c => c.p))
  const local = seats(), remaining = cups.slice(1).reverse()
  expect(local(cups)).toEqual([0,1,2])
  for (const choose of [local, seats()]) {
    expect(choose(remaining).map(i => remaining[i].p.x)).toEqual([4,2,3])
  }
})

it('keeps sculpted swimmers through the loss of a pool and gives a new visitor the same groups', () => {
  const ctx = marsh(canonicalSeed('swamp')), keep = new Keepsakes()
  const lilies = drain(lilySteps(ctx))
  const herd = keep.make('manatees', () => drain(manateeSteps(ctx)))
  try {
    herd.bodies.now()
    const meshes: Mesh[] = []
    ctx.game.scene.traverse(o => { if (o instanceof Mesh) meshes.push(o) })
    const before = meshes.map(mesh => [mesh.geometry, mesh.material])
    const [lost, ...spared] = lilies.pools
    const data = { ...ctx.data, made: ctx.data }
    const now = { ...ctx, data, sampler: new HeightSampler(data),
      clear: (x: number, z: number, r: number) => Math.hypot(x-lost.p.x,z-lost.p.z) > r }
    expect(lilies.stays(now, () => false, () => false)).toBe(true)
    expect(lilies.pools.some(row => row.p.x === lost.p.x && row.p.z === lost.p.z)).toBe(false)
    for (const row of spared) expect(lilies.pools).toContain(row)
    lilies.update(1)
    expect(lilies.pools.some(row => row.p.x === lost.p.x && row.p.z === lost.p.z)).toBe(false)
    herd.dispose()
    const after = keep.make('manatees', () => drain(manateeSteps(now)))
    expect(after.roots[0]).toBe(herd.roots[0])
    meshes.forEach((mesh,i) => {
      expect(ctx.game.scene.getObjectById(mesh.id)).toBe(mesh)
      expect(mesh.geometry).toBe(before[i][0])
      expect(mesh.material).toBe(before[i][1])
    })
    const joined = drain(lilySteps(now))
    try { expect(joined.pools.map(r => r.p)).toEqual(lilies.pools.map(r => r.p)) }
    finally { joined.dispose() }
  } finally { lilies.dispose(); keep.dispose() }
})

it('finds the same pools as a new visitor after a change of water level and its reversal', () => {
  const ctx = marsh(canonicalSeed('swamp')), height = worldLavaAltitude.value
  const resident = drain(lilySteps(ctx))
  const original = resident.pools.map(row => row.p)
  expect(original.length).toBeGreaterThan(0)
  try {
    for (const level of [height + 1, height]) {
      params.set(worldLavaAltitude.def.id, level)
      snapSeaLevel()
      resident.update(level + 3)
      const guest = drain(lilySteps(ctx))
      try { expect(resident.pools.map(row => row.p)).toEqual(guest.pools.map(row => row.p)) }
      finally { guest.dispose() }
    }
    expect(resident.pools.map(row => row.p)).toEqual(original)
  } finally {
    resident.dispose()
    params.set(worldLavaAltitude.def.id, height)
    snapSeaLevel()
  }
})
