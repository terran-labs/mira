import { beforeAll, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Jet } from '../../src/vehicles/Jet'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { FOOT_SINK } from '../../src/world/terrain/forestWood'
import { hash2 } from '../../src/world/terrain/noise'
import { coniferVariants } from '../../src/world/terrain/conifers/coniferForest'
import { plantedConiferVariant } from '../../src/world/terrain/conifers/coniferVariants'
import { grow as ice } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { grow as tropic } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { grow as fire } from '../../src/world/terrain/fireFlora/plants'
import { grow as mire } from '../../src/world/terrain/mireFlora/flora'
import { grow as desert } from '../../src/world/terrain/biomeFlora/desertSpecies'
import { plantTimber, struckTimber, timberImpact, timberOf, timberSite } from '../../src/world/terrain/timber'
import { blankSolid, treeCollider, treeShape, treeSolidsOf, type TreeSolid } from '../../src/world/terrain/trees'
import { TreeFlex } from '../../src/world/terrain/treeFlex'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

// The visible height comes from the mesh, never the collider under test.
function fly(h: ReturnType<typeof harness>, top: number, name: string, ground = 0) {
  const jet = new Jet(h.game, h.terrain, new Vector3(0, top, 12))
  try {
    for (const fraction of [.6, .75, .9]) {
      jet.teleport(new Vector3(0, ground + (top - ground) * fraction, 12))
      jet.body.setLinvel({ x: 0, y: 0, z: -48 }, true)
      h.world.step()
      let touched = false
      for (let i = 0; i < 22; i++) {
        timberImpact(h.world, jet.body, FIXED_DT)
        h.world.step()
        // A swept hit can brake the hull before Rapier emits a solver contact.
        touched ||= struckTimber(jet.body) || jet.touchingSolid(true)
        expect(Number.isFinite(jet.body.linvel().z)).toBe(true)
      }
      expect(touched, name + ' at ' + fraction).toBe(true)
      // A curved trunk (Sunvault) can divert the Jet around the post.
      // Crossing its Z plane is fine as long as it left the flight line.
      const p = jet.body.translation()
      expect(p.z > 0 || Math.abs(p.x) > jet.size / 4, name + ' at ' + fraction).toBe(true)
    }
  } finally { jet.dispose(); h.world.free() }
}

it('a flying Jet hits the solid leader through the upper half of each forest tree', () => {
  const kinds = { alpineFir: 'fir', alpineHemlock: 'pine', alpinePine: 'sierraPine', alpineKrum: 'krum',
    redwood: 'redwood', redwoodYoung: 'redwoodYoung', aspen: 'aspen', cottonwood: 'cottonwood',
    willow: 'willow', broadleaf: 'alder' } as const
  const seed = 71, scale = 1.25, ground = 40
  for (const [name, kind] of Object.entries(kinds)) {
    const species = SPECIES[name as keyof typeof kinds]
    const trees = new Float32Array(TREE_STRIDE)
    trees.set([0, ground, 0, scale, species])
    const v = coniferVariants()[plantedConiferVariant(kind, scale, hash2(0, 7, seed) >>> 20, ground)]
    const top = Math.max(v.base.boundingBox!.max.y, v.detail?.boundingBox!.max.y ?? 0)
    const h = harness(0, false), out: TreeSolid[] = [blankSolid(), blankSolid()]
    const count = treeSolidsOf({ trees, seed, treeOriginalSlots: undefined }, 0, 0, 0, true, out)
    for (const piece of out.slice(0, count)) h.world.createCollider(treeCollider(piece, true))
    const tip = ground + scale * (top - FOOT_SINK[species])
    expect(Math.max(...out.map(s => s.y + s.half))).toBeCloseTo(tip)
    fly(h, tip, name, ground)
  }
})

it('legacy conifers, broadleaves and palms stay solid to the top', () => {
  for (const species of [SPECIES.conifer, SPECIES.broadleaf, SPECIES.palm, SPECIES.snag]) {
    const g = treeShape(species)
    g.computeBoundingBox()
    const trees = new Float32Array([0, 0, 0, 1, species]), out: TreeSolid[] = [blankSolid(), blankSolid()]
    const count = treeSolidsOf({ trees, seed: 7, treeOriginalSlots: undefined }, 0, 0, 0, false, out)
    const tip = g.boundingBox!.max.y - FOOT_SINK[species]
    expect(Math.max(...out.map(s => s.y + s.half))).toBeCloseTo(tip)
    const h = harness(0, false)
    for (const piece of out.slice(0, count)) h.world.createCollider(treeCollider(piece, true))
    fly(h, tip, String(species))
    g.dispose()
  }
})

it('biome timber reaches the rendered crowns without projecting the branches onto the road', () => {
  for (const [name, wood] of [
    ['bristlecone', timberOf(ice, 'bristlecone')], ['fig', timberOf(tropic, 1, 803)],
    ['araucaria', timberOf(fire, 'araucaria')], ['crown', timberOf(mire, 'crown')], ['Sunvault', timberOf(desert, 'Sunvault')],
  ] as const) {
    const h = harness(0, false)
    const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, wood, 1)
    const pieces = plantTimber(h.world, site, 0, 0)
    expect(pieces.length).toBeGreaterThan(0)
    expect(wood.crownTop).toBeGreaterThan(0)
    fly(h, wood.crownTop!, name)
  }
})

it('a clipped tree sways with the impulse, settles exactly and leaves no permanent tilt', () => {
  function run() {
    const flex = new TreeFlex()
    const history: number[] = []
    const forest = { flex(_i: number, x: number, z: number) {
      expect(Number.isFinite(x + z)).toBe(true)
      expect(z).toBeCloseTo(-x, 8)
      history.push(x)
    } }
    flex.strike(1, 4000, -4000)
    flex.strike(1, NaN, Infinity)
    for (let i = 0; i < 500 && flex.size; i++) {
      flex.step(FIXED_DT)
      flex.draw(forest)
    }
    expect(history[0]).toBeGreaterThan(0)
    expect(Math.min(...history)).toBeLessThan(0)
    expect(history.at(-1)).toBe(0)
    expect(flex.size).toBe(0)
    return history
  }
  expect(run()).toEqual(run())
})
