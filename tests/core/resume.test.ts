import { describe, it, expect, vi, afterEach } from 'vitest'
import { groundRoseOver, parseResume, safeResumePosition, prepareResume, resumesHere, ResumeSession, RESUME_MAX_AGE, type ResumeSnapshot } from '../../src/core/resume'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { floorAt, FLOOR_LIFT, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { findYetiHomeCavern } from '../../src/world/terrain/caves/yetiHomeCave'
import { LobbyAddress } from '../../src/ui/LobbyAddress'
import { defineParam, params, worldSeed } from '../../shared/params'
const saved = (): ResumeSnapshot => ({ version: 1, savedAt: Date.now(), room: 'lobby', seed: 1, wasHost: true, world: {}, kind: 'buggy', colors: {body:'#123456',accent:'#abcdef'}, p:[10,12,20], q:[0,0,0,1], v:[1,2,3], w:[0,0,0], wingsOpen:true,special:true,cameraMode:2,timeOfDay:10 })
afterEach(() => { vi.unstubAllGlobals(); params.set('world.seed', 1) })
describe('resume validation', () => {
  it('keeps a saved skin tone and accepts older saves or malformed optional skin', () => {
    const s = saved()
    for (const skin of [undefined, 'broken', '#21bfad']) {
      const parsed = parseResume(JSON.stringify({ ...s, colors: { ...s.colors, skin } }))
      expect(parsed?.colors).toEqual(skin === '#21bfad' ? { ...s.colors, skin } : s.colors)
    }
  })
  it('skips the pad arrival for the saved vehicle in the same room and world', () => {
    const s = saved()
    params.set('world.seed', s.seed)
    expect(resumesHere(s, 'Lobby', 'buggy-syn3h')).toBe(true)
    expect(resumesHere(s, 'another-room', 'buggy')).toBe(false)
    params.set('world.seed', s.seed + 1)
    expect(resumesHere(s, 'Lobby', 'buggy')).toBe(false)
  })
  it('accepts fresh matching saves, rejects stale, future and different worlds', () => {
    const s = saved(), raw = JSON.stringify(s)
    expect(parseResume(raw, 'Lobby', 1)).toEqual(s)
    expect(parseResume(raw, 'other', 1)).toBeNull()
    expect(parseResume(raw, 'lobby', 42)).toBeNull()
    expect(parseResume(raw, undefined, undefined, s.savedAt + RESUME_MAX_AGE)).toBeNull()
    expect(parseResume(raw, undefined, undefined, s.savedAt - 1)).toBeNull()
    for (const change of [{q:[0,0,0,0]}, {v:[999,0,0]}, {colors:{}}, {world:{x:'oops'}}, {p:[null,0,0]}]) expect(parseResume(JSON.stringify({...s,...change}))).toBeNull()
  })
  // Bugs caught: a player who quit in lava or deep water is moved on resume (the owner's
  // rule, AGENTS.md); a broken pose is restored; a spot the ground has risen over is given up
  // for a spawn pad (no-reset.test.ts holds where the vehicle then stands).
  it('restores a pose in liquid, and refuses only a broken one', () => {
    const s = saved(), terrain = {size:100,heightAt:()=>10}
    expect(safeResumePosition(s,terrain)).toBe(true)
    expect(safeResumePosition(s,{...terrain,liquidHeightAt:()=>40} as typeof terrain)).toBe(true)
    expect(safeResumePosition({...s,p:[50,12,20]},terrain)).toBe(true)
    expect(safeResumePosition({...s,p:[10,10,20]},terrain)).toBe(true)
    expect(groundRoseOver({...s,p:[10,10,20]},terrain)).toBe(true)
    expect(groundRoseOver(s,terrain)).toBe(false)
    expect(safeResumePosition({...s,p:[10,90000,20]},terrain)).toBe(false)
    expect(safeResumePosition({...s,p:[90,12,20]},terrain)).toBe(false)
    expect(safeResumePosition({...s,p:[10,NaN,20]},terrain)).toBe(false)
    expect(safeResumePosition(s,{...terrain,heightAt:()=>NaN})).toBe(false)
  })
  it('puts a buried hilltop save on the snow but keeps a save in the hall directly below (#1272)', () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', new EventTarget())
    const seed = 526290
    params.set('world.seed', seed)
    const data = generateTerrain(seed, settingsForRecipe(planetById('ice')!))
    sealSeam(data)
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    const terrain = {
      data, size: data.size,
      heightAt: (x: number, z: number) => sampler.heightAt(x, z),
      supportBelow: (x: number, y: number, z: number) => supportBelowAt(data, x, y, z, sampler.heightAt(x, z)).y,
    }
    const cave = findYetiHomeCavern(data)!
    const hall = cave.yetiSanctuary!
    // Stay to one side of the chimney so the two layers have solid rock between them.
    const { x, z } = toWorld(cave, hall.hallS, hall.hallT + hall.hallWide * .55, { x: 0, z: 0 })
    const floor = floorAt(cave, hall.hallS) + FLOOR_LIFT
    const snow = terrain.heightAt(x, z)
    const buried = (floor + hall.hallHeight + snow) / 2
    expect(buried).toBeLessThan(snow - 1)
    expect(terrain.supportBelow(x, buried, z)).toBeCloseTo(floor)
    const restore = (y: number) => {
      const s = { ...saved(), seed, p: [x, y, z] }
      const teleport = vi.fn()
      const player = {
        kind: s.kind, colors: s.colors, teleport, restHeight: () => .8, getState: () => s,
        body: { setRotation: vi.fn(), setLinvel: vi.fn(), setAngvel: vi.fn() },
        postPhysics: vi.fn(), input: {}, setColors: vi.fn(),
      }
      const session = new ResumeSession({
        game: { input: { state: {} } }, player, terrain, room: 'lobby', saved: s,
        storage: { setItem: vi.fn() }, toast: vi.fn(),
      } as any)
      try {
        expect(session.restoreOnEntry(true)).toBe(true)
        return teleport.mock.calls[0][0].toArray()
      } finally { session.dispose() }
    }
    expect(restore(buried)).toEqual([x, snow + .8, z])
    expect(restore(floor + .8)).toEqual([x, floor + .8, z])
    expect(restore(floor - 1)[1]).toBeCloseTo(floor + .8)
  })
  it('explicit navigation wins and only world settings can be restored', () => {
    defineParam({id:'resume.test.client',label:'test',group:'test',scope:'client',default:0})
    const s = {...saved(), seed:42,world:{'world.gravity':5,'resume.test.client':1}}
    const storage = {getItem:()=>JSON.stringify(s)}
    expect(prepareResume(new URLSearchParams('seed=1'),storage)).toBeNull()
    expect(prepareResume(new URLSearchParams('vehicle=jet'),storage)).toBeNull()
    expect(prepareResume(new URLSearchParams(),{getItem:()=>JSON.stringify({...s,room:'party'})})).toBeNull()
    expect(prepareResume(new URLSearchParams('room=party'),{getItem:()=>JSON.stringify({...s,room:'party'})})?.room).toBe('party')
    expect(prepareResume(new URLSearchParams(),storage)?.seed).toBe(42)
    expect(worldSeed.value).toBe(42)
    expect(prepareResume(new URLSearchParams('seed=1'), {getItem:()=>JSON.stringify({...s,entrySeed:1})})?.seed).toBe(42)
    expect(params.get('resume.test.client')?.value).toBe(0)
  })
  it('waits for welcome, restores once, then saves without replaying held throttle', () => {
    vi.stubGlobal('window',new EventTarget()); vi.stubGlobal('document',new EventTarget())
    const s = saved(), writes: string[] = [], teleport=vi.fn(), rotation=vi.fn(), linear=vi.fn()
    const network={connected:false,isHost:true,setProfile:vi.fn()}
    const player={kind:'buggy',spawnSlot:0,colors:s.colors,teleport,body:{setRotation:rotation,setLinvel:linear,setAngvel:vi.fn()},postPhysics:vi.fn(),input:{special:false},setColors:vi.fn(),getState:()=>({...s,input:{}})}
    const game={input:{state:{special:false}}},toast=vi.fn()
    // What the player built asks where the vehicle is once it is back, not before (#542).
    let teleportCallsAtRestore = -1
    const onRestored=vi.fn((_at:unknown)=>{ teleportCallsAtRestore = teleport.mock.calls.length })
    const session=new ResumeSession({game,player,terrain:{size:100,heightAt:()=>10,spawnPoint:()=>({position:{},heading:0})},room:'lobby',saved:s,network,storage:{setItem:(_k:string,v:string)=>writes.push(v)},toast,onRestored} as any)
    session.update(2); expect(teleport).not.toHaveBeenCalled(); expect(writes).toHaveLength(0)
    network.connected=true; session.update(.1)
    expect(teleport).toHaveBeenCalledTimes(1); expect(linear.mock.calls[0][0].toArray()).toEqual(s.v)
    expect(game.input.state.special).toBe(true); expect(toast).toHaveBeenCalledOnce()
    session.update(2); expect(teleport).toHaveBeenCalledTimes(1); expect(teleportCallsAtRestore).toBe(1); expect(writes).toHaveLength(1); expect(onRestored.mock.calls).toEqual([[{x:s.p[0],y:s.p[1],z:s.p[2]}]])
    session.dispose()
  })
  // The bug: a player who reloads while parked on a drifting ice slab (#1019) resumes in open water, where the slab used to be.
  it('resumes on the same spot of the ice slab it was saved on, and as saved when that slab is not there', () => {
    vi.stubGlobal('window',new EventTarget()); vi.stubGlobal('document',new EventTarget())
    const ice = { home: [100, 200] as [number, number], p: [1, 0.7, 2] as [number, number, number], q: [0, 0, 0, 1] as [number, number, number, number], v: [0, 0, 0] as [number, number, number], w: [0, 0, 0] as [number, number, number] }
    const there = { p: [40, 12, 5], q: [0, 1, 0, 0], v: [0.2, 0, 0], w: [0, 0, 0] }
    for (const [pose, wanted] of [[there, there.p], [null, saved().p]] as const) {
      const s = { ...saved(), ice }, writes: string[] = [], teleport = vi.fn()
      expect(parseResume(JSON.stringify(s))).toEqual(s)
      const player = { kind: 'buggy', colors: s.colors, teleport, body: { setRotation: vi.fn(), setLinvel: vi.fn(), setAngvel: vi.fn() }, postPhysics: vi.fn(), input: { special: false }, setColors: vi.fn(), getState: () => ({ p: s.p, q: s.q, v: s.v, w: s.w }) }
      const icePose = vi.fn(() => pose)
      const session = new ResumeSession({ game: { input: { state: { special: false } } }, player, terrain: { size: 100, heightAt: () => 10, icePose, icePlace: () => ice }, room: 'lobby', saved: s, storage: { setItem: (_k: string, v: string) => writes.push(v) }, toast: vi.fn() } as never)
      expect(session.pendingResume()?.p).toEqual(wanted)
      expect(session.pendingResume()?.v).toEqual(pose?.v ?? s.v)
      expect(teleport).not.toHaveBeenCalled()
      session.update(2)
      expect(session.pendingResume()).toBeUndefined()
      expect(icePose).toHaveBeenCalledWith(ice)
      expect(teleport.mock.calls[0][0].toArray()).toEqual(wanted)
      expect(JSON.parse(writes[0]).ice).toEqual(ice)
      session.dispose()
    }
    // A broken place costs the place, never the visit.
    const broken = parseResume(JSON.stringify({ ...saved(), ice: { ...ice, q: [0, 0, 0, 0] } }))
    expect(broken?.p).toEqual(saved().p); expect(broken?.ice).toBeUndefined()
  })
  // Bug caught (#963): a guest left alone by a departing host reloads, and the room becomes a
  // default world for everyone, because the tab saved an empty world record as the host's.
  it('a guest that becomes host saves the room world, not an empty one', () => {
    vi.stubGlobal('window',new EventTarget()); vi.stubGlobal('document',new EventTarget())
    const gravity = params.get('world.gravity')!
    const before = gravity.value
    const room = Number(gravity.def.default) + 2
    try {
      // The room's world, as welcome delivers it to a guest.
      params.set('world.gravity', room, 'remote')
      const s = saved(), writes: string[] = []
      const network={connected:true,isHost:false,lastKnownHost:false}
      const session=new ResumeSession({game:{input:{state:{special:false}}},player:{kind:'buggy',colors:s.colors,wingsOpen:false,getState:()=>s},terrain:{size:100,heightAt:()=>10},room:'friends',saved:null,network,storage:{setItem:(_k:string,v:string)=>writes.push(v)}} as any)
      session.update(.016)                                   // settles as a guest
      session.save()
      expect(JSON.parse(writes.at(-1)!)).toMatchObject({ wasHost: false, world: {} })
      network.isHost = true; network.lastKnownHost = true   // the host left; the seat is ours
      session.save()
      const snap = JSON.parse(writes.at(-1)!)
      expect(snap.wasHost).toBe(true)
      expect(snap.world['world.gravity']).toBe(room)
      // A guest's edit in an unlocked room reaches the host as a remote change: saved as well.
      params.set('world.gravity', room + 1, 'remote')
      session.save()
      expect(JSON.parse(writes.at(-1)!).world['world.gravity']).toBe(room + 1)
      session.dispose()
    } finally { params.set('world.gravity', before) }
  })
  it('keeps the entry seed when periodic and lifecycle saves run in the clean lobby', () => {
    const windowEvents = new EventTarget(), documentEvents = new EventTarget()
    vi.stubGlobal('window', windowEvents); vi.stubGlobal('document', documentEvents)
    const location = { href: 'https://mira.cc/?room=lobby&seed=1', get search() { return new URL(this.href).search } }
    vi.stubGlobal('location', location)
    const address = new LobbyAddress(location, { state: null, replaceState(_state, _title, url) { location.href = String(url) } })
    const s = saved(), writes: string[] = []
    const session = new ResumeSession({
      game: { input: { state: { special: true } } },
      player: { kind: 'buggy', colors: s.colors, wingsOpen: true, getState: () => s },
      terrain: {}, room: 'lobby', saved: null, entrySearch: address.playURL().search,
      storage: { setItem: (_key: string, value: string) => writes.push(value) },
    } as any)
    try {
      session.update(.1)
      params.set('world.seed', 42) // Host edits the world after entry with seed=1.
      address.showLobby()
      expect(location.search).toBe('')
      session.update(2)
      windowEvents.dispatchEvent(new Event('pagehide'))
      documentEvents.dispatchEvent(new Event('visibilitychange'))
      expect(writes).toHaveLength(3)
      for (const raw of writes) {
        expect(parseResume(raw)?.entrySeed).toBe(1)
        expect(parseResume(raw)?.seed).toBe(42)
        // The original explicit link still resumes this edited world, not a reset.
        expect(prepareResume(new URLSearchParams('room=lobby&seed=1'), { getItem: () => raw })?.seed).toBe(42)
      }
      expect(location.href).toBe('https://mira.cc/')
    } finally { session.dispose() }
  })

  // Bug caught: open a link that names a vehicle, change to another, drive off and reload, and the place is lost (#1181).
  it('resumes in the vehicle the player changed to, on a link that names another', () => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const link = 'https://mira.cc/?room=party&seed=1&vehicle=hovercraft', location = { href: link }, disk = new Map<string, string>()
    const address = new LobbyAddress(location, { state: null, replaceState(_state, _title, url) { location.href = String(url) } })
    const reload = () => prepareResume(new URL(location.href).searchParams, { getItem: key => disk.get(key) ?? null })
    const s = { ...saved(), room: 'party', kind: 'hovercraft' as string }
    const session = new ResumeSession({
      game: { input: { state: { special: false } } }, player: { get kind() { return s.kind }, colors: s.colors, wingsOpen: false, getState: () => s },
      terrain: {}, room: 'party', saved: null, entrySearch: address.playURL().search, storage: { setItem: (key: string, value: string) => { disk.set(key, value) } },
    } as any)
    try {
      address.showPlay('party')
      session.restoreOnEntry(true)
      session.save()
      // Still in the vehicle the link names: its name stays, and the place is resumed.
      expect(reload()?.kind).toBe('hovercraft')
      expect(new URL(location.href).searchParams.get('vehicle')).toBe('hovercraft')
      s.kind = 'buggy'; s.p = [210, 12, 20]
      address.dropVehicle()
      session.save()
      const back = reload()
      expect([back?.kind, back?.p, back?.room, back?.seed]).toEqual(['buggy', [210, 12, 20], 'party', 1])
      // Nothing else of the link goes with it.
      expect(location.href).toBe('https://mira.cc/?room=party&seed=1')
      // In the lobby the bar stays bare, and the name does not come back with the next world.
      address.showLobby(); address.dropVehicle()
      expect(location.href).toBe('https://mira.cc/')
      address.showPlay('party')
      expect(location.href).toBe('https://mira.cc/?room=party&seed=1')
    } finally { session.dispose() }
  })

  it('leaves a retired lobby snapshot alone and saves the new room once play resumes', () => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const s = saved(), writes: string[] = []
    let room = 'lobby', playing = false
    const session = new ResumeSession({
      game: { input: { state: { special: false } } },
      player: { kind: s.kind, colors: s.colors, wingsOpen: false, getState: () => s },
      terrain: {}, get room() { return room }, saved: null, canSave: () => playing,
      storage: { setItem: (_key: string, value: string) => writes.push(value) },
    } as any)
    try {
      session.update(2)
      window.dispatchEvent(new Event('pagehide'))
      expect(writes).toHaveLength(0)
      room = 'another-room'; playing = true
      session.update(2)
      expect(parseResume(writes[0])?.room).toBe('another-room')
    } finally { session.dispose() }
  })

  it('never fires a delayed pose restore after retire() even when the room connects later', () => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const s = saved(), writes: string[] = [], teleport = vi.fn(), toast = vi.fn()
    const network = { connected: false, isHost: true, setProfile: vi.fn() }
    const terrain = { size: 100, heightAt: () => 10, ready: false }
    const player = {
      kind: 'buggy', spawnSlot: 0, colors: s.colors, wingsOpen: false, teleport,
      body: { setRotation: vi.fn(), setLinvel: vi.fn(), setAngvel: vi.fn() },
      postPhysics: vi.fn(), input: { special: false }, setColors: vi.fn(), getState: () => s,
    }
    const session = new ResumeSession({
      game: { input: { state: { special: false } } }, player, terrain, room: 'lobby', saved: s,
      network, storage: { setItem: (_k: string, v: string) => writes.push(v) }, toast,
    } as any)
    try {
      expect(session.restoreOnEntry(true)).toBe(false)
      session.retire()
      expect(session.canRestore()).toBe(false)
      expect(session.pendingResume()).toBeUndefined()
      terrain.ready = true
      network.connected = true
      expect(session.restoreOnEntry(false)).toBe(false)
      session.update(2)
      expect(teleport).not.toHaveBeenCalled()
      expect(toast).not.toHaveBeenCalled()
      expect(writes).toHaveLength(1)
    } finally { session.dispose() }
  })

  it('restores a saved pose submerged in liquid during an offline reload without re-restoring on reconnect', () => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const s = { ...saved(), p: [10, 12, 20] }
    const teleport = vi.fn(), rotation = vi.fn(), linear = vi.fn(), toast = vi.fn()
    const network = { connected: false, isHost: false, setProfile: vi.fn() }
    const terrain = { size: 100, heightAt: () => 5, liquidHeightAt: () => 25, ready: true }
    const player = {
      kind: 'buggy', spawnSlot: 0, colors: s.colors, wingsOpen: false, teleport,
      body: { setRotation: rotation, setLinvel: linear, setAngvel: vi.fn() },
      postPhysics: vi.fn(), input: { special: false }, setColors: vi.fn(), getState: () => s,
    }
    const session = new ResumeSession({
      game: { input: { state: { special: false } } }, player, terrain, room: 'lobby', saved: s,
      network, storage: { setItem: vi.fn() }, toast,
    } as any)
    try {
      expect(session.restoreOnEntry(false)).toBe(false)
      expect(session.restoreOnEntry(true)).toBe(true)
      expect(teleport).toHaveBeenCalledTimes(1)
      expect(teleport.mock.calls[0][0].toArray()).toEqual([10, 12, 20])
      network.connected = true
      session.update(0.1)
      expect(teleport).toHaveBeenCalledTimes(1)
      expect(toast).toHaveBeenCalledOnce()
    } finally { session.dispose() }
  })

  it('saves the player\'s own camera while build mode has borrowed it (#542)', async () => {
    vi.stubGlobal('window', new EventTarget()); vi.stubGlobal('document', new EventTarget())
    const { camMode } = await import('../../src/core/ChaseCamera')
    let borrowed: number | null = 1
    const setItem = vi.fn(), s = saved()
    const session = new ResumeSession({
      game: { input: { state: { special: false } } }, terrain: {}, room: 'lobby', saved: null, storage: { setItem },
      player: { kind: 'buggy', spawnSlot: 0, colors: s.colors, wingsOpen: false, getState: () => s }, cameraMode: () => borrowed,
    } as any)
    try {
      session.restoreOnEntry(true) // Nothing is saved until the entry has settled.
      params.set(camMode.def.id, 4)
      session.save()
      expect(JSON.parse(setItem.mock.calls.at(-1)![1]).cameraMode).toBe(1)
      borrowed = null
      session.save()
      expect(JSON.parse(setItem.mock.calls.at(-1)![1]).cameraMode).toBe(4)
    } finally { session.dispose(); params.set(camMode.def.id, 0) }
  })

  it('normalizes legacy saved cameraMode 2 into unified Orbit (0) while preserving Ride (1), Stationary (3), and Roam (4) (#777)', async () => {
    const { camMode } = await import('../../src/core/ChaseCamera')
    const cases: readonly [number, number][] = [[0, 0], [1, 1], [2, 0], [3, 3], [4, 4]]
    try {
      for (const [savedMode, expectedMode] of cases) {
        params.set(camMode.def.id, 1)
        const s = { ...saved(), cameraMode: savedMode }
        const restored = prepareResume(new URLSearchParams(), { getItem: () => JSON.stringify(s) })
        expect(restored?.cameraMode).toBe(savedMode)
        expect(camMode.value, `savedMode=${savedMode}`).toBe(expectedMode)
      }
    } finally {
      params.set(camMode.def.id, 0)
    }
  })

  it('resumes a matching parallel or private room even when ?planet=<id> stays in the URL', () => {
    const parallelRoom = 'p-2uncpo4h80wp571rky7s2e'
    const s = { ...saved(), room: parallelRoom, seed: 1, entrySeed: 1, kind: 'hovercraft' as const, wingsOpen: true }
    const storage = { getItem: () => JSON.stringify(s) }
    // Reloading a parallel room whose URL still carries ?planet=volcanic or ?planet=archipelago must resume.
    const resumed = prepareResume(
      new URLSearchParams(`autoplay=1&planet=archipelago&seed=1&vehicle=hovercraft&room=${parallelRoom}`),
      storage,
    )
    expect(resumed?.room).toBe(parallelRoom)
    expect(resumed?.wingsOpen).toBe(true)

    // Explicit public ?planet= invite (no private ?room=) still blocks a prior public session on another planet.
    const alpinePublic = { ...saved(), room: 'public-alpine', seed: 4 }
    expect(prepareResume(new URLSearchParams('planet=volcanic'), { getItem: () => JSON.stringify(alpinePublic) })).toBeNull()
    expect(prepareResume(new URLSearchParams('planet=alpine'), { getItem: () => JSON.stringify(alpinePublic) })?.room).toBe('public-alpine')
  })

  it('persists and restores optional zorbed state on reload without breaking legacy snapshots', () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', new EventTarget())
    const s = { ...saved(), zorbed: true }
    expect(parseResume(JSON.stringify(s))?.zorbed).toBe(true)
    expect(parseResume(JSON.stringify({ ...saved(), zorbed: 'yes' }))).toBeNull()
    const teleport = vi.fn(), toast = vi.fn()
    const inputState = { special: false, zorb: false }
    const playerInput = { special: false, zorb: false }
    const player = {
      kind: 'buggy', spawnSlot: 0, colors: s.colors, wingsOpen: false, zorbed: true, teleport,
      body: { setRotation: vi.fn(), setLinvel: vi.fn(), setAngvel: vi.fn() },
      postPhysics: vi.fn(), input: playerInput, setColors: vi.fn(), getState: () => s,
    }
    const writes: string[] = []
    const session = new ResumeSession({
      game: { input: { state: inputState } }, player,
      terrain: { size: 100, heightAt: () => 10, ready: true },
      room: 'lobby', saved: s, storage: { setItem: (_k: string, v: string) => writes.push(v) }, toast,
    } as any)
    try {
      expect(session.restoreOnEntry(true)).toBe(true)
      expect(inputState.zorb).toBe(true)
      expect(playerInput.zorb).toBe(true)
      session.save()
      expect(parseResume(writes[0])?.zorbed).toBe(true)
    } finally { session.dispose() }
  })

})
