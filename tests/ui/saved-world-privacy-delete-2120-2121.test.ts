import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { EntryWorld, savedWorldUsesPrivateRoom } from '../../src/core/entryWorld'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { DEFAULT_ROOM } from '../../src/core/roomAddress'
import { isParallelRoom, parallelRoomName } from '../../src/net/parallel'
import { BiomeBanner, type BiomeBannerDestination } from '../../src/ui/galaxy/BiomeBanner'
import { SAVED_WORLDS_MAX, SavedWorldStore, savedName, type SavedWorld } from '../../src/ui/galaxy/savedWorlds'
import { ParallelUniverses, type UniverseState } from '../../src/ui/parallelUniverse'
import { Shell } from '../../src/ui/Shell'
import { currentPlanet } from '../../src/world/planets'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function makeMemoryStorage() {
  const data = new Map<string, string>()
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value) },
  }
}

function makeFakeControl(tag = 'button') {
  const classes = new Set<string>()
  const attrs = new Map<string, string>()
  const listeners = new Map<string, Array<(event?: unknown) => void>>()
  return {
    tagName: tag.toUpperCase(),
    hidden: false,
    textContent: '',
    innerHTML: '',
    dataset: {} as Record<string, string>,
    style: {
      setProperty: vi.fn(),
      removeProperty: vi.fn(),
      getPropertyValue: () => '',
    },
    classList: {
      add: (...names: string[]) => { for (const n of names) classes.add(n) },
      remove: (...names: string[]) => { for (const n of names) classes.delete(n) },
      toggle: (name: string, on?: boolean) => {
        const next = on ?? !classes.has(name)
        if (next) classes.add(name); else classes.delete(name)
        return next
      },
      contains: (name: string) => classes.has(name),
    },
    setAttribute: (name: string, value: string) => { attrs.set(name, value) },
    getAttribute: (name: string) => attrs.get(name) ?? null,
    removeAttribute: (name: string) => { attrs.delete(name) },
    addEventListener: (type: string, fn: (event?: unknown) => void) => {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type)!.push(fn)
    },
    click() {
      for (const fn of listeners.get('click') ?? []) fn()
    },
    focus: vi.fn(),
    scrollIntoView: vi.fn(),
    querySelector: () => makeFakeControl('span'),
    querySelectorAll: () => [],
  }
}

describe('saved world private room routing (#2120)', () => {
  it('opens a private room from default/public lobbies and after leaving any world, while preserving a friend named room link before leaving', () => {
    // First entry from plain or public lobby always opens a private room.
    expect(savedWorldUsesPrivateRoom(DEFAULT_ROOM, false, false)).toBe(true)
    expect(savedWorldUsesPrivateRoom('public-archipelago', false, false)).toBe(true)
    expect(savedWorldUsesPrivateRoom('public-alpine#2', false, false)).toBe(true)
    expect(savedWorldUsesPrivateRoom('public-swamp#1031~064335e2-65ea-4fe6-94b3-7bcbeedbffdf', false, false)).toBe(true)

    // Exception: friend's link to a named room before leaving stays in that named room.
    expect(savedWorldUsesPrivateRoom('party', false, false)).toBe(false)
    expect(savedWorldUsesPrivateRoom('saved-worlds-authority', false, false)).toBe(false)
    expect(savedWorldUsesPrivateRoom('party', true, false)).toBe(false)

    // Once the player leaves ANY room for the lobby, opening a saved world always gets a fresh private room.
    expect(savedWorldUsesPrivateRoom(DEFAULT_ROOM, true, true)).toBe(true)
    expect(savedWorldUsesPrivateRoom('public-archipelago', true, true)).toBe(true)
    expect(savedWorldUsesPrivateRoom('party', true, true)).toBe(true)
    expect(savedWorldUsesPrivateRoom('p-1234567890123456789012', true, true)).toBe(true)

    // Even before leaveForLobby, a running public session switches to private instead of mutating the public room.
    expect(savedWorldUsesPrivateRoom(DEFAULT_ROOM, true, false)).toBe(true)
    expect(savedWorldUsesPrivateRoom('public-archipelago', true, false)).toBe(true)
  })

  it('assigns a private parallel room in EntryWorld even when arriving from an exact public room link, but keeps named friend rooms', () => {
    const previews = new PublicPreviews()
    const pubEntry = new EntryWorld({
      query: new URLSearchParams('room=public-alpine%232'),
      saved: false,
      freshAlpineSelection: false,
      shell: { room: 'public-alpine#2', enteringSavedWorld: true },
      previews,
    })
    expect(isParallelRoom(pubEntry.room(false).asked)).toBe(true)

    const friendEntry = new EntryWorld({
      query: new URLSearchParams('room=party'),
      saved: false,
      freshAlpineSelection: false,
      shell: { room: 'party', enteringSavedWorld: true },
      previews,
    })
    expect(friendEntry.room(false).asked).toBe('party')
  })

  it('switches into a fresh private room on every saved-world entry after leaving a previous room without calling returnToWorld', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const prevSnapshot = params.snapshot('world')
    const storage = makeMemoryStorage()
    const store = new SavedWorldStore(() => params.all().map(p => p.def), () => storage)
    const base = params.snapshot('world')
    const tropicLook = RECIPE_IDS.indexOf('archipelago')
    const desertLook = RECIPE_IDS.indexOf('desert')
    const first = store.save({ ...base, 'terrain.look': tropicLook, 'world.seed': 111111 }).entry
    const second = store.save({ ...base, 'terrain.look': desertLook, 'world.seed': 222222 }).entry

    const returnToWorld = vi.fn()
    const switchedRooms: string[] = []
    let activeRoom = 'public-archipelago'
    const onSwitchSavedWorld = vi.fn((applyWorld: () => void) => {
      const next = parallelRoomName()
      activeRoom = next
      switchedRooms.push(next)
      // Snapshot must only be applied inside switchRoom's beforeOpen hook, never against the old room.
      applyWorld()
      return true
    })
    const enterWithoutFlight = vi.fn(async (_change?: () => void | boolean, switchingRoom?: boolean) => {
      expect(switchingRoom).toBe(true)
    })

    const roomInput = { value: '' }
    const shell = Object.assign(Object.create(Shell.prototype), {
      dropping: false,
      savedEntering: false,
      started: true,
      leftWorld: true,
      invited: false,
      roomInput,
      savedWorlds: store,
      galaxy: { live: false },
      audio: { holdLoadingAudio: () => vi.fn() },
      abort: new AbortController(),
      onSwitchSavedWorld,
      sessionNet: () => ({ room: activeRoom, connected: true, returnToWorld }),
      stopAttract: vi.fn(),
      requestEntryCursor: vi.fn(),
      enterWithoutFlight,
      reportSavedOutcome: vi.fn(),
      say: vi.fn(),
    })

    try {
      // Simulate coming back from a locked public Tropic room (even if the previous room disallowed edits).
      vi.stubGlobal('window', { miraNet: { connected: true, isHost: false, locked: true, canEditWorld: false } })

      await Shell.prototype['enterSavedWorld'].call(shell, first, store)
      expect(onSwitchSavedWorld).toHaveBeenCalledTimes(1)
      expect(returnToWorld).not.toHaveBeenCalled()
      expect(isParallelRoom(switchedRooms[0])).toBe(true)
      expect(worldSeed.value).toBe(111111)
      expect(currentPlanet().id).toBe('archipelago')
      expect(roomInput.value).toBe('')

      // Leave again and enter a second saved world: must open another fresh private room.
      shell.leftWorld = true
      await Shell.prototype['enterSavedWorld'].call(shell, second, store)
      expect(onSwitchSavedWorld).toHaveBeenCalledTimes(2)
      expect(returnToWorld).not.toHaveBeenCalled()
      expect(isParallelRoom(switchedRooms[1])).toBe(true)
      expect(switchedRooms[1]).not.toBe(switchedRooms[0])
      expect(worldSeed.value).toBe(222222)
      expect(currentPlanet().id).toBe('desert')

      // Re-entering the first saved world after leaving still opens a fresh private room.
      shell.leftWorld = true
      await Shell.prototype['enterSavedWorld'].call(shell, first, store)
      expect(onSwitchSavedWorld).toHaveBeenCalledTimes(3)
      expect(returnToWorld).not.toHaveBeenCalled()
      expect(isParallelRoom(switchedRooms[2])).toBe(true)
      expect(switchedRooms[2]).not.toBe(switchedRooms[1])
      expect(switchedRooms[2]).not.toBe(switchedRooms[0])
    } finally {
      params.applySnapshot(prevSnapshot, 'preset')
    }
  })

  it('passes switchingRoom=true to descent so flight entry into a saved world never calls returnToWorld on the previous room', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    const prevSnapshot = params.snapshot('world')
    const storage = makeMemoryStorage()
    const store = new SavedWorldStore(() => params.all().map(p => p.def), () => storage)
    const entry = store.save({ ...params.snapshot('world'), 'terrain.look': RECIPE_IDS.indexOf('archipelago'), 'world.seed': 333333 }).entry

    const returnToWorld = vi.fn()
    const onSwitchSavedWorld = vi.fn((applyWorld: () => void) => { applyWorld(); return true })
    const release = vi.fn()
    let descentArgs: unknown[] = []
    const descent = vi.fn(async (...args: unknown[]) => {
      descentArgs = args
      const underLight = args[1] as (() => void) | undefined
      underLight?.()
    })

    const shell = Object.assign(Object.create(Shell.prototype), {
      dropping: false,
      savedEntering: false,
      started: true,
      leftWorld: true,
      invited: false,
      roomInput: { value: '' },
      savedWorlds: store,
      galaxy: { live: true, savedWorldTarget: vi.fn(() => release) },
      panels: { show: vi.fn(async () => {}) },
      galaxyFor: vi.fn(),
      audio: { holdLoadingAudio: () => vi.fn() },
      abort: new AbortController(),
      onSwitchSavedWorld,
      sessionNet: () => ({ room: 'public-archipelago', connected: true, returnToWorld }),
      stopAttract: vi.fn(),
      requestEntryCursor: vi.fn(),
      descent,
      reportSavedOutcome: vi.fn(),
      say: vi.fn(),
    })

    try {
      await Shell.prototype['enterSavedWorld'].call(shell, entry, store)
      expect(descent).toHaveBeenCalledOnce()
      // 7th argument (index 6) is switchingRoom=true, preventing returnToWorld(true) in descent & waitForEntryWorld.
      expect(descentArgs[6]).toBe(true)
      expect(onSwitchSavedWorld).toHaveBeenCalledOnce()
      expect(returnToWorld).not.toHaveBeenCalled()
      expect(release).toHaveBeenCalledOnce()
    } finally {
      params.applySnapshot(prevSnapshot, 'preset')
    }
  })

  it('updates ParallelUniverses to parallel state on welcome after joinedRoom switches to a private room', () => {
    let joinedRoom = 'public-archipelago'
    const states: UniverseState[] = []
    const universes = new ParallelUniverses({
      room: () => joinedRoom,
      entryURL: () => new URL('https://beta.mira.cc/'),
      world: () => 'archipelago.111111',
      navigate: vi.fn(),
      notice: vi.fn(),
      setUniverse: state => { states.push(state) },
      copyLink: vi.fn(),
    }, null)

    universes.onWelcome(null)
    expect(states.at(-1)?.kind).toBe('public')

    // Switch joinedRoom to the new private saved-world room and receive welcome.
    joinedRoom = parallelRoomName()
    universes.onWelcome(null)
    expect(states.at(-1)?.kind).toBe('parallel')
  })
})

describe('saved world Delete control and 12-save cap (#2121)', () => {
  function makeBannerFixture() {
    const element = makeFakeControl('aside')
    element.hidden = true
    const destinationActions = makeFakeControl('div')
    const destinationEnter = makeFakeControl('button')
    const destinationEnterLabel = makeFakeControl('strong')
    const destinationEnterDetail = makeFakeControl('small')
    const destinationDelete = makeFakeControl('button')
    const destinationDeleteConfirm = makeFakeControl('div')
    destinationDeleteConfirm.hidden = true
    const destinationDeleteText = makeFakeControl('p')
    const destinationDeleteCancel = makeFakeControl('button')
    const destinationDeleteGo = makeFakeControl('button')
    const destinationNote = makeFakeControl('p')
    const cardClose = makeFakeControl('button')
    element.querySelector = ((sel: string) => sel === '.card-close' ? cardClose : makeFakeControl()) as unknown as typeof element.querySelector

    const banner: BiomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
      element,
      mode: 'directory',
      confirmingDelete: false,
      destinationActions,
      destinationEnter,
      destinationEnterLabel,
      destinationEnterDetail,
      destinationDelete,
      destinationDeleteConfirm,
      destinationDeleteText,
      destinationDeleteCancel,
      destinationDeleteGo,
      destinationNote,
      meet: makeFakeControl('button'),
      village: makeFakeControl('button'),
      newWorld: makeFakeControl('button'),
      emptyHint: makeFakeControl('p'),
      worldsTitle: makeFakeControl('header'),
      scroller: Object.assign(makeFakeControl('div'), { scrollTop: 0 }),
      scrollBody: Object.assign(makeFakeControl('div'), { scrollTop: 0 }),
      more: makeFakeControl('button'),
      retry: makeFakeControl('button'),
      status: makeFakeControl('p'),
      facts: { replaceChildren: vi.fn(), append: vi.fn(), parentElement: { scrollTop: 0 } },
      title: makeFakeControl('h2'),
      story: makeFakeControl('p'),
      guest: makeFakeControl('p'),
      suggestion: makeFakeControl('small'),
      reducedMotion: { matches: true },
      retirePane: vi.fn(),
      clearFade: vi.fn(),
      resetDirectory: vi.fn(),
      populateBiome: vi.fn(),
      revealOpen: vi.fn(function (this: BiomeBanner) { (this['element'] as unknown as typeof element).hidden = false }),
      load: vi.fn(),
      options: { close: vi.fn() },
    })

    // Wire the same click behavior as BiomeBanner's constructor.
    destinationDelete.addEventListener('click', () => {
      if (!banner['destination']?.remove) return
      if (banner['confirmingDelete']) { banner.cancelDeleteConfirm(); return }
      banner['openDeleteConfirm']()
    })
    destinationDeleteCancel.addEventListener('click', () => { banner.cancelDeleteConfirm() })
    destinationDeleteGo.addEventListener('click', () => {
      const remove = banner['destination']?.remove
      if (!banner['confirmingDelete'] || !remove) return
      banner['resetDeleteConfirm']()
      if (remove() !== false) banner.close(false, true)
    })

    return {
      banner,
      destinationActions,
      destinationEnter,
      destinationDelete,
      destinationDeleteConfirm,
      destinationDeleteText,
      destinationDeleteCancel,
      destinationDeleteGo,
    }
  }

  it('shows a quiet Delete beside Enter World, asks once with Cancel focused, and deletes only on confirm', () => {
    const f = makeBannerFixture()
    const enter = vi.fn()
    const remove = vi.fn(() => true)

    f.banner.showDestination({
      id: 'saved:1',
      recipe: 'archipelago',
      name: 'Sylnara',
      detail: 'Saved world',
      enter,
      remove,
      removeLabel: 'Delete saved Sylnara',
    })

    expect(f.destinationActions.hidden).toBe(false)
    expect(f.destinationEnter.hidden).toBe(false)
    expect(f.destinationDelete.hidden).toBe(false)
    expect(f.destinationDelete.getAttribute('aria-label')).toBe('Delete saved Sylnara')
    expect(f.destinationDelete.getAttribute('aria-expanded')).toBe('false')
    expect(f.destinationDeleteConfirm.hidden).toBe(true)

    // First click opens inline confirmation and focuses Cancel without deleting yet.
    f.destinationDelete.click()
    expect(remove).not.toHaveBeenCalled()
    expect(f.destinationDeleteConfirm.hidden).toBe(false)
    expect(f.destinationDelete.getAttribute('aria-expanded')).toBe('true')
    expect(f.destinationDeleteText.textContent).toContain('Sylnara')
    expect(f.destinationDeleteCancel.focus).toHaveBeenCalledOnce()

    // Cancel dismisses confirmation and returns focus to Delete without deleting.
    f.destinationDeleteCancel.click()
    expect(remove).not.toHaveBeenCalled()
    expect(f.destinationDeleteConfirm.hidden).toBe(true)
    expect(f.destinationDelete.getAttribute('aria-expanded')).toBe('false')
    expect(f.destinationDelete.focus).toHaveBeenCalledOnce()
    expect(f.banner.open).toBe(true)

    // Escape (cancelDeleteConfirm) also cancels without closing the card.
    f.destinationDelete.click()
    expect(f.banner.cancelDeleteConfirm()).toBe(true)
    expect(f.destinationDeleteConfirm.hidden).toBe(true)
    expect(f.banner.open).toBe(true)
    expect(f.banner.cancelDeleteConfirm()).toBe(false)

    // Second confirmation flow: clicking the red Delete runs remove() once and closes the card.
    f.destinationDelete.click()
    f.destinationDeleteGo.click()
    expect(remove).toHaveBeenCalledOnce()
    expect(f.banner.open).toBe(false)
    expect(f.destinationDeleteConfirm.hidden).toBe(true)
  })

  it('hides Delete for non-saved destinations and stays open if storage deletion fails', () => {
    const f = makeBannerFixture()
    f.banner.showDestination({
      id: 'spotlight:room',
      recipe: 'alpine',
      name: 'High Ridge',
      enter: vi.fn(),
    })
    expect(f.destinationDelete.hidden).toBe(true)
    expect(f.destinationDeleteConfirm.hidden).toBe(true)

    const failingRemove = vi.fn(() => false)
    f.banner.showDestination({
      id: 'saved:2',
      recipe: 'alpine',
      name: 'Frozen Peak',
      enter: vi.fn(),
      remove: failingRemove,
    })
    f.destinationDelete.click()
    f.destinationDeleteGo.click()
    expect(failingRemove).toHaveBeenCalledOnce()
    expect(f.banner.open).toBe(true)
    expect(f.destinationDeleteConfirm.hidden).toBe(true)
  })

  it('frees a slot at the 12-save cap when deleting a saved world from its planet card', () => {
    const storage = makeMemoryStorage()
    const store = new SavedWorldStore(() => params.all().map(p => p.def), () => storage)
    const base = params.snapshot('world')
    const tropicLook = RECIPE_IDS.indexOf('archipelago')
    const entries: SavedWorld[] = []
    for (let i = 1; i <= SAVED_WORLDS_MAX; i++) {
      entries.push(store.save({ ...base, 'terrain.look': tropicLook, 'world.seed': 1000 + i }).entry)
    }
    expect(store.read().entries).toHaveLength(SAVED_WORLDS_MAX)
    expect(() => store.save({ ...base, 'terrain.look': tropicLook, 'world.seed': 9999 })).toThrow(/Twelve worlds are saved/)

    let openedDest: BiomeBannerDestination | undefined
    const refreshSavedWorlds = vi.fn()
    const say = vi.fn()
    const shell = Object.assign(Object.create(Shell.prototype), {
      savedWorlds: store,
      refreshSavedWorlds,
      say,
      openDestinationBanner: (dest: BiomeBannerDestination) => { openedDest = dest },
    })

    const doomed = entries[3]
    Shell.prototype['showSavedPlanetDetails'].call(shell, doomed)
    expect(openedDest).toBeDefined()
    expect(openedDest!.removeLabel).toBe(`Delete saved ${savedName(doomed)}`)
    expect(typeof openedDest!.remove).toBe('function')

    // Confirming Delete removes the entry, refreshes the moons, and frees a slot for the 13th world.
    expect(openedDest!.remove!()).toBe(true)
    expect(refreshSavedWorlds).toHaveBeenCalledOnce()
    expect(say).toHaveBeenCalledWith('Saved world deleted from this device.')
    expect(store.read().entries).toHaveLength(SAVED_WORLDS_MAX - 1)
    expect(store.read().entries.some(e => e.id === doomed.id)).toBe(false)

    const thirteenth = store.save({ ...base, 'terrain.look': tropicLook, 'world.seed': 9999 })
    expect(thirteenth.duplicate).toBe(false)
    expect(store.read().entries).toHaveLength(SAVED_WORLDS_MAX)
  })
})
