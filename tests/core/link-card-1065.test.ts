import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'
import { Shell } from '../../src/ui/Shell'
import { readLinkStart, type LinkWorld } from '../../src/world/linkStart'
import type { MeetStart } from '../../src/world/Terrain'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params, worldSeed } from '../../shared/params'

// Bugs caught: a plain ?meet= link left at a lobby that says nothing of it; its start used up by entering another planet first; a card
// opened over what the visitor had opened, or in an ordinary visit.
const link = (query: string) => readLinkStart(new URLSearchParams(query), () => {})
const start = { animal: { x: 0, y: 0, z: 0 }, home: 0, position: new THREE.Vector3(10, 0, 0), heading: 1, look: 1, note: '', beside: [] } as MeetStart
const arrive = (planet: string, meetStart: () => MeetStart | undefined = () => start): LinkWorld =>
  ({ terrain: { size: 2048, wrapSize: 2048, meetStart }, opens: true, setHour: () => {}, planet })

describe('a plain ?meet= link', () => {
  it("names its planet's card and says who lives there, and no other link does", () => {
    for (const query of ['planet=ice&meet=yeti', 'meet=yeti', 'planet=ICE&meet=polar-bear&time=9']) {
      const one = link(query)
      expect(one.card, query).toBe('ice')
      expect(one.says('ice'), query).toMatch(/^(A Yeti family lives|Polar bears live) here\.$/)
      expect(one.says('alpine'), query).toBeUndefined()
    }
    // No link, nobody we know, a planet they do not live on, and links that name a room or a world of their own.
    for (const query of ['', 'planet=ice', 'planet=ice&meet=goat', 'planet=alpine&meet=yeti', 'planet=ice&meet=yeti&room=camp', 'planet=ice&seed=7&meet=yeti', 'world=ice.7&meet=yeti']) {
      const one = link(query)
      expect([one.card, one.says('ice'), one.says('alpine')], query).toEqual([undefined, undefined, undefined])
    }
  })

  it('opens a Mars animal in a Buggy and asks for the animal, even without a lobby globe', () => {
    const one = link('meet=rust-tumbler'), asked = vi.fn(() => start)
    expect(one.direct).toEqual({ planet: 'ares', vehicle: 'buggy', config: 0 })
    expect(one.take(arrive('ares', asked))).toBe(start)
    expect(asked).toHaveBeenCalledWith('rust-tumbler', undefined, undefined, undefined, undefined)
    for (const prefix of ['room=camp', 'seed=7', 'world=ares.7', 'planet=moon', 'forge=1']) {
      expect(link(prefix + '&meet=rust-tumbler').direct).toBeUndefined()
    }
    // Dust skimmers were removed from Rift/Mars spawning (#1745).
    expect(link('meet=dust-skimmer').direct).toBeUndefined()
  })

  it('keeps its start through another planet, uses it once on its own, and then says nothing more', () => {
    const one = link('planet=ice&meet=yeti'), asked = vi.fn(() => start)
    expect(one.take(arrive('alpine', asked))).toBeUndefined()
    expect(asked).not.toHaveBeenCalled()
    expect(one.says('ice')).toBeDefined()
    expect(one.take(arrive('ice', asked))).toBe(start)
    expect(one.says('ice')).toBeUndefined()
    expect(one.take(arrive('ice', asked))).toBeUndefined()
    // A room of its own is wherever the link leads, whatever planet it turns out to be.
    expect(link('planet=ice&meet=yeti&room=camp').take(arrive('alpine'))).toBe(start)
  })
})

describe('the lobby a plain ?meet= link opens', () => {
  afterEach(() => vi.unstubAllGlobals())
  const quiet = { isOpen: false, update() {} }
  const lobby = (state: object = {}) => {
    const galaxy = { awaitsChoice: true }, activateGalaxyWorld = vi.fn()
    const { openLinkCard, lobbyUpdate } = Shell.prototype as unknown as { openLinkCard(): void; lobbyUpdate(this: unknown): void }
    const shell = {
      openLinkCard, menuVisible: true, mobileNudge: { sync() {} }, lobbySpotlight: { open: false }, linkCard: 'ice', galaxy, galaxyWorlds: [{ id: 'alpine' }, { id: 'ice' }], lobbySettings: quiet, lobbySheets: [],
      publicDirectoryVisible: () => true, destinationBannerVisible: () => true, activateGalaxyWorld, ...state,
    }
    // The tick the game gives a lobby over a world nobody has entered yet (Game.stepLobbyTick): `update` does not run there.
    return { shell, galaxy, activateGalaxyWorld, frame: () => lobbyUpdate.call(shell) }
  }

  it('opens the card once, when the lobby stands complete', () => {
    const { galaxy, activateGalaxyWorld, frame } = lobby()
    galaxy.awaitsChoice = false
    frame(); frame()
    expect(activateGalaxyWorld).not.toHaveBeenCalled()
    galaxy.awaitsChoice = true
    frame(); frame()
    expect(activateGalaxyWorld).toHaveBeenCalledOnce()
    expect(activateGalaxyWorld.mock.calls[0][0]).toEqual({ id: 'ice' })
  })

  it('never opens it over what the visitor has opened, then or later', () => {
    for (const chose of [{ selectedBiome: { recipe: 'alpine' } }, { biomeBanner: { open: true, isDirectory: false, close: vi.fn() } }, { lobbySettings: { ...quiet, isOpen: true } }, { lobbySheets: [{ isOpen: true }] },
      { started: true }, { inviteOpen: true }, { lobbySpotlight: { open: true } }, { twinChooser: { open: true } }, { creationOpen: true }]) {
      const { shell, activateGalaxyWorld, frame } = lobby(chose)
      frame()
      Object.assign(shell, { selectedBiome: undefined, biomeBanner: undefined, lobbySettings: quiet, lobbySheets: [], started: false, inviteOpen: false,
        lobbySpotlight: { open: false }, twinChooser: undefined, creationOpen: false })
      frame()
      expect(activateGalaxyWorld, JSON.stringify(chose)).not.toHaveBeenCalled()
    }
  })

  it('waits for the finger that ended the opening to lift, and opens right after chrome once banner-ready (#1273)', () => {
    vi.stubGlobal('document', { documentElement: { dataset: { boot: 'done' } } })
    const ready = Object.getOwnPropertyDescriptor(Galaxy.prototype, 'awaitsChoice')!.get!
    const still = { controllable: true, opening: null, openingBannerReady: false, returnTo: null, drag: null, pointers: new Map() }
    expect(ready.call(still)).toBe(true)
    expect(ready.call({ ...still, opening: { start: 0 }, openingBannerReady: true })).toBe(true)
    for (const busy of [{ opening: { start: 0 } }, { opening: { start: 0 }, openingBannerReady: false }, { drag: { id: 1 } }, { pointers: new Map([[1, {}]]) }, { returnTo: {} }, { controllable: false }]) {
      expect(ready.call({ ...still, ...busy }), Object.keys(busy)[0]).toBe(false)
    }
  })

  // #1275: clicking "Start Beside Them" (or a public world row) on a ?meet= card previously called
  // play(false) / enterWithoutFlight, skipping the planetary entry dive and blurred light streaks.
  it('runs the full planetary entry descent when entering a ?meet= public world from the lobby', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const enterPublicInstance = (Shell.prototype as unknown as {
      enterPublicInstance(row: { room: string; recipeId: 'ice'; slot: number; joinable: boolean }, anySeat?: boolean): Promise<boolean>
    }).enterPublicInstance
    const makeShell = (overrides: object = {}) => {
      const descent = vi.fn((..._args: unknown[]) => Promise.resolve())
      const enterWithoutFlight = vi.fn((..._args: unknown[]) => Promise.resolve())
      const play = vi.fn((..._args: unknown[]) => {})
      const shell = {
        dropping: false, savedEntering: false, started: false, menuVisible: true, leftWorld: false,
        selectedBiome: { recipe: 'ice' }, previews: { get: () => ({ seed: 77, nameSeed: 88 }) },
        biomeBanner: { open: true, close: vi.fn(), showEntryNotice: vi.fn() },
        publicDirectoryVisible: () => true,
        galaxy: { live: true, setSurfaceWorld: vi.fn() },
        roomInput: { value: '' },
        stopAttract: vi.fn(), requestEntryCursor: vi.fn(), syncWorldBiome: vi.fn(), unlockAudio: vi.fn(),
        begin: vi.fn(), onPlay: vi.fn(), say: vi.fn(), closeMenu: vi.fn(),
        descent, enterWithoutFlight, play,
        ...overrides,
      }
      return { shell, descent, enterWithoutFlight, play }
    }
    const row = { room: 'public-ice', recipeId: 'ice' as const, slot: 1, joinable: true }

    // First entry via "Start Beside Them" -> runs full planetary descent, never play(false).
    const first = makeShell()
    expect(await enterPublicInstance.call(first.shell, row, true)).toBe(true)
    expect(first.descent).toHaveBeenCalledOnce()
    expect(first.descent.mock.calls[0][0]).toBe('ice')
    expect(first.play).not.toHaveBeenCalled()
    expect(first.enterWithoutFlight).not.toHaveBeenCalled()

    // Switching public worlds while already started -> also runs full planetary descent.
    const switching = makeShell({ started: true, sessionNet: () => ({ actualRoomName: 'public-alpine', room: 'public-alpine' }) })
    expect(await enterPublicInstance.call(switching.shell, row, true)).toBe(true)
    expect(switching.descent).toHaveBeenCalledOnce()
    expect(switching.enterWithoutFlight).not.toHaveBeenCalled()

    // Reduced motion -> cleanly falls back without flight.
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const calm = makeShell()
    expect(await enterPublicInstance.call(calm.shell, row, true)).toBe(true)
    expect(calm.descent).not.toHaveBeenCalled()
    expect(calm.play).toHaveBeenCalledWith(false, false, 'ice')
  })

  // The bug: the card's button put back the old Alpine by the sea, and only an answer from the room brought the mountains.
  // Without one, a link to the elk began at the pad in a world where no elk lives.
  it('enters public Alpine as the mountains the elk live in, whether or not its room has answered (#1065)', async () => {
    const enter = (Shell.prototype as unknown as { enterPublicInstance(row: object, anySeat?: boolean): Promise<boolean> }).enterPublicInstance
    const row = { room: 'public-alpine', recipeId: 'alpine', slot: 1, joinable: true }, before = params.snapshot()
    const preview = { seed: 7111, nameSeed: 8111 }
    const relief = () => params.get('terrain.alpineRelief')!.value
    try {
      for (const flies of [true, false]) {
        vi.stubGlobal('matchMedia', () => ({ matches: !flies }))
        params.set('terrain.alpineRelief', 0)
        const descent = vi.fn(async (_id: string, under: () => void, _seed: number, _mountains: boolean) => { under() })
        const shell = {
          previews: new PublicPreviews(() => preview),
          dropping: false, savedEntering: false, started: false, menuVisible: true, leftWorld: false,
          selectedBiome: { recipe: 'alpine' }, biomeBanner: { open: true, close: vi.fn(), showEntryNotice: vi.fn() },
          publicDirectoryVisible: () => true, galaxy: { live: true, setSurfaceWorld: vi.fn() }, roomInput: { value: '' },
          stopAttract: vi.fn(), requestEntryCursor: vi.fn(), syncWorldBiome: vi.fn(), unlockAudio: vi.fn(), begin: vi.fn(), onPlay: vi.fn(), say: vi.fn(),
          descent, play: vi.fn(),
        }
        expect(await enter.call(shell, row, true)).toBe(true)
        expect(worldSeed.value).toBe(preview.seed)
        expect(relief()).toBe(ALPINE_SIERRA_SETTINGS['terrain.alpineRelief'])
        if (flies) {
          expect(descent.mock.calls[0][2]).toBe(preview.seed)
          expect(descent.mock.calls[0][3]).toBe(true)
        }
      }
    } finally { params.applySnapshot(before, 'preset') }
  })

  // #1275: closing a BiomeBanner calls selectBiome(undefined) -> easeTo(freshPose) right before descend().
  // Galaxy.descend must cancel that return ease so stepReturn never fights the dive flight and radial blur.
  it('cancels any pending biome-close return ease when Galaxy.descend starts', () => {
    const galaxy = {
      active: true, live: true,
      options: { worlds: [{ id: 'ice' }] },
      finishDivePresentation: vi.fn(), drawAgain: vi.fn(),
      lookOf: () => ({ air: [0.6, 0.8, 1], airDepth: 1 }),
      choose: vi.fn(), stopMaps: vi.fn(),
      present: { now: 1000 },
      target: [1, 2, 3], reach: 14, yaw: 0.5, pitch: 0.3,
      returnTo: { framing: true },
      pendingEase: { yaw: 0.5, pitch: 0.3, distance: 14 },
      selectionPose: { yaw: 0.5, pitch: 0.3, distance: 14 },
      arrived: false, diving: false, wake: 0, away: false, flightDone: true, flight: undefined as unknown,
      diveLook: undefined as unknown, divePresentation: undefined as unknown,
    }
    void Galaxy.prototype.descend.call(galaxy, 'ice', false)
    expect(galaxy.returnTo).toBeNull()
    expect(galaxy.pendingEase).toBeUndefined()
    expect(galaxy.selectionPose).toBeUndefined()
    expect(galaxy.diving).toBe(true)
    expect(galaxy.flight).toBeDefined()
  })
})
