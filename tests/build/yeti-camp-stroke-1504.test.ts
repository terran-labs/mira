/**
 * Somebody shapes the ground beside the Yetis' fire (#1504).
 *
 * Most of the new camp is made while the old one still stands, and the shields are kept from one making to the next. So is the village
 * in the cave behind it, which is made with the camp for whoever is near.
 * The bugs this catches: a camp that stands on the ground as it was, a shield that whoever joins later does not see, and
 * a family that is away for a moment or there twice while the ground changes under it. And a village made again in the one frame
 * they change in, which held the picture for whoever stood beside the fire.
 */
import * as THREE from 'three/webgpu'
import { afterEach, expect, it, vi } from 'vitest'
import type { Game } from '../../src/core/Game'
import { createCast, reshapeCastSteps } from '../../src/world/creatures/cast'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { findYetiHomeCavern } from '../../src/world/terrain/caves/yetiHomeCave'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { generateTerrain, type GenerateOptions, type TerrainData } from '../../src/world/terrain/generate'
import { NotingSampler, changedGround } from '../../src/world/terrain/groundTiles'
import { LeadKeeper } from '../../src/world/terrain/leadKeeper'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { wrapCoord } from '../../shared/wrap'

const SEED = 526290 // public Glacial
afterEach(() => { setDayClock(() => Date.now() / 1000); vi.restoreAllMocks() })

/** Everything a camp has in the world and every shield of the family, in numbers. */
function seen(scene: THREE.Scene) {
  const camp: Record<string, number[][]> = {}, shields: Record<string, unknown> = {}
  for (const place of ['Yeti camp', 'Yeti cave civilization']) scene.getObjectByName(place)!.traverse(node => {
    if (!(node instanceof THREE.Mesh)) return
    const { position } = node.geometry.attributes, { index, drawRange } = node.geometry
    const drawn = index && Array.from(index.array.slice(0, Math.min(index.count, drawRange.count)))
    camp[`${place}: ${node.name}`] = [Array.from(position.array as Float32Array), drawn ?? []]
  })
  scene.getObjectByName('Glacial residents')!.children.forEach((body, i) => {
    if (body.userData.shieldBounds) shields[`${body.name} ${i}`] = { ...body.userData.shieldBounds }
  })
  return { camp, shields }
}

it('has the camp and the shields that a late arrival has, and never two camps or none', () => {
  setDayClock(() => 1_800_000_000)
  applyPlanet('ice', SEED, { nameSeed: 1, resetWorld: true, fresh: true })
  snapSeaLevel()
  const make = (how?: GenerateOptions): TerrainData => generateTerrain(SEED, currentTerrainSettings(), how)
  const made = make(), ground = new NotingSampler(made), leads = new LeadKeeper()
  leads.sync(made, 1, true)
  // Whoever shapes the ground stands at the mouth of the hall, so that its village is made with the camp.
  const hall = findYetiHomeCavern(made)!.yetiSanctuary!, camera = new THREE.PerspectiveCamera()
  camera.position.set(hall.hearthX, hall.hearthY + 2, hall.hearthZ)
  const context = (scene: THREE.Scene, sampler = ground): WorldFaunaContext => {
    const { data } = sampler, forest = forestOccupancy(data)
    return {
      data, sampler, leads: leads.plan,
      game: { scene, camera, isPaused: false, add() {}, remove() {} } as unknown as Game,
      clear: (x, z, r) => { sampler.note(x, z); return !forest.overlaps(x, z, r) },
      liquidHeightAt: (x, z) => { sampler.note(x, z); return -Infinity },
    }
  }
  const scene = new THREE.Scene(), keep = new Keepsakes()
  let cast = createCast(context(scene), undefined, keep)!
  const named = (name: string) => scene.children.filter(child => child.name === name).length
  const once = (when: string) => expect([named('Yeti camp'), named('Yeti cave civilization'), named('Glacial residents')], when).toEqual([1, 1, 1])
  once('at first')
  /** The shapes of the village inside, which no stroke outside the cave changes, and of the lanterns on the bank before it. */
  const shapes = (of: RegExp) => {
    const found: THREE.BufferGeometry[] = []
    scene.getObjectByName('Yeti cave civilization')!.traverse(node => { if (node instanceof THREE.Mesh && of.test(node.name)) found.push(node.geometry) })
    return found
  }
  const village = shapes(/^Yeti cave village/)
  expect([village.length, shapes(/^Lantern/).length]).toEqual([9, 2])
  const modelled = vi.spyOn(THREE.BufferGeometry.prototype, 'computeVertexNormals')
  const bearShore = () => cast.glacial!.plans.bears.find(home => home)!
  // Two beside the fire, where the camp stands on what they leave, and one where the bears live.
  for (const [what, at, a] of [
    ['a hill by the fire', () => cast.glacial!.plans.gathering!.hearth, 1.5],
    ['a hollow by the fire', () => cast.glacial!.plans.gathering!.hearth, 1],
    ['a hill on the shore', bearShore, 1.5],
  ] as const) {
    const old = ground.data, before = cast.glacial, lanternsNow = shapes(/^Lantern/), { x, z } = at()
    ground.data = make({ sculpt: [{ t: a === 1 ? SCULPT.carve : SCULPT.raise, x: wrapCoord(x + 9, old.size), z: wrapCoord(z, old.size), r: 14, a }] } as unknown as GenerateOptions)
    ground.data.made = made
    const moved = changedGround(old, ground.data)!, steps = reshapeCastSteps(cast, context(scene), asked => !moved.meets(asked), keep)
    for (;;) {
      const theirsNow = cast.glacial
      modelled.mockClear()
      const step = steps.next()
      once(what)
      if (cast.glacial !== theirsNow) {
        const large = modelled.mock.contexts.map(shape => (shape as THREE.BufferGeometry).getAttribute('position').count).filter(n => n > 400)
        expect(large, `${what}: corners of the shapes modelled in the frame they change in`).toEqual([])
      }
      if (step.done) { cast = step.value!; break }
    }
    expect(cast.glacial, `${what} has them made again`).not.toBe(before)
    expect(shapes(/^Yeti cave village/).every((shape, i) => shape === village[i]), `${what}: the village in the cave stays`).toBe(true)
    if (at === bearShore) expect(shapes(/^Lantern/).every((shape, i) => shape === lanternsNow[i]), 'far from the bank its lanterns stay').toBe(true)
    const theirs = new THREE.Scene(), late = createCast(context(theirs, new NotingSampler(ground.data)))!
    const mine = seen(scene), other = seen(theirs)
    expect(Object.keys(mine.shields).length, 'the family and the bears have shields').toBeGreaterThan(10)
    expect(mine.shields, what).toEqual(other.shields)
    expect(Object.keys(mine.camp), what).toEqual(Object.keys(other.camp))
    const differ = Object.keys(mine.camp).filter(name => mine.camp[name].some((list, i) => {
      const its = other.camp[name][i]
      return list.length !== its.length || list.some((v, k) => v !== its[k])
    }))
    expect(differ, `${what}: parts of the camp that stand otherwise for a late arrival`).toEqual([])
    late.dispose()
  }
  cast.dispose()
  keep.dispose()
}, 120_000)
