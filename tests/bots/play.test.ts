/**
 * Bots playing with people (src/bots/play/PlayDirector.ts). Bugs caught: a person who says stop
 * and is grabbed again; a grab with no word first; a grab on someone new, busy or just played
 * with; breaking free three times not counting as stop; the first play not saying how to stop.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { BREAKS_ARE_STOP, COOLDOWN_S, NEW_FOR_S, PlayDirector, playWithMe, type PlayHooks, type PlayPerson, type Tug } from '../../src/bots/play/PlayDirector'
import { HostBanter, type BanterNet } from '../../src/bots/banter/HostBanter'
import type { BotTerrain } from '../../src/bots/BotBrain'
import type { Game } from '../../src/core/Game'
import type { Vehicle } from '../../src/vehicles/Vehicle'

const vehicle = (x: number, y = 0, vx = 0) => ({
  body: {
    translation: () => ({ x, y, z: 0 }),
    linvel: () => ({ x: vx, y: 0, z: 0 }),
    rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    isValid: () => true,
  },
  object: { userData: {} },
  zorbed: false,
}) as unknown as Vehicle

function room(options: { busy?: boolean; allows?: boolean; unavailable?: boolean; sayOk?: boolean; bots?: number; attachImmediately?: boolean; extraPeople?: PlayPerson[]; seed?: string } = {}) {
  let t = 0
  const said: { bot: number; text: string; exempt: boolean }[] = []
  const tugs: { bot: number; cancelled: boolean; finished: boolean }[] = []
  const attached = new Set<number>()
  const person: { id: number; name: string; vehicle: Vehicle; allows: boolean; busy: boolean; unavailable?: boolean } = {
    id: 1,
    name: 'Ada',
    vehicle: vehicle(0),
    allows: options.allows ?? true,
    busy: options.busy ?? false,
    ...(options.unavailable !== undefined ? { unavailable: options.unavailable } : {}),
  }
  const peopleList: PlayPerson[] = [person, ...(options.extraPeople ?? [])]
  const bots = Array.from({ length: options.bots ?? 3 }, (_, i) => ({ id: 0xff00 + i, vehicle: vehicle(10 + i), free: true }))
  const hooks: PlayHooks = {
    now: () => t, explore: () => true, people: () => peopleList, bots: () => bots,
    tug: (bot) => {
      const rec = { bot, cancelled: false, finished: false }
      tugs.push(rec)
      if (options.attachImmediately !== false) attached.add(bot)
      return { get finished() { return rec.finished || rec.cancelled }, cancel: () => { rec.cancelled = true; attached.delete(bot) } } satisfies Tug
    },
    attached: (bot) => attached.has(bot),
    say: (bot, text, exempt = false) => { if (options.sayOk === false && !exempt) return false; said.push({ bot, text, exempt }); return true },
    distance: (a, b) => Math.abs(a.body.translation().x - b.body.translation().x),
  }
  const play = new PlayDirector(hooks, options.seed ?? 'test')
  const run = (seconds: number) => { for (let i = 0; i < seconds * 2; i++) { t += 0.5; play.update() } }
  /** Run until a play is under way (at most an hour); returns whether one started. */
  const untilPlaying = () => { for (let i = 0; i < 7200 && !play.current; i++) { t += 0.5; play.update() } return play.current !== null }
  return { play, run, untilPlaying, said, tugs, attached, person, advance: (s: number) => { t += s } }
}

afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

describe('bots playing with people', () => {
  it('plays, saying so first, and the first time says how to stop', () => {
    params.set('bots.playRate', 30)
    const r = room()
    expect(r.untilPlaying()).toBe(true)
    expect(r.tugs.length).toBeGreaterThan(0)
    expect(r.said[0].text).toMatch(/say stop/i)
  })
  it('never grabs without a line first: no budget, no play', () => {
    params.set('bots.playRate', 30)
    const r = room({ sayOk: false })
    r.run(3600)
    expect(r.tugs).toEqual([])
  })
  it('never someone new, busy, or who said no in their settings', () => {
    params.set('bots.playRate', 30)
    const fresh = room(); fresh.run(NEW_FOR_S - 10); expect(fresh.tugs).toEqual([])
    const busy = room({ busy: true }); busy.run(3600); expect(busy.tugs).toEqual([])
    const no = room({ allows: false }); no.run(3600); expect(no.tugs).toEqual([])
  })
  it('waits the cooldown before playing with the same person again', () => {
    params.set('bots.playRate', 30)
    const r = room()
    expect(r.untilPlaying()).toBe(true)
    const first = r.tugs.length
    r.run(30)
    expect(r.play.current).toBeNull()
    r.run(COOLDOWN_S - 60)
    expect(r.tugs.length).toBe(first)
    expect(r.untilPlaying()).toBe(true)
    expect(r.tugs.length).toBeGreaterThan(first)
  })
  it('a stop request ends every grab on them at once, kindly, and no play ever again', () => {
    params.set('bots.playRate', 30)
    const r = room()
    expect(r.untilPlaying()).toBe(true)
    r.play.hear(1, 'stop it')
    expect(r.tugs.every(t => t.cancelled)).toBe(true)
    expect(r.play.current).toBeNull()
    const acks = r.said.filter(s => s.exempt)
    expect(acks).toHaveLength(1)
    const before = r.tugs.length
    r.run(COOLDOWN_S * 3)
    expect(r.tugs.length).toBe(before)
    expect(r.play.stopped(1)).toBe(true)
  })
  it('during a play, an unhappy "ugh" counts as stop', () => {
    params.set('bots.playRate', 30)
    const r = room()
    expect(r.untilPlaying()).toBe(true)
    r.play.hear(1, 'ugh')
    expect(r.play.stopped(1)).toBe(true)
  })
  it(`breaking a bot's cord yourself ${BREAKS_ARE_STOP} times counts as stop`, () => {
    params.set('bots.playRate', 30)
    const r = room()
    expect(r.untilPlaying()).toBe(true)
    for (let i = 0; i < BREAKS_ARE_STOP - 1; i++) r.play.unhooked(1, 0xff00)
    expect(r.play.stopped(1)).toBe(false)
    r.play.unhooked(1, 0xff00)
    expect(r.play.stopped(1)).toBe(true)
  })
  it('outside a play, a bare "no" or "stop" to the banter does not end play', () => {
    params.set('bots.playRate', 30)
    const r = room()
    r.run(NEW_FOR_S - 30)
    r.play.hear(1, 'no'); r.play.hear(1, 'stop'); r.play.hear(1, "don't")
    expect(r.play.stopped(1)).toBe(false)
    r.play.hear(1, 'leave me alone')
    expect(r.play.stopped(1)).toBe(true)
  })
  it('a stopped person comes back by asking, with one kind reply, or by toggling their setting', () => {
    params.set('bots.playRate', 30)
    const r = room()
    expect(r.untilPlaying()).toBe(true)
    r.play.hear(1, 'stop it')
    expect(r.play.stopped(1)).toBe(true)
    const lines = r.said.length
    expect(r.play.hear(1, 'ok you can grab me')).toBe(true)
    expect(r.play.stopped(1)).toBe(false)
    expect(r.said.length).toBe(lines + 1)
    expect(r.said.at(-1)!.exempt).toBe(false)
    r.play.hear(1, 'leave me alone')
    expect(r.play.stopped(1)).toBe(true)
    ;(r.person as { allows: boolean }).allows = false; r.run(1)
    ;(r.person as { allows: boolean }).allows = true; r.run(1)
    expect(r.play.stopped(1)).toBe(false)
  })
  it('the room setting turns it off', () => {
    params.set('bots.playRate', 30); params.set('bots.play', false)
    const r = room()
    r.run(3600)
    expect(r.tugs).toEqual([])
  })
  it('lets go within 0.5s and without a word when "Bots may play with me" is turned off mid-play (#979)', () => {
    params.set('bots.playRate', 30)
    for (const attachImmediately of [false, true]) {
      const r = room({ attachImmediately })
      expect(r.untilPlaying()).toBe(true)
      const linesBefore = r.said.length
      r.person.allows = false
      r.run(0.5)
      expect(r.play.current).toBeNull()
      expect(r.tugs.every(t => t.cancelled)).toBe(true)
      expect(r.attached.size).toBe(0)
      expect(r.said.length).toBe(linesBefore)
      // Stays off while the switch remains off.
      const before = r.tugs.length
      r.run(COOLDOWN_S * 2)
      expect(r.tugs.length).toBe(before)
    }
  })
  it('calls off an active or in-flight grab when the player pauses or enters liquid, but not on a road bump (#979)', () => {
    params.set('bots.playRate', 30)
    const r = room({ attachImmediately: false })
    expect(r.untilPlaying()).toBe(true)
    const linesBefore = r.said.length
    // An ordinary hop or burst of speed sets busy without unavailable: the grab continues.
    r.person.busy = true
    r.run(1)
    expect(r.play.current).not.toBeNull()
    expect(r.tugs.some(t => t.cancelled)).toBe(false)
    // Pausing or entering lava/water sets unavailable: cancels immediately without a word.
    r.person.unavailable = true
    r.run(0.5)
    expect(r.play.current).toBeNull()
    expect(r.tugs.every(t => t.cancelled)).toBe(true)
    expect(r.said.length).toBe(linesBefore)
  })
  it('still allows normal playful grabs with another willing player after one player opts out (#979)', () => {
    params.set('bots.playRate', 30)
    const bob: PlayPerson = { id: 2, name: 'Bob', vehicle: vehicle(5), allows: true, busy: false }
    const r = room({ extraPeople: [bob] })
    expect(r.untilPlaying()).toBe(true)
    const optedOut = r.play.current!.person
    if (optedOut === 1) r.person.allows = false
    else (bob as { allows: boolean }).allows = false
    r.run(0.5)
    expect(r.play.current).toBeNull()
    expect(r.untilPlaying()).toBe(true)
    expect(r.play.current!.person).toBe(optedOut === 1 ? 2 : 1)
  })
  it('cancels every bot in a multi-bot pin immediately when the player opts out or becomes unavailable (#979)', () => {
    params.set('bots.playRate', 30)
    let r: ReturnType<typeof room> | null = null
    for (let i = 0; i < 40; i++) {
      const candidate = room({ seed: `pin-seed-${i}`, bots: 3 })
      if (candidate.untilPlaying() && candidate.play.current?.pin && candidate.tugs.length >= 2) {
        r = candidate
        break
      }
    }
    expect(r).not.toBeNull()
    const linesBefore = r!.said.length
    r!.person.allows = false
    r!.run(0.5)
    expect(r!.play.current).toBeNull()
    expect(r!.tugs.length).toBeGreaterThanOrEqual(2)
    expect(r!.tugs.every(t => t.cancelled)).toBe(true)
    expect(r!.attached.size).toBe(0)
    expect(r!.said.length).toBe(linesBefore)
  })
  it('HostBanter.playPeople flags paused and liquid players as unavailable and honours local playWithMe (#979)', () => {
    const pos = { x: 0, y: 1, z: 0 }
    const vel = { x: 0, y: 0, z: 0 }
    let paused = false
    let liquidHeight = -10
    const v = {
      body: {
        translation: () => pos,
        linvel: () => vel,
        rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
        isValid: () => true,
      },
      object: { userData: {} },
      zorbed: false,
    } as unknown as Vehicle
    const players = new Map([
      [1, { id: 1, name: 'Sam', kind: 'buggy', bot: false, play: true }],
    ])
    const net = {
      id: 1,
      connected: true,
      isHost: true,
      hostTerm: 1,
      mode: 2,
      players,
      chat: { lines: [], subscribe: () => () => {} },
      displayName: () => 'Sam',
      vehicleOf: (id: number) => (id === 1 ? v : null),
      botGearHooks: { act: () => false },
      botCord: () => null,
      pausedOf: (id: number) => (id === 1 ? paused : false),
      sayAsBot: () => {},
      onBotUnhooked: undefined,
    } as unknown as BanterNet
    const terrain = {
      heightAt: () => 0,
      liquidHeightAt: () => liquidHeight,
      spawnPoint: () => ({ position: { x: 0, y: 0, z: 0 } }),
      onRegenerate: () => () => {},
    } as unknown as BotTerrain
    const game = { time: 0, world: {} } as unknown as Game
    const banter = new HostBanter(game, terrain, net, { vehicles: [], brainList: [], setCreatureEncounterSpeaker: () => {} })
    const samplePeople = () => (banter as unknown as { playPeople(): PlayPerson[] }).playPeople()

    try {
      // Dry, moving calmly, allowed -> eligible and available.
      expect(samplePeople()[0]).toMatchObject({ id: 1, allows: true, busy: false, unavailable: false })

      // Fast driving sets busy without unavailable (ordinary speed/bumps do not cancel an active grab).
      vel.x = 25
      expect(samplePeople()[0]).toMatchObject({ allows: true, busy: true, unavailable: false })
      vel.x = 0

      // Pausing sets both busy and unavailable.
      paused = true
      expect(samplePeople()[0]).toMatchObject({ busy: true, unavailable: true })
      paused = false

      // Entering lava or water (liquid above ground and y < liquid + 1) sets busy and unavailable.
      liquidHeight = 2
      expect(samplePeople()[0]).toMatchObject({ busy: true, unavailable: true })
      liquidHeight = -10

      // Switching local "Bots may play with me" off immediately sets allows = false before profile echo.
      params.set(playWithMe.def.id, false)
      expect(samplePeople()[0]).toMatchObject({ allows: false, unavailable: false })
    } finally {
      banter.dispose()
    }
  })
})
