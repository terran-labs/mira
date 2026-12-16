import { afterEach, expect, it, vi } from 'vitest'
import { botChatter, botChatterAmount } from '../../../shared/chat'
import { params } from '../../../shared/params'
import { CreatureLines, creatureLocation } from '../../../src/bots/banter/creatureLines'
import { BanterDirector, type BanterBot } from '../../../src/bots/banter/Director'
import type { CreatureEncounterEvent } from '../../../src/bots/play/CreatureEncounter'

const SIGHTING = {
  kind: 'sighting', creatureId: 'shark-1', species: 'whale-shark', name: 'whale shark',
  position: { x: 80, y: -5, z: 0 },
} satisfies CreatureEncounterEvent
const LOCATION = 'east of the arrival pad'

it('locates a sighting from the shared arrival pad, including across a seam', () => {
  expect(creatureLocation(SIGHTING.position, { x: 0, z: 0 })).toBe(LOCATION)
  expect(creatureLocation({ x: -470, z: 0 }, { x: 480, z: 0 }, 1000)).toBe(LOCATION)
  expect(creatureLocation({ x: 0, z: -60 }, { x: 0, z: 0 })).toBe('north of the arrival pad')
  expect(creatureLocation({ x: 0, z: 1 }, { x: 0, z: 0 })).toBe('near the arrival pad')
  expect(creatureLocation({ x: NaN, z: 0 }, { x: 0, z: 0 })).toBeNull()
})

it('shares a cooldown across bots and only selects a tow line on a tow event', () => {
  const lines = new CreatureLines()
  const firstBot = vi.fn(() => true)
  const secondBot = vi.fn(() => true)
  expect(lines.announce(0, SIGHTING, LOCATION, firstBot)).toBe(true)
  expect(firstBot).toHaveBeenCalledExactlyOnceWith('creature.sighting', { feature: 'whale shark east of the arrival pad' })
  expect(lines.announce(1, { ...SIGHTING, creatureId: 'shark-2' }, LOCATION, secondBot)).toBe(false)
  expect(lines.announce(150, SIGHTING, LOCATION, secondBot)).toBe(false)
  expect(secondBot).not.toHaveBeenCalled()
  expect(lines.announce(151, { ...SIGHTING, kind: 'tow' }, LOCATION, secondBot)).toBe(true)
  expect(secondBot).toHaveBeenCalledExactlyOnceWith('creature.tow', { feature: 'whale shark east of the arrival pad' })
})

afterEach(() => {
  params.set(botChatter.def.id, botChatter.def.default)
  params.set(botChatterAmount.def.id, botChatterAmount.def.default)
})

it('uses the ordinary chatter setting and budget, with no cooldown on a declined line', () => {
  const bot: BanterBot = {
    id: 0xff00, name: 'Temolin Dust Clerk', x: 0, y: 0, z: 0, speed: 0,
    activity: 'road', caption: 'cruising the road', stuckFor: 0, flippedFor: 0,
    bogFor: 0, airFor: 0, resets: 0, nearLava: false, sight: null,
  }
  const spoken = vi.fn()
  const director = new BanterDirector({
    now: () => 0, bots: () => [bot], players: () => [], hour: () => 12,
    planet: () => 'island', sea: () => 'water', cloudy: () => false, feature: () => null,
  }, { say: spoken, direct: () => true, allows: () => true })
  director.tick()
  const lines = new CreatureLines()
  const attempt = () => lines.announce(0, SIGHTING, LOCATION, (key, context) => director.sayEvent(bot.id, key, context))

  params.set(botChatter.def.id, false)
  expect(attempt()).toBe(false)
  params.set(botChatter.def.id, true)
  params.set(botChatterAmount.def.id, 0)
  expect(attempt()).toBe(false)
  expect(director.pending).toBe(0)
  params.set(botChatterAmount.def.id, 1)
  expect(attempt()).toBe(true)
  director.tick()
  expect(spoken).toHaveBeenCalledExactlyOnceWith(bot.id, expect.stringMatching(/^Whale shark east of the arrival pad\./))
})
