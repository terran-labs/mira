/** When bots play a tune on their horns, and which of them (#1023). */
import { describe, expect, it } from 'vitest'
import { gatherBand, HornBand, playing, type BandBrain } from '../../src/bots/HornBand'
import { aggression, botsTuneEvery } from '../../src/bots/params'
import type { Vehicle } from '../../src/vehicles/Vehicle'

const car = (x: number, z = 0) => ({ object: { position: { x, y: 0, z } } }) as unknown as Vehicle
const bot = (x: number, over: object = {}): BandBrain => ({
  vehicle: car(x), directive: null, mood: 'roam', raceGoal: null, match: null, gameTarget: null, holdRecovery: false,
  trouble: { stuck: 0, flipped: 0, bog: 0 }, mind: { activity: { kind: 'explore', leader: null } }, duck: { active: false, following: null }, ...over,
}) as BandBrain
const trailing = (x: number, leader: Vehicle, over: object = {}) => bot(x, { mood: 'chase', duck: { active: true, following: leader }, ...over })
const doing = (x: number, kind: string, leader: Vehicle | null = null, over: object = {}) => bot(x, { mind: { activity: { kind, leader } }, ...over })
const me = { x: 0, y: 0, z: 0 }

describe('the horn band', () => {
  it('is the line behind you, nearest first', () => {
    const player = car(0), line = [trailing(24, player), trailing(8, player), trailing(16, player)]
    expect(gatherBand(line, [me], 0)).toEqual([line[1].vehicle, line[2].vehicle, line[0].vehicle])
  })
  it('starts with the bot the others are following', () => {
    const lead = doing(30, 'donut'), tail = doing(12, 'follow', lead.vehicle)
    expect(gatherBand([tail, lead], [me], 0)).toEqual([lead.vehicle, tail.vehicle])
  })
  // Bug caught: horns going off in the middle of a race, a game, a chase or a rescue.
  it('never includes a bot with something else to do', () => {
    const player = car(0), isBot = () => false
    for (const busy of [{ raceGoal: {} }, { match: {} }, { gameTarget: player }, { holdRecovery: true }, { trouble: { stuck: 6, flipped: 0, bog: 0 } }, { trouble: { stuck: 0, flipped: 1, bog: 0 } },
      { directive: { kind: 'chase', leader: player, until: 9 } }, { directive: { kind: 'control', step: () => true } }, { directive: { kind: 'stay', until: 9 } }]) {
      expect(playing(trailing(8, player, busy), isBot), JSON.stringify(Object.keys(busy))).toBeNull()
    }
    expect(playing(bot(8, { mood: 'chase' }), isBot)).toBeNull()
    expect(playing(trailing(8, player), isBot)).toBe(player)
  })
  // Bug caught: a hovercraft and a jet trailing you, which follow through their minds and not in
  // the duckling line, never joining in. The default four bots have one of each.
  it('counts every kind of bot that is trailing someone, unless bots are set to ram', () => {
    const player = car(0), jet = doing(8, 'follow', player, { mood: 'chase' }), isBot = () => false
    expect(playing(jet, isBot)).toBe(player)
    expect(playing(doing(8, 'follow', player), isBot)).toBe(player)
    aggression.value = 2
    try { expect(playing(jet, isBot)).toBeNull() } finally { aggression.value = aggression.def.default }
  })
  it('sings round a campfire, but not on the way there', () => {
    let there = false
    const camper = bot(8, { directive: { kind: 'control', step: () => true, playful: () => there } })
    expect(playing(camper, () => false)).toBeNull()
    there = true
    expect(gatherBand([camper], [me], 0)).toEqual([camper.vehicle])
  })
  // Bug caught: the host leaves, and the next one's bots strike up the moment they take over.
  it('waits a while after taking over the bots', () => {
    const player = car(0), line = [trailing(8, player), trailing(16, player)]
    let mine: typeof line = [], played = 0
    const band = new HornBand({ brains: () => mine, people: () => [me], ready: () => true, wrap: () => 0, play: () => { played++ }, random: () => 0.5 })
    for (let t = 0; t < 600; t++) band.update(1)
    mine = line
    for (let t = 0; t < 25; t++) band.update(1)
    expect(played).toBe(0)
    for (let t = 0; t < 60; t++) band.update(1)
    expect(played).toBe(1)
  })
  it('needs company or a dance, and someone near enough to hear', () => {
    const player = car(0)
    expect(gatherBand([trailing(8, player)], [me], 0)).toBeNull()
    expect(gatherBand([doing(8, 'donut')], [me], 0)).toHaveLength(1)
    expect(gatherBand([doing(400, 'donut')], [me], 0)).toBeNull()
    expect(gatherBand([doing(8, 'explore'), doing(12, 'road')], [me], 0)).toBeNull()
    // The world wraps: 400 m one way is 12 m the other.
    expect(gatherBand([doing(400, 'donut')], [me], 412)).toHaveLength(1)
  })
  // Bug caught: a tune every few seconds for as long as bots follow you.
  it('plays now and then, and never with the setting at 0', () => {
    const player = car(0), line = [trailing(8, player), trailing(16, player)], tunes: number[] = []
    let ready = false
    const band = new HornBand({ brains: () => line, people: () => [me], ready: () => ready, wrap: () => 0, play: tune => { tunes.push(tune) }, random: () => 0.5 })
    const minutes = (n: number) => { for (let t = 0; t < n * 60; t += 0.1) band.update(0.1) }
    minutes(5); expect(tunes).toHaveLength(0)
    ready = true
    minutes(30)
    const expected = 30 * 60 / botsTuneEvery.value
    expect(tunes.length).toBeGreaterThan(expected * 0.7); expect(tunes.length).toBeLessThan(expected * 1.4)
    for (let i = 1; i < tunes.length; i++) expect(tunes[i]).not.toBe(tunes[i - 1])
    const before = tunes.length
    botsTuneEvery.value = 0
    try { minutes(10) } finally { botsTuneEvery.value = botsTuneEvery.def.default }
    expect(tunes).toHaveLength(before)
  })
})
