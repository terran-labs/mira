/**
 * Regression invariants for #1668:
 * 1. PlanetTooltip never renders an Enter World button, close button, or pinned popover state.
 * 2. Fresh first arrival on a friend's public-world invite (?room=public-alpine#1&world=... or
 *    created public room ?room=public-swamp#1031~...&world=...) preserves the invite URL and room
 *    so the friend can enter that exact room alongside the public directory (#1733).
 * 3. Reloading or update-refreshing (reloaded || showUpdates) on a created/exact public room URL
 *    cleans the stale room/world parameters via clearStalePublicRoom() (keeping unrelated
 *    diagnostic flags until full settle), opens the public lobby directory, and opens BiomeBanner
 *    with New World for Me when clicking any globe.
 * 4. Genuine private invites (?room=party&world=alpine.15) keep their invite address cleanly
 *    and open BiomeBanner in destination mode without ever showing a compressed tooltip popover.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LobbyAddress } from '../../src/ui/LobbyAddress'
import { PlanetTooltip } from '../../src/ui/galaxy/PlanetTooltip'
import { Shell } from '../../src/ui/Shell'
import { BiomeBanner } from '../../src/ui/galaxy/BiomeBanner'
import { worldName } from '../../src/world/worldName'
import { exactPublicBase } from '../../shared/publicRooms'
import { roomFromQuery } from '../../src/core/roomAddress'
import { applyPlanet } from '../../src/world/planets'

const REPRO_URL = 'https://beta.mira.cc/?room=public-swamp%231031-064335e2-65ea-4fe6-94b3-7bcbeedbffdf&world=swamp.326029~world.nameSeed%3D797344936'
const CANONICAL_CREATED_URL = 'https://beta.mira.cc/?room=public-swamp%231031~064335e2-65ea-4fe6-94b3-7bcbeedbffdf&world=swamp.326029~world.nameSeed%3D797344936'
const PUBLIC_INSTANCE_INVITE_URL = 'https://beta.mira.cc/?room=public-alpine%232&world=alpine.42'

function makeBrowser(href: string) {
  const location = { href }
  const history = {
    state: { owned: true },
    replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
      location.href = new URL(String(url), location.href).href
    },
  }
  return { location, history, address: new LobbyAddress(location, history) }
}

function makeLobbyShell(href: string, overrides: Record<string, unknown> = {}) {
  const query = new URL(href).searchParams
  const entryRoom = roomFromQuery(query)
  const proto = Shell.prototype as unknown as {
    isPublicSession: boolean
    lobbyPresenceVisible(): boolean
    destinationBannerVisible(): boolean
    publicDirectoryVisible(): boolean
    openDestinationBanner(dest: unknown): void
    activateGalaxyWorld(world: { id: string; recipe: string; label: string; seed: number; nameSeed: number }, opener?: HTMLElement, tapped?: boolean): void
  }
  const isPublicGetter = Object.getOwnPropertyDescriptor(Shell.prototype, 'isPublicSession')!.get!
  const show = vi.fn(), showDestination = vi.fn(), selectBiome = vi.fn(), tapWorld = vi.fn(), say = vi.fn()
  const shell: any = {
    menuVisible: true,
    attracting: false,
    inviteOpen: false,
    dropping: false,
    transitioning: false,
    creationOpen: false,
    started: false,
    entryRoom,
    invited: query.has('world'),
    roomInput: { value: entryRoom === 'lobby' ? '' : entryRoom },
    get room() { return this.roomInput.value || 'lobby' },
    sessionNet: () => undefined,
    element: { classList: { contains: (c: string) => c === 'galaxy-open', toggle: vi.fn() } },
    overlay: { inert: false, querySelectorAll: () => [] },
    lobbySettings: { isOpen: false },
    lobbySheets: [],
    biomeBanner: { open: false, show, showDestination },
    galaxy: { selectBiome },
    galaxyChips: new Map(),
    galaxyWorldKeys: new Map(),
    inertForBiome: new Set(),
    trackBiomeSelection: vi.fn(),
    refreshOpenBiomeBanner: vi.fn(),
    tapWorld,
    say,
    lobbyPresenceVisible: proto.lobbyPresenceVisible,
    destinationBannerVisible: proto.destinationBannerVisible,
    publicDirectoryVisible: proto.publicDirectoryVisible,
    openDestinationBanner: proto.openDestinationBanner,
    activateGalaxyWorld: proto.activateGalaxyWorld,
    galaxyCaptionText: Shell.prototype['galaxyCaptionText'],
    answerExit: Shell.prototype['answerExit'],
    leaveForLobby: Shell.prototype['leaveForLobby'],
    ...overrides,
  }
  Object.defineProperty(shell, 'isPublicSession', { get: () => isPublicGetter.call(shell) })
  return { shell, show, showDestination, tapWorld, say }
}

describe('#1668 eliminate compressed Enter World popover and fix created public room reload', () => {
  afterEach(() => { vi.unstubAllGlobals() })

  it('keeps PlanetTooltip strictly hover-preview only with zero Enter World button or pinned styles', () => {
    const css = readFileSync('src/ui/galaxy/planet-tooltip.css', 'utf8')
    expect(css).not.toContain('.planet-card.is-pinned:not(.biome-pane)')
    expect(css).not.toContain('.pc-new-world')
    expect(css).not.toMatch(/(?<!\.biome-pane)\.planet-card\.is-pinned\s+button\.pc-enter/)
    expect(css).toContain('.biome-pane.planet-card.is-pinned button.pc-enter')

    const make = (): any => {
      const classes = new Set<string>(), children = new Map<string, any>(), attrs = new Map<string, string>()
      return {
        className: '', dataset: {}, textContent: '', innerHTML: '', offsetWidth: 336, offsetHeight: 300, clientWidth: 1280, clientHeight: 800,
        style: { transform: '', vars: {} as Record<string, string>, setProperty(k: string, v: string) { this.vars[k] = v } },
        classList: { toggle: (n: string, on: boolean) => { if (on) classes.add(n); else classes.delete(n) }, contains: (n: string) => classes.has(n) },
        setAttribute: (k: string, v: string) => { attrs.set(k, v) }, getAttribute: (k: string) => attrs.get(k),
        querySelector: (sel: string) => { if (!children.has(sel)) children.set(sel, make()); return children.get(sel) },
        append: () => {}, replaceChildren: () => {}, remove: () => {},
      }
    }
    const host = make()
    vi.stubGlobal('document', { createElement: () => make() })
    const tip = new PlanetTooltip(host, {
      enabled: () => true, recipeOf: id => id, descending: () => false, coarse: () => false, reducedMotion: () => true, now: () => 0,
    })
    tip.point('archipelago')
    tip.layout([{ id: 'archipelago', x: 600, y: 400, radius: 32, visible: true }])
    expect(tip.element.innerHTML).not.toContain('pc-enter')
    expect(tip.element.innerHTML).not.toContain('Enter World')
    expect(tip.element.classList.contains('is-pinned')).toBe(false)
    expect(tip.element.getAttribute('role')).toBe('tooltip')
    tip.dispose()
  })

  it('preserves fresh public-world invite links on first arrival and clears stale public rooms only on reload/update refresh', () => {
    // Fresh first arrival (!reloaded && !showUpdates): Copy Invite / QR URL stays intact in the bar.
    for (const invite of [PUBLIC_INSTANCE_INVITE_URL, CANONICAL_CREATED_URL, 'https://beta.mira.cc/?room=party&world=alpine.15', 'https://beta.mira.cc/?planet=desert']) {
      const b = makeBrowser(invite)
      b.address.arriveInLobby()
      const expected = new URL(invite).searchParams
      const actual = new URL(b.location.href).searchParams
      expect(actual.get('room'), invite).toBe(expected.get('room'))
      expect(actual.get('world'), invite).toBe(expected.get('world'))
      expect(actual.get('planet'), invite).toBe(expected.get('planet'))
    }

    // Reload / update refresh (reloaded || showUpdates): main.ts calls clearStalePublicRoom() before Shell mounts.
    for (const stale of [REPRO_URL, CANONICAL_CREATED_URL, PUBLIC_INSTANCE_INVITE_URL]) {
      const b = makeBrowser(`${stale}&gfx=2&diag=1`)
      b.address.clearStalePublicRoom()
      expect(b.location.href, stale).toBe('https://beta.mira.cc/?gfx=2&diag=1')
      b.address.arriveInLobby()
      expect(b.location.href, stale).toBe('https://beta.mira.cc/')
    }

    // Private room URLs are never stripped by clearStalePublicRoom().
    const priv = makeBrowser('https://beta.mira.cc/?room=party&world=alpine.15')
    priv.address.clearStalePublicRoom()
    expect(priv.location.href).toBe('https://beta.mira.cc/?room=party&world=alpine.15')
  })

  it('keeps the exact public invite actionable alongside the directory on any globe', () => {
    vi.stubGlobal('document', { hidden: false })
    applyPlanet('alpine', 42, { source: 'preset' })
    const alpineInvite = makeLobbyShell(PUBLIC_INSTANCE_INVITE_URL)
    expect(alpineInvite.shell.invited).toBe(true)
    expect(alpineInvite.shell.roomInput.value).toBe('public-alpine#2')
    expect(alpineInvite.shell.publicDirectoryVisible()).toBe(true)

    // The direct link still targets the invited seat, even from another biome.
    alpineInvite.shell.activateGalaxyWorld({ id: 'alpine', recipe: 'alpine', label: 'Alpine', seed: 42, nameSeed: 99 })
    expect(alpineInvite.show).toHaveBeenCalledOnce()
    expect(alpineInvite.showDestination).not.toHaveBeenCalled()
    expect(alpineInvite.say).not.toHaveBeenCalled()
    alpineInvite.show.mock.calls[0][4].enter()
    expect(alpineInvite.tapWorld).toHaveBeenCalledWith('alpine')

    alpineInvite.show.mockClear()
    alpineInvite.tapWorld.mockClear()
    alpineInvite.shell.activateGalaxyWorld({ id: 'archipelago', recipe: 'archipelago', label: 'Tropic', seed: 12345, nameSeed: 67890 })
    expect(alpineInvite.show).toHaveBeenCalledOnce()
    const otherDest = alpineInvite.show.mock.calls[0][4]
    expect(otherDest.enterLabel).toBe('Enter Alpine')
    expect(alpineInvite.say).not.toHaveBeenCalled()
    otherDest.enter()
    expect(alpineInvite.tapWorld).toHaveBeenCalledWith('alpine')

    // Same for a fresh created public room invite link.
    applyPlanet('swamp', 326029, { source: 'preset' })
    const createdInvite = makeLobbyShell(CANONICAL_CREATED_URL)
    expect(createdInvite.shell.invited).toBe(true)
    expect(createdInvite.shell.roomInput.value).toBe('public-swamp#1031~064335e2-65ea-4fe6-94b3-7bcbeedbffdf')
    expect(createdInvite.shell.publicDirectoryVisible()).toBe(true)
    createdInvite.shell.activateGalaxyWorld({ id: 'archipelago', recipe: 'archipelago', label: 'Tropic', seed: 12345, nameSeed: 67890 })
    expect(createdInvite.showDestination).not.toHaveBeenCalled()
    expect(createdInvite.show.mock.calls[0][4].enterLabel).toBe('Enter Mire')
  })

  it('opens the normal public BiomeBanner directory after reload/update refresh clears a stale created public room URL', () => {
    vi.stubGlobal('document', { hidden: false })
    expect(exactPublicBase(roomFromQuery(new URL(REPRO_URL).searchParams))).toBe('public-swamp')

    // main.ts runs clearStalePublicRoom() when (reloaded || showUpdates) before Shell mounts.
    const b = makeBrowser(REPRO_URL)
    b.address.clearStalePublicRoom()
    expect(b.location.href).toBe('https://beta.mira.cc/')

    const { shell, show, showDestination, say } = makeLobbyShell(b.location.href)
    expect(shell.invited).toBe(false)
    expect(shell.isPublicSession).toBe(true)
    expect(shell.publicDirectoryVisible()).toBe(true)
    expect(shell.roomInput.value).toBe('')

    shell.activateGalaxyWorld({ id: 'archipelago', recipe: 'archipelago', label: 'Tropic', seed: 12345, nameSeed: 67890 })
    expect(show).toHaveBeenCalledOnce()
    expect(show.mock.calls[0][0]).toBe('archipelago')
    expect(showDestination).not.toHaveBeenCalled()
    expect(say).not.toHaveBeenCalled()
  })

  it('strips stale created public room params in rejoinCurrent when reloading from a started public lobby', () => {
    const assign = vi.fn(), reload = vi.fn(), replaceState = vi.fn()
    vi.stubGlobal('location', { href: REPRO_URL, assign, reload })
    vi.stubGlobal('history', { state: null, replaceState })
    const b = makeBrowser(REPRO_URL)
    const rejoinCurrent = (Shell.prototype as unknown as { rejoinCurrent(this: unknown): void }).rejoinCurrent
    const shell = {
      playing: false,
      started: true,
      invited: false,
      isPublicSession: true,
      room: 'public-swamp#1031-064335e2-65ea-4fe6-94b3-7bcbeedbffdf',
      sessionNet: () => undefined,
      lobbyAddress: b.address,
    }
    rejoinCurrent.call(shell)
    expect(assign).toHaveBeenCalledWith('https://beta.mira.cc/')
    expect(reload).not.toHaveBeenCalled()
  })

  it('guards clearStalePublicRoom in main.ts behind reloaded || showUpdates', () => {
    const main = readFileSync('src/main.ts', 'utf8')
    expect(main).toContain('if ((reloaded || showUpdates) && !straightIn && !query.has(\'forge\') && exactPublicBase(roomFromQuery(query)) !== null)')
  })
})

describe('biome choices after Leave world (#1733)', () => {
  const alpine = { id: 'alpine', recipe: 'alpine', label: 'Alpine', seed: 42, nameSeed: 99 }
  const tropic = { id: 'archipelago', recipe: 'archipelago', label: 'Tropic', seed: 35, nameSeed: 70 }
  afterEach(() => { vi.unstubAllGlobals() })

  it.each([
    ['room=party&world=alpine.42', 'party'],
    ['planet=alpine&seed=42', 'p-1234567890123456789012'],
    ['meet=bears&time=11', 'public-ice'],
    ['room=custom', 'custom'],
  ])('opens the directory with a new world suggestion after leaving %s', (query, room) => {
    vi.stubGlobal('document', { hidden: false })
    const b = makeBrowser(`https://beta.mira.cc/?${query}&autoplay=1&gfx=2`)
    b.address.showPlay(room)
    const net = { room, leaveWorld: vi.fn(), returnToWorld: vi.fn() }
    const { shell, showDestination } = makeLobbyShell(b.location.href, {
      started: true, exitAsking: true, setExitAsking: vi.fn(), game: { input: {} }, ascent: vi.fn(),
      lobbyAddress: b.address, sessionNet: () => net, linkGuest: () => 'Bears', previews: { show: vi.fn() },
    })
    const newWorld = { hidden: true, focus: vi.fn() }, suggestion = { textContent: '' }, load = vi.fn()
    shell.biomeBanner = Object.assign(Object.create(BiomeBanner.prototype), {
      element: { hidden: true }, retirePane: vi.fn(), resetDirectory: vi.fn(), populateBiome: vi.fn(),
      revealOpen: vi.fn(), meet: {}, village: {}, options: {}, nameMeet: vi.fn(), newWorld, suggestion, load, showDestination,
    })
    shell.answerExit(true)
    clearTimeout(shell.previewExpiry)
    expect(net.leaveWorld).toHaveBeenCalledOnce()
    expect(shell.room).toBe('lobby')
    expect(shell.invited).toBe(false)
    expect(shell.linkGuest).toBeUndefined()
    expect(b.location.href).toBe('https://beta.mira.cc/')
    expect(b.address.playURL().search).toBe('?gfx=2')
    for (const world of [alpine, tropic]) {
      expect(shell.galaxyCaptionText(world)).toEqual({ name: worldName(world.nameSeed, world.seed), biome: world.label.toLowerCase() })
      shell.activateGalaxyWorld(world)
      expect(shell.biomeBanner.isDirectory).toBe(true)
      expect(shell.biomeBanner.selectedRecipe).toBe(world.recipe)
      expect(newWorld.hidden).toBe(false)
      expect(suggestion.textContent).toBeTruthy()
    }
    expect(load).toHaveBeenCalledTimes(2)
    expect(showDestination).not.toHaveBeenCalled()
    expect(net.returnToWorld).not.toHaveBeenCalled()
    b.address.showPlay('public-desert')
    expect(b.location.href).toBe('https://beta.mira.cc/?gfx=2')
  })

  it('keeps a private invite until entry and leaves a paused session resumable', () => {
    vi.stubGlobal('document', { hidden: false })
    applyPlanet('alpine', 42, { source: 'preset' })
    const href = 'https://beta.mira.cc/?room=party&world=alpine.42'
    const { shell, show, showDestination, tapWorld } = makeLobbyShell(href)
    expect(shell.galaxyCaptionText(alpine)).toEqual({ name: worldName(alpine.nameSeed, alpine.seed), biome: 'alpine' })
    shell.activateGalaxyWorld(alpine)
    expect(show).not.toHaveBeenCalled()
    expect(showDestination).toHaveBeenCalledOnce()
    showDestination.mock.calls[0][0].enter()
    expect(tapWorld).toHaveBeenCalledWith('alpine')
    const b = makeBrowser(href)
    b.address.showPlay('party')
    b.address.showLobby()
    expect(b.address.playURL().href).toBe(href)
    b.address.showPlay('party')
    expect(b.location.href).toBe(href)
    b.address.leaveWorld()
    b.address.showPlay('party')
    expect(b.location.href).toBe(href)
  })
})
