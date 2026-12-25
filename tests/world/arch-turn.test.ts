/**
 * World arch (#993): what must stay true while one world's look gives way to the next at a crossing.
 *
 * A player would see each of these as a bug: a ring over them that changes colour in one frame, as
 * its far arch is built or because a frame was long, and one left in the wrong world's colours.
 */
import { describe, expect, it } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import { type ArchMaterial, createArchMaterial } from '../../src/world/arch/archMaterial'
import { StoneTurn, turnOn, turnShown } from '../../src/world/arch/crossingTurn'

/** Everything the stone is drawn with that is not baked into its mesh. */
const look = (stone: ArchMaterial): Record<string, number[]> => Object.fromEntries(Object.entries(stone.uniforms).map(([name, { value }]) =>
  [name, typeof value === 'number' ? [value] : (value as { toArray(): number[] }).toArray()]))

describe('the ring over the picture at a crossing', () => {
  it('keeps its colours in the step the far arch is built, and ends in exactly the far world\'s', () => {
    const near = RECIPE_IDS.indexOf('alpine')
    for (const far of RECIPE_IDS.keys()) {
      const stone = createArchMaterial(near), before = look(stone), turn = new StoneTurn(stone, far), label = RECIPE_IDS[far]
      expect(look(stone), label).toEqual(before)
      turn.show(0.4)
      const under = look(stone)
      // As `buildArch` does to the one stone all arches share.
      stone.setWorldLook(far)
      turn.aim()
      expect(look(stone), label).toEqual(under)
      turn.show(1)
      expect(look(stone), label).toEqual(look(createArchMaterial(far)))
      // A crossing whose far ground never came.
      turn.show(0)
      expect(look(stone), label).toEqual(before)
    }
  })

  it('does not change in the one long frame in which the far ground is made', () => {
    let share = turnOn(0, 2), frames = 1
    expect(turnShown(share)).toBeLessThan(0.1)
    for (; share < 1 && frames < 1000; frames++) share = turnOn(share, 2)
    expect(turnShown(share)).toBe(1)
  })
})
