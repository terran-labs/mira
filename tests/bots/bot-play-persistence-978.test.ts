/**
 * Playful-bot stop and cooldown persistence across world rebuilds and host handoffs (#978).
 * Kept separate from tests/bots/play.test.ts so #978 and #979 merge with zero conflicts.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import type { BotPlayState } from '../../shared/protocol'
import { COOLDOWN_S, PlayDirector, type PlayHooks, type PlayPerson, type Tug } from '../../src/bots/play/PlayDirector'
import type { Vehicle } from '../../src/vehicles/Vehicle'

const vehicle = (x: number) => ({ body: { translation: () => ({ x, y: 0, z: 0 }), isValid: () => true } }) as unknown as Vehicle

function makeRoom(options: { seed?: string; startT?: number; onStateChange?: (person: number, state: BotPlayState) => void } = {}) {
  let t = options.startT ?? 0
  const said: { bot: number; text: string; exempt: boolean }[] = []
  const tugs: { bot: number; cancelled: boolean; finished: boolean }[] = []
  const attached = new Set<number>()
  const person: PlayPerson = { id: 1, name: 'Ada', vehicle: vehicle(0), allows: true, busy: false }
  const bots = Array.from({ length: 3 }, (_, i) => ({ id: 0xff00 + i, vehicle: vehicle(10 + i), free: true }))
  const hooks: PlayHooks = {
    now: () => t, explore: () => true, people: () => [person], bots: () => bots,
    tug: (bot) => {
      const rec = { bot, cancelled: false, finished: false }
      tugs.push(rec); attached.add(bot)
      return { get finished() { return rec.finished || rec.cancelled }, cancel: () => { rec.cancelled = true; attached.delete(bot) } } satisfies Tug
    },
    attached: (bot) => attached.has(bot),
    say: (bot, text, exempt = false) => { said.push({ bot, text, exempt }); return true },
    distance: (a, b) => Math.abs(a.body.translation().x - b.body.translation().x),
    onStateChange: options.onStateChange,
  }
  const play = new PlayDirector(hooks, options.seed ?? 'test-978')
  const run = (seconds: number) => { for (let i = 0; i < seconds * 2; i++) { t += 0.5; play.update() } }
  const untilPlaying = () => { for (let i = 0; i < 7200 && !play.current; i++) { t += 0.5; play.update() } return play.current !== null }
  return { play, run, untilPlaying, said, tugs, person }
}

afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

describe('PlayDirector stop and cooldown persistence (#978)', () => {
  it('resetWorld ends an active grab without forgetting stop or cooldown', () => {
    params.set('bots.playRate', 30)
    const r = makeRoom()
    expect(r.untilPlaying()).toBe(true)
    const activeTugs = r.tugs.length
    r.play.resetWorld()
    expect(r.play.current).toBeNull()
    expect(r.tugs.every(t => t.cancelled)).toBe(true)

    // Cooldown survives the rebuild: no new grab during the remaining 10-minute cooldown.
    r.run(COOLDOWN_S - 30)
    expect(r.tugs.length).toBe(activeTugs)

    // A stop request survives any number of world rebuilds.
    r.play.hear(1, 'leave me alone')
    expect(r.play.stopped(1)).toBe(true)
    r.play.resetWorld()
    r.play.resetWorld()
    expect(r.play.stopped(1)).toBe(true)
    r.run(COOLDOWN_S * 3)
    expect(r.tugs.length).toBe(activeTugs)
  })

  it('syncs stop, cooldown, and break counts to a replacement director via applyState', () => {
    params.set('bots.playRate', 30)
    const synced = new Map<number, BotPlayState>()
    const hostA = makeRoom({ seed: 'handoff', startT: 0, onStateChange: (id, state) => { synced.set(id, state) } })
    expect(hostA.untilPlaying()).toBe(true)

    // Two cord breaks before handoff: not yet stopped, synced to the room.
    hostA.play.unhooked(1, 0xff00)
    hostA.play.unhooked(1, 0xff00)
    expect(hostA.play.stopped(1)).toBe(false)
    expect(synced.get(1)?.breaks).toBe(2)

    // Handoff to a new host with a different local clock (startT = 50).
    const hostB = makeRoom({ seed: 'handoff', startT: 50, onStateChange: (id, state) => { synced.set(id, state) } })
    hostB.play.applyState(1, synced.get(1)!, true)
    // Cooldown from hostA blocks grabs on hostB until it expires.
    hostB.run(COOLDOWN_S - 60)
    expect(hostB.tugs).toHaveLength(0)
    // A third cord break on hostB reaches BREAKS_ARE_STOP and stops future plays.
    hostB.play.unhooked(1, 0xff00)
    expect(hostB.play.stopped(1)).toBe(true)
    expect(synced.get(1)?.stopped).toBe(true)

    // Another handoff to hostC keeps stopped=true until opted back in.
    const hostC = makeRoom({ seed: 'handoff', startT: 10, onStateChange: (id, state) => { synced.set(id, state) } })
    hostC.play.applyState(1, synced.get(1)!, true)
    expect(hostC.play.stopped(1)).toBe(true)
    hostC.run(COOLDOWN_S * 2)
    expect(hostC.tugs).toHaveLength(0)

    // Toggling allows off then on clears stopped and emits the cleared state.
    ;(hostC.person as { allows: boolean }).allows = false; hostC.run(1)
    ;(hostC.person as { allows: boolean }).allows = true; hostC.run(1)
    expect(hostC.play.stopped(1)).toBe(false)
    expect(synced.get(1)?.stopped).toBeUndefined()
  })

  it('catches explicit stop phrases before the first update tick', () => {
    const r = makeRoom()
    expect(r.play.stopped(1)).toBe(false)
    r.play.hear(1, 'leave me alone')
    expect(r.play.stopped(1)).toBe(true)
  })
})
