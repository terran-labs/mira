import { describe, expect, it, vi } from 'vitest'
import { CreatureEncounter, type CreatureTarget } from '../../src/bots/play/CreatureEncounter'

const shark: CreatureTarget = {
  id: 'whale-shark:1', species: 'whale-shark', name: 'whale shark',
  position: { x: -490, y: -8, z: 0 }, heading: 0, speed: 3, length: 14, waterline: 0,
  tail: { key: 1, position: { x: -490, y: -8, z: -4 } },
}

describe('bot creature encounters', () => {
  it('uses the nearest image for steering and the actual creature position for the sighting', () => {
    const visit = new CreatureEncounter(shark.id, false)
    const emit = vi.fn(() => true)
    expect(visit.step(1, shark, { x: 499, y: -8, z: 0 }, 1000, emit, () => null)).toBe(true)
    expect(visit.goal.swim.animalX).toBe(510)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'sighting', creatureId: shark.id, position: shark.position,
    }))
  })

  it('announces a tow only after attachment and clears the tether when released', () => {
    const visit = new CreatureEncounter(shark.id, true)
    const emit = vi.fn(() => true)
    const release = vi.fn()
    let state: 'pending' | 'attached' = 'pending'
    const tryTow = vi.fn(() => ({ state: () => state, release }))
    const here = { x: -490, y: -8, z: -14 }
    for (let i = 0; i < 7; i++) visit.step(1, shark, here, 1000, emit, tryTow)
    expect(tryTow).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(visit.goal.swim.tethered).toBe(false)

    state = 'attached'
    visit.step(1, shark, here, 1000, emit, tryTow)
    expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'tow' }))
    expect(visit.goal.swim.tethered).toBe(true)
    visit.step(5, shark, here, 1000, emit, tryTow)
    expect(release).toHaveBeenCalledTimes(1)
    expect(visit.goal.swim.tethered).toBe(false)
  })

  it('ends an approach when the animal leaves reach', () => {
    const visit = new CreatureEncounter(shark.id, false)
    expect(visit.step(1, shark, { x: 0, y: -8, z: 0 }, 1000, () => false, () => null)).toBe(false)
  })
})
