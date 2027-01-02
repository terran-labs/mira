import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyStartWorld, refuseNewerLink, resumesLegacyAlpineHost } from '../../src/core/startWorld'
import { forgetNewerWorld, newerWorldSeen } from '../../src/core/newerLink'
import { currentLinkVersion } from '../../shared/worldLinkVersion'
import { params, voiceVolume, worldGravity, worldNameSeed, worldSeed } from '../../shared/params'
import { ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { applyPlanet, currentPlanet, encodeWorld, freshAlpineWorldCode, planetById } from '../../src/world/planets'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { canonicalSeed, dailySeed } from '../../shared/publicWorldIdentity'
import { proposesNamedAlpine } from '../../src/core/publicWorlds'
import { LobbyAddress } from '../../src/ui/LobbyAddress'
import { applyRoomWorld } from '../../src/net/params'
import { bindDayClock, currentHour, dayNow, planetDayLength, setDayClock } from '../../src/world/sky/dayCycle'
import { roomSeconds } from '../../src/core/clock'

// Bugs caught: a reload rolling a new planet under a player; a shared link opening the
// wrong world; every new room starting on the same planet.
const session = (seed: number, extra: Partial<ResumeSnapshot> = {}): Pick<Storage, 'getItem'> => ({
  getItem: () => JSON.stringify({
    version: 1, savedAt: Date.now(), room: 'lobby', seed, wasHost: true, world: { 'world.seed': seed }, kind: 'buggy',
    colors: { body: '#123456', accent: '#abcdef' }, p: [10, 12, 20], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
    wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10, ...extra,
  }),
})

describe('ordinary Alpine world version', () => {
  const defaults = params.snapshot('world')
  afterEach(() => params.applySnapshot(defaults, 'preset'))

  it('compares personal flight projections without changing shared roundness', () => {
    const before = params.snapshot('client')
    try {
      applyStartWorld(new URLSearchParams('planet=alpine&p.terrain.flightRadius=2.6&p.terrain.flightFanout=1&p.terrain.limbEase=0&p.world.curve=0'), none)
      expect(params.get('terrain.flightRadius')?.value).toBe(2.6)
      expect(params.get('terrain.flightFanout')?.value).toBe(1)
      expect(params.get('terrain.limbEase')?.value).toBe(0)
      expect(params.get('world.curve')?.value).toBe(params.get('world.curve')?.def.default)
    } finally { params.applySnapshot(before, 'preset') }
  })

  // Updated for #2063: bare ?planet=alpine opens today's UTC daily Alpine planet so startup matches public-alpine.
  it('opens bare Alpine on today\'s daily seed with standard planet curvature and a normal day', () => {
    applyPlanet('alpine', canonicalSeed('alpine'), { source: 'preset' })
    params.set('sun.dayLength', 0, 'preset')
    applyStartWorld(new URLSearchParams('planet=alpine'), none, () => 44119)
    expect(worldSeed.value).toBe(dailySeed('alpine'))
    expect(params.get('terrain.alpineRelief')?.value).toBe(4)
    expect(ALPINE_SIERRA_SETTINGS['world.curve']).toBeUndefined()
    expect(params.get('world.curve')?.value).toBe(0.75)
    expect(params.get('world.curve')?.value).toBe(params.get('world.curve')?.def.default)
    expect(params.get('sun.dayLength')?.value).toBe(params.get('sun.dayLength')?.def.default)
    expect(params.get('sun.dayLength')?.value).not.toBe(0)
  })

  it('preserves an explicit saved world.curve=0.03 on Alpine resume', () => {
    const seed = canonicalSeed('alpine')
    const saved = session(seed, {
      room: 'public-alpine',
      world: { 'world.seed': seed, 'terrain.kind': 2, 'terrain.alpineRelief': 4, 'world.curve': 0.03 },
    })
    expect(applyStartWorld(new URLSearchParams('planet=alpine'), saved).source).toBe('resume')
    expect(params.get('world.curve')?.value).toBe(0.03)
  })

  it('keeps sparse legacy host defaults when bare Alpine reopens the same room', () => {
    const seed = canonicalSeed('alpine')
    applyStartWorld(new URLSearchParams('planet=alpine'), none)
    const saved = session(seed, { room: 'public-alpine', world: { 'world.seed': seed, 'terrain.kind': 2 } })
    expect(applyStartWorld(new URLSearchParams('planet=alpine'), saved).source).toBe('resume')
    expect(params.get('terrain.alpineRelief')?.value).toBe(0)
    expect(params.get('terrain.treeCover')?.value).toBe(0)
    expect(params.get('world.curve')?.value).toBe(params.get('world.curve')?.def.default)
    expect(params.get('sun.timeOfDay')?.value).toBe(10)
    expect(resumesLegacyAlpineHost('public-alpine#1', seed)).toBe(true)
    expect(resumesLegacyAlpineHost('public-alpine#2', seed)).toBe(false)
    expect(resumesLegacyAlpineHost('public-alpine', seed + 1)).toBe(false)
    applyStartWorld(new URLSearchParams('planet=alpine'), none)
    expect(resumesLegacyAlpineHost('public-alpine', seed)).toBe(false)
  })

  it.each([undefined, 0, 1])('restores saved Alpine neighbour visibility (%s) after a fresh Sierra preview', visibility => {
    const seed = canonicalSeed('alpine')
    const key = 'sky.neighbourWorlds'
    applyStartWorld(new URLSearchParams('planet=alpine'), none)
    expect(params.get(key)?.value).toBe(0)
    const world: ResumeSnapshot['world'] = { 'world.seed': seed, 'terrain.kind': 2 }
    if (visibility !== undefined) world[key] = visibility
    const saved = session(seed, { room: 'public-alpine', world })
    expect(applyStartWorld(new URLSearchParams('planet=alpine'), saved).source).toBe('resume')
    expect(params.get(key)?.value).toBe(visibility ?? 1)
  })

  it.each([1, 373048, 82341])('selects Sierra for fresh seeded Alpine %i and writes an explicit share', seed => {
    applyStartWorld(new URLSearchParams({ planet: 'alpine', seed: String(seed) }), none)
    for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) expect(params.get(id)?.value).toBe(value)
    expect(worldSeed.value).toBe(seed)
    const world = encodeWorld()
    expect(world).toContain('terrain.alpineRevision=2')
    expect(world).not.toContain('terrain.alpineRelief=4')
    params.set('sun.dayLength', 0, 'preset')
    applyPlanet('desert', 81, { source: 'preset' })
    expect(params.get('sun.dayLength')?.value).toBe(params.get('sun.dayLength')?.def.default)
    const desert = planetById('desert')!
    for (const id of Object.keys(ALPINE_SIERRA_SETTINGS)) {
      const p = params.get(id)!
      expect(p.value).toBe(desert.values[id] ?? p.def.default)
    }
    applyStartWorld(new URLSearchParams({ world }), none)
    for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) expect(params.get(id)?.value).toBe(value)
    expect(worldSeed.value).toBe(seed)
  })

  it.each([373048, canonicalSeed('alpine')])('reopens a new parallel Alpine %i from the bar and vehicle reload without a live room', seed => {
    const location = { href: `https://mira.cc/?planet=alpine&seed=${seed}&gfx=1` }
    const address = new LobbyAddress(location, {
      state: null, replaceState(_state, _title, url) { location.href = String(url) },
    })
    const room = 'p-abcdefghijklmnopqrstuv'
    address.showLobby()
    applyStartWorld(address.playURL().searchParams, none)
    address.showPlay(room, encodeWorld())
    const reload = address.vehicleReloadURL(room, 'alpine')
    expect(reload.searchParams.get('autoplay')).toBe('1')
    for (const { searchParams } of [new URL(location.href), reload]) {
      expect(searchParams.get('room')).toBe(room)
      expect(searchParams.get('gfx')).toBe('1')
      expect(searchParams.has('planet')).toBe(false)
      expect(searchParams.has('seed')).toBe(false)
      applyPlanet('desert', 81)
      applyStartWorld(searchParams, none)
      expect(worldSeed.value).toBe(seed)
      expect(params.get('terrain.alpineRelief')?.value).toBe(4)
    }
  })

  it('proposes Sierra for an unversioned named entry and keeps explicit world links historical', () => {
    const room = 'snowline-friends'
    const query = new URLSearchParams({ room, planet: 'alpine' })
    expect(applyStartWorld(query, none, () => 82341).freshAlpineSelection).toBe(true)
    expect(worldSeed.value).toBe(82341)
    expect(params.snapshot('world')).toMatchObject(ALPINE_SIERRA_SETTINGS)

    query.set('world', 'alpine.82341')
    expect(applyStartWorld(query, none).freshAlpineSelection).toBe(false)
    expect(params.get('terrain.alpineRelief')?.value).toBe(0)
    expect(worldSeed.value).toBe(82341)
  })

  it.each(['planet=alpine', 'planet=alpine&room=snowline-friends', 'planet=alpine&seed=82341'])('proposes Alpine for the final named Room after %s', entry => {
    const { freshAlpineSelection } = applyStartWorld(new URLSearchParams(entry), none, () => 82341)
    expect(proposesNamedAlpine('ridge-friends', currentPlanet().id, freshAlpineSelection)).toBe(true)
    expect(proposesNamedAlpine('lobby', currentPlanet().id, freshAlpineSelection)).toBe(false)
    expect(proposesNamedAlpine('p-abcdefghijklmnopqrstuv', currentPlanet().id, freshAlpineSelection)).toBe(false)
    expect(proposesNamedAlpine('public-alpine#1', currentPlanet().id, freshAlpineSelection)).toBe(false)
    expect(proposesNamedAlpine('ridge-friends', 'ice', freshAlpineSelection)).toBe(false)
  })

  it('resumes a named room before considering its Alpine proposal and restores sparse values', () => {
    const room = 'snowline-friends', seed = 82341
    applyStartWorld(new URLSearchParams({ room, planet: 'alpine' }), none, () => seed)
    const legacy = session(seed, { room, world: { 'world.seed': seed, 'terrain.kind': 2, 'terrain.look': 2 } })
    expect(applyStartWorld(new URLSearchParams({ room, planet: 'alpine' }), legacy)).toMatchObject({
      source: 'resume', freshAlpineSelection: false,
    })
    expect(params.snapshot('world')).toMatchObject({ 'terrain.kind': 2, 'terrain.alpineRelief': 0, 'world.seed': seed })
    expect(params.get('world.curve')?.value).toBe(params.get('world.curve')?.def.default)
    const otherBiome = session(seed, { room, world: { 'world.seed': seed } })
    expect(applyStartWorld(new URLSearchParams({ room, planet: 'alpine' }), otherBiome).freshAlpineSelection).toBe(false)
    expect(currentPlanet().id).not.toBe('alpine')
  })

  it('clears Alpine world controls after a relief edit and preserves client preferences', () => {
    const priorVolume = voiceVolume.value
    try {
      applyPlanet('alpine', 82341, { fresh: true, source: 'preset' })
      params.set('terrain.alpineRelief', 3)
      params.set(voiceVolume.def.id, .4)
      const volume = voiceVolume.value
      applyPlanet('desert', 81, { source: 'preset' })
      const desert = planetById('desert')!
      for (const id of Object.keys(ALPINE_SIERRA_SETTINGS)) {
        const p = params.get(id)!
        expect(p.value).toBe(desert.values[id] ?? p.def.default)
      }
      expect(voiceVolume.value).toBe(volume)
    } finally { params.set(voiceVolume.def.id, priorVolume) }
  })

  it('preserves a manual non-recipe control when leaving a different mountain biome', () => {
    applyPlanet('ice', 82341, { source: 'preset' })
    params.set('world.curve', .5)
    const curve = params.get('world.curve')?.value
    applyPlanet('desert', 81, { source: 'preset' })
    expect(params.get('world.curve')?.value).toBe(curve)
  })

  it('keeps matching sparse legacy saves and every explicit Ascent version', () => {
    const room = 'p-abcdefghijklmnopqrstuv', seed = 82341
    for (const version of [undefined, 0, 1, 2, 3]) {
      applyPlanet('alpine', seed, { fresh: true, source: 'preset' })
      const world = `alpine.${seed}${version === undefined ? '' : `~terrain.alpineRelief=${version}`}`
      const storage = session(seed, { room, world: { 'world.seed': seed, 'terrain.kind': 2 } })
      expect(applyStartWorld(new URLSearchParams({ room, world }), storage).source).toBe('resume')
      expect(params.get('terrain.alpineRelief')?.value).toBe(version ?? 0)
    }
    const twin = freshAlpineWorldCode(`alpine.${seed}~world.nameSeed=91`)
    expect(twin).toContain(`alpine.${seed}~world.nameSeed=91,terrain.alpineRevision=2`)
    expect(twin.match(/(?:~|,)v=\d+/g)).toHaveLength(1)
    const legacySave = session(seed, { room, world: { 'world.seed': seed, 'terrain.kind': 2, 'terrain.alpineRelief': 0 } })
    applyStartWorld(new URLSearchParams({ room, world: twin }), legacySave)
    expect(worldNameSeed.value).toBe(91)
    for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) expect(params.get(id)?.value, id).toBe(value)
    expect(resumesLegacyAlpineHost(room, seed)).toBe(false)
  })
})
const none: Pick<Storage, 'getItem'> = { getItem: () => null }
afterEach(() => { params.set(worldSeed.def.id, 1); params.set(worldNameSeed.def.id, 0) })

describe('the world a tab starts on', () => {
  it('draws a fresh seed when nothing names one', () => {
    expect(applyStartWorld(new URLSearchParams(), none, () => 4242).source).toBe('fresh')
    expect(worldSeed.value).toBe(4242)
  })
  it('applies the default volcanic recipe on a fresh private room so its invite stays compact for QR', () => {
    expect(applyStartWorld(new URLSearchParams('room=party-1797807642672'), none, () => 4242).source).toBe('fresh')
    const encoded = encodeWorld()
    expect(encoded).not.toContain('sky.aurora=')
    expect(encoded).not.toContain('weather.fog')
  })
  it('keeps the world across a reload of the clean public address', () => {
    const { source, saved } = applyStartWorld(new URLSearchParams(), session(777), () => 4242)
    expect(source).toBe('resume')
    expect(saved?.seed).toBe(777)
    expect(worldSeed.value).toBe(777)
  })
  // Bug caught (#963): the save leaves out settings at their default, and the fresh Volcanic draw stayed in
  // those gaps, so a host's reload gave the room another name and took its coastal fog away.
  it('brings a host back to their own room with every setting as it was, defaults included', () => {
    const start = params.snapshot('world')
    try {
      applyPlanet('archipelago', 4242, { source: 'preset' })
      params.set('world.gravity', 5, 'preset')
      const before = params.snapshot('world')
      const saved = session(4242, { room: 'my-own-world', world: params.snapshot('world', true), timeOfDay: Number(before['sun.timeOfDay']) })
      params.applySnapshot(start, 'preset')
      expect(applyStartWorld(new URLSearchParams('room=my-own-world'), saved, () => 77).source).toBe('resume')
      expect(params.snapshot('world')).toEqual(before)
    } finally {
      params.applySnapshot(start, 'preset')
    }
  })

  it('keeps the world across a reload of the link it was entered by', () => {
    applyStartWorld(new URLSearchParams('world=alpine.55'), session(56, { entrySeed: 55 }), () => 4242)
    expect(worldSeed.value).toBe(56)
  })
  it('honors a retired public room link over a prior session on a different planet', () => {
    const { saved, source } = applyStartWorld(new URLSearchParams('room=public-badlands'), session(777, { room: 'public-ares' }))
    expect(source).toBe('link')
    expect(saved).toBeNull()
    expect(currentPlanet().id).toBe('badlands')
  })
  const created = 'public-alpine#1025~d3a7594c-474f-42ef-a68a-136e4c73317d'
  const accepted = { seed: 390, nameSeed: 621 }
  it('applies the exact room lookup to a bare or edited public world link', () => {
    for (const world of ['', 'desert.12~world.nameSeed=17']) {
      const query = new URLSearchParams({ room: created })
      if (world) query.set('world', world)
      const { source } = applyStartWorld(query, none, () => 4242, accepted)
      expect(source).toBe('link')
      expect(currentPlanet().id).toBe('alpine')
      expect(worldSeed.value).toBe(390)
      expect(worldNameSeed.value).toBe(621)
    }
  })
  it('keeps an accepted world on first entry and matching exact-room reload', () => {
    const query = new URLSearchParams({ room: created, world: 'alpine.390~world.nameSeed=621' })
    expect(applyStartWorld(query, none).source).toBe('link')
    expect(worldSeed.value).toBe(390)
    expect(worldNameSeed.value).toBe(621)
    const storage = session(390, { room: created })
    expect(applyStartWorld(query, storage, () => 4242, accepted).saved?.room).toBe(created)
    expect(worldSeed.value).toBe(390)
    expect(worldNameSeed.value).toBe(621)
  })
  it("opens a link's seed, even over a session in this tab on another world", () => {
    applyStartWorld(new URLSearchParams('world=desert.31337'), session(777), () => 4242)
    expect(worldSeed.value).toBe(31337)
    applyStartWorld(new URLSearchParams('seed=9001'), session(777), () => 4242)
    expect(worldSeed.value).toBe(9001)
    applyStartWorld(new URLSearchParams('planet=ice&seed=12'), none, () => 4242)
    expect(worldSeed.value).toBe(12)
  })
})
describe('the hour across a reload (#1188)', () => {
  const defaults = params.snapshot('world')
  afterEach(() => { setDayClock(roomSeconds); params.applySnapshot(defaults, 'preset') })
  const NOW = 1_800_000_000
  /** A page in the room for half an hour, whose day was last set as it came in. */
  const page = (planet: string, room: string, wasHost: boolean) => session(canonicalSeed(planet), {
    room, wasHost, timeOfDay: 9.3, world: { ...params.snapshot('world'), 'world.seed': canonicalSeed(planet), 'sun.timeOfDay': 3, 'sun.dayEpoch': NOW - 1800 },
  })
  const reload = (query: string, saved: Pick<Storage, 'getItem'>) => {
    setDayClock(() => NOW)
    expect(applyStartWorld(new URLSearchParams(query), saved).source).toBe('resume')
    return bindDayClock()
  }

  it.each([
    ['ice', 'public-ice', 'planet=ice&meet=yeti&autoplay=1'], ['ice', 'public-ice', ''], ['desert', 'public-desert', ''],
    ['alpine', 'public-alpine', ''], ['ice', 'camp', 'room=camp'],
  ])('is the one on screen for the page that ran the room: %s in %s, address "%s"', (planet, room, query) => {
    applyPlanet(planet, canonicalSeed(planet), { source: 'preset' })
    const unbind = reload(query, page(planet, room, true))
    try {
      // The half hour before the reload is in the hour that was saved, and is not counted again.
      expect(currentHour()).toBeCloseTo(9.3, 3)
      expect(params.get('sun.dayEpoch')?.value).toBe(dayNow())
    } finally { unbind() }
  })

  it("is the room's for a guest, whatever hour the guest's page had saved", () => {
    applyPlanet('ice', canonicalSeed('ice'), { source: 'preset' })
    const usual = params.get('sun.timeOfDay')!.value
    const unbind = reload('', page('ice', 'public-ice', false))
    try {
      expect(params.get('sun.timeOfDay')?.value).toBe(usual)
      applyRoomWorld({ ...params.snapshot('world'), 'sun.timeOfDay': 21, 'sun.dayEpoch': NOW })
      expect(currentHour()).toBeCloseTo(21, 3)
    } finally { unbind() }
  })
})
// An occupied room is never replaced by a newcomer's seed: tests/net/room.test.ts
// 'adopts the first player world into an empty room only'.

// #1036. The bug: an invite whose world this build cannot open was half followed. The world was
// dropped, the room was kept, and the guest went in alone on a random world under that room's name.
describe('a link from a newer Mira than this one', () => {
  afterEach(() => forgetNewerWorld())
  const address = (search: string) => {
    const written: string[] = []
    return { loc: { href: `https://mira.cc/${search}` }, hist: { state: null, replaceState: (_s: unknown, _t: string, url?: string | URL | null) => { written.push(String(url)) } }, written }
  }

  it('is set aside whole, room and all, so the page starts as an ordinary visit', () => {
    const newer = `alpine.373048~v=${currentLinkVersion() + 1}`
    const search = `?room=friends&world=${encodeURIComponent(newer)}&autoplay=1&gfx=2`
    const query = new URLSearchParams(search), { loc, hist, written } = address(search)
    expect(refuseNewerLink(query, loc, hist)).toBe(true)
    expect(newerWorldSeen()).toBe(true)
    expect([...query.keys()]).toEqual(['gfx'])
    expect(written).toEqual(['/?gfx=2'])
    expect(applyStartWorld(query, none).source).toBe('fresh')
  })

  it('leaves a link this build can open alone', () => {
    const search = `?room=friends&world=${encodeURIComponent(`alpine.373048~v=${currentLinkVersion()}`)}`
    const query = new URLSearchParams(search), { loc, hist, written } = address(search)
    expect(refuseNewerLink(query, loc, hist)).toBe(false)
    expect(newerWorldSeen()).toBe(false)
    expect(query.get('room')).toBe('friends')
    expect(written).toEqual([])
    expect(refuseNewerLink(new URLSearchParams('room=friends'), loc, hist)).toBe(false)
  })
})

// Bug caught (#973): on a slow solo reload, a host's edited gravity, day length, sky, weather
// and game settings were overwritten by the stale ?world= link written on entry (named Alpine
// and any ?world= link) or by applyPlanet on public rooms.
describe('host settings survive a reload across named, ?world= and public rooms (#973)', () => {
  const defaults = params.snapshot('world')
  afterEach(() => {
    vi.unstubAllGlobals()
    params.applySnapshot(defaults, 'preset')
  })

  function saveHostWorld(room: string, entrySearch: string | (() => string), beforeSave?: () => void): Pick<Storage, 'getItem'> {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', new EventTarget())
    const disk = new Map<string, string>()
    const pose = { p: [10, 12, 20], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] }
    const resume = new ResumeSession({
      game: { input: { state: { special: false } } },
      player: { kind: 'buggy', colors: { body: '#123456', accent: '#abcdef' }, wingsOpen: false, getState: () => pose },
      terrain: {}, room, saved: null, network: { connected: true, isHost: true, lastKnownHost: true },
      entrySearch,
      storage: { setItem: (key: string, value: string) => { disk.set(key, value) } },
    } as never)
    try {
      beforeSave?.()
      resume.retire()
      resume.save()
    } finally {
      resume.dispose()
    }
    return { getItem: (key: string) => disk.get(key) ?? null }
  }

  it('keeps edited gravity, day length, sky, weather and defaults when reloading a named Alpine room rewritten to ?world=', () => {
    const room = 'alpine-solo-973'
    const location = { href: `https://mira.cc/?room=${room}&planet=alpine&autoplay=1` }
    const address = new LobbyAddress(location, {
      state: null, replaceState(_state, _title, url) { location.href = String(url) },
    })
    applyStartWorld(new URL(location.href).searchParams, none, () => 1)
    // Match src/main.ts order: ResumeSession starts in join() with a live entrySearch reader before
    // onWelcome resolves sun.dayLength (1292) and rewrites the address bar to ?world=encodeWorld().
    const storage = saveHostWorld(room, () => address.playURL().search, () => {
      params.set('sun.dayLength', planetDayLength('alpine'), 'remote')
      address.showPlay(room, encodeWorld())
      expect(new URL(location.href).searchParams.get('world')).toContain('sun.dayLength=1292')
      // Host customizes settings in play, including resetting an Alpine Sierra setting to registry default.
      params.set('world.gravity', 3, 'local')
      params.set('sun.dayLength', 1800, 'local')
      params.set('weather.cloudCoverage', 0.8, 'local')
      params.set('sky.exposure', 0.35, 'local')
      params.set('weather.alpineValleyMist', 0, 'local')
      params.set('bots.count', 0, 'local')
    })

    params.applySnapshot(defaults, 'preset')
    expect(applyStartWorld(new URL(location.href).searchParams, storage, () => 1).source).toBe('resume')
    expect(worldGravity.value).toBe(3)
    expect(params.get('sun.dayLength')?.value).toBe(1800)
    expect(params.get('weather.cloudCoverage')?.value).toBe(0.8)
    expect(params.get('sky.exposure')?.value).toBe(0.35)
    expect(params.get('weather.alpineValleyMist')?.value).toBe(0)
    expect(params.get('bots.count')?.value).toBe(0)

    // Navigating to a different ?world= link in the same tab still honors the new link.
    const next = new URLSearchParams({ room, world: 'alpine.1~world.gravity=12.34,terrain.alpineRevision=2' })
    applyStartWorld(next, storage, () => 1)
    expect(worldGravity.value).toBe(12.34)
  })

  it.each(['ice', 'volcanic', 'moon'] as const)('keeps edited host settings when reloading a %s ?world= link', planet => {
    const room = `${planet}-solo-973`
    const query = new URLSearchParams({ room, world: `${planet}.42~weather.cloudCoverage=0.2` })
    applyStartWorld(query, none)
    params.set('world.gravity', 3, 'local')
    params.set('sun.dayLength', 1800, 'local')
    params.set('weather.cloudCoverage', 0.85, 'local')
    params.set('bots.count', 0, 'local')
    if (planet === 'ice') params.set('world.seaFrozen', false, 'local')
    const storage = saveHostWorld(room, `?${query.toString()}`)

    params.applySnapshot(defaults, 'preset')
    expect(applyStartWorld(query, storage).source).toBe('resume')
    expect(worldGravity.value).toBe(3)
    expect(params.get('sun.dayLength')?.value).toBe(1800)
    expect(params.get('weather.cloudCoverage')?.value).toBe(0.85)
    expect(params.get('bots.count')?.value).toBe(0)
    if (planet === 'ice') expect(params.get('world.seaFrozen')?.value).toBe(false)
  })

  it.each(['alpine', 'ice', 'volcanic'] as const)('keeps edited host settings across a reload in public-%s', planet => {
    const room = `public-${planet}`
    applyStartWorld(new URLSearchParams({ planet }), none, () => canonicalSeed(planet))
    params.set('world.gravity', 3, 'local')
    params.set('sun.dayLength', 1800, 'local')
    params.set('sky.aurora', 1.9, 'local')
    params.set('weather.cloudCoverage', 0.8, 'local')
    params.set('world.atmosphere', 1.75, 'local')
    params.set('bots.count', 0, 'local')
    const storage = saveHostWorld(room, `?planet=${planet}`)

    params.applySnapshot(defaults, 'preset')
    expect(applyStartWorld(new URLSearchParams(), storage).source).toBe('resume')
    expect(worldSeed.value).toBe(canonicalSeed(planet))
    expect(worldGravity.value).toBe(3)
    expect(params.get('sun.dayLength')?.value).toBe(1800)
    expect(params.get('sky.aurora')?.value).toBe(1.9)
    expect(params.get('weather.cloudCoverage')?.value).toBe(0.8)
    expect(params.get('world.atmosphere')?.value).toBe(1.75)
    expect(params.get('bots.count')?.value).toBe(0)
  })
})
