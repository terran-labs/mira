/**
 * A new world opens at its designed hour by the sun where the visitor lands (#1550).
 *
 * The bugs these catch: an arrival at night in a world made for morning; a second visitor who sets the hour of a room that is
 * running, or sees another sky than the first; an hour that somebody chose and that is counted over; and a load that eats the morning.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { params } from '../../shared/params'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { Shell } from '../../src/ui/Shell'
import { applyRoomWorld } from '../../src/net/params'
import { freshLanding } from '../../src/core/entryWorld'
import { PublicPreviews, publicRoomFor } from '../../src/core/publicWorlds'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { riftLanding } from '../../src/world/terrain/riftLanding'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { materializationPointOf } from '../../src/world/terrain/spawn'
import { firstDiveHour, LandingHour, linkNamesHour, openingHour } from '../../src/world/landingHour'
import { applyPlanet, applyWorldLink, encodeWorld, freshAlpineSettings } from '../../src/world/planets'
import { lobbyOrbitPlanets, planetById } from '../../src/world/planetRecipes'
import { bindDayClock, currentHour, setDayClock } from '../../src/world/sky/dayCycle'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { knownParams } from './known-params'

const SIZE = 2048, START = 1_800_000_000
let before: ReturnType<typeof params.snapshot>, now = START, stop: (() => void) | undefined
beforeEach(() => { before = params.snapshot(); now = START; setDayClock(() => now); stop = bindDayClock() })
afterEach(() => { stop?.(); params.applySnapshot(before, 'preset'); setDayClock(() => Date.now() / 1000) })

/** A visit whose world lands at x. `ready` false: its ground is still being made. */
function visit(x: number, alone = true, canyon?: { x: number; fresh: boolean }, size = SIZE) {
  const ground = { x, ready: true }, state = { alone }
  const terrain = { size, wrapSize: size, get ready() { return ground.ready }, spawnPoint: () => { throw Error('the pad is known') },
    materializationPoint: () => ({ position: { x: ground.x, y: 0, z: 0 }, heading: 0 }),
    canyonStart: () => canyon && { position: { x: canyon.x, y: 0, z: 0 }, heading: 0, beside: [] } }
  return { ground, state, hour: new LandingHour(terrain as never, () => state.alone, () => canyon?.fresh ?? false) }
}
const apart = (a: number, b: number) => Math.abs((a - b + 36) % 24 - 12)
const local = (x: number) => hourWhere(x, SIZE, now)
const world = () => params.snapshot('world', true)
/** What a visitor who brings the world in hand is told by the room. */
function told(room: Room): Record<string, unknown> {
  const heard: ServerMessage[] = [], peer: Peer = { send: data => { if (typeof data === 'string') heard.push(JSON.parse(data)) }, close() {} }
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, sparseWorld: true, alpineRelief4: true, name: 'Driver', params: world() }))
  expect(heard.some(message => message.type === 'welcome')).toBe(true)
  return knownParams(heard)
}

describe('the opening hour of a new world', () => {
  it.each([102488, 373048, 558900, 836017, 98131, 5])('opens Rift %i at the canyon for a tap and at the pad for a world link', seed => {
    const recipe = planetById('ares')!
    const data = generateTerrain(seed, settingsForRecipe(recipe))
    sealSeam(data)
    const pad = materializationPointOf(new HeightSampler(data))
    const canyon = riftLanding(data, Number(recipe.values['world.lavaAltitude']))!
    for (const query of ['', 'world=ares.' + seed]) {
      applyPlanet('ares', seed, { source: 'preset' })
      const fresh = freshLanding(new URLSearchParams(query), false)
      const { hour, ground } = visit(pad.x, true, { x: canyon.x, fresh }, data.size)
      ground.ready = seed !== 373048
      hour.begin()
      hour.welcomed()
      ground.ready = true
      hour.grounded()
      now += 15
      hour.lift()
      expect(apart(hourWhere(query ? pad.x : canyon.x, data.size, now), 15.5)).toBeLessThan(0.05)
    }
  })

  it.each(lobbyOrbitPlanets().map(p => p.id))('is the one %s was designed for, wherever its landing lies', id => {
    for (const x of [-1000, -400, 0, 350, 900]) {
      applyPlanet(id, 77, { source: 'preset', fresh: id === 'alpine' })
      const wanted = openingHour(), { hour } = visit(x)
      hour.begin()
      expect(apart(local(x), wanted), `${id} landing at ${x}`).toBeLessThan(0.05)
    }
  })

  it.each(lobbyOrbitPlanets().map(p => p.id))('opens %s in its own light on a lobby tap and a private switch', id => {
    vi.stubGlobal('window', {})
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    try {
      for (const started of [false, true]) {
        applyPlanet(id === 'ice' ? 'desert' : 'ice', 45)
        const { hour } = visit(730)
        const shell = Object.assign(Object.create(Shell.prototype), {
          started, menuVisible: true, roomInput: { value: 'solo' }, sessionNet: () => undefined,
          galaxyWorlds: [{ id, seed: 2345 }], galaxy: { live: true, solarHour: () => 1 },
          stopAttract() {}, unlockAudio() {}, requestEntryCursor() {}, syncWorldBiome() {}, begin() {},
          descent: (_id: string, covered: () => void) => covered(),
          onPlay: () => hour.begin(), onNewWorld: () => hour.begin(),
        })
        shell.tapWorld(id)
        expect(apart(local(730), openingHour())).toBeLessThan(0.05)
      }
    } finally { vi.unstubAllGlobals() }
  })

  it('counts the morning of a replacement public Alpine only when the world changed', () => {
    applyPlanet('alpine', 77, { fresh: true, nameSeed: 2 })
    const morning = openingHour()
    params.set('sun.timeOfDay', 3, 'local')
    const { hour } = visit(400)
    const preview = { seed: 77, nameSeed: 2 }
    const shell = Object.assign(Object.create(Shell.prototype), {
      leftWorld: true, sessionNet: () => ({ room: 'public-alpine' }), previews: { get: () => preview },
      onNewWorld: () => hour.begin(),
    })
    shell.goBack(() => {})
    expect(params.get('sun.timeOfDay')!.value).toBe(3)
    preview.seed++
    shell.goBack(() => {})
    expect(apart(local(400), morning)).toBeLessThan(0.05)
  })

  it('keeps the chosen clock even when a save or a link happens to name the recipe hour', () => {
    applyPlanet('ice', 5)
    for (const [saved, animal, search] of [
      [true, false, ''], [false, true, 'meet=yeti'], [false, false, 'world=ice.5~sun.timeOfDay=16'], [false, false, 'time=16'],
    ] as const) {
      const { hour } = visit(800)
      const previous = local(800)
      hour.begin({ saved, animal, query: new URLSearchParams(search) })
      expect(hour.lift()).toBe(false)
      expect(local(800)).toBe(previous)
    }
  })

  it('leaves an hour alone that a link names, and one that was chosen', () => {
    expect(linkNamesHour('ice.5~sky.aurora=1,sun.timeOfDay=3')).toBe(true)
    expect(linkNamesHour('ice.5~sun.timeOfDay=3')).toBe(true)
    expect(linkNamesHour('ice.5~sun.tilt=3')).toBe(false)
    expect(linkNamesHour(null)).toBe(false)
    applyPlanet('ice', 5, { source: 'preset', timeOfDay: 3.21 })
    const { hour } = visit(700)
    hour.begin(); hour.welcomed(); hour.grounded()
    expect(hour.lift()).toBe(false)
    expect(params.get('sun.timeOfDay')!.value).toBe(3.21)
  })

  it('is the same at the landing for whoever opens a link to it later, in a room of their own', () => {
    applyPlanet('ice', 5, { source: 'preset' })
    const wanted = openingHour()
    visit(700).hour.begin()
    const link = encodeWorld()
    expect(linkNamesHour(link)).toBe(true)
    applyPlanet('desert', 9, { source: 'preset' })
    now += 5000
    applyWorldLink(link)
    expect(apart(local(700), wanted)).toBeLessThan(0.05)
  })
})

describe('two visitors in one room', () => {
  it.each(['ice', 'alpine', 'swamp', 'ares'])('see one sky over %s, by the clock of the room', async id => {
    const enter = () => applyPlanet(id, 77, { source: 'preset', fresh: id === 'alpine' })
    enter()
    const wanted = openingHour(), room = new Room('ridge-friends', { now: () => now * 1000 }), first = visit(800)
    first.hour.begin()
    now += 0.2
    applyRoomWorld(told(room))
    first.hour.welcomed()
    await Promise.resolve()
    expect(apart(local(800), wanted)).toBeLessThan(0.05)
    // A minute later somebody opens the same link. Their page offers its own morning, and the room keeps the first one's.
    now += 60
    const opened = { sky: local(800), room: room.snapshot().params }
    enter()
    const second = visit(800, false, id === 'ares' ? { x: -350, fresh: true } : undefined)
    second.hour.begin()
    now += 0.2
    applyRoomWorld(told(room))
    second.hour.welcomed(); second.hour.grounded()
    await Promise.resolve()
    expect(second.hour.lift()).toBe(false)
    expect(apart(local(800), opened.sky)).toBeLessThan(0.02)
    expect(room.snapshot().params).toEqual(opened.room)
  })

  it('keep the hour of a room that was running, even for a host with nobody else there', async () => {
    applyPlanet('ice', 77, { source: 'preset' })
    const { hour } = visit(800)
    hour.begin()
    applyRoomWorld({ ...world(), 'sun.timeOfDay': 2, 'sun.dayEpoch': START - 90 })
    const running = local(800)
    hour.welcomed(); hour.grounded()
    await Promise.resolve()
    expect(hour.lift()).toBe(false)
    expect(local(800)).toBe(running)
  })
})

describe('before anybody sees the world', () => {
  it('counts the hour at the landing of ground that was still being made', async () => {
    applyPlanet('alpine', 77, { source: 'preset', fresh: true })
    const wanted = openingHour(), { hour, ground } = visit(0)
    ground.ready = false
    hour.begin()
    hour.welcomed()
    await Promise.resolve()
    ground.x = -900
    // The ground's own listeners are told while it still counts as unfinished.
    hour.grounded()
    expect(apart(local(-900), wanted)).toBeLessThan(0.05)
  })

  it('takes the time under the cover back once, and says so to the room', async () => {
    applyPlanet('swamp', 77, { source: 'preset' })
    const wanted = openingHour(), { hour } = visit(500)
    hour.begin(); hour.welcomed()
    await Promise.resolve()
    now += 25
    expect(apart(local(500), wanted)).toBeGreaterThan(0.25)
    const sent = vi.fn(), off = params.onChange((id, _, source) => { if (source !== 'remote') sent(id) })
    expect(hour.lift()).toBe(true)
    off()
    expect(sent).toHaveBeenCalledWith('sun.dayEpoch')
    expect(apart(local(500), wanted)).toBeLessThan(0.05)
    now += 25
    expect(hour.lift()).toBe(false)
    expect(apart(local(500), wanted)).toBeGreaterThan(0.25)
  })

  it('leaves the sky alone under somebody who came in meanwhile', () => {
    applyPlanet('swamp', 77, { source: 'preset' })
    const { hour, state } = visit(500)
    hour.begin(); hour.welcomed()
    now += 25
    const sky = local(500)
    state.alone = false
    expect(hour.lift()).toBe(false)
    expect(local(500)).toBe(sky)
  })

  it('leaves an older Alpine at the hour of its recipe', () => {
    applyPlanet('alpine', 77, { source: 'preset' })
    const old = openingHour()
    params.applySnapshot(freshAlpineSettings(), 'preset')
    expect(openingHour()).not.toBe(old)
  })
})

// #1004: the globe shows morning on the way down and the player lands at night, or the other way round.
describe('the hour the dive from space ends over', () => {
  const page = (query: string, saved = false, animal = false) => ({ saved, animal, query: new URLSearchParams(query) })

  it('is the opening hour of every planet a newcomer can pick, whichever one the page holds', () => {
    applyPlanet('volcanic', 42, { source: 'preset' })
    const shown = lobbyOrbitPlanets().map(({ id }) => [id, firstDiveHour(id, id !== 'volcanic', page(''))] as const)
    for (const [id, hour] of shown) {
      applyPlanet(id, 42, { source: 'preset' })
      if (id === 'alpine') params.applySnapshot(freshAlpineSettings(), 'preset')
      expect(hour, id).toEqual({ local: openingHour() })
    }
  })

  it('is today’s for a new Alpine picked from an older one', () => {
    applyPlanet('alpine', 77, { source: 'preset' })
    expect(firstDiveHour('alpine', false, page(''))).toEqual({ local: openingHour() })
    const today = firstDiveHour('alpine', true, page(''))
    params.applySnapshot(freshAlpineSettings(), 'preset')
    expect(today).toEqual({ local: openingHour() })
  })

  it('stays at night for a save or a link that names a night hour', () => {
    applyPlanet('volcanic', 42, { source: 'preset' })
    params.set('sun.timeOfDay', 1, 'preset')
    const link = 'world=' + encodeURIComponent(encodeWorld())
    expect(linkNamesHour(new URLSearchParams(link).get('world'))).toBe(true)
    for (const first of [page(link), page('', true)]) {
      expect(firstDiveHour('volcanic', false, first)).toEqual({ planet: currentHour() })
      // The first dive starts before the world is made, and with it the day clock.
      stop?.(); stop = undefined
      params.set('sun.dayEpoch', 0, 'preset')
      expect(firstDiveHour('volcanic', false, first)).toEqual({ planet: 1 })
      stop = bindDayClock()
    }
  })

  it.each(['planet=volcanic&seed=777', 'world=volcanic.777'])('flies to the globe of the world a link names, not the public one: %s', query => {
    applyPlanet('volcanic', 777, { source: 'preset' })
    const previews = new PublicPreviews(), worlds = ['volcanic', 'ice'].map(id => ({ id, recipe: id, seed: 777, nameSeed: 1 }))
    const shell = Object.assign(Object.create(Shell.prototype), { menuVisible: true, dropping: false, started: false, invited: false,
      roomInput: { value: '' }, sessionNet: () => undefined, pageQuery: new URLSearchParams(query), galaxyWorlds: worlds, previews })
    expect(shell.ownLobbyWorld).toBe(true)
    vi.useFakeTimers()
    try { shell.paintPublicPreviews() } finally { vi.useRealTimers() }
    expect(worlds.map(world => world.seed)).toEqual([777, previews.get(publicRoomFor('ice')).seed])
    shell.pageQuery = new URLSearchParams('planet=volcanic')
    expect(shell.ownLobbyWorld).toBe(false)
  })

  it('takes an animal link’s own hour, and claims none when only the world can tell', () => {
    expect(firstDiveHour('ice', false, page('meet=yeti&time=23', false, true))).toEqual({ local: 23 })
    expect(firstDiveHour('ice', false, page('meet=yeti', false, true))).toBeUndefined()
  })
})
