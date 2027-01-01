import { beforeAll, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { grow as ice } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { grow as mire } from '../../src/world/terrain/mireFlora/flora'
import { plantTimber, timberImpact, timberOf, timberSite } from '../../src/world/terrain/timber'
import { blankSolid, treeCollider, treeShape, treeSolidsOf } from '../../src/world/terrain/trees'
import { grow as tropic } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

// Probe the drawn trunk independently of the collider. Rey used to run
// more than half a metre into the bark before the narrow post stopped him.
function ring(x: number, y: number, z: number, radius: number) {
  return { at: new Vector3(x, y, z), shape: new RAPIER.Cylinder(.01, radius) }
}

function trunkRings(wood: ReturnType<typeof timberOf>, yaw: number) {
  const p = wood.struts.find(s => s.role === 'trunk')!.points
  const rings = [], c = Math.cos(yaw), s = Math.sin(yaw)
  for (let j = 4; j < p.length; j += 4) {
    for (let n = 0; n < 6; n++) {
      const at = (i: number) => p[j - 4 + i] + (p[j + i] - p[j - 4 + i]) * n / 6
      const x = at(0), y = at(1), z = at(2)
      if (y > .2 && y < 1.8) rings.push(ring(x * c + z * s, y, z * c - x * s, at(3)))
    }
  }
  return rings
}

// Forest meshes have no recorded centreline. Average each ring of bark,
// excluding the branches outside the first metre.
function forestRings(species: number) {
  const pos = treeShape(species, 'near').getAttribute('position')
  const bands = new Map<number, number[]>()
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i), r = Math.hypot(pos.getX(i), pos.getZ(i))
    if (y <= .2 || y >= 1.8 || r >= 1) continue
    const band = Math.round(y * 5) / 5
    if (!bands.has(band)) bands.set(band, [])
    bands.get(band)!.push(r)
  }
  return Array.from(bands, ([y, radii]) => ring(0, y, 0, radii.reduce((a, b) => a + b) / radii.length))
}

type Wood = number | ReturnType<typeof timberOf>

function plant(world: RAPIER.World, wood: Wood, yaw: number) {
  if (typeof wood !== 'number') {
    plantTimber(world, timberSite({ x: 0, y: 0, z: 0, yaw }, wood, 1), 0, 0)
    return
  }
  const trees = new Float32Array(TREE_STRIDE)
  trees[3] = 1
  trees[4] = wood
  const stem = blankSolid()
  treeSolidsOf({ trees, treeOriginalSlots: undefined, seed: 1 }, 0, 0, 0, false, [stem, blankSolid()])
  world.createCollider(treeCollider(stem, true))
}

function walk(wood: Wood, yaw: number, rings: ReturnType<typeof ring>[], pace: number, side: number) {
  const h = harness(), upright = new Quaternion()
  try {
    plant(h.world, wood, yaw)
    const rey = new Rey(h.game, h.terrain, new Vector3(side, 1.2, 8), 0)
    rey.isLocal = false
    h.step(rey, 50)
    const hull = Array.from({ length: rey.body.numColliders() }, (_, i) => rey.body.collider(i))
      .filter(c => c.isEnabled() && !c.isSensor())
    let nearest = Infinity
    for (let i = 0; i < 400; i++) {
      rey.input.y = pace
      timberImpact(h.world, rey.body, FIXED_DT)
      h.step(rey)
      for (const part of hull) for (const { shape, at } of rings) {
        const contact = part.contactShape(shape, at, upright, 6)
        if (contact) nearest = Math.min(nearest, contact.distance)
      }
    }
    expect(rey.isHoverboarding).toBe(false)
    return nearest
  } finally {
    h.world.free()
  }
}

it('stops Rey at the bark of the same trees that stop vehicles', () => {
  const kinds = {
    fig: timberOf(tropic, 1, 803), bristlecone: timberOf(ice, 'bristlecone'),
    crown: timberOf(mire, 'crown'), fir: SPECIES.alpineFir, conifer: SPECIES.conifer,
  }
  for (const [name, wood] of Object.entries(kinds)) {
    // The two forest trunks are rotationally symmetric.
    const turns = typeof wood === 'number' ? 1 : 8
    for (let turn = 0; turn < turns; turn++) {
      const yaw = turn * Math.PI / 4
      const rings = typeof wood === 'number' ? forestRings(wood) : trunkRings(wood, yaw)
      for (const pace of [.3, 1]) for (const side of [0, .3]) {
        const gap = walk(wood, yaw, rings, pace, side)
        const approach = `${name}, turn ${turn}, input ${pace}, offset ${side}`
        expect(Number.isFinite(gap), approach).toBe(true)
        expect(gap, approach).toBeGreaterThanOrEqual(-.2)
      }
    }
  }
})
