/**
 * Regression invariants for #1668:
 * 1. PlanetTooltip never renders an Enter World button, close button, or pinned popover state.
 * 2. Arriving or reloading in the lobby with created/exact public room parameters
 *    (such as ?room=public-swamp%231031-...&world=swamp.326029~world.nameSeed%3D797344936)
 *    cleans the lobby address, keeps public directory visibility active, and opens BiomeBanner
 *    when clicking any globe with zero error message.
 * 3. Genuine private invites (?room=party&world=alpine.15) keep their invite address cleanly
 *    and open BiomeBanner in destination mode without ever showing a compressed tooltip popover.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LobbyAddress } from '../../src/ui/LobbyAddress'
import { PlanetTooltip } from '../../src/ui/galaxy/PlanetTooltip'
import { Shell } from '../../src/ui/Shell'
import { exactPublicBase } from '../../shared/publicRooms'
import { roomFromQuery } from '../../src/core/roomAddress'
import { applyPlanet } from '../../src/world/planets'

const REPRO_URL = 'https://beta.mira.cc/?room=public-swamp%231031-064335e2-65ea-4fe6-94b3-7bcbeedbffdf&world=swamp.326029~world.nameSeed%3D797344936'
const CANONICAL_CREATED_URL = 'https://beta.mira.cc/?room=public-swamp%231031~064335e2-65ea-4fe6-94b3-7bcbeedbffdf&world=swamp.326029~world.nameSeed%3D797344936'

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

describe('#1668 eliminate compressed Enter World popover and broken reload from created public rooms', () => {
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

  it('cleans created and exact public room URLs on lobby arrival while preserving genuine private invites', () => {
    for (const href of [REPRO_URL, CANONICAL_CREATED_URL, 'https://beta.mira.cc/?room=public-alpine%232&world=alpine.42']) {
      const b = makeBrowser(href)
      b.address.arriveInLobby()
      expect(b.location.href, href).toBe('https://beta.mira.cc/')
    }

    const privateInvite = 'https://beta.mira.cc/?room=party&world=alpine.15'
    const p = makeBrowser(privateInvite)
    p.address.arriveInLobby()
    expect(p.location.href).toBe(privateInvite)

    const planetLink = 'https://beta.mira.cc/?planet=desert'
    const d = makeBrowser(planetLink)
    d.address.arriveInLobby()
    expect(d.location.href).toBe(planetLink)

    const diagCreated = makeBrowser(`${REPRO_URL}&gfx=2&diag=1`)
    diagCreated.address.clearStalePublicRoom()
    expect(diagCreated.location.href).toBe('https://beta.mira.cc/?gfx=2&diag=1')
  })

  it('treats the exact #1668 reload URL as public and opens BiomeBanner for Tropic with zero errors', () => {
    const query = new URL(REPRO_URL).searchParams
    const entryRoom = roomFromQuery(query)
    expect(exactPublicBase(entryRoom)).toBe('public-swamp')

    const proto = Shell.prototype as unknown as {
      isPublicSession: boolean
      lobbyPresenceVisible(): boolean
      destinationBannerVisible(): boolean
      publicDirectoryVisible(): boolean
      activateGalaxyWorld(world: { id: string; recipe: string; label: string; seed: number; nameSeed: number }, opener?: HTMLElement, tapped?: boolean): void
    }
    const isPublicGetter = Object.getOwnPropertyDescriptor(Shell.prototype, 'isPublicSession')!.get!
    const show = vi.fn(), showDestination = vi.fn(), selectBiome = vi.fn(), say = vi.fn(), updateRoomLabels = vi.fn()
    const b = makeBrowser(REPRO_URL)
    vi.stubGlobal('document', { hidden: false })

    const shell: any = {
      menuVisible: true,
      attracting: false,
      inviteOpen: false,
      dropping: false,
      started: false,
      invited: query.has('world') && exactPublicBase(entryRoom) === null,
      roomInput: { value: entryRoom },
      get room() { return this.roomInput.value || 'lobby' },
      sessionNet: () => undefined,
      element: { classList: { contains: (c: string) => c === 'galaxy-open', toggle: vi.fn() } },
      overlay: { inert: false, querySelectorAll: () => [] },
      lobbySettings: { isOpen: false },
      lobbySheets: [],
      lobbyAddress: b.address,
      biomeBanner: { open: false, show, showDestination },
      galaxy: { selectBiome },
      galaxyChips: new Map(),
      galaxyWorldKeys: new Map(),
      inertForBiome: new Set(),
      updateRoomLabels,
      trackBiomeSelection: vi.fn(),
      refreshOpenBiomeBanner: vi.fn(),
      say,
      lobbyPresenceVisible: proto.lobbyPresenceVisible,
      destinationBannerVisible: proto.destinationBannerVisible,
      publicDirectoryVisible: proto.publicDirectoryVisible,
      activateGalaxyWorld: proto.activateGalaxyWorld,
    }
    Object.defineProperty(shell, 'isPublicSession', { get: () => isPublicGetter.call(shell) })

    expect(shell.invited).toBe(false)
    expect(shell.isPublicSession).toBe(true)
    expect(shell.publicDirectoryVisible()).toBe(true)

    shell.activateGalaxyWorld({ id: 'archipelago', recipe: 'archipelago', label: 'Tropic', seed: 12345, nameSeed: 67890 })
    expect(show).toHaveBeenCalledOnce()
    expect(show.mock.calls[0][0]).toBe('archipelago')
    expect(showDestination).not.toHaveBeenCalled()
    expect(say).not.toHaveBeenCalled()
    expect(shell.roomInput.value).toBe('')
    expect(b.location.href).toBe('https://beta.mira.cc/')
  })

  it('keeps genuine private invite links intact and routes non-invited globes to BiomeBanner destination guidance', () => {
    applyPlanet('alpine', 15, { source: 'preset' })
    const query = new URL('https://beta.mira.cc/?room=party&world=alpine.15').searchParams
    const entryRoom = roomFromQuery(query)
    expect(exactPublicBase(entryRoom)).toBeNull()

    const proto = Shell.prototype as unknown as {
      isPublicSession: boolean
      lobbyPresenceVisible(): boolean
      destinationBannerVisible(): boolean
      publicDirectoryVisible(): boolean
      openDestinationBanner(dest: unknown): void
      activateGalaxyWorld(world: { id: string; recipe: string; label: string; seed: number; nameSeed: number }): void
    }
    const isPublicGetter = Object.getOwnPropertyDescriptor(Shell.prototype, 'isPublicSession')!.get!
    const show = vi.fn(), showDestination = vi.fn(), selectBiome = vi.fn(), tapWorld = vi.fn(), say = vi.fn()
    vi.stubGlobal('document', { hidden: false })

    const shell: any = {
      menuVisible: true,
      attracting: false,
      inviteOpen: false,
      dropping: false,
      transitioning: false,
      creationOpen: false,
      started: false,
      invited: query.has('world') && exactPublicBase(entryRoom) === null,
      roomInput: { value: entryRoom },
      get room() { return this.roomInput.value || 'lobby' },
      sessionNet: () => undefined,
      element: { classList: { contains: (c: string) => c === 'galaxy-open', toggle: vi.fn() } },
      overlay: { inert: false },
      lobbySettings: { isOpen: false },
      lobbySheets: [],
      biomeBanner: { open: false, show, showDestination },
      galaxy: { selectBiome },
      trackBiomeSelection: vi.fn(),
      refreshOpenBiomeBanner: vi.fn(),
      tapWorld,
      say,
      lobbyPresenceVisible: proto.lobbyPresenceVisible,
      destinationBannerVisible: proto.destinationBannerVisible,
      publicDirectoryVisible: proto.publicDirectoryVisible,
      openDestinationBanner: proto.openDestinationBanner,
      activateGalaxyWorld: proto.activateGalaxyWorld,
    }
    Object.defineProperty(shell, 'isPublicSession', { get: () => isPublicGetter.call(shell) })

    expect(shell.invited).toBe(true)
    expect(shell.isPublicSession).toBe(false)
    expect(shell.publicDirectoryVisible()).toBe(false)

    // Clicking Tropic on an Alpine private invite opens BiomeBanner with clear invite guidance and Enter Alpine CTA.
    shell.activateGalaxyWorld({ id: 'archipelago', recipe: 'archipelago', label: 'Tropic', seed: 12345, nameSeed: 67890 })
    expect(show).not.toHaveBeenCalled()
    expect(showDestination).toHaveBeenCalledOnce()
    const dest = showDestination.mock.calls[0][0]
    expect(dest.notice).toContain('Alpine')
    expect(dest.enterLabel).toBe('Enter Alpine')
    expect(say).not.toHaveBeenCalled()
    dest.enter()
    expect(tapWorld).toHaveBeenCalledWith('alpine')
  })

  it('strips stale created public room params in rejoinCurrent when reloading from the public lobby', () => {
    const assign = vi.fn(), reload = vi.fn(), replaceState = vi.fn()
    vi.stubGlobal('location', { href: REPRO_URL, assign, reload })
    vi.stubGlobal('history', { state: null, replaceState })
    const b = makeBrowser(REPRO_URL)
    const rejoinCurrent = (Shell.prototype as unknown as { rejoinCurrent(this: unknown): void }).rejoinCurrent
    const shell = {
      playing: false,
      isPublicSession: true,
      room: 'public-swamp#1031-064335e2-65ea-4fe6-94b3-7bcbeedbffdf',
      sessionNet: () => undefined,
      lobbyAddress: b.address,
    }
    rejoinCurrent.call(shell)
    expect(assign).toHaveBeenCalledWith('https://beta.mira.cc/')
    expect(reload).not.toHaveBeenCalled()
  })
})
