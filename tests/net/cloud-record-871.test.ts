/**
 * The room's record of where its clouds are (#871). With weather.shared on, their place comes from the room's clock, so a
 * slider moved without a record throws every cloud across the sky at once. What must stay true:
 *
 *  - However a slider is dragged, and by however many players at once, the clouds go on from where they are.
 *  - Everyone has the same clouds, whoever joins later included, and the last change of a drag always arrives.
 *  - A room sends ten records a second at most, and none while nobody moves a slider.
 *  - No player can write one, and nothing they send makes one that is not a real place.
 *  - With weather.shared off a room says and does what it always has.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { Room, type Peer, type RoomSnapshot } from '../../server/room'
import { CLOUD_RECORD_MS, CLOUD_SLIDERS, type CloudLaw, type CloudRecord, cleanCloudRecord, cloudPlaceAt, driftSpeed, windBaseHeading } from '../../shared/cloudMotion'
import { MAX_EXTRA_ROOM_PARAMS, MAX_JSON_BYTES, PROTOCOL_VERSION } from '../../shared/protocol'
import { cloudMotion, cloudsAlone, cloudsOfRoom, forgetClouds, takeRoomClouds } from '../../src/world/weather/roomClouds'

type Message = { type: string; record?: CloudRecord; clouds?: CloudRecord | null; id?: string; value?: unknown }
const START = 1.79e12, SPEED = CLOUD_SLIDERS.speed.id, STORM = CLOUD_SLIDERS.storminess.id, WIND = CLOUD_SLIDERS.direction.id

/** A room on a clock of the test's own, whose timers run when that clock reaches them. */
function open(shared = true, snapshot?: RoomSnapshot, name = 'clouds-871') {
  let now = START
  const timers: { at: number; run: () => void }[] = []
  const saved: RoomSnapshot[] = []
  const room = new Room(name, { now: () => now, later: (ms, run) => { timers.push({ at: now + ms, run }) }, onPersist: s => { saved.push(s) } })
  if (snapshot) room.restore(snapshot)
  const wait = (ms: number) => {
    for (const end = now + ms; ;) {
      timers.sort((a, b) => a.at - b.at)
      if (!timers.length || timers[0].at > end) { now = end; return }
      const next = timers.shift()!
      now = Math.max(now, next.at)
      next.run()
    }
  }
  const join = (name: string, hello: object = { largeWelcome: true, sparseWorld: true }) => {
    const got: (Message & { at: number })[] = []
    const peer: Peer = { send(data) { if (typeof data === 'string') got.push({ ...JSON.parse(data), at: now }) }, close() {} }
    room.connect(peer)
    room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, params: {}, ...hello }))
    return {
      got,
      say: (m: object) => room.receive(peer, JSON.stringify(m)),
      set: (id: string, value: unknown) => room.receive(peer, JSON.stringify({ type: 'param', id, value })),
      records: () => got.filter(m => m.type === 'clouds'),
      welcome: () => got.find(m => m.type === 'welcome')!,
      /** What this player's clouds go by: the last record they were given, in the welcome or since. */
      record: () => got.filter(m => m.type === 'clouds').at(-1)?.record ?? got.find(m => m.type === 'welcome')!.clouds ?? null,
    }
  }
  // The first player back in an empty room brings the world they were in, as a page does when its connection returns.
  const host = join('Host', { largeWelcome: true, sparseWorld: true, params: snapshot?.params ?? {} })
  if (shared && !snapshot) host.set('weather.shared', 1)
  const law = (speed = CLOUD_SLIDERS.speed.default as number, storminess = CLOUD_SLIDERS.storminess.default as number, direction = 0): CloudLaw => {
    const seed = Number(room.snapshot().params['world.seed'] ?? 1)
    return { seed, speed, storminess, heading: windBaseHeading(seed, direction) }
  }
  return { room, host, join, wait, timers, saved, law, second: () => now / 1000 }
}

const apart = (a: { x: number; z: number; turn: number }, b: { x: number; z: number; turn: number }) => Math.max(Math.hypot(a.x - b.x, a.z - b.z), Math.abs(a.turn - b.turn))
/** The furthest the clouds can go in this many seconds with every slider at its end, in cells. */
const reach = (seconds: number) => 1.5 * driftSpeed({ seed: 1, speed: CLOUD_SLIDERS.speed.max, storminess: 1, heading: 0 }) * seconds + CLOUD_SLIDERS.speed.max * 300 * seconds + 1e-3

describe('a room\'s clouds', () => {
  it('go on from where they are through a drag of every slider, and would not by the plain formula', () => {
    const r = open()
    let before = cloudPlaceAt(r.law(), r.second()), t = r.second()
    const drag: [string, number][] = []
    for (let i = 1; i <= 30; i++) drag.push([SPEED, i * 5e-6], [STORM, i / 30], [WIND, i * 12])
    for (const [id, value] of drag) {
      r.wait(30); r.host.set(id, value); r.wait(CLOUD_RECORD_MS)
      const place = cloudPlaceAt(r.host.record()!, r.second())
      expect(apart(place, before), `${id} ${value}`).toBeLessThan(reach(r.second() - t))
      before = { ...place }; t = r.second()
    }
    expect(apart(cloudPlaceAt(r.law(1.5e-4, 1, 360), t), before)).toBeGreaterThan(1000)
  })

  it('are the same for a third player who joins after the change, and move on alike', () => {
    const r = open(), guest = r.join('Guest')
    r.wait(5000); r.host.set(SPEED, 0.0001); r.wait(20_000); guest.set(WIND, 140)
    // Two minutes: a connection silent for three is dropped, and an empty room starts afresh.
    r.wait(120_000)
    const late = r.join('Late')
    expect(late.welcome().clouds).toBeTruthy()
    expect(late.record()).toEqual(r.host.record())
    expect(guest.record()).toEqual(r.host.record())
    // The settings they were given are the ones their record goes by.
    const params = (late.welcome() as unknown as { params: Record<string, number> }).params
    expect(late.record()).toMatchObject(r.law(params[SPEED], undefined, params[WIND]))
    expect(late.records()).toEqual([])
  })

  it('are told ten times a second at most, however many drag at once, and the last change always arrives', () => {
    const r = open(), a = r.join('A'), b = r.join('B')
    r.wait(1000)
    const from = r.second() * 1000
    for (let i = 1; i <= 60; i++) { a.set(SPEED, i * 1e-6); b.set(STORM, i / 100); r.wait(33) }
    const sent = r.host.records().map(m => m.at - from)
    for (let i = 1; i < sent.length; i++) expect(sent[i] - sent[i - 1]).toBeGreaterThanOrEqual(CLOUD_RECORD_MS)
    expect(sent.length).toBeGreaterThan(10)
    r.wait(CLOUD_RECORD_MS)
    // Nothing came after the drag to carry the last change along.
    const stored = r.room.snapshot()
    for (const player of [r.host, a, b]) {
      expect(player.record()).toMatchObject(r.law(Number(stored.params[SPEED]), Number(stored.params[STORM])))
      expect(player.record()).toEqual(stored.clouds)
    }
    const count = r.host.records().length
    r.wait(60_000)
    expect(r.host.records().length, 'nobody is dragging').toBe(count)
    expect(r.timers.length, 'and no timer is left running').toBe(0)
  })

  it('still get the last change when a timer runs early', () => {
    const r = open()
    r.wait(1000); r.host.set(SPEED, 1e-5); r.wait(10); r.host.set(SPEED, 2e-5)
    expect(r.host.records().length).toBe(1)
    r.timers[0].at -= 50
    r.wait(CLOUD_RECORD_MS)
    expect(r.host.record()!.speed).toBe(2e-5)
  })

  it('take the last change the room accepted, and are written before anyone hears of the setting', () => {
    const r = open(), a = r.join('A'), b = r.join('B')
    r.wait(1000); a.set(SPEED, 5e-5); b.set(SPEED, 9e-5); r.wait(500)
    for (const player of [r.host, a, b]) {
      expect(player.got.filter(m => m.type === 'param' && m.id === SPEED).at(-1)!.value).toBe(9e-5)
      expect(player.record()!.speed).toBe(9e-5)
      const first = player.got.findIndex(m => m.type === 'clouds')
      expect(first).toBeLessThan(player.got.findIndex(m => m.type === 'param' && m.id === SPEED))
    }
    // A save holds both of one change, never the setting of one and the place of another.
    for (const s of r.saved) if (s.clouds) expect(s.clouds.speed).toBe(s.params[SPEED])
  })
})

describe('what a player may not do to them', () => {
  it('write the record', () => {
    const r = open(), guest = r.join('Guest')
    const mine = { ...r.law(), at: r.second(), x: 5, z: 5, turn: 5 }
    guest.say({ type: 'clouds', record: mine }); guest.say({ type: 'param', id: 'clouds', value: mine })
    r.wait(1000)
    expect(r.room.snapshot().clouds ?? null).toBeNull()
    expect(r.host.records()).toEqual([])
  })

  it('send them anywhere but a real place with a slider past its end', () => {
    const r = open(), guest = r.join('Guest')
    for (const value of [9e8, -9e8, 1e300, null, 'fast', true, {}, [1]]) for (const id of [SPEED, STORM, WIND]) { guest.set(id, value); r.wait(200) }
    const kept = r.room.snapshot().clouds
    expect(cleanCloudRecord(kept, r.second())).toEqual(kept)
    expect(apart(cloudPlaceAt(kept!, r.second()), cloudPlaceAt(r.law(), START / 1000))).toBeLessThan(reach(r.second() - START / 1000))
  })

  it('move them in a locked room', () => {
    const r = open(), guest = r.join('Guest')
    r.host.say({ type: 'lock', locked: true })
    r.wait(1000); guest.set(SPEED, 1e-4); r.wait(1000)
    expect(r.room.snapshot().params[SPEED]).not.toBe(1e-4)
    expect(r.room.snapshot().clouds ?? null).toBeNull()
    expect(r.host.records()).toEqual([])
  })
})

describe('a room that keeps no record', () => {
  it('sends none with weather.shared off, and drops the one it had', () => {
    const r = open(false)
    r.wait(1000); r.host.set(SPEED, 1e-4); r.host.set(WIND, 90); r.wait(1000)
    expect(r.host.records()).toEqual([])
    expect(r.room.snapshot().clouds ?? null).toBeNull()
    r.host.set('weather.shared', 1); r.host.set(SPEED, 5e-5); r.wait(1000)
    expect(r.room.snapshot().clouds).toBeTruthy()
    const sent = r.host.records().length
    // A change still waiting for its turn must not follow the setting out.
    r.host.set(SPEED, 6e-5); r.host.set(SPEED, 7e-5); r.host.set('weather.shared', 0); r.wait(1000)
    expect(r.room.snapshot().clouds ?? null).toBeNull()
    expect(r.host.records().length).toBeLessThanOrEqual(sent + 1)
    expect(r.join('Late').welcome().clouds).toBeNull()
  })

  it('starts another world by the plain formula', () => {
    const r = open()
    r.wait(1000); r.host.set(SPEED, 1e-4); r.wait(1000)
    r.host.set('world.seed', 777); r.wait(1000)
    expect(r.room.snapshot().params['world.seed']).toBe(777)
    expect(r.room.snapshot().clouds ?? null).toBeNull()
    r.host.set(SPEED, 5e-5); r.wait(1000)
    expect(r.host.record()).toMatchObject(r.law(5e-5))
    r.host.say({ type: 'reset' }); r.wait(1000)
    const left = r.room.snapshot()
    if (left.clouds) expect(left.clouds).toMatchObject(r.law(Number(left.params[SPEED] ?? CLOUD_SLIDERS.speed.default)))
  })

  it('starts afresh when one player resets the room in the middle of another\'s drag', () => {
    // A guest's reset leaves the host's own setting, so the clouds stay on the room's clock.
    const r = open(), drags = r.join('Drags'), resets = r.join('Resets'), all = [r.host, drags, resets]
    const reset = () => {
      const heard = all.map(p => p.got.length)
      resets.say({ type: 'reset' })
      expect(resets.got.slice(heard[2]).some(m => m.type === 'reset')).toBe(true)
      expect(r.room.snapshot().params['weather.shared']).toBe(1)
      return () => all.map((p, i) => p.got.slice(heard[i]).filter(m => m.type === 'clouds'))
    }
    // The second change waits for its turn, with a timer set, when the reset comes.
    r.wait(1000); drags.set(SPEED, 1e-5); r.wait(10); drags.set(SPEED, 2e-5)
    expect(r.timers.length).toBe(1)
    const after = reset()
    r.wait(1000)
    expect(after(), 'the old world\'s record does not follow').toEqual([[], [], []])
    expect(r.room.snapshot().clouds ?? null).toBeNull()

    // And when the drag goes on over the reset, it moves the new world's clouds from where they are, for everyone.
    drags.set(SPEED, 3e-5); r.wait(10); drags.set(SPEED, 4e-5)
    const since = reset(), t = r.second(), fresh = { ...cloudPlaceAt(r.law(), t) }
    drags.set(SPEED, 5e-5)
    r.wait(1000)
    for (const told of since()) {
      expect(told.length).toBe(1)
      expect(told[0].record).toEqual(r.room.snapshot().clouds)
    }
    expect(drags.record()).toMatchObject(r.law(5e-5))
    expect(apart(cloudPlaceAt(drags.record()!, t), fresh)).toBeLessThan(1e-3)
    expect(r.timers.length).toBe(0)
  })

  it('goes with the world when everyone has fallen silent and the room starts afresh', () => {
    const r = open()
    r.wait(1000); r.host.set(SPEED, 1e-4); r.wait(3_600_000); r.room.tick()
    expect(r.room.snapshot().params[SPEED]).not.toBe(1e-4)
    expect(r.room.snapshot().clouds ?? null).toBeNull()
    expect(r.join('Late').welcome().clouds).toBeNull()
  })
})

describe('a reset too long for one message', () => {
  afterEach(() => { forgetClouds(); cloudsAlone() })

  it('leaves whoever was there with the clouds of the whole new world, whatever they drew between its settings', () => {
    // A public room whose one player has a hidden tab goes back to its defaults, and the next to join brings a world.
    const r = open(false, undefined, 'lobby'), there = r.host
    for (let i = 0; i < 7; i++) { r.wait(60_000); there.say({ type: 'ping' }) }
    expect(there.got.filter(m => m.type === 'reset').length, 'the idle reset').toBe(1)
    const from = there.got.length
    const long = Object.fromEntries(Array.from({ length: MAX_EXTRA_ROOM_PARAMS - 3 }, (_, i) => [`world.setting.${i}.${'x'.repeat(43)}`, i + 0.25]))
    r.join('Brings', { largeWelcome: true, sparseWorld: true, params: { 'world.seed': 4242, 'weather.shared': 1, [SPEED]: 1e-4, [STORM]: 0.9, [WIND]: 200, ...long } })
    const told = there.got.slice(from), whole = r.law(1e-4, 0.9, 200)
    expect(told.find(m => m.type === 'reset')).toMatchObject({ reason: 'join', params: {} })
    expect(r.room.snapshot().params).toMatchObject({ 'world.seed': 4242, 'weather.shared': 1, [SPEED]: 1e-4 })

    // The player who was there, as src/net/index.ts has them take each message, with a frame drawn after every one.
    cloudsOfRoom(null)
    let has: Record<string, unknown> = {}, on = false, drawn: unknown = null
    const drawnBy: unknown[] = []
    for (const m of told) {
      if (m.type === 'reset') { has = {}; forgetClouds() }
      if (m.type === 'param') has[m.id!] = m.value
      if (m.type === 'clouds') { drawnBy.push(drawn); takeRoomClouds(m.record) }
      const shared = Number(has['weather.shared'] ?? 0) > 0
      if (shared) {
        const seed = Number(has['world.seed'] ?? 1)
        drawn = cloudMotion({
          seed, speed: Number(has[SPEED] ?? CLOUD_SLIDERS.speed.default), storminess: Number(has[STORM] ?? CLOUD_SLIDERS.storminess.default),
          heading: windBaseHeading(seed, Number(has[WIND] ?? 0)),
        }, r.second(), !on)
      }
      on = shared
    }
    expect(drawn).toEqual(whole)
    expect(drawnBy.length, 'told once').toBe(1)
    expect(drawnBy[0], 'and until then by half the settings').not.toEqual(whole)
  })
})

describe('a very old game, which throws away a welcome that is too long', () => {
  it('gets one it can read, without the record, and every setting', () => {
    const r = open()
    r.wait(1000); r.host.set(SPEED, 1e-4); r.wait(1000)
    const old = r.join('Old', {}), welcome = { ...old.welcome() } as Partial<Message & { at: number; params: Record<string, number> }>
    expect(welcome.clouds).toBeUndefined()
    delete welcome.at
    expect(JSON.stringify(welcome).length).toBeLessThanOrEqual(MAX_JSON_BYTES)
    expect(old.got.find(m => m.type === 'param' && m.id === SPEED)?.value ?? welcome.params![SPEED]).toBe(1e-4)
  })
})

describe('a room that sleeps', () => {
  const kept = () => { const r = open(); r.wait(1000); r.host.set(SPEED, 1e-4); r.wait(1000); return r.room.snapshot() }

  it('wakes with its clouds where they would have been', () => {
    const snap = JSON.parse(JSON.stringify(kept())) as RoomSnapshot
    const r = open(true, snap)
    expect(r.host.welcome().clouds).toEqual(snap.clouds)
  })

  it('wakes from a damaged or foreign record, or from none, as a room nobody has touched', () => {
    const good = kept()
    for (const clouds of [undefined, null, 7, {}, { ...good.clouds, x: null }, { ...good.clouds, x: 1e300 }, { ...good.clouds, at: 9e12 }, { ...good.clouds, speed: 3 }, { ...good.clouds, seed: 99 }]) {
      const r = open(true, JSON.parse(JSON.stringify({ ...good, clouds })) as RoomSnapshot)
      expect(r.host.welcome().clouds, JSON.stringify(clouds)).toBeNull()
      r.host.set(SPEED, 2e-5); r.wait(500)
      expect(r.host.record()).toMatchObject(r.law(2e-5))
    }
  })
})
