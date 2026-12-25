import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { faunaRange } from '../../shared/faunaParams'
import { presetCell, qualityProfile } from '../../src/core/quality'
import { spaceBaseSolids } from '../../src/world/architecture/baseFootprint'
import { Arrival, SHORT_DRIVE, type ArrivalAsk } from '../../src/world/creatures/arrival'
import { createCast, type CastFamily } from '../../src/world/creatures/cast'
import { planDrylands } from '../../src/world/creatures/drylandFauna/plan'
import { planVolcanic } from '../../src/world/creatures/volcanicFauna/plan'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { FIRE_BANK_MARGIN, fireSites } from '../../src/world/terrain/fireFlora/layout'
import { fireFootprint } from '../../src/world/terrain/fireFlora/plantFootprints'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

// What a player would see as a bug: nobody in sight where the world has somebody to show, an animal standing on the pad, on a
// road or right where the vehicle drives off, or two players who arrive together and meet the animals in different places.
const SEED = 373048, MOMENTS = 12
const originalProfile = qualityProfile.value, originalRange = faunaRange.value
afterEach(() => {
  params.set(qualityProfile.def.id, originalProfile)
  params.set(faunaRange.def.id, originalRange)
  setDayClock(() => Date.now() / 1000)
})

function world(id: string, seed = SEED): WorldFaunaContext {
  applyPlanet(id, seed, { nameSeed: 1, fresh: true })
  snapSeaLevel()
  const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), sea = worldLavaAltitude.value
  const home = (v: number) => wrapDelta(0, v, data.size)
  const rest = (x: number, z: number) => lavaSurfaceAt(data.lava, home(x), home(z), sea)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(80, 16 / 9), forest = forestOccupancy(data)
  const clear = (x: number, z: number, r: number) => !forest.overlaps(x, z, r)
  const start = new Arrival(data, sampler, clear)
  camera.position.set(start.x, sampler.heightAt(start.x, start.z) + 2, start.z)
  camera.updateMatrixWorld()
  const game = { scene, camera, isPaused: false, add() {}, remove() {} } as unknown as Game
  return { data, sampler, game, clear, liquidHeightAt: rest, grove: { waterAt: rest, grottos: [] } }
}

/** The animals drawn within `reach` metres of a point. */
function near(ctx: WorldFaunaContext, x: number, z: number, reach: number): Map<string, { x: number; z: number; top: number }> {
  const found = new Map<string, { x: number; z: number; top: number }>(), at = new THREE.Vector3()
  ctx.game.scene.traverse(node => {
    const mesh = node as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || !mesh.visible || mesh.name.endsWith('warm-up')) return
    let root: THREE.Object3D = mesh.skeleton.bones[0], shown = true
    while (root.parent && root.parent !== mesh.parent) root = root.parent
    for (let n: THREE.Object3D | null = root; n; n = n.parent) shown &&= n.visible
    root.getWorldPosition(at)
    if (shown && Math.hypot(wrapDelta(x, at.x, ctx.data.size), wrapDelta(z, at.z, ctx.data.size)) < reach) found.set(root.name, { x: at.x, z: at.z, top: at.y })
  })
  return found
}

// Nobody finds room ahead of these starts. In the Desert it is all sand of 28 to 67 in 100. There somebody lives a short drive away.
describe.each([['volcanic', 41], ['volcanic', 7], ['volcanic', 1009], ['desert', 90210], ['desert', 13], ['desert', 1009]] as const)('a start on %s, seed %i', (id, seed) => {
  it('has somebody living within a short drive', () => {
    const { data, sampler, clear } = world(id, seed), arrival = new Arrival(data, sampler, clear!), sea = worldLavaAltitude.value
    const homes = id === 'volcanic'
      ? planVolcanic(data, (x, z) => sampler.heightAt(x, z), sea, clear, arrival)!.groups[0].stops : [planDrylands({ data, sampler, clear, arrival }, sea)!]
    for (const home of homes) expect(Math.hypot(wrapDelta(arrival.x, home.x, data.size), wrapDelta(arrival.z, home.z, data.size))).toBeLessThanOrEqual(SHORT_DRIVE)
  }, 60_000)
})

// Seeds 2 and 3 had a trunk, a cycad and rosettes in the bank the herd walked (25 December 2026).
describe.each([2, 3, 373048])('the herd on Fire, seed %i', seed => {
  it('lives on a bank where no plant grows', () => {
    const { data, sampler, clear } = world('volcanic', seed), arrival = new Arrival(data, sampler, clear!), sea = worldLavaAltitude.value, { lava, size } = data
    const banks = { worldSize: size, strips: lava.rivers.map(r => ({ points: r.points, half: r.width * .5 })), discs: [...lava.pools, ...(lava.lake ? [lava.lake] : [])] }
    const plants = fireSites(sampler, (x, z) => lavaSurfaceAt(lava, x, z, sea), banks, FIRE_BANK_MARGIN).map(fireFootprint)
    expect(plants.length).toBeGreaterThan(100)
    const [a, b] = planVolcanic(data, (x, z) => sampler.heightAt(x, z), sea, clear, arrival, plants)!.groups[0].stops
    for (let t = 0; t <= 1; t += .1) for (const p of plants) {
      expect(Math.hypot(wrapDelta(p.x, a.x + (b.x - a.x) * t, size), wrapDelta(p.z, a.z + (b.z - a.z) * t, size))).toBeGreaterThan(p.reach + 3.5)
    }
  }, 60_000)
})

// The last Desert has room only past the first dunes, 48 m along the view.
describe.each([['desert', SEED], ['desert', 100028], ['badlands', SEED], ['swamp', SEED]] as const)('the first animal on %s, seed %i', (id, seed) => {
  it('is in sight at every moment, off the pad, the roads and the way ahead, and in one place for a desktop and a phone', () => {
    let clock = 1_800_000_000
    setDayClock(() => clock)
    params.set(qualityProfile.def.id, 1)
    const phone = createCast(world(id, seed))!, there = phone.arrival.taken
    phone.dispose()
    params.set(qualityProfile.def.id, 2)
    const ctx = world(id, seed), cast = createCast(ctx)!, { arrival } = cast
    expect(arrival.taken, 'somebody lives in the first view').toBeDefined()
    expect(there).toEqual(arrival.taken)
    const { x, z, away, dx, dz } = arrival.taken!
    expect(away).toBeGreaterThan(26)
    expect(away).toBeLessThanOrEqual(80)
    const ahead = away * (dx * arrival.hx + dz * arrival.hz), side = Math.abs(away * (dz * arrival.hx - dx * arrival.hz))
    expect(side / (ahead + 10), 'inside the picture of a phone held upright, from the chase camera').toBeLessThan(Math.tan(40 * Math.PI / 180) * 390 / 844)
    for (const base of ctx.data.spaceBases ?? []) for (const { x: bx, z: bz, r } of spaceBaseSolids(base)) for (let s = 0; s < 1; s += .02) {
      const px = arrival.x - arrival.hx * 10 * (1 - s) + away * dx * s, pz = arrival.z - arrival.hz * 10 * (1 - s) + away * dz * s
      expect(Math.hypot(wrapDelta(bx, px, ctx.data.size), wrapDelta(bz, pz, ctx.data.size)), 'nothing built in front of them').toBeGreaterThan(r)
    }
    for (let k = 0; k < MOMENTS; k++) {
      clock += 97
      for (let i = 1; i <= 2; i++) { clock += 1 / 60; cast.update(1 + k * 97 + i / 60) }
      const here = near(ctx, x, z, 20)
      let seen = 0
      for (const [name, animal] of here) {
        // Moths and birds may cross the way ahead. Nobody on foot may stand in it.
        if (animal.top < ctx.sampler.heightAt(animal.x, animal.z) + .3 && !arrival.open(animal.x, animal.z, 0)) throw Error(`${name} stands in the way at moment ${k}`)
        if (arrival.sees(animal.x, animal.z, .5)) seen++
      }
      expect(seen, `animals in sight at moment ${k}, of ${[...here.keys()].join(', ') || 'nobody'}`).toBeGreaterThan(0)
    }
    cast.dispose()
  }, 60_000)
})

// On v26.12.2504 a phone at Medium drew nobody on arrival in three of these worlds: the family stood past its draw distance (25 December 2026).
// Volcanic 107947 was one of them. It has another start since #1009, with nobody ahead: Volcanic 12 has its family furthest out, at 72 m.
describe.each([['volcanic', 12, /^Basalt tortoise \d$/], ['volcanic', SEED, /^Basalt tortoise \d$/], ['desert', SEED, /^(Fennec fox|Jerboa)$/],
  ['badlands', SEED, /^(Prairie dog (sentinel|west|east)|Burrowing owl)$/], ['swamp', SEED, /^Capybara( calf| with a passenger)?$/]] as const)('the family ahead on %s, seed %i, on a phone', (id, seed, kin) => {
  it('is drawn from the chase camera on arrival at every graphics level that draws animals, and not when animals are off', () => {
    params.set(qualityProfile.def.id, 1)
    const ctx = world(id, seed), cast = createCast(ctx)!, { arrival } = cast, { camera, scene } = ctx.game, { taken } = arrival
    expect(taken, 'somebody lives in the first view').toBeDefined()
    // Where the camera of a parked buggy stands.
    const x = arrival.x - 9.25 * arrival.hx, z = arrival.z - 9.25 * arrival.hz
    camera.position.set(x, ctx.sampler.heightAt(arrival.x, arrival.z) + 2.54, z)
    camera.updateMatrixWorld()
    const at = new THREE.Vector3(), family: THREE.Object3D[] = []
    scene.traverse(o => {
      if ((o as THREE.Mesh).isMesh || !kin.test(o.name)) return
      o.getWorldPosition(at)
      if (Math.hypot(wrapDelta(taken!.x, at.x, ctx.data.size), wrapDelta(taken!.z, at.z, ctx.data.size)) <= taken!.room + 1) family.push(o)
    })
    expect(family.length).toBeGreaterThan(0)
    let clock = 1
    for (const level of [0, 1, 2, 3, 4, 5] as const) {
      params.set(faunaRange.def.id, Number(presetCell('fauna.range', level, 'mobile') ?? faunaRange.def.default))
      cast.update(clock += 1 / 60)
      expect(family.filter(o => !o.visible).map(o => o.name), `not drawn at level ${level}`).toEqual([])
    }
    params.set(faunaRange.def.id, 0)
    cast.update(clock += 1 / 60)
    for (const o of family) expect(o.visible && o.parent!.visible, `${o.name} with animals off`).toBe(false)
    cast.dispose()
  }, 60_000)
})

describe('choosing who lives in the first view', () => {
  const ask: ArrivalAsk = { size: 2, room: 2, drawn: 100, tries: 3 }
  const family = (id: string, arrival: number | undefined, suits: boolean, asked: string[]): CastFamily => ({
    id, arrival, matches: () => true,
    create(ctx) {
      asked.push(id)
      if (arrival) ctx.arrival!.settle(id, ask, place => suits ? place : undefined)
      return { update() {}, dispose() {} }
    },
  })

  it('asks the largest animal first, passes to the next when the ground does not suit it, and gives the place once', () => {
    const asked: string[] = [], ctx = world('swamp')
    const cast = createCast(ctx, [family('birds', undefined, true, asked), family('small', .5, true, asked), family('middling', 1, true, asked), family('large', 3, false, asked)])!
    expect(asked).toEqual(['large', 'middling', 'small', 'birds'])
    expect(cast.arrival.taken?.family).toBe('middling')
    // Tools and tests read the families in the order they are listed.
    expect(cast.ids).toEqual(['birds', 'small', 'middling', 'large'])
  })

  it('leaves a start alone where no home can be seen, and the world keeps its animals', () => {
    const ctx = world('desert')
    const cast = createCast({ ...ctx, arrival: new Arrival(ctx.data, ctx.sampler, () => false) })!
    expect(cast.arrival.taken).toBeUndefined()
    expect(cast.ids).toContain('drylands-cast')
    cast.dispose()
  })
})
