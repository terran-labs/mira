import { describe, expect, it } from 'vitest'
import { plantClearance } from '../../src/world/creatures/plantClearance'
import { glacialFootprint } from '../../src/world/terrain/glacialFlora/plantFootprints'

describe('plants and wildlife share the same ground', () => {
  const tree = glacialFootprint({ x: 127, z: 0, kind: 'bristlecone', girth: 1.5, height: 1, y: 0, yaw: 0, tint: 1 })
  const plants = [tree, { x: 0, z: 0, reach: 2, trunkRadius: 0 }]
  const walk = plantClearance(256, plants, 'trunkRadius')
  const camp = plantClearance(256, plants, 'reach')

  it('reserves flowers and overhanging branches for a clearing but lets a walker brush them', () => {
    expect(camp.circle(-125, 0, 1)).toBe(false)
    expect(walk.circle(-125, 0, 1)).toBe(true)
    expect(camp.leg(-8, 0, 8, 0, 1)).toBe(false)
    expect(walk.leg(-8, 0, 8, 0, 1)).toBe(true)
  })

  it('checks the whole step across the seam including both ends and the body width', () => {
    const gap = tree.trunkRadius + .6
    expect(walk.leg(120, gap - .01, -120, gap - .01, .6)).toBe(false)
    expect(walk.leg(-120, gap + .01, 120, gap + .01, .6)).toBe(true)
    expect(walk.leg(127, 0, 127, 0, .6)).toBe(false)
    expect(walk.leg(113, 0, 126, 0, .6)).toBe(false)
    expect(walk.leg(126, 0, 113, 0, .6)).toBe(false)
  })
})
