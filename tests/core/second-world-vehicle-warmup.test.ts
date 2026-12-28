import { BufferGeometry, DataTexture, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene } from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Game, type CoveredWarm, type System } from '../../src/core/Game'
import { effectiveQuality } from '../../src/core/quality'
import { coverPose } from '../../src/core/coveredFleet'
import { CoveredPipelines } from '../../src/core/coveredPipelines'
import { warmGear } from '../../src/gear/warm'
import { hasShowroomDraw, recordShowroomDraw } from '../../src/vehicles/skins/showroomCoverage'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function makeGame() {
  const scene = new Scene() as Scene & { fogNode?: unknown }
  const camera = new PerspectiveCamera()
  const renderer = {
    backend: { device: {} },
    samples: 0,
    render: vi.fn(),
    _nodes: { nodeFrame: { frameId: 0 } },
  }
  return Object.assign(Object.create(Game.prototype), {
    canvas: { style: { visibility: '' } },
    drawsHeld: false,
    drawHoldGeneration: 0,
    backend: 'webgpu',
    view: () => 'covered',
    isPreEntry: () => false,
    last: performance.now(),
    startupFrames: 3,
    startupWarmPasses: 1,
    quality: { isLoading: false, governor: { level: 4, auto: false }, takePixelRatio() {}, markVehicleShadingWarmed() {} },
    scene,
    camera,
    renderer,
    systems: [] as System[],
    renderUpdateSystems: [],
    distantMeshes: new Map(),
    paused: false,
    started: true,
    postChain: null,
  })
}

describe('second-world vehicle warmup invalidation (#1173)', () => {
  it('invalidates confirmedVehicleLooks when scene.fogNode or scene.environment changes and keeps it when unchanged', () => {
    const game = makeGame()
    const fogA = { tag: 'dry' }
    const fogB = { tag: 'water' }
    const envA = new DataTexture(new Uint8Array(4), 1, 1)
    const envB = new DataTexture(new Uint8Array(4), 1, 1)

    game.scene.fogNode = fogA
    game.scene.environment = envA
    game.confirmedVehicleLooks().add('bot:buggy:near')
    game.confirmedVehicleLooks().add('player:jet:ride')

    // Same fogNode and environment (e.g. Glacial with open leads -> Tropic): reuse warm fleet.
    expect(game.confirmedVehicleLooks().has('bot:buggy:near')).toBe(true)
    expect(game.confirmedVehicleLooks().has('player:jet:ride')).toBe(true)

    // New fogNode (e.g. Moon -> Tropic, Fire -> Tropic, Glacial -> Mire, Glacial -> Fire): must re-warm.
    game.scene.fogNode = fogB
    expect(game.confirmedVehicleLooks().has('bot:buggy:near')).toBe(false)
    expect(game.confirmedVehicleLooks().has('player:jet:ride')).toBe(false)

    game.confirmedVehicleLooks().add('bot:buggy:near')
    expect(game.confirmedVehicleLooks().has('bot:buggy:near')).toBe(true)

    // New environment texture also invalidates confirmed looks.
    game.scene.environment = envB
    expect(game.confirmedVehicleLooks().has('bot:buggy:near')).toBe(false)

    envA.dispose()
    envB.dispose()
  })

  it('re-warms fleet poses during async CoveredPipelines warmEntry when the second world swaps scene.fogNode, and skips when unchanged', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
    const game = makeGame()
    const fogWorld1 = { world: 'moon' }
    const fogWorld2 = { world: 'tropic' }
    let activeFog = fogWorld1
    game.scene.fogNode = activeFog

    const botMesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial())
    const info = { render: { drawCalls: 0 } }
    type RO = { scene: Scene; object: Mesh; material: Mesh['material']; geometry: Mesh['geometry']; pipeline: object }
    const renderObjects = new Map<string, RO>()
    const backend = {
      device: { queue: { onSubmittedWorkDone: () => Promise.resolve() } },
      createRenderPipeline() {},
      draw(ro: RO, stats: typeof info) {
        stats.render.drawCalls++
        void ro
      },
    }
    game.renderer.backend = backend
    game.renderer.render.mockImplementation(() => {
      game.scene.traverseVisible((obj: unknown) => {
        if (!(obj instanceof Mesh)) return
        const key = `${obj.uuid}:${activeFog.world}`
        let ro = renderObjects.get(key)
        if (!ro) {
          ro = { scene: game.scene, object: obj, material: obj.material, geometry: obj.geometry, pipeline: {} }
          renderObjects.set(key, ro)
        }
        backend.draw(ro, info)
      })
    })

    const warmedFogs: string[] = []
    const waterSystem: System = {
      discoverCoveredHelpers() {
        game.scene.fogNode = activeFog
      },
    }
    const botSystem: System = {
      warmInLobby: true,
      async warmEntryFleet(warm: CoveredWarm) {
        if (warm.prepared?.('bot:buggy:near')) return
        coverPose(warm, 'bot:buggy:near', botMesh, draw => {
          warmedFogs.push((game.scene.fogNode as { world: string }).world)
          game.scene.add(botMesh)
          try { draw('buggy', botMesh, 'bot:buggy:near') } finally { botMesh.removeFromParent() }
        })
      },
      async warmCovered(warm: CoveredWarm) {
        await this.warmEntryFleet!(warm)
      },
    }
    game.systems = [waterSystem, botSystem]

    // World 1 (Moon): discovery + confirmation warm once.
    await game.warmEntry(new AbortController().signal, () => Infinity)
    expect(warmedFogs).toEqual(['moon', 'moon'])

    // World 2 with identical fogNode: zero redundant vehicle warm draws.
    warmedFogs.length = 0
    await game.warmEntry(new AbortController().signal, () => Infinity)
    expect(warmedFogs).toEqual([])

    // World 2 with new fogNode (Tropic adding water medium): re-warms behind loading veil.
    activeFog = fogWorld2
    await game.warmEntry(new AbortController().signal, () => Infinity)
    expect(warmedFogs).toEqual(['tropic', 'tropic'])
  })

  it('syncs prepareCoveredDraw before warmFleet on non-batch fallback entry (WebGL 2 without parallel compile)', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => setTimeout(cb, 0))
    const game = makeGame()
    game.backend = 'webgl'
    game.renderer.backend = {}
    vi.spyOn(CoveredPipelines, 'forRenderer').mockReturnValue(null)

    const fogWorld1 = { world: 'fire' }
    const fogWorld2 = { world: 'tropic' }
    let activeFog = fogWorld1
    game.scene.fogNode = activeFog

    const events: string[] = []
    const waterSystem: System = {
      prepareCoveredDraw() {
        game.scene.fogNode = activeFog
        events.push(`prepare:${activeFog.world}`)
      },
    }
    const botMesh = new Mesh(new BufferGeometry(), new MeshBasicMaterial())
    const fleetSystem: System = {
      warmInLobby: true,
      async warmCovered(warm: CoveredWarm) {
        if (warm.prepared?.('bot:jet:near')) return
        events.push(`warm:${(game.scene.fogNode as { world: string }).world}`)
        coverPose(warm, 'bot:jet:near', botMesh, draw => {
          game.scene.add(botMesh)
          try { draw('jet', botMesh, 'bot:jet:near') } finally { botMesh.removeFromParent() }
        })
      },
    }
    game.systems = [waterSystem, fleetSystem]

    // Simulate world 1 already confirmed under fogWorld1.
    game.confirmedVehicleLooks().add('bot:jet:near')

    // Switch to world 2 (Tropic): prepareCoveredDraw must update scene.fogNode BEFORE warmFleet checks confirmedVehicleLooks().
    activeFog = fogWorld2
    await game.warmEntry(new AbortController().signal, () => Infinity)
    expect(events[0]).toBe('prepare:tropic')
    expect(events).toContain('warm:tropic')
  })

  it('re-warms dynamic gear batches when the active liquid spray meshes change across worlds', async () => {
    const scene = new Scene()
    const camera = new PerspectiveCamera()
    const systems: System[] = []
    const game = { scene, camera, add: (s: System) => systems.push(s), remove() {} } as unknown as Game

    const waterSpray = new Mesh(new BufferGeometry(), new MeshBasicMaterial())
    const lavaSpray = new Mesh(new BufferGeometry(), new MeshBasicMaterial())
    let activeBatches = [waterSpray]

    const release = warmGear(game, [], undefined, () => activeBatches)
    const confirmed = new Set<string>()
    const drawnKeys: string[] = []
    const warm: CoveredWarm = {
      prepared: key => confirmed.has(key),
      yieldFrame: async () => {},
      draw(_kind, _root, key) {
        if (key) {
          drawnKeys.push(key)
          confirmed.add(key)
        }
      },
    }

    try {
      await systems[0].warmCovered!(warm)
      expect(drawnKeys).toHaveLength(1)

      // Same active batches: cache hit.
      await systems[0].warmCovered!(warm)
      expect(drawnKeys).toHaveLength(1)

      // World switches to lava spray: distinct batch key triggers warmup.
      activeBatches = [lavaSpray]
      await systems[0].warmCovered!(warm)
      expect(drawnKeys).toHaveLength(2)
      expect(drawnKeys[0]).not.toBe(drawnKeys[1])
    } finally {
      release()
    }
  })

  it('invalidates showroomCoverage proofs when scene.fogNode is replaced', () => {
    const scene = new Scene()
    const geometry = new BufferGeometry()
    const material = new MeshBasicMaterial()
    const mesh = new Mesh(geometry, material)
    const fogA = { id: 1 }
    const fogB = { id: 2 }
    const base = { quality: effectiveQuality(), revision: 0, level: 4, environment: null }

    recordShowroomDraw(mesh, geometry, material, scene, { ...base, fogNode: fogA }, true)
    expect(hasShowroomDraw(mesh, material, scene, { ...base, fogNode: fogA }, false, true)).toBe(true)
    expect(hasShowroomDraw(mesh, material, scene, { ...base, fogNode: fogB }, false, true)).toBe(false)

    geometry.dispose()
    material.dispose()
  })
})
