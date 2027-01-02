/**
 * Regression tests for #1736: Direct planet/seed links should display the falling-glow
 * star-zoom warp background while preparing the world, rather than holding the static
 * galaxy lobby behind "Preparing world".
 *
 * Covers:
 *  - Galaxy.holdWarp() sets dive = 1, diving = true, warping = true, clears opening,
 *    stops lobby map painting, tints diveLook from the target planet, poses the camera
 *    inside the planet's air (or deep-space warp for retired/hidden planets), and stays
 *    pinned at dive = 1 across camera() ticks.
 *  - Galaxy.clearWarp() / home() resets warpHold, diving, dive, diveLook, chosen, and
 *    restores the resting overview pose so leaving back to the lobby is completely clean.
 *  - prefers-reduced-motion: reduce leaves holdWarp() as a calm no-op.
 *  - Shell.enterWithoutFlight() engages is-entry-warp + galaxy.holdWarp() for direct entries
 *    when motion is allowed, clears it on closeMenu() and on cancelled entry, and skips it
 *    when prefers-reduced-motion: reduce is active.
 *  - Direct seedlink shell CSS rules keep viewState() === 'covered' (no wasted 3D render
 *    ticks during opaque warp) while hiding .lobby-stage, .galaxy-ui, and .planet-card.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { viewState } from '../../src/core/renderOptions'
import { Galaxy, diveWarpColours } from '../../src/ui/galaxy/Galaxy'
import { Shell } from '../../src/ui/Shell'
import { lobbyLook } from '../../src/world/lobbyLook'
import { applyPlanet } from '../../src/world/planets'

function makeGalaxy(reduced = false) {
  const worlds = [
    { id: 'volcanic', recipe: 'volcanic', seed: 1001, land: 0x553322, sea: 0xee4411, glow: true },
    { id: 'alpine', recipe: 'alpine', seed: 7, land: 0x446644, sea: 0x225588, glow: false },
    { id: 'ice', recipe: 'ice', seed: 42, land: 0xddeeff, sea: 0x336699, glow: false },
  ]
  const g: any = Object.assign(Object.create(Galaxy.prototype), {
    options: { worlds },
    maps: new Map(),
    queue: [],
    worker: null,
    painting: false,
    active: true,
    backdrop: 1,
    chosen: -1,
    diving: false,
    warpHold: false,
    dive: 0,
    diveNightNow: 0,
    diveNightWorld: -1,
    diveLook: null,
    opening: { start: 100, mode: 1 },
    openingBannerReady: false,
    returning: null,
    returnTo: null,
    framed: true,
    yaw: 0.6,
    pitch: 0.35,
    distance: 13,
    reach: 13,
    target: [0, 0, 0],
    facing: 0,
    facingSide: 1,
    facingSettled: true,
    step: 0.05,
    spinClock: 0,
    clock: 0,
    orbitClock: 0,
    lobbySpin: { hours: new Map() },
    markRig: { pose: null },
    reduced: { matches: reduced },
    gl: { isContextLost: () => false },
    present: { now: 1000, resume() {} },
    chrome: vi.fn(),
    stopMaps: vi.fn(),
    resumeMaps: vi.fn(),
    startReturn: vi.fn(),
    freshPose: () => ({ yaw: 0.6, pitch: 0.35, distance: 13 }),
    places: () => [
      { position: [3, 0, 0], radius: 0.5, orbit: 3 },
      { position: [0, 0, 6], radius: 0.55, orbit: 6 },
      { position: [-8, 0, 2], radius: 0.52, orbit: 8.2 },
    ],
    lookOf: (w: { recipe?: string; id: string }) => lobbyLook(w.recipe ?? w.id),
    spin: () => 0.2,
  })
  return g
}

function makeClassList(initial: string[] = []) {
  const set = new Set(initial)
  return {
    add: (...names: string[]) => names.forEach(n => set.add(n)),
    remove: (...names: string[]) => names.forEach(n => set.delete(n)),
    toggle: (name: string, force?: boolean) => (force === undefined ? (set.has(name) ? (set.delete(name), false) : (set.add(name), true)) : (force ? (set.add(name), true) : (set.delete(name), false))),
    contains: (name: string) => set.has(name),
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('#1736 direct planet/seed link star-zoom warp background', () => {
  it('engages full dive warp in Galaxy.holdWarp, keeps dive=1 across camera ticks, and resets cleanly on clearWarp/home', () => {
    const g = makeGalaxy(false)
    const alpineLook = lobbyLook('alpine')
    g.holdWarp('alpine', alpineLook)

    expect(g.warping).toBe(true)
    expect(g.diving).toBe(true)
    expect(g.dive).toBe(1)
    expect(g.opening).toBeNull()
    expect(g.chosen).toBe(1)
    expect(g.diveLook).toEqual(alpineLook)
    expect(g.stopMaps).toHaveBeenCalledOnce()
    expect(g.chrome).toHaveBeenCalledWith(null)
    expect(g.controllable).toBe(false)
    // Camera is posed right inside Alpine's atmosphere (radius * 1.03) centered on Alpine.
    expect(g.target).toEqual([0, 0, 6])
    expect(g.reach).toBeCloseTo(0.55 * 1.03, 6)

    // Stepping camera() while warpHold is active never decays dive back toward 0.
    const places = g.places()
    g.camera(places)
    g.camera(places)
    expect(g.dive).toBe(1)
    expect(g.target).toEqual([0, 0, 6])
    expect(g.reach).toBeCloseTo(0.55 * 1.03, 6)

    // Dive warp colours carry Alpine's cool blue atmospheric tint.
    const tint = diveWarpColours(g.diveLook)
    expect(tint.veil[2]).toBeGreaterThan(tint.veil[0])

    // clearWarp() restores resting lobby pose cleanly for the next time the player opens the lobby.
    g.clearWarp()
    expect(g.warping).toBe(false)
    expect(g.diving).toBe(false)
    expect(g.dive).toBe(0)
    expect(g.diveLook).toBeNull()
    expect(g.chosen).toBe(-1)
    expect(g.target).toEqual([0, 0, 0])
    expect(g.reach).toBeCloseTo(13, 6)
    expect(g.controllable).toBe(true)

    // Retired/hidden planets (e.g., Ares IV / Mars) still get atmospheric warp tint without a globe index.
    g.holdWarp('ares')
    expect(g.warping).toBe(true)
    expect(g.dive).toBe(1)
    expect(g.chosen).toBe(-1)
    expect(g.controllable).toBe(false)
    expect(g.diveLook).toBeTruthy()

    // home() also clears warpHold cleanly and resumes map painting.
    g.home()
    expect(g.warping).toBe(false)
    expect(g.dive).toBe(0)
    expect(g.resumeMaps).toHaveBeenCalledOnce()
  })

  it('marks lobby opening played during warpHold so returning to the lobby never replays a dark Big Bang opening', () => {
    const g = makeGalaxy(false)
    g.paintMaps = vi.fn()
    g.resize = vi.fn()
    g.refreshGlass = vi.fn()
    g.loop = vi.fn()

    g.holdWarp('alpine', lobbyLook('alpine'))
    g.show()
    expect(g.opening).toBeNull()

    // After entering play (clearWarp) and later returning to the lobby (show), opening stays null,
    // returnTo is null (no stale close-up fly-back), and returningMark fades the wordmark in over the lit solar system.
    g.clearWarp()
    expect(g.returnTo).toBeNull()
    expect(g.target).toEqual([0, 0, 0])
    expect(g.reach).toBeCloseTo(13, 6)
    g.show()
    expect(g.opening).toBeNull()
    expect(g.returning).not.toBeNull()
  })

  it('keeps prefers-reduced-motion: reduce completely calm in holdWarp', () => {
    const g = makeGalaxy(true)
    g.holdWarp('alpine', lobbyLook('alpine'))

    expect(g.warping).toBe(false)
    expect(g.diving).toBe(false)
    expect(g.dive).toBe(0)
    expect(g.chosen).toBe(-1)
    expect(g.stopMaps).not.toHaveBeenCalled()
  })

  it('engages is-entry-warp and galaxy.holdWarp during Shell.enterWithoutFlight and cleans up on entry or cancel', async () => {
    applyPlanet('alpine', 7)
    vi.stubGlobal('document', { documentElement: { classList: makeClassList() }, hidden: false })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))

    const classList = makeClassList(['mira-shell', 'is-galaxy'])
    const galaxy = {
      live: true,
      stopMaps: vi.fn(),
      resumeMaps: vi.fn(),
      holdWarp: vi.fn(),
      clearWarp: vi.fn(),
      home: vi.fn(),
    }
    let warpActiveDuringPrepare = false
    let viewStateDuringPrepare = ''
    const shell: any = Object.assign(Object.create(Shell.prototype), {
      galaxy,
      menuVisible: true,
      game: {},
      overlay: {},
      abort: new AbortController(),
      audio: { holdLoadingAudio: () => () => {}, roomArrival() {} },
      waitForEntryWorld: async () => {
        warpActiveDuringPrepare = classList.contains('is-entry-warp')
        viewStateDuringPrepare = viewState(classList)
      },
      warmEntryGraphics: async () => {},
      closeMenu: vi.fn(() => { shell.releaseEntryWarp(false) }),
      showHelp: vi.fn(),
      element: { classList, querySelector: () => null },
    })

    await shell.enterWithoutFlight(undefined, false, { arrivalCue: false, warpId: 'alpine' })
    expect(warpActiveDuringPrepare).toBe(true)
    // Staying 'covered' avoids wasting 3D render ticks behind the opaque warp canvas (#1647/#1663).
    expect(viewStateDuringPrepare).toBe('covered')
    expect(galaxy.holdWarp).toHaveBeenCalledWith('alpine', expect.objectContaining({ air: expect.any(Array) }))
    expect(classList.contains('is-entry-warp')).toBe(false)
    expect(galaxy.clearWarp).toHaveBeenCalledOnce()

    // Cancelled entry restores the lobby cleanly via galaxy.home().
    galaxy.holdWarp.mockClear()
    galaxy.home.mockClear()
    classList.add('is-entry-warp')
    await shell.enterWithoutFlight(() => false)
    expect(classList.contains('is-entry-warp')).toBe(false)
    expect(galaxy.home).toHaveBeenCalledOnce()
  })

  it('skips entry warp in Shell.enterWithoutFlight when prefers-reduced-motion: reduce is active', async () => {
    applyPlanet('alpine', 7)
    vi.stubGlobal('document', { documentElement: { classList: makeClassList() }, hidden: false })
    vi.stubGlobal('matchMedia', () => ({ matches: true }))

    const classList = makeClassList(['mira-shell', 'is-galaxy'])
    const galaxy = {
      live: true,
      stopMaps: vi.fn(),
      resumeMaps: vi.fn(),
      holdWarp: vi.fn(),
      clearWarp: vi.fn(),
      home: vi.fn(),
    }
    const shell: any = Object.assign(Object.create(Shell.prototype), {
      galaxy,
      menuVisible: true,
      game: {},
      overlay: {},
      abort: new AbortController(),
      audio: { holdLoadingAudio: () => () => {}, roomArrival() {} },
      waitForEntryWorld: async () => {},
      warmEntryGraphics: async () => {},
      closeMenu: vi.fn(),
      showHelp: vi.fn(),
      element: { classList, querySelector: () => null },
    })

    await shell.enterWithoutFlight(undefined, false, { arrivalCue: false, warpId: 'alpine' })
    expect(galaxy.holdWarp).not.toHaveBeenCalled()
    expect(classList.contains('is-entry-warp')).toBe(false)
  })
})
