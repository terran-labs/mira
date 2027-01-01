/**
 * `?meet=yeti` and `?meet=polar-bear` (#1012, #1065): a visit that starts beside them.
 *
 * What must stay true, on real Glacial worlds: with no hour named the Yeti link opens in daylight with the whole family in the
 * picture and the vehicle out of it; nobody is met by a vehicle standing on them or on the way they walk; an ordinary visit is
 * untouched; and the view goes back to the vehicle without a jump.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { wrapDistance } from '../../shared/wrap'
import { CAMERA_MODE, ChaseCamera, camFov, camMode, camOffset, type CameraVehicle } from '../../src/core/ChaseCamera'
import { roomSeconds } from '../../src/core/clock'
import type { Game } from '../../src/core/Game'
import { LINK_HOLD_MOVE, LINK_POSE_CLEAR, linkCameraHold } from '../../src/core/linkCamera'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { CAMP_APPROACH_MIN, CAMP_APPROACH_MULT, MEET, MEET_ANIMALS, MEET_BIG, MEET_CAMERA_BACK, MEET_CAMERA_UP, MEET_LATER, MEET_STAY, WAY_ROOM, meetAnimal, meetReply, meetThrough, planWhereabouts, type MeetAnimal, type MeetGround } from '../../src/world/creatures/meet'
import { canonicalSeed, joinRoom } from '../../src/core/publicWorlds'
import { RESUME_KEY, ResumeSession } from '../../src/core/resume'
import { applyStartWorld } from '../../src/core/startWorld'
import { params, worldSeed } from '../../shared/params'
import { LINK_WAIT, linkHour, planetHourFor, readLinkStart, type LinkWorld } from '../../src/world/linkStart'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { daylightWhere, hourWhere } from '../../src/world/sky/hourWhere'
import { sunDayEpoch, sunTimeOfDay } from '../../src/world/sky/skyParams'
import { sunWhere } from '../../src/world/sky/sunWhere'
import type { MeetPose, MeetStart, Terrain } from '../../src/world/Terrain'
import { forestOccupancy } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { resolveMaterializationSpot } from '../../src/world/terrain/spawn'
import { sharedTerrain } from './sharedTerrain'

const DESKTOP = 1.6, PHONE = 390 / 844
const T = 1_800_000_000

describe('the link', () => {
  const start = { animal: { x: 0, y: 0, z: 0 }, home: 0, position: new THREE.Vector3(10, 0, 0), heading: 1, look: 1, note: '', beside: [] } as MeetStart
  const world = (meetStart: () => MeetStart | undefined, hours: number[] = [], opens = true): LinkWorld =>
    ({ terrain: { size: 2048, wrapSize: 2048, meetStart }, opens, setHour: hour => hours.push(hour) })

  it('does nothing when it names nobody it knows, and says so quietly', () => {
    for (const query of ['planet=ice', 'planet=ice&meet=unknown', 'meet=']) {
      const lines: string[] = [], hours: number[] = [], saved = vi.fn(() => true), ask = vi.fn(() => start)
      const link = readLinkStart(new URLSearchParams(query), line => lines.push(line))
      expect(link.asks).toBe(false)
      // A saved position is restored as it always was.
      expect(link.orSaved(saved)).toBe(true)
      expect(link.take(world(ask, hours))).toBeUndefined()
      expect(ask).not.toHaveBeenCalled()
      expect(hours).toEqual([])
      expect(lines.length).toBe(query.includes('unknown') ? 1 : 0)
    }
    expect(readLinkStart(new URLSearchParams('meet=yeti'), () => {}).take(world(() => undefined))).toBeUndefined()
  })

  it('opens beside them on a first visit, and a reload stands where the player drove to with the ordinary camera', () => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const address = new URLSearchParams('planet=ice&meet=yeti'), room = joinRoom('lobby', 'ice').room, disk = new Map<string, string>()
    const storage = { getItem: (key: string) => disk.get(key) ?? null, setItem: (key: string, value: string) => { disk.set(key, value) } }
    const terrain = { size: 2048, wrapSize: 2048, heightAt: () => 0, meetStart: () => start }
    /** One load of the page, by the calls main.ts makes: the world, the network's arrival, then the lobby's. */
    const load = (reloaded: boolean) => {
      const { saved } = applyStartWorld(address, reloaded ? storage : null, () => reloaded ? 9 : 7), link = readLinkStart(address, () => {}, reloaded), at = { x: 0, y: 0, z: 0 }
      // Joining the planet's own room gives it its own world, whatever the page drew.
      applyPlanet('ice', canonicalSeed('ice'), { fresh: true })
      const put = (p: { x: number; y: number; z: number }) => { at.x = p.x; at.y = p.y; at.z = p.z }
      const player = {
        kind: 'buggy', colors: { body: '#123456', accent: '#abcdef' }, wingsOpen: false, input: {}, teleport: put, postPhysics() {}, setColors() {}, restHeight: () => 0,
        body: { setRotation() {}, setLinvel() {}, setAngvel() {} }, getState: () => ({ p: [at.x, at.y, at.z], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] }),
      }
      const session = new ResumeSession({ game: { input: { state: { special: false } } }, player, terrain, room, saved, storage, entrySearch: `?${address}`, toast() {} } as unknown as ConstructorParameters<typeof ResumeSession>[0])
      const hours: number[] = [], arrive = (first: boolean) => link.orSaved(() => first && session.restoreOnEntry(true)) ? undefined : link.take(world(() => start, hours))
      const begun = arrive(true)
      if (begun) put(begun.position)
      const resumed = link.orSaved(() => session.restoreOnEntry(true))
      if (!resumed) session.retire()
      return { at, put, session, begun, resumed, hours, again: () => arrive(false), seed: worldSeed.value }
    }
    try {
      const opened = load(false)
      expect([opened.begun, opened.resumed]).toEqual([start, false])
      opened.put({ x: opened.at.x + 200, y: 1, z: 30 })
      opened.session.save()
      const back = load(true)
      // Where it was driven to, in the same world, and nobody holds the camera or moves the sun.
      expect(back.at).toEqual({ x: 210, y: 1, z: 30 })
      expect([back.begun, back.resumed, back.hours, back.seed]).toEqual([undefined, true, [], opened.seed])
      // Nor does a later arrival of that visit go to the Yetis.
      expect(back.again()).toBeUndefined()
      // The link opened again is a new visit, whatever this tab holds.
      expect(load(false).begun).toBe(start)
      // Reloaded with only another world's save, or with none: the link's own start.
      disk.set(RESUME_KEY, JSON.stringify({ ...JSON.parse(disk.get(RESUME_KEY)!), room: joinRoom('lobby', 'mars').room }))
      const other = load(true)
      expect([other.begun, other.resumed, other.at.x]).toEqual([start, false, start.position.x])
      disk.clear()
      expect(load(true).begun).toBe(start)
      for (const one of [opened, back, other]) one.session.dispose()
    } finally { vi.unstubAllGlobals() }
  })

  it('keeps daylight with a replacement band across Alpine only when opening a room', () => {
    for (const opens of [true, false]) {
      const link = readLinkStart(new URLSearchParams('meet=goat'), () => {})
      const hours: number[] = [], final = { ...start, home: 148 }
      link.take(world(() => ({ ...start, home: -658 }), hours, opens))
      expect(link.again({ ...world(() => final, hours, opens), lifting: true })).toBe(final)
      if (opens) expect(hours.at(-1)).toBeCloseTo(planetHourFor(final.home, 2048, 10))
      else expect(hours).toEqual([])
    }
  })

  it('beats a saved position, is taken once, and leaves the hour of a room that already runs alone', () => {
    for (const name of ['yeti', 'Yeti', 'polar bear', 'polar-bear', 'POLAR_BEAR']) expect(meetAnimal(name), name).toBeDefined()
    const hours: number[] = [], saved = vi.fn(() => true), link = readLinkStart(new URLSearchParams('meet=yeti'), () => {})
    expect(link.orSaved(saved)).toBe(false)
    expect(saved).not.toHaveBeenCalled()
    expect(link.take(world(() => start, hours))).toBe(start)
    expect(hours.length).toBeGreaterThan(0)
    expect(link.take(world(() => start, hours))).toBeUndefined()
    // Asked once more when somebody else was heard from after it was taken: they are told to the search, and the hour is left alone.
    const heard = [{ x: 1, y: 0, z: 1 }], asked = vi.fn((_animal: string, _aspect?: number, _others?: unknown) => start), before = hours.length
    expect(link.again({ ...world(() => start, hours), terrain: { size: 2048, wrapSize: 2048, meetStart: asked }, others: heard })).toBe(start)
    expect(asked.mock.calls.map(call => call[2])).toEqual([heard])
    expect(hours.length).toBe(before)
    expect(readLinkStart(new URLSearchParams('meet=yeti'), () => {}).again(world(() => start))).toBeUndefined()
    // No room for one more beside it: the start everybody has, and not the first one's place.
    expect(link.again(world(() => ({ animal: start.animal, home: start.home }) as typeof start, hours))).toBeNull()
    // As the cover lifts the plants stand that were not there before. With nowhere clear beside it they keep the start they have, and are told.
    const said: string[] = [], late = readLinkStart(new URLSearchParams('meet=yeti'), line => { said.push(line) }), blocked = () => ({ animal: start.animal, home: start.home }) as typeof start
    late.take(world(() => start, hours))
    expect(late.again({ ...world(() => start, hours), lifting: true })).toBe(start)
    expect(late.again({ ...world(blocked, hours), lifting: true })).toBeUndefined()
    expect(said.at(-1)).toContain('staying at the start chosen before')
    const guest: number[] = []
    expect(readLinkStart(new URLSearchParams('meet=yeti'), () => {}).take(world(() => start, guest, false))).toBe(start)
    expect(guest).toEqual([])
    expect([linkHour('22.5'), linkHour(''), linkHour(null), linkHour('noon'), linkHour('25')]).toEqual([22.5, undefined, undefined, undefined, undefined])
  })

  // On entering a room the whole search ran in one frame, 131 ms at worst on a fast machine (25 December 2026).
  it('looks for a start in pieces, asks the world no more often for it, and finishes at once when it is wanted sooner', async () => {
    const asked = vi.fn(), slices = 40
    const terrain: LinkWorld['terrain'] = { size: 2048, wrapSize: 2048, meetStart: () => { throw Error('asked in one go') }, *meetSteps(_animal, _aspect, others) { asked(others?.length ?? 0); for (let i = 0; i < slices; i++) yield; return start } }
    const here = (more: Partial<LinkWorld> = {}): LinkWorld => ({ ...world(() => start), terrain, ...more }), open = () => { asked.mockClear(); return readLinkStart(new URLSearchParams('meet=yeti'), () => {}) }
    const ready = open()
    await ready.look(here(), false)
    expect(asked).toHaveBeenCalledTimes(3) // Where it is now, and twice more as the hour is set.
    expect(ready.take(here())).toBe(start)
    expect(asked).toHaveBeenCalledTimes(3)
    expect(ready.look(here(), false), 'it is taken once').toBeUndefined()
    const soon = open(), under = soon.look(here(), false)
    expect(soon.take(here())).toBe(start)
    await under
    expect(asked, 'the look that was under way is finished, not begun again').toHaveBeenCalledTimes(3)
    // The last look holds for those it had heard of. Whoever has moved or come since is asked about again.
    const friend = { x: 5, y: 0, z: 5 }
    for (const [others, times] of [[[friend], 1], [[{ ...friend, x: 5.2 }], 1], [[friend, { x: 30, y: 0, z: 0 }], 2]] as const) {
      asked.mockClear()
      await soon.look(here({ others: [friend], lifting: true }), true)
      expect(soon.again(here({ others, lifting: true }))).toBe(start)
      expect(asked).toHaveBeenCalledTimes(times)
    }
    expect(open().look(here(), true), 'nothing to look for again before it is taken').toBeUndefined()
    // The first in a room leaves it while their start is looked for. That look sets no hour in the next one.
    const hours: number[] = [], moved = open(), left = moved.look({ ...world(() => start, hours), terrain }, false)
    await Promise.all([left, moved.look({ ...world(() => start, [], false), terrain }, false)])
    expect(hours).toEqual([])
  })

  // On a phone the bears' last look took 4.6 s, was thrown away for its age, and was made again in one frame (27 December 2026).
  it('keeps a slow last look, and looks again only for an animal that has long walked on', async () => {
    let now = 0
    const asked = vi.fn(), terrain: LinkWorld['terrain'] = { size: 2048, wrapSize: 2048, *meetSteps() { asked(); for (let i = 0; i < 10; i++) { now += 40; yield } return start } }
    const here = { ...world(() => start, [], false), terrain }, link = readLinkStart(new URLSearchParams('meet=yeti'), () => {}, false, () => now)
    expect(link.take(here)).toBe(start)
    for (const [later, times] of [[2900, 1], [3100, 2]] as const) {
      asked.mockClear()
      await link.look({ ...here, lifting: true }, true)
      now += later
      expect(link.again({ ...here, lifting: true })).toBe(start)
      expect(asked, `${later} ms after it was over`).toHaveBeenCalledTimes(times)
    }
  })

  it('gives a starved first look time to find the animal before using the plain start', async () => {
    for (const opens of [false, true]) for (const endless of [false, true]) {
      let now = 0
      const plain = { ...start, note: 'plain' }
      const here: LinkWorld = { ...world(() => start, [], opens), terrain: {
        size: 2048, wrapSize: 2048, meetPlain: () => plain,
        *meetSteps() {
          do { now += 4; yield } while (endless)
          return start
        },
      } }
      const link = readLinkStart(new URLSearchParams('meet=yeti'), () => {}, false, () => now)
      const look = link.look(here, false)
      now = 6710 // The first frame arrived after the wall timer expired.
      expect(link.take(here)).toBe(endless ? plain : start)
      expect(now - 6710).toBeLessThanOrEqual(500)
      await look
    }
  })

  it('never holds the entry cover for longer than its time, however long the search is', async () => {
    let now = 0, asks = 0
    // The first `good` questions are answered at once, the next one never.
    const open = (good: number, opens = true) => {
      const said: string[] = [], began = now
      asks = 0
      const terrain: LinkWorld['terrain'] = { size: 2048, wrapSize: 2048, *meetSteps() { if (asks++ < good) return start; for (;;) { now += 30; yield } } }
      const here = { ...world(() => start, [], opens), terrain }, link = readLinkStart(new URLSearchParams('meet=yeti'), line => { said.push(line) }, false, () => now)
      return { link, here, said, took: () => now - began }
    }
    const over = LINK_WAIT + 60
    // Nothing found: the pad, and nobody looks again.
    const none = open(0)
    await none.link.look(none.here, false)
    expect(none.link.take(none.here)).toBeUndefined()
    expect(none.link.look({ ...none.here, lifting: true }, true)).toBeUndefined()
    expect(none.link.again({ ...none.here, lifting: true })).toBeUndefined()
    expect(none.link.take(none.here)).toBeUndefined()
    expect([asks, none.took() <= over, none.said.at(-1)]).toEqual([1, true, expect.stringContaining('starting at the pad')])
    // The place for the hour was found, the visitor's own was not. Asked for in one go it ends as soon.
    const some = open(2)
    expect(some.link.take(some.here)).toBe(start)
    expect([asks, some.took() <= over, some.said.at(-1)]).toEqual([3, true, expect.stringContaining('best place so far')])
    // The start is there and the last look does not end: they stay where they are.
    const last = open(1, false)
    expect(last.link.take(last.here)).toBe(start)
    await last.link.look({ ...last.here, lifting: true }, true)
    expect(last.link.again({ ...last.here, lifting: true })).toBeUndefined()
    expect([asks, last.took() <= over]).toEqual([2, true])
    // Nor for a piece that waits for an answer that never comes.
    vi.useFakeTimers()
    try {
      const stuck = readLinkStart(new URLSearchParams('meet=yeti'), () => {}), waits = { ...none.here, terrain: { size: 2048, wrapSize: 2048, *meetSteps() { yield new Promise<void>(() => {}); return start } } as LinkWorld['terrain'] }
      const lifted = vi.fn(), look = stuck.look(waits, false)!.then(lifted)
      await vi.advanceTimersByTimeAsync(LINK_WAIT + 50)
      expect(lifted).toHaveBeenCalled()
      await look
    } finally { vi.useRealTimers() }
  })

  // On a loaded machine the bears' link opened at the pad, with no bear: its 2 s were over before the search was (28 December 2026).
  it('starts beside the animal when its time is up, whatever has been found by then', async () => {
    const plain = { ...start, note: 'plain' }, best = { ...start, note: 'best' }
    for (const opens of [true, false]) for (const [when, tells, lives, want] of [
      ['before the first piece', undefined, true, plain], ['with nothing told', undefined, true, plain], ['with a place found', best, true, best],
      ['with a place on land that has changed', null, true, plain], ['in a world without the animal', undefined, false, undefined],
    ] as const) {
      let now = 0
      const hours: number[] = [], here: LinkWorld = { ...world(() => start, hours, opens), terrain: {
        size: 2048, wrapSize: 2048, meetPlain: () => lives ? plain : undefined,
        *meetSteps(_animal, _aspect, _others, _slot, _mine, soFar) {
          if (tells !== undefined) soFar?.({ home: 0, wanders: false, found: true, start: () => tells ?? undefined })
          for (;;) { now += 30; yield }
        },
      } }
      const link = readLinkStart(new URLSearchParams('meet=yeti'), () => {}, false, () => now), look = link.look(here, false)
      if (when === 'before the first piece') now += LINK_WAIT
      expect(link.take(here), `${when}, ${opens ? 'the first in the room' : 'a guest'}`).toBe(want)
      expect(now, when).toBeLessThanOrEqual(LINK_WAIT + 60)
      // Whoever opens the room has them by daylight, and a guest changes nothing.
      expect(hours.length > 0, when).toBe(opens && lives)
      await look
    }
  })
})

describe('on Glacial', () => {
  const SEEDS = [canonicalSeed(MEET.yeti.planet), 373048, 1]
  type Family = ReturnType<typeof createGlacialResidents>
  const worlds: { seed: number; family: Family; ground: MeetGround; size: number }[] = []
  const hour = sunTimeOfDay.value, epoch = sunDayEpoch.value

  beforeAll(() => {
    setDayClock(() => T)
    for (const seed of SEEDS) {
      applyPlanet('ice', seed, { nameSeed: 1, fresh: true })
      snapSeaLevel()
      const data = sharedTerrain(seed, currentTerrainSettings()), sampler = new HeightSampler(data), trees = forestOccupancy(data), up = { x: 0, y: 1, z: 0 }
      const clear = (x: number, z: number, r: number) => !trees.overlaps(x, z, r)
      const game = { camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), isPaused: false, add() {}, remove() {} }
      const family = createGlacialResidents({ game: game as unknown as Parameters<typeof createGlacialResidents>[0]['game'], data, sampler, liquidHeightAt: () => -Infinity, clear })
      worlds.push({ seed, family, size: data.size, ground: {
        heightAt: (x, z) => sampler.heightAt(x, z), liquidHeightAt: () => -Infinity, lavaAt: () => false,
        upAt: (x, z) => sampler.normalAt(x, z, up).y, clear, size: data.size, sunAt: (x, z) => sunWhere(x, z, data.size),
      } })
    }
  }, 300_000)
  afterAll(() => {
    for (const { family } of worlds) family.dispose()
    sunTimeOfDay.value = hour
    sunDayEpoch.value = epoch
    setDayClock(roomSeconds)
  })

  /** The visit a link makes, by the code the game runs. */
  const visit = (at: typeof worlds[number], animal: MeetAnimal, aspect: number, time?: number) => {
    const lines: string[] = [], link = readLinkStart(new URLSearchParams(`meet=${animal}${time === undefined ? '' : `&time=${time}`}`), line => lines.push(line), false, () => 0)
    const start = link.take({
      terrain: { size: at.size, wrapSize: at.size, meetStart: (name, shape) => meetReply(name, (t, who = name) => at.family.whereabouts!(who, t), T, at.ground, shape) },
      // An hour that is set is anchored at now, as the game's own clock does it (`bindDayClock`).
      opens: true, aspect, setHour: planet => { sunTimeOfDay.value = planet; sunDayEpoch.value = T },
    })
    console.info(`[meet test] ${at.seed} ${aspect < 1 ? 'phone' : 'desktop'} ${lines.join(' | ')}`)
    return start
  }
  /** Everybody of Glacial as the visitor first sees them, and a while on. */
  const everybody = (at: typeof worlds[number], t: number) => [...at.family.residents.yeti, ...at.family.residents.bears].flatMap(one => {
    const p = planWhereabouts(one.plan, one.group, one.index, t, one.ground)
    return p ? [{ ...p, kind: one.kind, index: one.index }] : []
  })
  const starts = (at: typeof worlds[number], start: MeetStart, animal: string, aspect: number) => {
    const { x, y, z } = start.position
    expect(y).toBe(at.ground.heightAt(x, z))
    expect(at.ground.clear!(x, z, 2.6), 'the start is in a tree').toBe(true)
    // Not on anybody, nor on the way they walk for as long as a visitor sits and looks.
    for (let t = T; t <= T + MEET_LATER + 30; t += 2) for (const one of everybody(at, t)) {
      expect(wrapDistance(one.x, one.z, x, z, at.size), `${animal} on ${at.seed}: one walks into the parked vehicle at ${t - T} s`).toBeGreaterThan(WAY_ROOM - 1)
    }
    // Friends who open the same link one after another: each stands near, on ground, apart from the rest and off the family's way.
    const here = [{ x, z }]
    for (let friend = 0; friend < 3; friend++) {
      const put = resolveMaterializationSpot({
        pad: { x, y, z, heading: start.heading }, occupants: here.map(one => ({ ...one, y, human: true })), allowStackAboveBots: false, wrapSize: at.size, slot: friend + 1, places: start.beside,
        probe: (px, pz) => ({ surfaceY: at.ground.heightAt(px, pz), baseY: at.ground.heightAt(px, pz) }),
      })
      expect(put, `${animal} on ${at.seed}: no place for friend ${friend + 1}`).not.toBeNull()
      expect(wrapDistance(put!.x, put!.z, x, z, at.size)).toBeLessThan(30)
      for (const one of here) expect(wrapDistance(put!.x, put!.z, one.x, one.z, at.size)).toBeGreaterThan(6)
      for (let t = T; t <= T + 40; t += 2) for (const one of everybody(at, t)) expect(wrapDistance(one.x, one.z, put!.x, put!.z, at.size), `${animal} on ${at.seed}: friend ${friend + 1} is parked on somebody`).toBeGreaterThan(WAY_ROOM - 1)
      here.push({ x: put!.x, z: put!.z })
    }
    if (start.pose) for (let i = 0; i < 8; i++) {
      const hull = meetThrough(start.pose, x + 2.5 * Math.cos(i * Math.PI / 4), y + 1, z + 2.5 * Math.sin(i * Math.PI / 4), aspect, at.size)
      expect(hull.ahead > .1 && hull.at > 0 && hull.at < 1, `${animal} on ${at.seed}: the vehicle is in the picture`).toBe(false)
    }
  }

  it('opens the Yeti link in daylight at least 3x back from camp facing straight at the hearth, on desktop and phone', () => {
    let fires = 0
    for (const at of worlds) for (const aspect of [DESKTOP, PHONE]) {
      const start = visit(at, 'yeti', aspect)
      expect(start, `no start beside the Yetis of ${at.seed}`).toBeDefined()
      const local = hourWhere(at.family.plans.yeti!.x, at.size, T)
      const { sunrise, sunset } = daylightWhere(at.family.plans.yeti!.z, at.size, T)
      expect(local).toBeGreaterThan(sunrise)
      expect(local).toBeLessThan(sunset)
      const gathering = at.family.plans.gathering
      if (!gathering) {
        expect(start!.pose, `${at.seed}: no lens`).toBeDefined()
        starts(at, start!, 'yeti', aspect)
        continue
      }
      expect(local).toBeGreaterThan(sunset - 1)
      fires++
      const { hearth, parking } = gathering, pos = start!.position
      const parkDist = wrapDistance(parking.x, parking.z, hearth.x, hearth.z, at.size)
      const dropDist = wrapDistance(pos.x, pos.z, hearth.x, hearth.z, at.size)
      expect(dropDist, `${at.seed}: must drop >= 3x further than camp parking`).toBeGreaterThanOrEqual(Math.max(CAMP_APPROACH_MIN, parkDist * CAMP_APPROACH_MULT) - 0.01)
      // Chase camera lands behind the vehicle looking straight over the hood toward camp (#1275).
      expect(start!.pose, `${at.seed}: camp approach should land in chase camera, not a close portrait lens`).toBeUndefined()
      expect(start!.look, `${at.seed}: chase camera must look straight along vehicle heading`).toBeCloseTo(start!.heading, 6)
      let toX = hearth.x - pos.x, toZ = hearth.z - pos.z
      if (toX > at.size / 2) toX -= at.size; else if (toX < -at.size / 2) toX += at.size
      if (toZ > at.size / 2) toZ -= at.size; else if (toZ < -at.size / 2) toZ += at.size
      const fwdDot = (-Math.sin(start!.heading) * toX - Math.cos(start!.heading) * toZ) / Math.hypot(toX, toZ)
      expect(fwdDot, `${at.seed}: vehicle must point straight at camp hearth`).toBeGreaterThan(0.9995)
      // Verify unobstructed sightline and centered camp framing from the chase camera behind the vehicle.
      const eye = {
        x: pos.x + Math.sin(start!.look) * MEET_CAMERA_BACK,
        y: pos.y + MEET_CAMERA_UP,
        z: pos.z + Math.cos(start!.look) * MEET_CAMERA_BACK,
      }
      const chasePose: MeetPose = { ...eye, yaw: start!.look, pitch: 0, near: 0.1 }
      const fireView = meetThrough(chasePose, hearth.x, hearth.y + 0.5, hearth.z, aspect, at.size)
      expect(fireView.ahead, `${at.seed}: hearth must be far ahead of chase camera`).toBeGreaterThan(CAMP_APPROACH_MIN)
      expect(Math.abs(fireView.at - 0.5), `${at.seed}: camp hearth must sit dead-center ahead`).toBeLessThan(0.03)
      for (const wait of [MEET_LATER, MEET_LATER + MEET_STAY]) for (const one of everybody(at, T + wait)) if (one.kind === 'yeti') {
        const shows = meetThrough(chasePose, one.x, one.y + 0.5, one.z, aspect, at.size)
        expect(shows.ahead, `${at.seed} at ${wait} s`).toBeGreaterThan(CAMP_APPROACH_MIN - 5)
        // The musician leaves the hearth to play. Only the outward walk may take them past the middle half.
        const { harp, yetiPlan } = at.family.plans, group = yetiPlan.groups[0]
        const clock = ((T + wait + group.phase) % group.cycle + group.cycle) % group.cycle
        const walking = harp && one.index === harp.player.index && group.members[one.index].legs.some(leg =>
          leg.path === harp.player.out.path && clock >= leg.start && clock < leg.start + leg.pre + leg.move + leg.post)
        const margin = walking ? 0 : .25
        expect(shows.at, `${at.seed} at ${wait} s`).toBeGreaterThan(margin)
        expect(shows.at, `${at.seed} at ${wait} s`).toBeLessThan(1 - margin)
      }
      // Verify the straight drive-up lane from the drop point to the camp opening is dry, smooth and clear.
      const len = Math.hypot(toX, toZ), ux = toX / len, uz = toZ / len
      for (let step = 0; step <= len - 12; step += 2) {
        const px = pos.x + ux * step, pz = pos.z + uz * step, py = at.ground.heightAt(px, pz)
        expect(Number.isFinite(py), `${at.seed} lane step ${step}`).toBe(true)
        expect(at.ground.liquidHeightAt(px, pz) <= py + 0.15, `${at.seed} lane dry at ${step}`).toBe(true)
        expect(at.ground.upAt(px, pz), `${at.seed} lane slope at ${step}`).toBeGreaterThanOrEqual(Math.cos(20 * Math.PI / 180))
        expect(at.ground.clear!(px, pz, 2.6), `${at.seed} lane clear at ${step}`).toBe(true)
      }
      starts(at, start!, 'yeti', aspect)
    }
    expect(fires, 'no world of these has a camp').toBeGreaterThan(0)
  })

  it('finds a Yeti on its morning walk and a polar bear, with a start off their way', () => {
    let harps = 0
    for (const at of worlds) for (const animal of MEET_ANIMALS) for (const aspect of [DESKTOP, PHONE]) {
      // This fixture only mounts the walkers. The ice family needs the real leads in meet-any.
      if (MEET[animal].planet !== 'ice' || animal === 'walrus') continue
      if (animal === 'polar-bear' && !at.family.residents.bears.length) continue
      // These worlds have a closed sheet of ice. The belugas' open lead is in meet-any-1065.test.ts.
      if (animal === 'beluga') continue
      // A camp without the room for an ice harp has none (#1437).
      if (animal === 'yeti-harp' && !at.family.plans.harp) continue
      if (animal === 'yeti-harp') harps++
      const start = visit(at, animal, aspect, 10)
      expect(start, `no start beside the ${animal} of ${at.seed}`).toBeDefined()
      expect(wrapDistance(start!.animal.x, start!.animal.z, start!.position.x, start!.position.z, at.size)).toBeGreaterThanOrEqual(MEET_BIG - .01)
      starts(at, start!, animal, aspect)
    }
    expect(harps, 'no world of these has a harp').toBeGreaterThan(0)
  })
})

describe('the camera of a link', () => {
  beforeAll(initPhysics)

  it('goes with an animal that walks, and is let go by the first touch, not by the landing or by a car that slides', () => {
    const made = () => {
      const poses: MeetPose[] = []
      let held = false, freed = 0
      const camera = { holdArm: () => { held = true }, holdLine: () => { held = true }, releaseArm: () => { held = false; freed++ }, get armHeld() { return held }, holdPose: (pose: MeetPose | undefined) => { if (pose) poses.push({ ...pose }) } }
      const hold = linkCameraHold(camera, () => 0, { ground: () => 0 })
      hold.take({ heading: 0, pose: { x: 1, y: LINK_POSE_CLEAR + .05, z: 0, yaw: 0, pitch: 0, near: .1 }, animal: { x: 0, y: 0, z: 0 } }, 0)
      // At the pad still, with a key down from the lobby: held. Then put at the start.
      hold.step(.02, 0, 300, 0, true, { x: 0, y: 0, z: 0 })
      hold.step(.02, 1, 9, 0, false, { x: 0, y: 0, z: 0 })
      return { poses, hold, freed: () => freed }
    }
    const walked = made()
    // Down a slope that the lens, over level ground, may not follow it down: it stays clear of the ground.
    for (let i = 1; i <= 100; i++) walked.hold.step(.02, 1, 9 + .008 * i, 0, false, { x: .02 * i, y: -.002 * i, z: 0 })
    expect(walked.hold.held).toBe(true)
    expect(walked.poses.at(-1)!.x).toBeGreaterThan(2.8)
    for (const pose of walked.poses) expect(pose.y).toBeGreaterThanOrEqual(LINK_POSE_CLEAR - 1e-9)
    expect(walked.poses.at(-1)!.y).toBeLessThan(LINK_POSE_CLEAR + .01)
    walked.hold.step(.02, 1, 9.8, 0, true)
    expect([walked.hold.held, walked.freed()]).toEqual([false, 1])
    const driven = made()
    // A car that slides down its bank with nobody at the controls: the manatees went out of the picture so (27 December 2026).
    driven.hold.step(.02, 1, 9 + LINK_HOLD_MOVE + .01, 0)
    expect([driven.hold.held, driven.freed()]).toEqual([true, 0])
    // One that is put somewhere else is another visit.
    driven.hold.step(.02, 2, 9 + LINK_HOLD_MOVE + .01, 0)
    expect([driven.hold.held, driven.freed()]).toEqual([false, 1])
    // Put at the pad after all, half a world from the family: an ordinary visit, and not a car nobody can see.
    const camera = { armHeld: true, holdArm() {}, holdLine() {}, holdPose() {}, releaseArm: vi.fn() }, lost = linkCameraHold(camera)
    lost.take({ heading: 0, pose: { x: 1, y: .1, z: 0, yaw: 0, pitch: 0, near: .1 }, animal: { x: 0, y: 0, z: 0 } }, 0)
    lost.step(.02, 1, 400, 0)
    expect(camera.releaseArm).toHaveBeenCalledTimes(1)
    expect(lost.held).toBe(false)
  })

  /** The game's camera on a vehicle at rest that faces -Z, on open ground. */
  const parked = () => {
    const dt = 1 / 50, world = new RAPIER.World({ x: 0, y: -9.81, z: 0 }), lens = new THREE.PerspectiveCamera(80, DESKTOP, .5, 2000)
    const terrain = { heightAt: () => 0, liquidHeightAt: () => -Infinity, size: 2048 } as unknown as Terrain
    const chase = new ChaseCamera({ camera: lens, world, input: { suspended: false } } as unknown as Game, terrain), object = new THREE.Object3D()
    object.position.set(0, .6, 0)
    object.updateMatrixWorld(true)
    chase.setVehicle({ kind: 'buggy', camOffset: camOffset.def.default, object, zorb: { active: false, radius: 0 }, teleportSeq: 0, body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }) } } as unknown as CameraVehicle)
    chase.update(dt)
    return { chase, lens, object, dt, end: () => { chase.dispose(); world.free() } }
  }

  const visit = { x: 1.8, y: 1.4, z: -4.6, yaw: .24, pitch: -.32, near: .1 }
  const close = { ...visit, fov: 39 }

  it('finishes the approach at the held angle and eases home on input in the first second', () => {
    const was = camFov.value
    params.set(camFov.def.id, 73)
    const { chase, lens, dt, end } = parked()
    try {
      const link = linkCameraHold(chase)
      link.take({ heading: 0, pose: close }, 0)
      link.step(dt, 1, 0, 0)
      chase.clearCinematicPose(.25)
      for (let i = 0; i < 13; i++) chase.update(dt)
      expect(lens.fov).toBe(close.fov)
      chase.update(dt)
      expect(lens.fov).toBe(close.fov)
      link.step(dt, 1, 0, 0, true)
      let last = lens.fov
      for (let i = 0; i < 60; i++) {
        chase.update(dt)
        expect(Math.abs(lens.fov - last)).toBeLessThan(1)
        last = lens.fov
      }
      expect(link.held).toBe(false)
      expect(lens.fov).toBe(73)
    } finally { params.set(camFov.def.id, was); end() }
  })

  it('leaves the driver the same ride camera after switching views from a close visit', () => {
    const was = camMode.value, a = parked(), b = parked()
    try {
      a.chase.holdPose(close)
      b.chase.holdPose(visit)
      a.chase.update(a.dt)
      b.chase.update(b.dt)
      params.set(camMode.def.id, CAMERA_MODE.ride)
      for (let i = 0; i < 5; i++) {
        a.chase.update(a.dt)
        b.chase.update(b.dt)
        expect(a.lens.fov).toBe(b.lens.fov)
        expect(a.lens.projectionMatrix.elements).toEqual(b.lens.projectionMatrix.elements)
      }
      expect(a.chase.armHeld).toBe(false)
    } finally { params.set(camMode.def.id, was); a.end(); b.end() }
  })

  it('uses the visitor’s own angle upright and restores it when leaving the link', () => {
    const { chase, lens, dt, end } = parked()
    try {
      const normal = lens.fov
      chase.holdPose(close)
      for (const aspect of [PHONE, DESKTOP, PHONE, DESKTOP]) {
        lens.aspect = aspect
        chase.update(dt)
        expect(lens.fov).toBe(aspect < 1 ? normal : close.fov)
        const point = new THREE.Vector3(0, 0, -7)
        const expected = meetThrough(close, point.x, point.y, point.z, aspect)
        lens.updateMatrixWorld()
        expect(point.project(lens).x).toBeCloseTo(expected.at * 2 - 1, 10)
      }
      chase.releaseArm()
      for (let i = 0; i < 65; i++) chase.update(dt)
      expect(lens.fov).toBe(normal)
    } finally { end() }
  })

  it('takes an upright screen its own angle, and gives it back when leaving the link', () => {
    const { chase, lens, dt, end } = parked()
    try {
      const normal = lens.fov, both = { ...visit, fov: 47, uprightFov: 62 }
      for (const aspect of [PHONE, DESKTOP, PHONE]) {
        chase.holdPose(both)
        lens.aspect = aspect
        chase.update(dt)
        expect(lens.fov).toBe(aspect < 1 ? 62 : 47)
        const point = new THREE.Vector3(0, 0, -7), expected = meetThrough(both, point.x, point.y, point.z, aspect)
        lens.updateMatrixWorld()
        expect(point.project(lens).y).toBeCloseTo(expected.up * 2 - 1, 10)
      }
      chase.releaseArm()
      let last = lens.fov
      for (let i = 0; i < 90; i++) {
        chase.update(dt)
        expect(Math.abs(lens.fov - last)).toBeLessThan(1)
        last = lens.fov
      }
      expect(lens.fov).toBe(normal)
    } finally { end() }
  })

  it('leaves the ordinary lens and projection intact every frame of a visit without a field of view', () => {
    const { chase, lens, dt, end } = parked()
    try {
      const normal = lens.fov
      for (let i = 0; i < 90; i++) {
        if (i < 25) chase.holdPose({ ...visit, x: visit.x + .03 * i })
        if (i === 25) chase.releaseArm()
        chase.update(dt)
        const expected = new THREE.PerspectiveCamera(normal, lens.aspect, lens.near, lens.far)
        expect(lens.fov).toBe(normal)
        expect(lens.projectionMatrix.elements).toEqual(expected.projectionMatrix.elements)
      }
    } finally { end() }
  })

  it('looks out over the nose at the animal when the view key is pressed at the first picture', () => {
    const { chase, lens, object, dt, end } = parked(), was = camMode.value, out = new THREE.Vector3()
    try {
      // As beside a bear: the line is off to the right of it, so that it shows left of the hull.
      chase.holdLine(-.6)
      chase.holdPose({ x: 1.8, y: 1.1, z: -4.6, yaw: .24, pitch: -.1, near: .1 })
      for (let i = 0; i < 25; i++) chase.update(dt)
      params.set(camMode.def.id, CAMERA_MODE.ride)
      for (let i = 0; i < 3; i++) chase.update(dt)
      lens.getWorldDirection(out)
      expect(Math.abs(Math.atan2(out.x, -out.z))).toBeLessThan(.02)
      expect(lens.position.distanceTo(object.position)).toBeLessThan(3)
      expect(chase.armHeld).toBe(false)
    } finally { params.set(camMode.def.id, was); end() }
  })

  it('stands where it is put, and eases back to the vehicle with no jump', () => {
    const { chase, lens, dt, end } = parked()
    // As at the camp: the vehicle faces -Z, and the lens stands before it.
    chase.holdLine(0)
    chase.holdPose({ x: 1.8, y: 2.3, z: -4.6, yaw: .24, pitch: -.1, near: .1 })
    for (let i = 0; i < 25; i++) chase.update(dt)
    expect(lens.position.distanceTo(new THREE.Vector3(1.8, 2.3, -4.6))).toBeLessThan(1e-6)
    chase.releaseArm()
    const was = lens.position.clone()
    let most = 0
    for (let i = 0; i < 150; i++) { chase.update(dt); most = Math.max(most, lens.position.distanceTo(was)); was.copy(lens.position) }
    // Fourteen metres in a little over a second, eased: no frame of it is a cut.
    expect(most).toBeLessThan(.6)
    expect(chase.armHeld).toBe(false)
    expect(lens.position.z).toBeGreaterThan(7)
    expect(lens.near).toBeGreaterThan(.3)
    end()
  })
})
