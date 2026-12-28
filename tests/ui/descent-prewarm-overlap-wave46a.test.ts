/**
 * Wave 46A off-thread terrain worker preparation overlap during Galaxy.descend (#151):
 * - Never triggers while idle in the lobby before Play / planet tap.
 * - Calls `ground.prepare(targetSeed, targetSettings)` immediately upon descending into a
 *   different planet or different seed, before `galaxy.descend()` resolves and without mutating
 *   live params or calling `underLight` early.
 * - Produces exact `ProceduralTerrain.key(seed, settings)` parity (`JSON.stringify` key order +
 *   values) with `applyPlanet(targetId, targetSeed)` across all 10 planet recipes (`PLANETS`).
 * - With what this player made by hand in the world ahead (#542). It was made with the hills, roads
 *   and plants of the world left behind, never matched, and was made again under the dive.
 * - Clean no-op for same planet+seed, missing/non-finite seed, `world.forming`, or absent `prepare`.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { Shell } from '../../src/ui/Shell'
import { Galaxy, type GalaxyWorld } from '../../src/ui/galaxy/Galaxy'
import { PLANETS, applyPlanet, currentPlanet } from '../../src/world/planets'
import { currentTerrainSettings, type TerrainSettings } from '../../src/world/terrain/settings'

function terrainCacheKey(seed: number, settings: TerrainSettings): string {
  return `${seed | 0}:${JSON.stringify(settings)}`
}

function makeAudio() {
  const release = vi.fn()
  return { release, holdLoadingAudio: vi.fn(() => release), cutLoadingFade: vi.fn() }
}

function makeFlightShell(worlds: Partial<GalaxyWorld>[], groundPrepare?: ReturnType<typeof vi.fn>) {
  vi.useFakeTimers()
  vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 16))
  vi.stubGlobal('cancelAnimationFrame', clearTimeout)
  vi.stubGlobal('document', { hidden: false, getElementById: () => null })
  const input = new EventTarget()
  vi.stubGlobal('addEventListener', input.addEventListener.bind(input))
  const galaxy = Object.assign(Object.create(Galaxy.prototype), {
    active: true,
    gl: { isContextLost: () => false },
    options: { worlds: worlds.map(w => ({ id: w.id })) },
    setSurfaceWorld: vi.fn(),
    choose: vi.fn(),
    lookOf: vi.fn(),
    present: { now: 600 },
    target: [0, 0, 0],
    startReturn: vi.fn(),
  })
  const shell = Object.assign(Object.create(Shell.prototype), {
    game: { holdDraws: false, prefetchEntryFleet: vi.fn() },
    handWorkOf: (planet: string, seed: number, name?: number) => ({ of: `${planet}:${seed}:${name}` }),
    ground: groundPrepare ? { staged: false, prepare: groundPrepare } : { staged: false },
    galaxyWorlds: worlds,
    overlay: Object.assign(new EventTarget(), { inert: false, style: { removeProperty: vi.fn() } }),
    audio: makeAudio(),
    element: { classList: { add: vi.fn(), remove: vi.fn() } },
    galaxy,
    abort: new AbortController(),
    descentPose: vi.fn(() => vi.fn()),
    waitForEntryWorld: vi.fn(async () => {}),
    warmEntryGraphics: vi.fn(async () => {}),
    releaseCursor: vi.fn(),
    closeMenu: vi.fn(),
    showHelp: vi.fn(),
  })
  return { shell, galaxy }
}

describe('Wave 46A Shell.prepareDescentTerrain off-thread worker overlap (#151)', () => {
  const saved = params.snapshot('all')

  afterEach(() => {
    params.applySnapshot(saved)
    applyPlanet('archipelago', 4)
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('calls ground.prepare during galaxy.descend without mutating live params or calling underLight early', async () => {
    applyPlanet('archipelago', 4)
    const groundPrepare = vi.fn(async (_seed: number, _settings?: TerrainSettings, _work?: unknown) => {})
    const { shell, galaxy } = makeFlightShell([
      { id: 'archipelago', recipe: 'archipelago', seed: 4 },
      { id: 'volcanic', recipe: 'volcanic', seed: 91234, nameSeed: 7 },
      { id: 'archipelago~1', recipe: 'archipelago', seed: 55555 },
    ], groundPrepare)

    // Never runs while idle in the lobby before Play / planet tap.
    expect(groundPrepare).not.toHaveBeenCalled()

    const build = vi.fn(() => { shell.started = true })
    const arriving = shell.descent('volcanic', build)

    // Immediately kicks off off-thread worker generation BEFORE galaxy.descend() resolves.
    expect(groundPrepare).toHaveBeenCalledOnce()
    const [prepSeed, prepSettings, work] = groundPrepare.mock.calls[0]
    expect(work).toEqual({ of: 'volcanic:91234:7' })
    expect(prepSeed).toBe(91234)
    expect(prepSettings).toBeDefined()

    // Live params and world remain untouched while the galaxy dive is in flight.
    expect(currentPlanet().id).toBe('archipelago')
    expect(worldSeed.value).toBe(4)
    expect(build).not.toHaveBeenCalled()
    expect(galaxy.setSurfaceWorld).not.toHaveBeenCalled()
    expect(shell.descentPose).not.toHaveBeenCalled()

    galaxy.flightDone = true
    galaxy.afterDiveDraw()
    await vi.runAllTimersAsync()
    await arriving

    expect(build).toHaveBeenCalledOnce()
    expect(galaxy.setSurfaceWorld).toHaveBeenCalledWith('volcanic')
    expect(shell.warmEntryGraphics).toHaveBeenCalledOnce()

    // Same planet with a different seed (e.g. twin / copy) also prepares off-thread.
    groundPrepare.mockClear()
    const arrivingTwin = shell.descent('archipelago~1', build)
    expect(groundPrepare).toHaveBeenCalledOnce()
    expect(groundPrepare.mock.calls[0][0]).toBe(55555)
    galaxy.flightDone = true
    galaxy.afterDiveDraw()
    await vi.runAllTimersAsync()
    await arrivingTwin
  })

  it.each([
    { room: 'friends', reduced: false },
    { room: 'p-abcdefghijklmnopqrstuv', reduced: true },
  ])('selects Sierra when changing a joined $room to Alpine (reduced motion $reduced)', async ({ room, reduced }) => {
    applyPlanet('desert', 4)
    const prepare = vi.fn(async (_seed: number, _settings: TerrainSettings) => {})
    const { shell, galaxy } = makeFlightShell([{ id: 'alpine', seed: 373048 }], prepare)
    vi.stubGlobal('window', { miraNet: { room, canEditWorld: true, connected: true } })
    vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
    Object.assign(shell, {
      started: true, invited: true, hasWorldToResume: true, menuVisible: true,
      stopAttract: vi.fn(), lobbySolarHour: () => 10, onSwitchPublicWorld: () => false,
    })
    vi.spyOn(galaxy, 'descend').mockResolvedValue(true)
    shell.tapWorld('alpine')
    if (!reduced) {
      expect(currentPlanet().id).toBe('desert')
      expect(prepare).toHaveBeenCalledOnce()
    }
    await vi.runAllTimersAsync()
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(373048)
    expect(currentTerrainSettings()).toMatchObject({ alpineAscent: 1, alpineRelief: 4 })
    if (!reduced) expect(prepare).toHaveBeenCalledWith(worldSeed.value, currentTerrainSettings(), expect.anything())
  })

  it('leaves a private world alone if locked during the flight or returning to classic Alpine', () => {
    const net = { room: 'friends', connected: true, canEditWorld: true }
    vi.stubGlobal('window', { miraNet: net })
    const { shell } = makeFlightShell([{ id: 'alpine', seed: 373048 }])
    Object.assign(shell, { started: true, say: vi.fn() })
    applyPlanet('desert', 4)
    expect(shell.isFreshAlpineSelection('alpine')).toBe(true)
    net.canEditWorld = false
    expect(shell.applyGalaxyWorld('alpine')).toBe(false)
    expect(currentPlanet().id).toBe('desert')
    net.canEditWorld = true
    applyPlanet('alpine', 83)
    shell.applyGalaxyWorld('alpine')
    expect(worldSeed.value).toBe(83)
    expect(currentTerrainSettings().alpineRelief).toBe(0)
  })

  it('matches ProceduralTerrain.key(worldSeed, currentTerrainSettings) across all 10 planet recipes', () => {
    expect(PLANETS.length).toBeGreaterThanOrEqual(10)
    for (let idx = 0; idx < PLANETS.length; idx++) {
      const target = PLANETS[idx]
      const origin = PLANETS[(idx + 1) % PLANETS.length]
      applyPlanet(origin.id, 4)

      const targetSeed = 10000 + idx * 777
      const groundPrepare = vi.fn(async (_seed: number, _settings?: TerrainSettings) => {})
      const shell = Object.assign(Object.create(Shell.prototype), {
        ground: { prepare: groundPrepare },
        galaxyWorlds: [{ id: target.id, recipe: target.id, seed: targetSeed }],
      })

      ;(shell as unknown as { prepareDescentTerrain(id: string): void }).prepareDescentTerrain(target.id)
      expect(groundPrepare, `prepare called for ${origin.id} -> ${target.id}`).toHaveBeenCalledOnce()
      const [prepSeed, prepSettings] = groundPrepare.mock.calls[0]
      const preparedKey = terrainCacheKey(prepSeed, prepSettings!)

      // Now apply the destination recipe for real and confirm byte-identical cache key & JSON key order.
      applyPlanet(target.id, targetSeed)
      const appliedKey = terrainCacheKey(worldSeed.value, currentTerrainSettings())
      expect(preparedKey, `${origin.id} -> ${target.id} cache key`).toBe(appliedKey)
    }
  })

  it.each([
    { id: 'archipelago', fresh: false }, { id: 'alpine', fresh: true },
  ])('still asks for the ground photographs of a world a waiting tap has already built: $id (#866, #926)', ({ id, fresh }) => {
    applyPlanet(id, 42, { fresh })
    const prepare = vi.fn(async (_seed: number, _settings?: TerrainSettings) => {}), beginEntry = vi.fn()
    const shell = Object.assign(Object.create(Shell.prototype), { ground: { prepare, beginEntry }, galaxyWorlds: [{ id, recipe: id, seed: 42 }] })
    ;(shell as unknown as { prepareDescentTerrain(id: string, seed: undefined, sierra: boolean): void }).prepareDescentTerrain(id, undefined, fresh)
    expect(prepare).not.toHaveBeenCalled()
    expect(beginEntry).toHaveBeenCalledOnce()
    const settings = beginEntry.mock.calls[0][0] as TerrainSettings | undefined
    expect(settings ?? currentTerrainSettings()).toEqual(currentTerrainSettings())
  })

  it('is a clean no-op for same planet+seed, missing seed, forming world, or absent ground.prepare', () => {
    applyPlanet('archipelago', 4)
    const groundPrepare = vi.fn(async (_seed: number, _settings?: TerrainSettings) => {})
    const shell = Object.assign(Object.create(Shell.prototype), {
      ground: { prepare: groundPrepare },
      galaxyWorlds: [
        { id: 'archipelago', recipe: 'archipelago', seed: 4 },
        { id: 'desert', recipe: 'desert' },
        { id: 'volcanic', recipe: 'volcanic', seed: Number.NaN },
        { id: 'alpine', recipe: 'alpine', seed: 42, forming: true },
      ],
    })
    const invoke = (id: string) => (shell as unknown as { prepareDescentTerrain(id: string): void }).prepareDescentTerrain(id)

    invoke('archipelago') // same planet + same seed
    invoke('desert') // missing seed
    invoke('volcanic') // non-finite seed
    invoke('alpine') // world.forming === true
    invoke('unknown-id') // not in galaxyWorlds
    expect(groundPrepare).not.toHaveBeenCalled()

    // Absent ground.prepare does not throw.
    const noPrepareShell = Object.assign(Object.create(Shell.prototype), {
      ground: { staged: false },
      galaxyWorlds: [{ id: 'volcanic', recipe: 'volcanic', seed: 99 }],
    })
    expect(() => (noPrepareShell as unknown as { prepareDescentTerrain(id: string): void }).prepareDescentTerrain('volcanic')).not.toThrow()
  })
})
