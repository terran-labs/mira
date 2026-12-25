import { CoveredPipelines } from './coveredPipelines'
import { drawLobbyLook, LobbyWarm } from './lobbyWarm'
import { stageCoveredFleet, warmCoveredFleet, type StageCoveredPose, type StagedCoveredFleet } from './coveredFleet'
import { CoveredClimbRun, SLICED_CLIMB_TOP, slicedClimbTo } from './coveredClimb'
import { longFrames } from './longFrames'
import { flashSwitches, rendererAntialias } from './flashSwitches'
import { installPresentLate } from './presentLate'
import { BlankFrameRecorder } from './blankFrames'
import { LossRecorder } from './lossRecord'
import { FrameCanary } from './frameCanary'
import { FrameProbe } from './frameProbe'
import { refractionState } from '../world/water/refraction'
import { curveParam } from '../world/curve'
import { installLongFrameRenderer } from './longFrameRenderer'
import { installShaderModuleCache } from './shaderModuleCache'
import { installRenderPipelineCache } from './renderPipelineCache'
import { installOpaqueShadowStrip } from './shadowNodeStrip'
import { installLightingSkip } from './lightingSkip'
import { installUniformBufferSkip } from './uniformBufferSkip'
import { installEmptyDrawSkip } from './emptyDrawSkip'
import { installWebGPUWriteCoalescer } from './writeBufferCoalesce'
import type { Vehicle } from '../vehicles/Vehicle'

type SavedDrawRange = { geometry: THREE.BufferGeometry; start: number; count: number }
/** One early discovery pass started at the lobby tap (Game.requestTapPipelines, #904). */
interface TapPass {
  /** Ends discovery at its next check. Pipelines already requested keep compiling. */
  stop: AbortController
  batch: CoveredPipelines
  /** Settles when discovery has stopped touching the scene and the renderer. Never rejects. */
  discovered: Promise<void>
  /** Settles when every pipeline the pass requested has been built; false if one failed. Never rejects. */
  ready: Promise<boolean>
  /** The entry warm-up's progress watchdog, attached when it takes the pass over. */
  touch?: () => void
}

/**
 * Temporarily expose a 1-triangle draw range on an empty pooled geometry during covered
 * precompilation so WebGPU confirms its pipeline without issuing a 0-count draw call (#408).
 */
function exposePrecompileDrawRange(mesh: THREE.Object3D, saved: SavedDrawRange[], seen: Set<THREE.BufferGeometry>): void {
  const geometry = (mesh as THREE.Mesh).geometry
  if (!geometry || seen.has(geometry)) return
  const { start, count } = geometry.drawRange
  if (count !== 0) return
  const avail = geometry.index ? geometry.index.count : (geometry.attributes.position?.count ?? 0)
  if (!(avail > 0)) return
  seen.add(geometry)
  saved.push({ geometry, start, count })
  geometry.setDrawRange(0, Math.min(3, avail))
}

function restorePrecompileDrawRanges(saved: SavedDrawRange[]): void {
  for (let i = saved.length - 1; i >= 0; i--) {
    const r = saved[i]
    r.geometry.setDrawRange(r.start, r.count)
  }
}
/**
 * Game: owns the renderer, scene, physics world and the fixed step loop.
 *
 * Frame order (after Bruno Simon's documented tick order):
 *   1. input.poll()
 *   2. for each fixed step: systems.fixedUpdate(dt) -> world.step() -> systems.postPhysics(dt)
 *   3. systems.update(frameDt, alpha)   alpha is the 0..1 blend between the last two steps
 *   4. render
 *
 * Systems register with `game.add(system)`. Order of registration is order of execution.
 */
import * as THREE from 'three/webgpu'
import { canCreateWebGL2, NoGraphicsError, webgpuUsable } from './graphicsSupport'
import { type EntryStep, installRenderDiagnostics, recordCoveredVehicleDraw, recordEntryStep, recordEntryWarmIssue, recordStartupGameDraw, recordStartupPhase, recordStartupPrecompile, showRendererLost, startupTiming, timeStartup } from './diagnostics'
import { shaderWorkCount } from './diagnosticShaders'
import { guardDevice, runGuarded, type GuardedRenderer } from './deviceLoss'
import { snapshotPixelRatio } from './snapshotScale'
import { measureCanvasViewport, ViewFit, watchCanvasViewport } from './viewFit'
import { coveredTickDue, drawFrame, gpuDeadlineMs, probeAdapter, startRenderer, viewState, withDeadline, type PostChain } from './renderOptions'
import { noteGrantedSampledTextures, sampledTexturesToRequest } from './textureBudget'
import { disposeSharedRideHullFallback, renderRideHullDirectFallback, warmRideHullDirectFallback } from '../fx/post/rideHullOverlay'
import { worldGravity, params } from '../../shared/params'
import { Input } from './Input'
import { FrameProfiler, Phase } from './frameProfiler'
import { GOVERNOR, QualityController, entrySliceMs, entryTapPipelines, thermalGuard, frameCapHz, frameCapMs, loadingProgress, lobbyVehiclePreload, lobbyWorldPreload, presetFor, reportLoading, vehicleShading, type AdjacentRenderPreset, type QualityLevel, type FrameMetrics, type PostTier } from './quality'
import { deviceClassSync } from './device'
import { clearRetired, freeRetired, type RetireRenderer } from './retire'
import { deferTextureDispose } from './textureLifecycle'
import { climbShowroomStandIns, drawCoveredShowroomVariant, syncShowroomEnvironment } from '../vehicles/skins/showroom'
import { PipelineCounter } from './performanceHistory'
import { setNativeFrameRate, thermalStatus } from './thermal'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from './physics'
import { advanceCaptureClock, beginCaptureClock, capturing, endCaptureClock, enterCaptureStep, leaveCaptureStep } from './clock'
import type { CapturedFrame, CaptureLens, FrameGrabber, LensView, MatteFrame, MatteSubject, SubjectMatte } from './captureFrame'

const VSYNC_SNAP_RATES = [240, 165, 144, 120, 100, 90, 75, 72, 60, 50, 48, 30] as const
function snapVsyncMs(ms: number): number {
  for (let i = 0; i < VSYNC_SNAP_RATES.length; i++) {
    const hz = VSYNC_SNAP_RATES[i]
    if (Math.abs(ms * hz / 1000 - 1) < 0.08) return 1000 / hz
  }
  return ms
}

/**
 * Phase-locked frame-rate pacer for `gfx.frameCap`.
 * Uses integer vsync-divider counting whenever `(1000 / capHz) / vsyncMs` is within 6% of an
 * integer `N >= 2` (e.g. 60 fps on 120 Hz -> N=2, 30 fps on 120 Hz -> N=4), eliminating 1/2/3-vsync
 * beat jitter even under +/-4 ms rAF wakeup jitter. Falls back to an ideal-cadence accumulator with
 * half-vsync tolerance for non-integer ratios (e.g. 90 fps on 120 Hz) or unknown vsync intervals.
 */
export class FramePacer {
  private nextDraw = 0
  private lastDraw = 0
  private lastTick = 0
  private ticksSinceDraw = 0
  private divider = 0
  private capHz = 0
  private static dividerFor(period: number, vsyncMs: number): number {
    if (!(vsyncMs > 0)) return 0
    const ratio = period / vsyncMs
    const n = Math.round(ratio)
    return n >= 2 && Math.abs(ratio - n) / n <= 0.06 ? n : 0
  }
  due(now: number, capHz: number, vsyncMs = 0): boolean {
    if (!(capHz > 0)) { this.reset(); return true }
    const period = 1000 / capHz
    const div = FramePacer.dividerFor(period, vsyncMs)
    if (capHz !== this.capHz || (this.nextDraw === 0 && this.lastDraw === 0)) {
      this.capHz = capHz
      this.divider = div
      this.ticksSinceDraw = 0
      return true
    }
    if (div >= 2) {
      this.divider = div
      if (now !== this.lastTick) {
        this.ticksSinceDraw++
        this.lastTick = now
      }
      // Real stall recovery: if elapsed time already crossed 1.5 periods, draw now so stalls never add an extra skip.
      if (now - this.lastDraw >= period * 1.5) return true
      return this.ticksSinceDraw >= div
    }
    this.divider = 0
    const tol = Math.min(4, vsyncMs > 0 ? vsyncMs * 0.45 : period * 0.35)
    return now >= this.nextDraw - tol
  }
  drawn(now: number, capHz: number, vsyncMs = 0): void {
    if (!(capHz > 0)) { this.reset(); return }
    const period = 1000 / capHz
    const div = FramePacer.dividerFor(period, vsyncMs)
    if (capHz !== this.capHz || (this.nextDraw === 0 && this.lastDraw === 0)) {
      this.capHz = capHz
      this.divider = div
      this.lastDraw = now
      this.lastTick = now
      this.ticksSinceDraw = 0
      this.nextDraw = now + period
      return
    }
    this.lastDraw = now
    this.lastTick = now
    this.ticksSinceDraw = 0
    this.divider = div
    if (div >= 2) {
      this.nextDraw = now + period
      return
    }
    // Keep ideal cadence across normal rAF jitter; re-anchor after missed vsyncs/stalls so we never burst.
    if (now - this.nextDraw <= period * 0.4) {
      const next = this.nextDraw + period
      this.nextDraw = Math.min(next, now + period * 1.5)
    } else {
      this.nextDraw = now + period
    }
  }
  reset(): void {
    this.capHz = 0
    this.nextDraw = 0
    this.lastDraw = 0
    this.lastTick = 0
    this.ticksSinceDraw = 0
    this.divider = 0
  }
}

type RapierWorldInternals = RAPIER.World & {
  physicsPipeline?: { step(...args: unknown[]): void }
  softBodies?: { len(): number }
  gravity?: unknown
  integrationParameters?: unknown
  islands?: unknown
  broadPhase?: unknown
  narrowPhase?: unknown
  bodies?: unknown
  colliders?: unknown
  impulseJoints?: unknown
  multibodyJoints?: unknown
  ccdSolver?: unknown
}

/**
 * Step Rapier without its per-step soft-body JS map rescan when the world has no soft bodies.
 * In @dimforge/rapier3d-compat, World.step() calls mapNewSoftBodies() every 60 Hz tick, which
 * walks every rigid body and collider handle across the WASM/JS boundary (~70% of physics CPU
 * on mobile). Standard create/remove calls already keep the JS handle maps synchronized.
 */
export function stepPhysicsWorld(world: RAPIER.World): void {
  const w = world as RapierWorldInternals
  if (w.physicsPipeline && w.softBodies && w.softBodies.len() === 0 && w.bodies && w.colliders) {
    w.physicsPipeline.step(
      w.gravity, w.integrationParameters, w.islands, w.broadPhase, w.narrowPhase,
      w.bodies, w.colliders, w.softBodies, w.impulseJoints, w.multibodyJoints,
      w.ccdSolver, undefined, undefined,
    )
    return
  }
  world.step()
}

/** A normal frame through the production post chain, drawn with the entry overlay opaque. */
export interface CoveredWarm {
  draw(vehicleKind?: string, vehicleRoot?: THREE.Object3D, look?: string, parts?: readonly THREE.Object3D[]): void
  /** Covered entry can attach independent actual models together before a single draw. */
  stage?: StageCoveredPose
  yieldFrame(label: string): Promise<void>
  /** True for a real look already confirmed in this scene pass. */
  prepared?(look: string): boolean
  /** Let lobby work release an unfinished skin load immediately when a planet is picked. */
  wait?<T>(work: Promise<T>): Promise<T>
}

export interface System {
  /** Prepare the nearest real body of each available kind before the remaining distance poses. */
  prefetchEntryFleet?(): void
  /** Pure CPU warm-up (such as alternate tread convex hulls) that can overlap async GPU pipeline compilation. */
  warmCpuDuringBatch?(yieldFrame: (label: string) => Promise<void>): Promise<void>
  warmEntryFleet?(warm: CoveredWarm): Promise<void>
  warmCovered?(warm: CoveredWarm): Promise<void>
  /** This session retains the real vehicle or equipment that this system prepares. */
  readonly warmInLobby?: boolean
  /** Submit the distance-hidden waterfall plume on the live scene target before the world sweep. */
  drawEntryMist?(draw: (root: THREE.Mesh) => void): void
  /** Submit the active Lowwing's hidden submarine variant before the fleet consumes the entry budget. */
  drawEntrySubmarine?(draw: (root: THREE.Object3D) => void): void
  /** Discover off-screen helper pass pipelines asynchronously inside CoveredPipelines during entry discovery (#151). */
  discoverCoveredHelpers?(): void
  /** Apply scene-wide material inputs to any model temporarily attached for this draw. */
  prepareCoveredDraw?(): void
  /** Apply world render state after updates can attach actors or switch their materials. */
  prepareWorldDraw?(): void
  /** Refresh inputs for a screenshot or paused repaint without exposing warm-up meshes. */
  prepareWorldCapture?(): void
  /** Apply forces. Runs before every physics step. */
  fixedUpdate?(dt: number): void
  /** Read results. Runs after every physics step. */
  postPhysics?(dt: number): void
  /** Once per animation frame. `alpha` blends between the previous and current physics state. */
  update?(dt: number, alpha: number): void
  /** Lightweight ~15 Hz tick while the pre-entry lobby defers world physics and rendering (#505). */
  lobbyUpdate?(dt: number): void
  /** Once per drawn world frame (skipped while covered or between frame-cap draws). */
  renderUpdate?(dt: number, alpha: number): void
  /** Existing hidden meshes that should participate in the covered precompile draw. */
  precompileMeshes?(): Iterable<THREE.Mesh>
  /** Dormant local effects needed on both the initial and reduced entry targets. */
  precompileFirstMeshes?(): Iterable<THREE.Mesh>
  /** World-space fixtures that depend on the vehicle currently being prepared. */
  precompileVehicleMeshes?(vehicleRoot?: THREE.Object3D): Iterable<THREE.Mesh>
  /** Already-planted scenery a live quality change can reveal at this camera. */
  precompileQualityMeshes?(): Iterable<THREE.Mesh>
  /**
   * The level has just changed outside play: adopt its looks now, before its preparation draw.
   * `behindVeil` when the player waits behind the Applying cover, so work otherwise spread over
   * frames is finished there.
   */
  prepareClimb?(behindVeil?: boolean): void
  /** Select or expose the draws the direct Minimal renderer will need, restoring them synchronously. */
  drawCoveredMinimal?(draw: () => void): void
  /** Submit registered equipment geometry on an alternate covered render target. */
  drawCoveredGear?(draw: () => void): void
  /** Expose the live arrival materials, or the materials of a different quality preset. */
  drawReliefEffects?(draw: () => void, destination?: QualityLevel): void
  /** Submit each synchronized pose with the real bot roots attached for that draw. */
  drawReliefFleet?(allLooks: boolean, draw: (roots: readonly THREE.Object3D[]) => void): void
  /** After a climb outside play: draw every distance look of the parked bot models, unseen, around `draw`. */
  drawClimbFleet?(draw: () => void): void
  /**
   * A manual quality change behind its veil: draw every model this system keeps off screen at the
   * new level (every look of every bot kind, BotRenderWarm.warm; the parked player vehicles,
   * swap.ts), making one for any kind with none kept.
   */
  warmClimbLooks?(warm: CoveredWarm): Promise<void>
  drawCoveredLowFleet?(draw: () => void): void
  dispose?(): void
}

const MAX_STEPS_PER_FRAME = 5
/**
 * A capture's Date.now() at its first frame when the scene names none (Game.beginCapture): a fixed
 * instant, so two runs of a scene agree on everything that reads the date. 9 December 2026, 00:00 UTC.
 */
export const CAPTURE_EPOCH_MS = Date.UTC(2026, 11, 9)
/** Simulated seconds, and three's shader time, at a capture's first frame (Game.beginCapture). */
const CAPTURE_START_S = 3600
/** Seconds a capture's accumulator may fall short of a fixed step and still take it (rounding only). */
const CAPTURE_STEP_SLACK = 1e-9
/** World fixtures a capture leaves out of the picture by name: the spawn pads (MaterializationPad.ts). */
const CAPTURE_MARKER_NAMES = ['materialization-pad'] as const
const INV_FIXED_DT = 1 / FIXED_DT
/**
 * A manual quality change behind its veil (Game.prepareManualQuality): past the soft point the veil
 * says it is still preparing and keeps waiting; at the hard bound the new level is given up.
 * WebGL 2 at Ultra on a loaded machine has been measured needing more than 15 s.
 */
export const MANUAL_PREPARE_SOFT_MS = 15_000, MANUAL_PREPARE_HARD_MS = 45_000

// ES modules are all fetched before any of them runs, and this one runs once three, Rapier
// and their dependencies have run. On the unbundled dev server the gap from navigation
// start to here is mostly module requests.
recordStartupPhase('fetch and run modules up to Game.ts', 0)

/** Draws a covered climb divides the scene into, one per frame (Game.climbShares). */
const CLIMB_SHARES = 6
/** Longest the Applying veil stands for a covered climb before the climb is abandoned (CoveredClimbRun). */
const CLIMB_VEIL_MS = 8_000

/**
 * The scene never moves, so its own matrix is not recomposed each frame. In three r187 a node that
 * recomposes its matrix forces its whole subtree to recompute world matrices, and the renderer
 * walks the scene for every scene render (each shadow cascade, the prepass, the main pass). With
 * the root auto-updating, every node was multiplied in every one of those walks, including static
 * subtrees that already keep their own matrices (matrixAutoUpdate false and updateMatrix() when
 * moved). Nodes under any auto-updating ancestor, such as a vehicle, are unaffected.
 */
function staticScene(): THREE.Scene {
  const scene = new THREE.Scene()
  scene.matrixAutoUpdate = false
  return scene
}

/**
 * Minimum CSS buffer dimension passed to WebGPURenderer.setSize(). Sub-resolution post passes
 * (0.25x to 0.75x) floor `size * scale`, so a collapsed 1x1 viewport yields 0x0 extents that
 * fail WebGPU CopyTextureToTexture validation on 1x1 Depth24Plus textures. Flooring the buffer
 * to 16 CSS px with updateStyle=false keeps CSS layout and camera.aspect exact while guaranteeing
 * every scaled pass stays >= 1x1.
 */
export const MIN_RENDER_BUFFER_CSS_PX = 16

export function createClampedSizedRenderer(
  renderer: { getSize(target: THREE.Vector2): THREE.Vector2; setSize(width: number, height: number, updateStyle?: boolean): void },
  scratch = new THREE.Vector2(),
): { getSize(target: THREE.Vector2): THREE.Vector2; setSize(width: number, height: number, updateStyle?: boolean): void } {
  return {
    getSize: target => renderer.getSize(target),
    setSize: (width, height, updateStyle) => {
      const w = Math.max(MIN_RENDER_BUFFER_CSS_PX, width)
      const h = Math.max(MIN_RENDER_BUFFER_CSS_PX, height)
      const cur = renderer.getSize(scratch)
      if (cur.x === w && cur.y === h) return
      renderer.setSize(w, h, updateStyle)
    },
  }
}

export class Game {
  readonly scene = staticScene()
  readonly camera = new THREE.PerspectiveCamera(60, 1, 0.1, 20000)
  readonly input = new Input()
  renderer!: THREE.WebGPURenderer
  world!: RAPIER.World
  /** 'webgpu' or 'webgl', known after init. */
  backend: 'webgpu' | 'webgl' = 'webgl'
  /** Seconds of simulated time. */
  time = 0
  /** Fixed steps taken since start. */
  tick = 0
  /** Smoothed frames per second, for the HUD. */
  fps = 0

  readonly quality = new QualityController()
  entryQualityLevel?: QualityLevel
  vehicleKind = (): string => 'unknown'
  readHitchIntervals(after = 0) { return longFrames.readHitchIntervals(after) }
  readLongFrames(after = 0) { return longFrames.read(after) }
  /** Blank and partly blank frames, with what coincided (blankFrames.ts). Set once the renderer starts. */
  blankFrames: BlankFrameRecorder | null = null
  /** What to keep if the GPU device is lost (lossRecord.ts). Set once the renderer starts. */
  lossRecorder: LossRecorder | null = null
  /** Dropped command buffers, with ?frameCanary=1 on WebGPU (frameCanary.ts). */
  frameCanary: FrameCanary | null = null
  /** What our passes drew, frame by frame, with ?frameProbe=1 on WebGPU (frameProbe.ts). */
  frameProbe: FrameProbe | null = null
  /** ?presentHold=1: whether the last drawn frame's GPU work is still running, and frames skipped for it. */
  private gpuBusy = false
  presentHeldFrames = 0
  private probeSun: THREE.DirectionalLight | null = null
  private readonly pipelineCounter = new PipelineCounter()
  readonly performance: FrameMetrics & { intervalForeground?: boolean } = { fps: 0, frameMs: 0, physicsMs: 0, drawCalls: 0, triangles: 0, firstFrameMs: null }

  readonly profiler = new FrameProfiler()
  private readonly traceLabels = new WeakMap<System, { name: string; singleton: System[] }>()
  private readonly systems: System[] = []
  private readonly fixedSystems: System[] = []
  /**
   * Take hook (issue 619; captureTake.ts, loaded on first use): records or replays vehicle inputs
   * and transforms during a capture. Null in ordinary play.
   */
  captureTake: { input(vehicle: Vehicle): void; afterPhysics(): void } | null = null
  private readonly postPhysicsSystems: System[] = []
  private readonly updateSystems: System[] = []
  private readonly lobbyUpdateSystems: System[] = []
  private readonly renderUpdateSystems: System[] = []
  private readonly prepareWorldDrawSystems: System[] = []
  private lastLobbyTick = 0
  private accumulator = 0
  private last = 0
  private averageFrameMs = 1000 / 60

  private readonly observeRenderer: (() => void) | undefined
  /** Start of the phase being timed between `game.add` calls while main builds the world. */
  private buildMark = 0
  private startupFrames = 0
  private loopStart = 0
  constructor(public canvas: HTMLCanvasElement) {
    // From Game.ts running to here: the rest of the modules main.ts imports run.
    recordStartupPhase('run remaining modules to main()', startupTiming.phases.at(-1)?.endMs ?? 0)
    this.observeRenderer = installRenderDiagnostics(this)
    this.quality.onTerrain = terrain => {
      this.markTerrainBuilt()
      // A world rebuilt mid-climb: stop the covered climb before it draws a disposed scene.
      terrain.onRegenerate?.(() => { this.abortCoveredClimb(); this.endCapture('the world was rebuilt') })
    }
  }

  /**
   * `physicsReady`, when given, is how the page waits for the physics engine: the page loads it
   * through physicsGate.ts, which retries in place and never rejects, so the lobby stays open
   * meanwhile. Without it (tools, labs) the engine is loaded here and a failure throws.
   */
  async init(physicsReady?: () => Promise<void>): Promise<void> {
    // Physics starts first and is awaited only where the physics world is created, below: its
    // WebAssembly downloads and compiles while the adapter probe and the renderer start.
    const physics = timeStartup('physics init (Rapier WASM), beside the probe and renderer', physicsReady ?? (() => initPhysics()))
    physics.catch(() => { /* Reported where it is awaited. */ })
    await timeStartup('quality initialise (WebGPU adapter probe)', () => this.quality.initialize())
    reportLoading('physics', 0.15)

    reportLoading('renderer', 0.4)
    // `?webgl=1` forces the WebGL 2 backend: a way round a WebGPU implementation that
    // initialises but draws nothing (first seen as a black screen on iPadOS Safari).
    const forceWebGL = new URLSearchParams(location.search).has('webgl')
    // WebGPU startup is bounded: a stall, a rejection or a missing adapter ends in WebGL 2
    // with the reason recorded in diagnostics, never a hang. Healthy devices are unchanged.
    const probe = this.quality.adapterProbe
    // Nothing to draw with: no WebGPU adapter to start (or WebGL forced) and no WebGL 2 context
    // either. Stop here with a plain reason rather than inside three.js (graphicsSupport.ts).
    if ((forceWebGL || !webgpuUsable(probe)) && !canCreateWebGL2()) throw new NoGraphicsError(`no WebGL 2 context; WebGPU ${forceWebGL ? 'not tried (?webgl=1)' : `adapter probe: ${probe}`}`)
    // The lit ground samples more textures than a WebGPU device grants by default (#772,
    // core/textureBudget.ts): ask for what it needs, capped by what the adapter three.js itself
    // will use reports (the same options as its WebGPUBackend), so the device request cannot fail
    // on the limit. ?textures=16 asks for nothing extra, as a device that grants no more.
    let sampledTextures: number | undefined
    if (!forceWebGL && webgpuUsable(probe) && probe !== 'timeout' && !flashSwitches.textures16) {
      const gpu = (navigator as Navigator & { gpu?: { requestAdapter(o?: object): Promise<{ limits?: { maxSampledTexturesPerShaderStage?: number }; isFallbackAdapter?: boolean } | null> } }).gpu
      const { adapter } = await probeAdapter(gpu, { featureLevel: 'compatibility' }, gpuDeadlineMs(location.search))
      sampledTextures = sampledTexturesToRequest(adapter?.limits?.maxSampledTexturesPerShaderStage)
    }
    const started = await timeStartup('renderer.init (adapter, device, context)', () => startRenderer((webgl, freshCanvas) => {
      if (freshCanvas) this.replaceCanvas()
      // ?samples=1 / ?samples=4 (core/flashSwitches.ts): single-sample by default on phones/tablets
      // (Medium..Ultra use Zero-MRT TAAU; Low/Minimal/shed share single-sample pipelines with no 4x MSAA stall).
      // ?presentLate=1 (presentLate.ts): installed on the canvas before three takes its context.
      if (!webgl && flashSwitches.presentLate) installPresentLate(this.canvas)
      this.renderer = new THREE.WebGPURenderer({ canvas: this.canvas, antialias: rendererAntialias(deviceClassSync(), flashSwitches), forceWebGL: webgl, alpha: !flashSwitches.canvasOpaque,
        ...(!webgl && sampledTextures !== undefined ? { requiredLimits: { maxSampledTexturesPerShaderStage: sampledTextures } } : {}) })
      this.observeRenderer?.()
      return this.renderer
    }, { forceWebGL, deadlineMs: gpuDeadlineMs(location.search), probe, skipWebGPU: probe === 'timeout' ? 'the WebGPU adapter probe stalled; started WebGL 2' : undefined }))
    this.renderer = started.renderer
    if (started.fallbackReason) { startupTiming.fallbackReason = started.fallbackReason; console.warn(`Mira: ${started.fallbackReason}`) }
    this.backend = (this.renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl'
    // What the device actually granted: the sun's cascades fit within it (world/Environment.ts).
    startupTiming.sampledTextures = noteGrantedSampledTextures(this.renderer as unknown as Parameters<typeof noteGrantedSampledTextures>[0], flashSwitches.textures16)
    startupTiming.backend = this.backend
    // Device or context loss leaves a frozen canvas; tell the player and offer a reload. Once:
    // three's device.lost and the guard below can both report the same loss.
    const lost = this.renderer.onDeviceLost
    let reported = false
    this.renderer.onDeviceLost = info => {
      if (reported) return
      reported = true
      disposeSharedRideHullFallback()
      // The record first: it is kept across the reload the notice asks for (lossRecord.ts).
      this.lossRecorder?.record(info, (this.renderer as unknown as GuardedRenderer).__miraDisposing === true)
      lost.call(this.renderer, info); showRendererLost(info)
    }
    // A dropped WebGPU instance or a device destroyed underneath us counts as that loss too, and
    // three's error scopes stop rejecting into the page (deviceLoss.ts).
    guardDevice(this.renderer as unknown as GuardedRenderer)
    this.lossRecorder = new LossRecorder(this.renderer as never, {
      level: () => this.quality.governor.level, rung: () => this.quality.governor.rung,
      view: () => this.view(), frames: () => this.frames,
    }, undefined, new URLSearchParams(location.search).has('gpuTrace'))
    installLongFrameRenderer(this.renderer)
    installLightingSkip()
    installWebGPUWriteCoalescer(this.renderer)
    installUniformBufferSkip(this.renderer)
    installEmptyDrawSkip(this.renderer)
    installShaderModuleCache(this.renderer)
    installRenderPipelineCache(this.renderer)
    installOpaqueShadowStrip(this.renderer)
    this.blankFrames = new BlankFrameRecorder(this.renderer as never, {
      level: () => this.quality.governor.level,
      rung: () => this.quality.governor.rung,
      reason: () => String(this.quality.getPerformanceSnapshot().qualityReason),
      refraction: () => refractionState(this.renderer),
      samples: () => this.postChain?.sceneSamples?.() ?? this.renderer.samples,
    })
    this.blankFrames.attach()
    // ?frameCanary=1 (frameCanary.ts): count command buffers the browser accepted and never ran.
    const device = (this.renderer.backend as { device?: GPUDevice }).device
    if (device && flashSwitches.frameCanary) this.frameCanary = new FrameCanary(device, { frames: () => this.frames, pixelRatio: () => this.renderer.getPixelRatio() })
    // ?frameProbe=1 (frameProbe.ts): what the scene pass and the canvas held, and the lighting's values.
    const backend = this.renderer.backend as unknown as { context?: GPUCanvasContext; get(o: object): { texture?: GPUTexture } }
    if (device && flashSwitches.frameProbe && backend.context) this.frameProbe = new FrameProbe(device, backend.context, {
      frames: () => this.frames,
      pixelRatio: () => this.renderer.getPixelRatio(),
      sceneTexture: () => { const t = this.postChain?.drawnSceneTexture?.(); return t ? backend.get(t).texture ?? null : null },
      sun: () => {
        if (!this.probeSun?.parent) { this.probeSun = null; this.scene.traverse(o => { if (!this.probeSun && (o as THREE.DirectionalLight).isDirectionalLight && (o as THREE.DirectionalLight).castShadow) this.probeSun = o as THREE.DirectionalLight }) }
        return this.probeSun
      },
      exposure: () => this.renderer.toneMappingExposure,
      camera: () => this.camera,
    })
    this.quality.attachRenderer(this.renderer)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.shadowMap.enabled = true
    // ?shadowFilter=hard (flashSwitches.ts): one depth compare per cascade, no filtering.
    if (flashSwitches.shadowHard) this.renderer.shadowMap.type = THREE.BasicShadowMap

    // The view follows the canvas's own laid-out size (viewFit.ts): measured on window resize,
    // visualViewport resize (mobile toolbars), orientation flips (+ iOS settle re-check) and by a
    // ResizeObserver, and checked before every drawn frame, so a stale size cannot stick (#19).
    const fit = this.viewFit = new ViewFit(createClampedSizedRenderer(this.renderer), this.camera, new THREE.Vector2())
    const syncMeasured = (source: 'viewport' | 'observer') => {
      if (this.holdDraws) return
      if (this.paused) { if (fit.fit()) this.redrawPaused() }
      else if (source === 'viewport' && !this.applyingQuality && this.view() === 'playing') fit.fit()
    }
    const viewportEnv = {
      window,
      visualViewport: window.visualViewport,
      screenOrientation: typeof screen !== 'undefined' ? screen.orientation : null,
      observeResize: typeof ResizeObserver !== 'undefined'
        ? (onResize: (width: number, height: number) => void) => {
            const observer = new ResizeObserver(entries => {
              const box = entries[entries.length - 1]?.contentRect
              if (box) onResize(box.width, box.height)
            })
            observer.observe(this.canvas)
            return () => observer.disconnect()
          }
        : undefined,
    }
    // Resize events come before the frame is drawn, so sizing here never shows a cleared canvas.
    // Only in play does a draw follow in this frame. While draws are held (a quality change behind
    // the menu or a veil) or thinned (the world behind the galaxy menu, twice a second), a resize
    // here would leave the canvas cleared until the next draw: only measure then; every drawn frame
    // applies the size just before it draws. A stopped loop applies and redraws at once.
    this.stopViewportWatch = watchCanvasViewport(this.canvas, fit, syncMeasured, viewportEnv)
    const initialSize = measureCanvasViewport(this.canvas, viewportEnv)
    fit.measure(initialSize.width, initialSize.height)
    if (!this.holdDraws) fit.fit()
    // Without physics there is no game: stop the one loop already running (the display probe)
    // and let the failure reach the page, which asks for a reload. Nothing else has started.
    try { await timeStartup('wait for physics after the renderer', () => physics) } catch (error) {
      this.stopViewportWatch?.(); this.stopViewportWatch = undefined
      this.quality.dispose()
      throw error
    }
    this.world = createWorld(worldGravity.value)
    // Bot and player vehicles use the same Rapier world. Capture actual collider creation
    // inside construction separately from mesh creation and the enclosing bot spawn.
    const createCollider = this.world.createCollider
    this.world.createCollider = function (descriptor, parent) {
      const start = longFrames.start()
      try { return createCollider.call(this, descriptor, parent) }
      finally { longFrames.end('Physics collider creation', start) }
    }
    this.unparam = params.onChange((id, value) => {
      if (id === worldGravity.def.id) this.world.gravity = { x: 0, y: -(value as number), z: 0 }
      if (id === lobbyVehiclePreload.def.id && !value) this.lobbyWarm?.cancel()
    })
    reportLoading('world', 0.7)
    this.buildMark = performance.now()
  }

  /** Swap in a clean canvas, for a WebGL 2 start after a WebGPU attempt may have claimed this one. */
  private replaceCanvas(): void {
    const fresh = this.canvas.cloneNode(false) as HTMLCanvasElement
    this.canvas.replaceWith(fresh)
    this.canvas = fresh
  }

  /**
   * Called by quality.attachTerrain, right after main builds the terrain. main.ts is not
   * this lane's file, so the world build is timed from the calls it already makes here.
   */
  markTerrainBuilt(): void {
    if (this.buildMark) this.buildMark = recordStartupPhase('build until terrain attached to quality', this.buildMark)
    // The first world is built; the loading veil's next stage is the first frame.
    if (loadingProgress.phase !== 'ready' && loadingProgress.phase !== 'terrain') reportLoading('terrain', 0.85)
  }

  private rebuildHookLists(): void {
    if (!this.fixedSystems) return
    this.fixedSystems.length = 0
    this.postPhysicsSystems.length = 0
    this.updateSystems.length = 0
    this.lobbyUpdateSystems.length = 0
    this.renderUpdateSystems.length = 0
    this.prepareWorldDrawSystems.length = 0
    for (const s of this.systems) {
      if (s.fixedUpdate) this.fixedSystems.push(s)
      if (s.postPhysics) this.postPhysicsSystems.push(s)
      if (s.update) this.updateSystems.push(s)
      if (s.lobbyUpdate) this.lobbyUpdateSystems.push(s)
      if (s.renderUpdate) this.renderUpdateSystems.push(s)
      if (s.prepareWorldDraw) this.prepareWorldDrawSystems.push(s)
    }
  }

  /** Insert before an existing system, or append if the anchor is absent. */
  add<T extends System>(system: T, before?: System | string): T {
    this.profiler.register(system, before)
    if (longFrames.tracing) {
      const label = typeof before === 'string' ? before : systemName(system) + ' (registration ' + this.systems.length + ')'
      this.traceLabels.set(system, { name: 'System: ' + label, singleton: [system] })
    }
    const at = before && typeof before !== 'string' ? this.systems.indexOf(before) : -1
    if (at < 0) this.systems.push(system)
    else this.systems.splice(at, 0, system)
    this.rebuildHookLists()
    // Before the loop starts, each add closes the phase that built the system. In order,
    // main adds environment and sky, the player vehicle, bots, the chase camera, then the
    // HUD after the shell and lobby are built.
    if (this.buildMark) this.buildMark = recordStartupPhase(`build until add ${this.systems.length}: ${typeof before === 'string' ? before : systemName(system)}`, this.buildMark)
    return system
  }

  remove(system: System, dispose = true): void {
    const i = this.systems.indexOf(system)
    if (i >= 0) {
      this.systems.splice(i, 1)
      this.rebuildHookLists()
    }
    if (dispose) system.dispose?.()
  }

  private readonly frameBound = (time?: number) => this.frame(time)

  start(): void {
    if (this.buildMark) recordStartupPhase('param panel and wiring to game.start', this.buildMark)
    this.buildMark = 0
    this.loopStart = performance.now()
    this.last = performance.now()
    this.lastDraw = 0
    this.lastRafTime = 0
    this.pendingPhysicsMs = 0
    this.framePacer.reset()
    this.started = true
    if (!this.paused) this.renderer.setAnimationLoop(this.frameBound)
  }

  private started = false
  private paused = false
  private disposed = false
  private viewFit?: ViewFit
  private stopViewportWatch?: () => void
  private unparam?: () => void
  /** True while the loop is stopped because nobody can see the page. */
  get isPaused(): boolean { return this.paused }

  /** Stop the loop, cancel in-flight warm/climb jobs, release viewport/param listeners, and dispose systems. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.pause()
    this.lobbyWarm?.cancel()
    this.abortCoveredClimb()
    this.finishHeldClimb()
    this.stopViewportWatch?.(); this.stopViewportWatch = undefined
    this.unparam?.(); this.unparam = undefined
    if (this.climbHold) { this.climbHold.dispose(); this.climbHold = null }
    this.probeSun = null
    this.presentedWorldSurface = null
    const snapshot = [...this.systems].reverse()
    this.systems.length = 0
    this.rebuildHookLists()
    for (const system of snapshot) system.dispose?.()
    this.quality.dispose()
    clearRetired()
  }

  /**
   * Stops everything the loop drives: physics steps, every system's updates and rendering.
   * Called when the page is hidden (src/core/lifecycle.ts). Nothing is torn down, so no
   * shader or pipeline is rebuilt on the way back. Safe before `start` and when already paused.
   */
  pause(): void {
    // A capture ends first, without restarting the loop, then the game pauses as in play: whichever
    // of the lifecycle and the capture's own listener hears the page go hidden first.
    if (this.captureLoop) this.endCapture('the page was hidden', false)
    if (this.paused) return
    longFrames.pause()
    this.paused = true
    if (!this.started) return
    this.renderer.setAnimationLoop(null)
    // Clearing the callback is not enough: three keeps requesting animation frames for its own
    // bookkeeping (about 15 a second measured in a hidden page). Its animation object has the
    // stop that the public method does not call; setAnimationLoop starts it again on resume.
    ;(this.renderer as unknown as { _animation?: { stop?: () => void } })._animation?.stop?.()
  }

  /**
   * Starts the loop again from now. The time spent paused is discarded, not simulated: the
   * frame clock restarts and the leftover fraction of a step is dropped, so the first frame
   * back takes at most one ordinary step and there is no catch-up burst.
   */
  resume(resetRenderHistory = false): void {
    if (!this.paused || this.captureLoop) return
    this.paused = false
    if (!this.started) return
    this.last = performance.now()
    this.lastDraw = 0
    this.lastRafTime = 0
    this.pendingPhysicsMs = 0
    this.framePacer.reset()
    this.accumulator = 0
    const clock = (this.renderer as unknown as { _nodes?: { nodeFrame?: { lastTime?: number } } })._nodes?.nodeFrame
    if (clock && clock.lastTime !== undefined) clock.lastTime = performance.now()
    if (resetRenderHistory) this.postChain?.invalidateHistory?.()
    this.renderer.setAnimationLoop(this.frameBound)
  }

  /** Reset temporal post-processing history after an instantaneous camera jump (e.g. Portal Gun transit, #37). */
  invalidatePostHistory(): void {
    this.postChain?.invalidateHistory?.()
  }

  async ultrashot(): Promise<HTMLCanvasElement | null> {
    if (this.holdDraws || !this.paused || !this.started || (this.renderer as unknown as GuardedRenderer)._isDeviceLost) return null
    const ratio = this.renderer.getPixelRatio()
    const targetRatio = snapshotPixelRatio(ratio, devicePixelRatio || 1, Math.max(innerWidth, innerHeight), 3840)
    try {
      return await this.quality.withUltraCapture(async () => {
        this.renderer.setPixelRatio(targetRatio)
        // WebGL links on the first visible draw. Batch WebGPU pipelines before settling.
        const batch = this.backend === 'webgpu' ? CoveredPipelines.forRenderer(this.renderer, this.scene) : null
        if (this.systems) for (const system of this.systems) system.prepareClimb?.()
        if (batch) {
          batch.run(true, () => this.drawWorldCapture(1))
          const ready = await withDeadline(batch.ready(), MANUAL_PREPARE_HARD_MS)
          if (!ready.ok || !ready.value) return null
        }
        // Temporal passes use the renderer's animation-frame serial. Settle their
        // targets on distinct browser frames without running the simulation loop.
        for (let frame = 0; frame < 4; frame++) {
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          if (!this.paused || this.holdDraws) return null
          this.drawWorldCapture(1)
        }
        await this.finishWorldFrame(new AbortController().signal, () => {}, false)
        if (!this.paused || this.holdDraws) return null
        if (this.renderer.getPixelRatio() !== targetRatio) this.renderer.setPixelRatio(targetRatio)
        return this.copyFrame(2, true)
      }, targetRatio)
    } finally {
      this.renderer.setPixelRatio(ratio)
      for (const system of this.systems) system.prepareClimb?.()
      this.redrawPaused()
    }
  }

  /**
   * The view as it stands, for a screenshot (src/ui/screenshot.ts): draw it with the camera
   * exactly where it is, through the same post chain, and copy the canvas into a new 2D canvas
   * in the same task. Neither backend keeps a drawn frame readable once the task ends (WebGL
   * without preserveDrawingBuffer, WebGPU once the frame is presented), so the copy is made
   * before returning. Nothing steps: no physics, no system update, the clock untouched.
   *
   * `full` draws at the device's own pixel ratio whatever Auto resolution chose for play, the
   * long side capped at `maxSide` so a phone is not asked for more memory than it has. The
   * render scale goes back in a finally, and one frame is drawn at the old size so the paused
   * view is not left blank. If the larger frame cannot be made, the frame is taken at the size
   * play uses. Only for the pause screen, where the loop is stopped and nothing is on time.
   * Null before the first frame or with a lost device.
   */
  snapshot(options: { full?: boolean; maxSide?: number } = {}): HTMLCanvasElement | null {
    if (this.holdDraws || !this.started || (this.renderer as unknown as GuardedRenderer)._isDeviceLost) return null
    const before = this.renderer.getPixelRatio()
    const target = options.full ? snapshotPixelRatio(before, devicePixelRatio || 1, Math.max(innerWidth, innerHeight), options.maxSide ?? 3840) : before
    if (target !== before) {
      try {
        this.renderer.setPixelRatio(target)
        // Twice: anything that blends with the frame before it settles at the new size.
        const copy = this.copyFrame(2, true)
        if (copy) return copy
      } catch (error) { console.warn('A full-size screenshot could not be made; taking it at the play size.', error) }
      finally {
        this.renderer.setPixelRatio(before)
        // The resize cleared the canvas; the loop is stopped, so draw the paused view again.
        try { this.drawWorldCapture(1) } catch { /* The copy below draws too. */ }
      }
    }
    return this.copyFrame(1)
  }
  /**
   * Draw `draws` frames and copy the last into a new 2D canvas, all in this task. `verify` reads
   * one pixel back: a 2D canvas too large for the device draws nothing and says nothing.
   */
  private copyFrame(draws: number, verify = false): HTMLCanvasElement | null {
    const { width, height } = this.canvas
    if (!width || !height) return null
    const copy = document.createElement('canvas'); copy.width = width; copy.height = height
    const context = copy.getContext('2d', { willReadFrequently: true }); if (!context) return null
    let drawn = false
    const draw = () => { drawn = this.drawWorldCapture(draws) }
    if (this.postChain?.withoutGlass) this.postChain.withoutGlass(draw)
    else draw()
    if (!drawn) return null
    context.drawImage(this.canvas, 0, 0)
    if (this.postChain?.withoutGlass && this.paused) this.redrawPaused()
    if (verify && context.getImageData(width >> 1, height >> 1, 1, 1).data[3] === 0) return null
    return copy
  }

  /** Repaint a user-paused interface after its layout or press changes.
   * Physics and the simulation clock stay stopped. */
  redrawPaused(): void {
    if (this.holdDraws || !this.started || !this.paused || document.hidden) return
    this.viewFit?.fit()
    this.drawWorldCapture(1)
  }

  // ---------------------------------------------------------------------------------------
  // Capture (?capture=1, tools/cinema.mjs, issue 535): the loop stepped from outside.
  // ---------------------------------------------------------------------------------------

  private captureLoop: {
    queued: FrameRequestCallback | null
    grabber: FrameGrabber | null
    grab: boolean
    jitter: readonly [number, number] | null
    drawn: boolean
    dtMs: number
    frameStart: boolean
    guard: (() => string | null) | null
    openGate: number | null
    unlisten: () => void
    lens: CaptureLens | null
    matte: (() => MatteSubject[]) | null
    matter: SubjectMatte | null
    lensView: LensView | null
  } | null = null
  /** Why the last capture ended, for the tool: 'ended' when endCapture was asked for. */
  captureEnded: string | null = null
  /**
   * Called once each time a capture ends, whatever ended it, after the page's clocks are back:
   * main.ts lets the bots' capture mode go (bots.choreo.release) so the two always end together.
   */
  onCaptureEnded: ((reason: string) => void) | null = null
  /** Objects a capture leaves out of the picture: gameplay markers that registered (hideInCapture). */
  private readonly captureHidden = new Set<THREE.Object3D>()
  /** Whether a capture leaves gameplay markers out of the picture. On unless a scene wants them. */
  captureHidesMarkers = true
  /** The frame grabber's module, loaded only when a capture begins (not in the first bundle). */
  private grabberModule: typeof import('./captureFrame') | null = null

  /** True while a capture owns the loop (beginCapture to endCapture). */
  get capturing(): boolean { return this.captureLoop !== null }

  /**
   * A gameplay marker (the hill's walls, the "it" marker, an aiming ring) that a capture should
   * leave out of the picture. Only hidden for a capture's own draws, never in play. Returns the
   * unregister. World fixtures named in CAPTURE_MARKER_NAMES (the spawn pads) need not register.
   */
  hideInCapture(object: THREE.Object3D): () => void {
    this.captureHidden.add(object)
    return () => { this.captureHidden.delete(object) }
  }

  private animation(): { start(): void; stop(): void; setContext(context: Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>): void } {
    return (this.renderer as unknown as { _animation: ReturnType<Game['animation']> })._animation
  }

  /**
   * Take the loop over for a capture. From here the game runs one frame per stepFrame and none
   * otherwise; performance.now and, inside stepped frames, Math.random follow the capture's
   * timeline (clock.ts). Needs ?capture=1 in the address, and a started, visible game.
   */
  async beginCapture(options: { epochMs?: number; seed?: string | number; guard?: () => string | null; openGate?: number | null } = {}): Promise<void> {
    if (!flashSwitches.capture) throw new Error('Capture needs ?capture=1 in the address')
    if (this.captureLoop || capturing()) throw new Error('A capture is already running')
    if (!this.started || this.paused || document.hidden) throw new Error('Capture needs a started game on a visible page')
    const refused = options.guard?.()
    if (refused) throw new Error(`Capture refused: ${refused}`)
    const gate = options.openGate ?? null
    if (gate !== null && !(Number.isFinite(gate) && gate > 0.1 && gate < 10)) throw new Error('openGate: the composed width over height, e.g. 16 / 9')
    this.grabberModule ??= await import('./captureFrame')
    if (this.captureLoop || capturing()) throw new Error('A capture is already running')
    const animation = this.animation()
    animation.stop()
    const onHidden = () => { if (document.hidden) this.pause() }
    const onLeave = () => this.endCapture('the page was closed')
    document.addEventListener('visibilitychange', onHidden)
    addEventListener('pagehide', onLeave)
    const loop = this.captureLoop = {
      queued: null as FrameRequestCallback | null, grabber: null, grab: false, jitter: null, drawn: false, dtMs: 0, frameStart: true,
      guard: options.guard ?? null, openGate: gate, lens: null, matte: null, matter: null, lensView: null,
      unlisten: () => { document.removeEventListener('visibilitychange', onHidden); removeEventListener('pagehide', onLeave) },
    }
    this.captureEnded = null
    animation.setContext({
      requestAnimationFrame: (callback: FrameRequestCallback) => { loop.queued = callback; return 1 },
      cancelAnimationFrame: () => { loop.queued = null },
    })
    beginCaptureClock({ epochMs: options.epochMs ?? CAPTURE_EPOCH_MS, seed: options.seed ?? 'mira' })
    this.last = performance.now()
    this.lastRafTime = 0
    this.framePacer.reset()
    this.accumulator = 0; this.updateDt = 0; this.renderDt = 0
    const next = (value: number, step: number) => Math.max(step, Math.ceil((value + 1) / step) * step)
    const startS = next(this.time, CAPTURE_START_S)
    this.time = startS
    this.tick = next(this.tick, Math.round(CAPTURE_START_S / FIXED_DT))
    this.frames = next(this.frames, CAPTURE_START_S * 60)
    const nodeFrame = (this.renderer as unknown as { _nodes?: { nodeFrame?: { time: number; lastTime?: number; frameId: number } } })._nodes?.nodeFrame
    if (nodeFrame) {
      nodeFrame.time = startS
      nodeFrame.lastTime = performance.now()
      nodeFrame.frameId = next(nodeFrame.frameId, CAPTURE_START_S * 60)
    }
    this.postChain?.restartHistory?.()
  }

  /**
   * One frame of a capture: advance capture clock by `dtMs`, step fixed physics, update systems,
   * and draw once without interface glass or registered gameplay markers.
   */
  stepFrame(dtMs: number, options: { grab?: boolean; jitter?: readonly [number, number]; frameStart?: boolean; lens?: CaptureLens; matte?: () => MatteSubject[] } = {}): boolean {
    const loop = this.captureLoop
    if (!loop) throw new Error(`No capture is running${this.captureEnded ? ` (it ended: ${this.captureEnded})` : ' (game.beginCapture)'}`)
    const refused = loop.guard?.()
    if (refused) { this.endCapture(refused); throw new Error(`Capture ended: ${refused}`) }
    loop.grab = options.grab === true; loop.jitter = options.jitter ?? null; loop.drawn = false
    loop.lens = options.lens ?? null; loop.matte = options.matte ?? null
    loop.frameStart = options.frameStart !== false
    loop.dtMs = dtMs
    enterCaptureStep()
    try {
      advanceCaptureClock(dtMs)
      const update = loop.queued
      loop.queued = null
      if (update) update(performance.now())
      else this.animation().start()
    } catch (error) {
      this.endCapture(`a frame failed: ${error instanceof Error ? error.message : String(error)}`)
      throw error
    } finally {
      leaveCaptureStep()
      loop.grab = false; loop.jitter = null; loop.lens = null; loop.matte = null
    }
    return loop.drawn
  }

  /** A capture's draw (step, captureFrame): glass and markers out, jitter in, then the grab. */
  private captureDraw(frameMs: number): void {
    const loop = this.captureLoop!
    const camera = this.camera
    const hidden: THREE.Object3D[] = []
    if (this.captureHidesMarkers) {
      const hide = (object: THREE.Object3D) => { if (object.visible) { object.visible = false; hidden.push(object) } }
      for (const object of this.captureHidden) hide(object)
      for (let i = 0; i < CAPTURE_MARKER_NAMES.length; i++) for (const object of this.scene.getObjectsByProperty('name', CAPTURE_MARKER_NAMES[i])) hide(object)
    }
    const zoom = loop.openGate ? Math.min(1, camera.aspect / loop.openGate) : 1
    const zoomBefore = camera.zoom
    if (zoom !== zoomBefore) { camera.zoom = zoom; camera.updateProjectionMatrix() }
    const lens = loop.lens && !camera.view?.enabled ? this.grabberModule!.applyLens(camera, loop.lens, this.canvas.width, this.canvas.height) : null
    loop.lensView = lens
    const jitter = (loop.jitter || lens) && !camera.view?.enabled ? [(loop.jitter?.[0] ?? 0) + (lens?.offsetX ?? 0), (loop.jitter?.[1] ?? 0) + (lens?.offsetY ?? 0)] : null
    if (jitter) { const { width, height } = this.canvas; camera.setViewOffset(width, height, jitter[0], jitter[1], width, height) }
    const draw = () => this.drawPresentedWorld(frameMs)
    try {
      if (this.postChain?.withoutGlass) this.postChain.withoutGlass(draw)
      else draw()
      loop.drawn = true
      if (loop.grab) (loop.grabber ??= this.grabberModule!.frameGrabber(this.canvas, (this.renderer.backend as { device?: GPUDevice }).device)).add()
      if (loop.matte) {
        if (jitter) camera.clearViewOffset()
        lens?.restore()
        ;(loop.matter ??= new this.grabberModule!.SubjectMatte(this.renderer)).render(this.scene, camera, loop.matte())
      }
    } finally {
      lens?.restore()
      if (jitter) camera.clearViewOffset()
      if (zoom !== zoomBefore) { camera.zoom = zoomBefore; camera.updateProjectionMatrix() }
      for (let i = 0; i < hidden.length; i++) hidden[i].visible = true
    }
  }

  /**
   * The canvas's pixels, without the page or the interface glass, at the drawing-buffer size:
   * the average of every frame stepFrame grabbed since the last call, or the current view drawn once.
   */
  async captureFrame(format: 'rgba' | 'rgb' = 'rgba'): Promise<CapturedFrame> {
    const loop = this.captureLoop
    if (!loop) throw new Error(`No capture is running${this.captureEnded ? ` (it ended: ${this.captureEnded})` : ' (game.beginCapture)'}`)
    try {
      if (!loop.grabber?.samples) {
        loop.grab = true
        enterCaptureStep()
        try {
          runGuarded(this.renderer as unknown as GuardedRenderer, () => {
            const clock = (this.renderer as unknown as { _nodes?: { nodeFrame?: { frameId: number } } })._nodes?.nodeFrame
            if (clock) clock.frameId++
            this.captureDraw(16)
          })
        } finally { loop.grab = false; leaveCaptureStep() }
        if (!loop.grabber?.samples) throw new Error('The frame could not be drawn (lost device?)')
      }
      return await loop.grabber.read(format)
    } catch (error) {
      this.endCapture(`reading a frame failed: ${error instanceof Error ? error.message : String(error)}`)
      throw error
    }
  }

  /** Issue 619: the subject matte drawn by the last stepFrame given `matte`. */
  async captureMatte(): Promise<MatteFrame> {
    const matter = this.captureLoop?.matter
    if (!matter) throw new Error('No matte has been drawn (stepFrame with matte)')
    return matter.read()
  }

  /** Issue 619: what the lens did in the capture's last draw (focal length, pupil, focus, blur), or null. */
  get captureLensView(): Omit<LensView, 'restore'> | null {
    const v = this.captureLoop?.lensView
    return v ? { offsetX: v.offsetX, offsetY: v.offsetY, focalMm: v.focalMm, pupilM: v.pupilM, focusM: v.focusM, infinityBlurPx: v.infinityBlurPx } : null
  }

  /** Give the loop back to the browser's frames and the page its own clocks. Safe to call twice. */
  endCapture(reason = 'ended', restart = true): void {
    const loop = this.captureLoop
    if (!loop) return
    this.captureLoop = null
    this.captureEnded = reason
    this.captureTake = null
    loop.unlisten()
    endCaptureClock()
    try { loop.grabber?.dispose(); loop.matter?.dispose() } catch { /* The clocks are back; nothing else to restore. */ }
    const animation = this.animation()
    animation.stop()
    animation.setContext(self)
    this.last = performance.now()
    this.lastRafTime = 0
    this.framePacer.reset()
    this.accumulator = 0
    if (restart && !this.paused) animation.start()
    try { this.onCaptureEnded?.(reason) } catch (error) { console.error('Ending capture', error) }
  }

  // Only a presented world frame selects the diagnostic source. Covered preparation
  // may draw another graph, and switching chains can precede the next actual draw.
  private presentedWorldSurface: { readonly width: number; readonly height: number } | null = null
  private drawPresentedWorld(frameMs: number): void {
    drawFrame(this.renderer, this.scene, this.camera, this.postChain, frameMs)
    if (!this.postChain) renderRideHullDirectFallback(this.renderer, this.scene, this.camera)
    this.presentedWorldSurface = this.postChain?.drawnSceneTarget?.() ?? this.canvas
  }

  // A quality change can shrink the previous target to 1 × 1 while its last
  // picture is still presented. Keep that size until the replacement is drawn.
  private holdPresentedWorldSize(): void {
    const surface = this.presentedWorldSurface
    if (surface) this.presentedWorldSurface = { width: surface.width, height: surface.height }
  }

  diagnosticRenderSize() {
    const available = this.renderer && !(this.renderer as unknown as GuardedRenderer)._isDeviceLost
    const visible = available && !this.isPreEntry?.() && !this.canvasHidden && this.view() !== 'covered'
    return { canvas: available ? this.canvas : null, scene: visible ? this.presentedWorldSurface : null }
  }

  private drawWorldCapture(draws: number): boolean {
    let drawn = false
    runGuarded(this.renderer as unknown as GuardedRenderer, () => {
      for (const system of this.systems) system.prepareWorldCapture?.()
      // pause() stops Three's animation bookkeeping too. Invalidate per-frame
      // pass caches without advancing shader time, physics or the camera (#796).
      type NodeFrameClock = { frameId: number; time?: number; deltaTime?: number; lastTime?: number; update?: () => void }
      const clock = (this.renderer as unknown as { _nodes?: { nodeFrame?: NodeFrameClock } })._nodes?.nodeFrame
      const freezeClock = Boolean(this.paused && clock)
      const savedTime = freezeClock ? clock!.time : undefined
      const savedDelta = freezeClock ? clock!.deltaTime : undefined
      const savedUpdate = freezeClock ? clock!.update : undefined
      if (freezeClock && clock) {
        clock.update = () => {
          clock.frameId++
          clock.deltaTime = 0
          clock.lastTime = performance.now()
          if (savedTime !== undefined) clock.time = savedTime
        }
      }
      try {
        for (let i = 0; i < draws; i++) {
          if (this.paused && clock) clock.frameId++
          this.drawPresentedWorld(16)
        }
      } finally {
        if (this.paused) {
          // Three's render()/compute() unconditionally calls _animation.start(), which would leave
          // a 60 Hz rAF ticking nodeFrame.update() throughout pause and Ultra Shot (#796).
          ;(this.renderer as unknown as { _animation?: { stop?: () => void } })._animation?.stop?.()
        }
        if (freezeClock && clock) {
          if (savedUpdate !== undefined) clock.update = savedUpdate
          else delete clock.update
          if (savedTime !== undefined) clock.time = savedTime
          if (savedDelta !== undefined) clock.deltaTime = savedDelta
          clock.lastTime = performance.now()
        }
      }
      drawn = true
    })
    return drawn
  }

  /** Frames the loop has run since start, drawn or not. Stands still while paused. */
  frames = 0
  /** Unclamped wall duration of the latest frame, ms (used by BotPacer to filter stalls). */
  lastFrameMs = 0

  /**
   * One animation frame, inside the device-loss guard (deviceLoss.ts runGuarded): once the
   * renderer is lost the world still steps (the room and other players go on) but nothing is
   * drawn and no frame's work can throw a dead device's errors into the page.
   */
  private currentRafTime: number | undefined = undefined
  private readonly stepBound = () => this.step(this.currentRafTime)

  private frame(rafTime?: DOMHighResTimeStamp): void {
    if (this.coveredTickSkipped(rafTime)) {
      this.stepLobbyTick()
      return
    }
    this.currentRafTime = rafTime
    try { runGuarded(this.renderer as unknown as GuardedRenderer, this.stepBound) }
    finally { this.currentRafTime = undefined; longFrames.finish(performance.now()) }
  }

  /**
   * Run lightweight audio and lobby-UI ticks (~15 Hz) while pre-entry defers world physics and
   * WebGPU draws (#505), keeping the adaptive lobby score scheduled well inside its 0.35 s
   * lookahead without running Rapier or scene rendering.
   */
  private stepLobbyTick(): void {
    if (this.paused) return
    const deferLobby = this.view() === 'covered' && !!this.isPreEntry?.() && !lobbyWorldPreload.value
    if (!deferLobby) return
    // coveredTickSkipped() bypasses step() throughout pre-entry deferLobby, so clear the startup
    // load flag and hide the unseen world canvas here just as 3a858055b intended (#745).
    if (this.quality?.isLoading) this.quality.finishLobbyLoad?.()
    if (this.canvas) this.setCanvasHidden(true)
    if (!this.lobbyUpdateSystems.length) return
    const now = performance.now()
    const elapsed = this.lastLobbyTick > 0 ? now - this.lastLobbyTick : 66
    if (elapsed < 66) return
    this.lastLobbyTick = now
    const dt = Math.min(0.25, elapsed * 0.001)
    const list = this.lobbyUpdateSystems
    for (let i = 0; i < list.length; i++) list[i].lobbyUpdate!(dt)
  }

  /**
   * Behind the opaque galaxy the loop ticks about 30 times a second (renderOptions.ts,
   * COVERED_TICK_MS), not once per animation frame: the time is left on the clock, so the next
   * tick's accumulator takes the fixed physics steps that were due. Startup is excepted until its
   * three world draws are done and the level has loaded, and so is a pending asynchronous
   * pipeline request (requestStartupPipelines), which wants its answer read at full rate.
   */
  /** Optional hook telling Game that the player has not yet entered a world (pre-entry lobby). */
  isPreEntry?: () => boolean

  private coveredTickSkipped(rafTime?: DOMHighResTimeStamp): boolean {
    // The galaxy owns the moving picture throughout a held flight, even though its
    // descent class normally means the world is visible. Cold startup must also wait
    // unless world shader compilation is deferred to first world entry.
    const deferLobby = this.view() === 'covered' && !!this.isPreEntry?.() && !lobbyWorldPreload.value
    if (!this.holdDraws && !deferLobby && (this.view() !== 'covered' || this.startupFrames < 3 || this.quality.isLoading || this.startupWarm)) return false
    const now = rafTime !== undefined && Number.isFinite(rafTime) && rafTime > 0 ? rafTime : performance.now()
    const elapsed = Math.max(0, now - this.last)
    // Before first world entry nobody sees or shares this world: while the galaxy lobby covers
    // the screen, skip simulation ticks completely so Rapier WASM never stalls lobby drag frames.
    // During held flights (`holdDraws` with `view === 'lobby'`), keep 5 Hz pacing.
    if (this.isPreEntry?.()) return deferLobby ? true : elapsed < 200
    return !coveredTickDue(elapsed, flashSwitches.frameCap30 ? 30 : frameCapMs())
  }

  private traceSystems(list: System[], hook: 'fixedUpdate' | 'postPhysics' | 'update' | 'renderUpdate' | 'prepareWorldDraw',
    dt: number, alpha: number, profile: FrameProfiler | null) {
    for (let i = 0; i < list.length; i++) {
      const system = list[i], label = this.traceLabels.get(system)!
      const start = performance.now()
      if (profile && hook !== 'prepareWorldDraw') profile.run(label.singleton, hook, dt, alpha)
      else system[hook]?.call(system, dt, alpha)
      const end = performance.now()
      if (end - start > 2) longFrames.recordSpan(label.name, start, end)
    }
  }

  private sampleVsyncMs(paceNow: number): number {
    if (this.lastRafTime > 0) {
      const delta = paceNow - this.lastRafTime
      if (delta >= 3 && delta <= 40) {
        this.vsyncRing[this.vsyncIndex] = delta
        this.vsyncIndex = (this.vsyncIndex + 1) % this.vsyncRing.length
        if (this.vsyncCount < this.vsyncRing.length) this.vsyncCount++
        if (this.vsyncCount >= 3) {
          const n = this.vsyncCount
          for (let i = 0; i < n; i++) this.vsyncScratch[i] = this.vsyncRing[i]
          for (let i = 1; i < n; i++) {
            const v = this.vsyncScratch[i]
            let j = i - 1
            while (j >= 0 && this.vsyncScratch[j] > v) { this.vsyncScratch[j + 1] = this.vsyncScratch[j]; j-- }
            this.vsyncScratch[j + 1] = v
          }
          this.liveVsyncMs = snapVsyncMs(this.vsyncScratch[n >> 1])
        }
      }
    }
    this.lastRafTime = paceNow
    return this.liveVsyncMs
  }

  private step(rafTime?: DOMHighResTimeStamp): void {
    const now = performance.now()
    const paceNow = rafTime !== undefined && Number.isFinite(rafTime) && rafTime > 0 ? rafTime : now
    const vsyncMs = this.sampleVsyncMs(paceNow)
    this.frames++
    longFrames.begin(now, this.frames, this.backend, this.quality.governor.level, this.vehicleKind())
    if (this.loopStart) { recordStartupPhase('game.start to first animation frame', this.loopStart); this.loopStart = 0 }
    const frameMs = this.captureLoop ? this.captureLoop.dtMs : (paceNow > this.last ? paceNow - this.last : Math.max(0, now - this.last))
    this.lastFrameMs = frameMs
    const frameDt = Math.min(0.25, frameMs * 0.001)
    this.last = this.captureLoop ? now : paceNow

    this.input.poll()

    const profile = this.profiler.meter || this.profiler.panel ? this.profiler : null
    profile?.begin()
    const physicsStart = performance.now()
    this.accumulator += frameDt
    let steps = 0
    const due = this.captureLoop ? FIXED_DT - CAPTURE_STEP_SLACK : FIXED_DT
    while (this.accumulator >= due && steps < MAX_STEPS_PER_FRAME) {
      if (longFrames.tracing) this.traceSystems(this.fixedSystems, 'fixedUpdate', FIXED_DT, 0, profile)
      else if (profile) profile.run(this.fixedSystems, 'fixedUpdate', FIXED_DT)
      else {
        const list = this.fixedSystems
        for (let i = 0; i < list.length; i++) list[i].fixedUpdate!(FIXED_DT)
      }
      const physicsStep = longFrames.start()
      const stepStart = profile ? performance.now() : 0
      stepPhysicsWorld(this.world)
      this.captureTake?.afterPhysics()
      if (profile) profile.add(Phase.Physics, performance.now() - stepStart)
      longFrames.end('Physics step', physicsStep)
      if (longFrames.tracing) this.traceSystems(this.postPhysicsSystems, 'postPhysics', FIXED_DT, 0, profile)
      else if (profile) profile.run(this.postPhysicsSystems, 'postPhysics', FIXED_DT)
      else {
        const list = this.postPhysicsSystems
        for (let i = 0; i < list.length; i++) list[i].postPhysics!(FIXED_DT)
      }
      this.accumulator = Math.max(0, this.accumulator - FIXED_DT)
      this.time += FIXED_DT
      this.tick++
      steps++
    }
    // Drop time we could not simulate, so a slow frame does not cause a spiral.
    if (steps === MAX_STEPS_PER_FRAME) this.accumulator = 0

    const afterPhysics = performance.now()
    this.pendingPhysicsMs += afterPhysics - physicsStart
    const alpha = this.accumulator * INV_FIXED_DT
    const view = this.view()
    const capHz = flashSwitches.frameCap30 ? 30 : frameCapHz()
    setNativeFrameRate(capHz)
    const pacing = capHz > 0 && !this.captureLoop && (view === 'playing' || view === 'lobby')
    const sinceDraw = this.lastDraw > 0 ? Math.max(0, paceNow - this.lastDraw) : frameMs
    const capped = pacing && (flashSwitches.frameCap30 ? sinceDraw < 30 : !this.framePacer.due(paceNow, capHz, vsyncMs))
    const updateStart = afterPhysics
    this.updateDt += frameDt
    if (!capped) {
      const stepUpdateDt = Math.min(0.1, this.updateDt)
      this.updateDt = 0
      if (longFrames.tracing) this.traceSystems(this.updateSystems, 'update', stepUpdateDt, alpha, profile)
      else if (profile) profile.run(this.updateSystems, 'update', stepUpdateDt, alpha)
      else {
        const list = this.updateSystems
        for (let i = 0; i < list.length; i++) list[i].update!(stepUpdateDt, alpha)
      }
    }
    const renderStart = performance.now()
    // Startup needs real world draws. Once ready, the opaque galaxy can run the
    // simulation without linking newly arrived vehicles in an invisible world draw.
    // Descent and explicit captures submit their own draws.
    longFrames.end('System updates', updateStart)
    this.lossRecorder?.frame()
    longFrames.renderContext(view, this.scene.userData.playerVehicleCache?.current)
    // A lost device draws nothing: no render, no buffer, no pipeline (see frame()).
    // ?presentHold=1 (flashSwitches.ts): no new frame, and so no new canvas texture, while the
    // previous frame's GPU work is unfinished. WebKit before 326465@main could hand back a canvas
    // surface still on screen once frames queued up behind the GPU; one frame in flight keeps
    // the surface drawn into two frames behind the one shown.
    const held = flashSwitches.presentHold && this.gpuBusy && view === 'playing'
    if (held) this.presentHeldFrames++
    const deferLobby = view === 'covered' && !!this.isPreEntry?.() && !lobbyWorldPreload.value
    if (deferLobby && this.quality.isLoading) this.quality.finishLobbyLoad?.()
    let draw = !held && !capped && !this.applyingQuality && !(this.renderer as unknown as GuardedRenderer)._isDeviceLost && this.worldDrawDue(view)
    // Hide the underlying world canvas once the opaque galaxy fully covers it and startup draws
    // have settled (or while world shader compilation is deferred to first entry), so the browser
    // compositor stops blending an unseen WebGPU layer every frame.
    this.setCanvasHidden(this.holdDraws || deferLobby || (view === 'covered' && !draw && this.startupFrames >= 3 && !this.quality.isLoading && !this.startupWarm && !this.applyingQuality))
    // The first startup draw behind the opaque galaxy is a request for its pipelines, not a draw:
    // the draws follow once they are built (requestStartupPipelines, worldDrawDue). A single
    // catch-up pass runs right before frame 1 in case systems activated new materials during
    // the async build window (water effects, shadows, sprites), keeping frame 1 free of sync stalls.
    let requested = false
    if (draw && this.startupFrames === 0 && view === 'covered' && !this.startupWarm && this.startupWarmPasses < 2) {
      this.startupWarm = this.requestStartupPipelines(frameMs, alpha, this.startupWarmPasses > 0 ? 'catch-up' : 'world')
      requested = this.startupWarm !== null
      if (requested) draw = false
      else this.startupWarmPasses = 2
    }
    if (lobbyVehiclePreload.value && view === 'covered' && !this.holdDraws &&
        !this.lobbyWarm?.pending && !this.lobbyWarm?.finished) {
      this.requestStartupPipelines(frameMs, alpha, 'vehicles')
    }
    this.renderDt += frameDt
    if (draw) {
      const drawDt = Math.min(0.1, this.renderDt)
      this.renderDt = 0
      if (longFrames.tracing) this.traceSystems(this.renderUpdateSystems, 'renderUpdate', drawDt, alpha, profile)
      else if (profile) profile.run(this.renderUpdateSystems, 'renderUpdate', drawDt, alpha)
      else {
        const list = this.renderUpdateSystems
        for (let i = 0; i < list.length; i++) list[i].renderUpdate!(drawDt, alpha)
      }
      // Before drawing: a size that changed without a usable resize event is applied here, and a
      // render scale the governor chose last frame (QualityController.deferPixelRatio).
      this.quality.takePixelRatio()
      this.viewFit?.fit()
      const watchingDraw = startupTiming.firstWorldFrameMs === undefined ||
        (view === 'playing' && startupTiming.playRequestMs !== undefined && startupTiming.firstPlayableFrameMs === undefined)
      const previousDraws = watchingDraw ? this.renderer.info.render.drawCalls : 0
      const prepList = this.prepareWorldDrawSystems
      if (longFrames.tracing) this.traceSystems(prepList, 'prepareWorldDraw', 0, 0, null)
      else for (let i = 0; i < prepList.length; i++) prepList[i].prepareWorldDraw!()
      const probing = view === 'playing' ? this.frameProbe : null
      probing?.beforeDraw()
      if (this.captureLoop) this.captureDraw(frameMs)
      else if (profile) {
        const gpu = profile.startGpu(this.renderer, now)
        const submit = performance.now()
        try { this.drawPresentedWorld(frameMs) }
        finally {
          profile.add(Phase.Render, performance.now() - submit)
          if (gpu) profile.finishGpu(this.renderer)
        }
      } else this.drawPresentedWorld(frameMs)
      probing?.afterDraw()
      if (flashSwitches.presentHold) {
        const queue = (this.renderer.backend as { device?: GPUDevice }).device?.queue
        if (queue) { this.gpuBusy = true; void queue.onSubmittedWorkDone().then(() => { this.gpuBusy = false }, () => { this.gpuBusy = false }) }
      }
      // Meshes dropped by a rebuild leave the renderer once their replacements have drawn.
      freeRetired(this.renderer as unknown as RetireRenderer)
      // In the same task as the draw, so the probe sees what is about to be presented.
      this.blankFrames?.afterDraw()
      if (view === 'playing') this.rememberVehicleLevel(this.quality.governor.level)
      longFrames.end('Render submission', renderStart)
      this.lastDraw = paceNow; this.draws++
      if (pacing && !flashSwitches.frameCap30) this.framePacer.drawn(paceNow, capHz, vsyncMs)
      else this.framePacer.reset()
      // A render invocation without draw calls (or an earlier covered draw) is not this frame.
      if (watchingDraw && this.renderer.info.render.drawCalls > previousDraws) recordStartupGameDraw(view === 'playing')
    }
    // The three startup frames are drawn frames: the pipeline request and the frames that wait
    // for it (worldDrawDue) are not among them, so the sky capture and the rest still get theirs.
    if (draw && this.startupFrames < 3) this.recordStartupFrame(updateStart, renderStart)
    // Under the frame-rate cap the loop still ticks at the display's rate and draws on every
    // other tick (every fourth at 30 on 120 Hz): the frame that is averaged, shown and judged is
    // the interval between draws, and a tick that drew nothing judges nothing. Otherwise the
    // governor would read a 60 cap on a 120 Hz phone as twice the headroom and climb into heat.
    const judged = !pacing || draw, judgedMs = pacing ? sinceDraw : frameMs
    const metrics = this.performance
    if (judged) {
      metrics.physicsMs = this.pendingPhysicsMs
      this.pendingPhysicsMs = 0
      if (judgedMs > 0) {
        this.averageFrameMs += (judgedMs - this.averageFrameMs) * 0.1
        this.fps = 1000 / this.averageFrameMs
        // A paced tick that drew nothing leaves the last judged frame in place for whoever reads it.
        metrics.fps = this.fps; metrics.frameMs = judgedMs
      }
    }
    metrics.draws = this.draws
    metrics.paced = pacing
    // A pipeline request's frame drew nothing of the world (texture generators may have run): the
    // load finishes, and the first frame is timed, at the first real draw.
    metrics.drawCalls = requested ? 0 : this.renderer.info.render.drawCalls
    metrics.triangles = this.renderer.info.render.triangles
    // Read-only look at the renderer's own pipeline cache, as recordStartupFrame does once.
    const pipelines = this.pipelineCounter.scan((this.renderer as unknown as { _pipelines?: { caches?: Map<unknown, object> } })._pipelines?.caches)
    metrics.pipelinesLive = pipelines?.live ?? null
    metrics.pipelinesFresh = pipelines?.fresh ?? null
    metrics.intervalForeground = longFrames.lastIntervalForeground
    const heap = longFrames.tracing ? (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize : undefined
    longFrames.resources(this.scene.userData.skyEnvironment?.captures ?? null, this.renderer.getPixelRatio(),
      this.postChain ? this.postChain.activeGraphKey ?? null : 'off', metrics.pipelinesFresh, heap ?? null)
    if (draw && longFrames.tracing) longFrames.probeQueue((this.renderer.backend as { device?: GPUDevice }).device?.queue)
    if (metrics.firstFrameMs === null && metrics.drawCalls > 0) metrics.firstFrameMs = performance.now()
    // Frames in the lobby say how the lobby runs, not how the game will: only play is judged.
    if (!this.holdDraws && !this.applyingQuality && judged) {
      // A pending climb to High or below is not applied on one covered frame: Game takes it as a job
      // in slices (takeCoveredClimb). A climb to Cinematic or Ultra is applied on the covered frame
      // by frame() and prepared in one draw just after, as in v26.11.2204 (see SLICED_CLIMB_TOP for
      // why). The climb back in play to a level just dropped from (canClimbVisible) still happens
      // inside frame(): its pipelines are alive.
      const sliced = slicedClimbTo(this.quality.governor.pendingLevel)
      const before = this.quality.governor.level
      this.quality.holdPendingClimb = sliced
      this.quality.deferPixelRatio = true
      this.quality.frame(metrics, view === 'playing')
      const lost = (this.renderer as unknown as GuardedRenderer)._isDeviceLost
      const phoneCoveredHold = view === 'covered' && deviceClassSync() === 'phone'
      if (view !== 'playing' && !phoneCoveredHold && sliced && !this.climbJob && this.quality.pendingClimbReady() && !lost) this.climbJob = this.takeCoveredClimb()
      else if (view !== 'playing' && !phoneCoveredHold && !this.climbJob && this.quality.governor.level > before && this.quality.governor.level > SLICED_CLIMB_TOP && !lost) {
        // Cinematic or Ultra, just applied on this covered frame: its pipelines are built now, in
        // this frame, with the render scale it brings (the frame's last draw).
        this.quality.takePixelRatio(); this.viewFit?.fit()
        this.prepareClimbedLevel({ systems: true, fleet: true }, draw => draw())
      }
    }
    // Play asked for before the covered climb is done (Resume pressed early): the shell's veil
    // stands until it is, so the wait is a wait and never a frozen frame in play.
    if (!this.holdDraws && this.climbJob && view === 'playing' && !this.climbVeiled) {
      this.climbVeiled = true
      this.onCoveredClimb?.(this.climbLevel, this.climbJob)
      this.climbRun?.veilShown()
    }
  }

  /**
   * One extra draw of the scene at a level the governor has just climbed to, outside play. Meshes
   * hidden until something happens in play (the waterline under a surface) are drawn too, as a
   * manual change draws them under its veil: here there is no veil, so each is drawn shrunk to a
   * micrometre and placed behind the camera. Every triangle is clipped and no pixel is written,
   * while the pipeline is built for the real target (scale and position are not part of it; a
   * positive scale keeps the face winding). A mesh whose ancestor is hidden is left alone, so no
   * sibling is ever shown.
   */
  private prepareClimbedLevel(parts: {
    systems: boolean; fleet: boolean; standIns?: THREE.Mesh[]; only?: Set<THREE.Object3D>; units?: THREE.Object3D[]
    /** Vehicles already given stand-ins in this climb, and where newly made ones are collected. */
    done?: WeakSet<THREE.Object3D>; collect?: THREE.Mesh[]
  }, wrap: (draw: () => void) => void): void {
    const start = longFrames.start()
    longFrames.event('Climbed level preparation')
    const camera = this.camera
    const behind = camera.getWorldDirection(new THREE.Vector3()).multiplyScalar(-1000).add(camera.position)
    const moved: { mesh: THREE.Object3D; position: THREE.Vector3; scale: THREE.Vector3; culled: boolean }[] = []
    const drawRanges: SavedDrawRange[] = []
    const seenRanges = new Set<THREE.BufferGeometry>()
    const culled: THREE.Object3D[] = []
    // A share of the scene for this draw (see climbShares): the rest is hidden for its length.
    const unshared: THREE.Object3D[] = []
    if (parts.only) for (const unit of parts.units ?? this.scene.children) if (unit.visible && !parts.only.has(unit)) { unit.visible = false; unshared.push(unit) }
    const preparing = this.preparingWorld
    this.preparingWorld = true
    try {
      // Systems whose look depends on the level (particle octaves) switch now, not next update.
      if (parts.systems) for (const system of this.systems) system.prepareClimb?.()
      for (const system of this.systems) {
        for (const mesh of system.precompileQualityMeshes?.() ?? []) {
          exposePrecompileDrawRange(mesh, drawRanges, seenRanges)
          if (mesh.visible) continue
          let shown = true
          for (let o = mesh.parent; o && o !== this.scene; o = o.parent) if (!o.visible) { shown = false; break }
          if (!shown) continue
          moved.push({ mesh, position: mesh.position.clone(), scale: mesh.scale.clone(), culled: mesh.frustumCulled })
          mesh.visible = true; mesh.frustumCulled = false
          mesh.scale.setScalar(1e-6)
          if (mesh.parent) mesh.position.copy(mesh.parent.worldToLocal(behind.clone())); else mesh.position.copy(behind)
        }
      }
      for (const system of this.systems) system.prepareWorldDraw?.()
      // Culling off for this draw, as the covered entry draws: a caster outside every cascade (a bot
      // far away) would otherwise get its shadow pipeline only when it moves into one, in play.
      this.scene.traverse(o => { if (o.frustumCulled) { o.frustumCulled = false; culled.push(o) } })
      // Every bot's other shading sets, as stand-ins in this one render: the scene and shadow passes
      // draw once per animation frame, so a second draw for them would draw nothing new. Taken at
      // draw time, so the parked fleet (in the scene only inside its own draw) is included.
      const standIns = new THREE.Group()
      standIns.position.copy(behind); standIns.scale.setScalar(1e-6)
      const submit = () => {
        const made = parts.standIns ?? climbShowroomStandIns(this.scene, parts.done)
        if (!parts.standIns) parts.collect?.push(...made)
        for (const proxy of made) standIns.add(proxy)
        if (standIns.children.length) this.scene.add(standIns)
        try { wrap(() => drawFrame(this.renderer, this.scene, this.camera, this.postChain, 16)) }
        finally { standIns.removeFromParent(); standIns.clear() }
      }
      const fleet = parts.fleet ? this.systems.find(system => system.drawClimbFleet) : undefined
      if (fleet) fleet.drawClimbFleet!(submit); else submit()
    } finally {
      this.preparingWorld = preparing
      for (const o of culled) o.frustumCulled = true
      for (const m of moved) { m.mesh.visible = false; m.mesh.frustumCulled = m.culled; m.mesh.position.copy(m.position); m.mesh.scale.copy(m.scale) }
      restorePrecompileDrawRanges(drawRanges)
      for (const child of unshared) child.visible = true
      longFrames.end('Climbed level preparation', start)
    }
  }

  /** The covered climb in progress, if any (takeCoveredClimb). */
  private climbJob: Promise<void> | null = null
  /** The shell shows its "Applying <level>" veil when play resumes before a covered climb is done; set by the shell. */
  onCoveredClimb?: (level: QualityLevel, job: Promise<void>) => void
  private climbLevel: QualityLevel = 0
  private climbVeiled = false
  /** Where a covered climb's preparation draws its final composite, so the canvas keeps the last presented frame. */
  private climbHold: THREE.RenderTarget | null = null
  /** The veil's status line while a covered climb runs; set by the shell. */
  climbStatus?: (phase: string) => void
  /** Covered climbs taken and abandoned, the last one's time behind the veil and its longest slice (tools read these). */
  readonly climbStats = { taken: 0, abandoned: 0, lastMs: 0, longestSliceMs: 0, slices: [] as number[] }

  /**
   * The scene in shares of about equal mesh count, for a covered climb's draws: one draw per share
   * and frame spreads the node builds, object setup and pipeline requests. The units shared out are
   * the top-level objects and, inside one that carries a light, its children without lights (lights
   * are part of every material's build key, so whatever holds one is drawn in every share).
   */
  private climbShares(count: number): { units: THREE.Object3D[]; shares: Set<THREE.Object3D>[] } {
    const holdsLight = (o: THREE.Object3D) => { let light = false; o.traverse(x => { light ||= (x as THREE.Light).isLight === true }); return light }
    const meshes = (o: THREE.Object3D) => { let n = 0; o.traverse(x => { if ((x as THREE.Mesh).isMesh) n++ }); return n }
    const units: { unit: THREE.Object3D; weight: number }[] = []
    for (const child of this.scene.children) {
      if (!holdsLight(child)) { units.push({ unit: child, weight: meshes(child) }); continue }
      for (const inner of child.children) if (!holdsLight(inner)) units.push({ unit: inner, weight: meshes(inner) })
    }
    const total = units.reduce((n, u) => n + u.weight, 0), target = Math.max(1, total / count)
    const shares: Set<THREE.Object3D>[] = []
    let share = new Set<THREE.Object3D>(), weight = 0
    for (const { unit, weight: w } of units) {
      if (weight > 0 && weight + w > target && shares.length < count - 1) { shares.push(share); share = new Set(); weight = 0 }
      share.add(unit); weight += w
    }
    shares.push(share)
    return { units: units.map(u => u.unit), shares }
  }

  private climbRun: CoveredClimbRun | null = null
  private heldClimbRollback?: () => void

  private finishHeldClimb(): void {
    const restore = this.heldClimbRollback
    this.heldClimbRollback = undefined
    restore?.()
  }
  /** Stop a covered climb in progress (the world is rebuilt or left); its level goes back. */
  abortCoveredClimb(): void { this.climbRun?.abort() }

  private takeCoveredClimb(): Promise<void> {
    this.climbLevel = this.quality.governor.pendingLevel as QualityLevel
    this.climbVeiled = false
    return this.runCoveredClimb().catch(error => console.warn('Covered climb failed', error))
      .finally(() => { this.climbJob = null; this.climbVeiled = false })
  }

  /**
   * A level climb taken outside play (the menu open), in slices: the climb is applied, then the new
   * level is prepared as a manual change prepares it, through covered draws whose pipelines are
   * requested asynchronously (CoveredPipelines), one part per frame and, behind the menu, after
   * input has had its turn, so no single frame carries all of it. It is done only when the
   * pipelines are compiled (batch.ready()), a confirmation draw has submitted them, and the GPU has
   * finished that work (finishWorldFrame: onSubmittedWorkDone, or a WebGL 2 sync object).
   *
   * Where the world is visible behind the menu, the preparation composites off screen so the menu
   * shows a still picture; where the galaxy covers it, the preparation draws to the canvas. Play
   * asked for sooner waits behind the shell's "Applying" veil, and only then does a ceiling apply
   * (CoveredClimbRun): a climb not done CLIMB_VEIL_MS after the veil went up goes back to the level
   * it left and counts against that level (QualityGovernor.noteAbandon). A world rebuilt or left
   * mid-job stops it at its next step. One climb taken on a single out-of-play frame used to cost a
   * frame of up to half a second and, on WebGPU, a first frame in play of over a second.
   */
  private async runCoveredClimb(): Promise<void> {
    const q = this.quality, from = q.governor.level, start = performance.now()
    const run = this.climbRun = new CoveredClimbRun(CLIMB_VEIL_MS)
    const check = () => run.check()
    const frame = () => new Promise<void>((resolve, reject) => {
      if (run.signal.aborted) { reject(run.signal.reason); return }
      let rafId: number | undefined
      const onAbort = () => {
        if (rafId !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
        rafId = undefined
        reject(run.signal.reason)
      }
      run.signal.addEventListener('abort', onAbort, { once: true })
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        run.signal.removeEventListener('abort', onAbort)
        resolve()
      })
    })
    // Between slices: behind an open menu, after input has had its turn (idle callback), then the
    // next frame; behind the veil, the next frame.
    const next = async () => {
      if (!this.climbVeiled && typeof requestIdleCallback === 'function') {
        await new Promise<void>((resolve, reject) => {
          if (run.signal.aborted) { reject(run.signal.reason); return }
          let idleId: number | undefined
          const onAbort = () => {
            if (idleId !== undefined && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId)
            idleId = undefined
            reject(run.signal.reason)
          }
          run.signal.addEventListener('abort', onAbort, { once: true })
          idleId = requestIdleCallback(() => {
            idleId = undefined
            run.signal.removeEventListener('abort', onAbort)
            resolve()
          }, { timeout: 100 })
        })
        check()
      }
      await frame(); check()
    }
    const progress = (phase: string) => this.climbStatus?.(phase)
    const slices: number[] = []
    const slice = (work: () => void) => { const t = performance.now(); try { work() } finally { slices.push(performance.now() - t) } }
    let climbed = false, to = from
    const work = async () => {
      await frame(); check()
      if (!q.pendingClimbReady()) return
      this.holdPresentedWorldSize()
      this.applyingQuality = true
      slice(() => { climbed = q.takePendingClimb() !== null })
      if (!climbed) return
      to = q.governor.level
      longFrames.event('Covered climb')
      progress('Updating graphics settings')
      await frame(); await frame(); check() // systems adopt the new level in their own updates
      const batch = CoveredPipelines.forRenderer(this.renderer, this.scene)
      // The hold target carries the renderer's own MSAA sample count: with a render target set, three
      // takes the sample count from it (Renderer.currentSamples), so a target without samples made
      // the climb prepare 1-sample pipelines for levels that draw with 4 (Cinematic, Ultra).
      if (this.climbHold && this.climbHold.samples !== this.renderer.samples) { deferTextureDispose(this.climbHold); this.climbHold = null }
      const holdTarget = this.climbHold ??= new THREE.RenderTarget(4, 4, { samples: this.renderer.samples })
      // The last picture is held (the preparation draws composite off screen) only where the world
      // is visible behind the menu. Where the galaxy covers it, or the veil does, the preparation
      // draws to the canvas as a single-frame climb did, and the new render scale is applied now,
      // so the preparation draws reach the resized targets and the job's last frame finds nothing
      // new to set up (on WebGL 2 that last frame cost 1 to 2.5 s).
      const holding = () => this.view() === 'lobby'
      if (!holding()) { this.quality.takePixelRatio(); this.viewFit?.fit() }
      const draws = (discover: boolean) => (draw: () => void) => runGuarded(this.renderer as unknown as GuardedRenderer, () => {
        // Not marked covered: play draws through the glass graph at High and above, and a covered
        // draw takes the plain one, whose scene pass has another sample count. The preparation must
        // build the pipelines play will use.
        const target = this.renderer.getRenderTarget(), hold = holding() ? holdTarget : null
        if (hold) this.renderer.setRenderTarget(hold)
        try { if (batch) batch.run(discover, draw); else draw() }
        finally { if (hold) this.renderer.setRenderTarget(target) }
      })
      // One part per frame: the systems' own level changes, the bots' other shading sets (built
      // as stand-ins), then the draw that requests every pipeline.
      progress('Preparing visible surfaces')
      slice(() => { for (const system of this.systems) system.prepareClimb?.() })
      await next()
      // Each vehicle's stand-ins are made once per climb and drawn again by the confirmation: made a
      // second time, the first set would be released with pipelines nothing else holds.
      const standInsDone = new WeakSet<THREE.Object3D>()
      let standIns: THREE.Mesh[] = []
      slice(() => { standIns = climbShowroomStandIns(this.scene, standInsDone) })
      await next()
      // The scene in shares, one draw per frame, then the stand-ins on their own.
      const { units, shares } = this.climbShares(CLIMB_SHARES)
      // First an empty share: the post chain builds the new level's graph on its first draw.
      slice(() => this.prepareClimbedLevel({ systems: false, fleet: false, standIns: [], only: new Set(), units }, draws(true)))
      await next()
      for (const share of shares) {
        slice(() => this.prepareClimbedLevel({ systems: false, fleet: false, standIns: [], only: share, units }, draws(true)))
        await next()
      }
      // The stand-ins in groups too: a fleet's showroom sets are many new materials at once.
      const groups = Math.max(1, Math.min(CLIMB_SHARES, Math.ceil(standIns.length / 12)))
      for (let g = 0; g < groups; g++) {
        const part = standIns.filter((_, i) => i % groups === g)
        slice(() => this.prepareClimbedLevel({ systems: false, fleet: false, standIns: part, only: new Set(), units }, draws(true)))
        await next()
      }
      progress('Preparing vehicles')
      const fleetStandIns: THREE.Mesh[] = []
      slice(() => this.prepareClimbedLevel({ systems: false, fleet: true, done: standInsDone, collect: fleetStandIns }, draws(true)))
      await next()
      progress('Compiling graphics pipelines')
      if (batch && !await batch.ready()) console.warn('Covered climb: a graphics pipeline failed')
      check()
      progress('Drawing the new level')
      if (batch) slice(() => this.prepareClimbedLevel({ systems: false, fleet: true, standIns: [...standIns, ...fleetStandIns] }, draws(false)))
      await frame(); check()
      // The first presented frame at the new level: its render scale is applied with it (deferPixelRatio).
      slice(() => { this.quality.takePixelRatio(); this.viewFit?.fit(); this.drawPresentedWorld(16) })
      await this.finishWorldFrame(run.signal, check, false)
      check()
      this.quality?.markVehicleShadingWarmed?.(vehicleShading.value)
      // Ordinary frames behind the veil until no shader work is left, as a manual change ends.
      // Keep isApplyingQuality true through the settle frames so #719 diagnostics classify any
      // behind-the-veil shader work as covered rather than post-reveal.
      this.settlingQuality = true
      this.applyingQuality = false
      let clean = 0
      for (let i = 0; i < 12 && clean < 2; i++) {
        const before = shaderWorkCount()
        const beforeDraws = this.draws
        await frame(); check()
        if (!this.paused && this.draws === beforeDraws) continue
        clean = shaderWorkCount() === before ? clean + 1 : 0
      }
      this.settlingQuality = false
    }
    try {
      const outcome = await run.run(work)
      if (outcome === 'done') { if (climbed) this.climbStats.taken++ }
      else if (climbed) {
        // Out of time behind the veil counts against the level (backoff, then no more tries this
        // session); a world that went away, or a failure, only puts the level back.
        if (outcome === 'aborted' && this.holdDraws) {
          // Reapplying a preset runs terrain and vehicle listeners. Wait for the
          // cloud, unless another quality choice has already superseded this climb.
          this.heldClimbRollback = () => { if (q.governor.level === to) q.abandonClimb(from, to, false) }
        } else q.abandonClimb(from, to, outcome === 'veil')
        this.climbStats.abandoned++
        longFrames.event('Covered climb abandoned')
        console.warn('Covered climb abandoned:', outcome === 'veil' ? `not done ${CLIMB_VEIL_MS / 1000} s after the veil went up` : outcome === 'aborted' ? 'the world changed' : 'it failed')
      }
    } finally {
      run.abort()
      if (this.climbRun === run) this.climbRun = null
      this.applyingQuality = false
      this.settlingQuality = false
      Object.assign(this.climbStats, { lastMs: Math.round(performance.now() - start), slices: slices.map(Math.round), longestSliceMs: Math.round(Math.max(0, ...slices)) })
    }
  }

  private drawsHeld = false
  private drawHoldGeneration = 0
  /** The galaxy owns presentation until handoff. Only its explicit, covered precompile may draw. */
  get holdDraws(): boolean { return this.drawsHeld }
  set holdDraws(held: boolean) {
    if (this.drawsHeld === held) return
    this.drawsHeld = held
    this.setCanvasHidden(held)
    if (held) {
      this.drawHoldGeneration++
      this.lobbyWarm?.cancel()
      this.abortCoveredClimb()
    } else this.finishHeldClimb()
  }
  private applyingQuality = false
  private settlingQuality = false
  private preparingWorld = false
  /**
   * True while draws are made only to build shaders: a covered entry, a quality change behind its veil, a climb.
   * Environment draws the sun's shadow maps for these even with the sun down. A dark entry otherwise left every
   * caster's shadow shader to be built in play, as the light came back (#1046).
   */
  get preparingDraws(): boolean { return this.preparingWorld || this.applyingQuality }
  /** True while Game is applying or settling a quality change behind a covered veil. */
  get isApplyingQuality(): boolean { return this.applyingQuality || this.settlingQuality }
  /** Manual quality changes given up at MANUAL_PREPARE_HARD_MS (evidence and tests). */
  manualQualityFallbacks = 0

  private manualVehicleLevels = new WeakMap<object, number>()
  private incompleteEntryLevel?: QualityLevel

  private rememberVehicleLevel(level: QualityLevel): void {
    const actor = this.scene.userData.playerVehicleCache?.active
    if (!actor) return
    const previous = this.manualVehicleLevels.get(actor) ?? 0
    const levels = previous | (1 << level)
    if (levels !== previous) this.manualVehicleLevels.set(actor, levels)
    this.quality?.markVehicleShadingWarmed?.(vehicleShading.value)
  }

  manualQualityReady(level: QualityLevel): boolean {
    // Drawing the active vehicle after a timed-out entry says nothing about the
    // parked fleet. Prepare this preset under the veil when the player selects it.
    if (level === this.incompleteEntryLevel) return false
    const current = this.quality.getQualityState()
    if (Object.keys(current.overrides).length) return false
    if (level === current.level && current.easing === null) return true
    // Only skip the veil when shader-defining preset switches stay identical between levels
    // (real-time headlight SpotLights, vehicle shading tier, land/cloud shadows, cliff geology).
    if (Math.min(level, current.level) < 1 || Math.max(level, current.level) > 3 ||
        Math.abs(level - current.level) > 1) return false
    const fromPreset = presetFor(current.level)
    const toPreset = presetFor(level)
    for (const id of ['light.headlights', 'gfx.vehicleShading', 'light.landShadow', 'weather.cloudShadows', 'terrain.cliffGeologyDetail', 'sky.ionoLayers', 'sky.limbShafts'] as const) {
      if (fromPreset[id] !== toPreset[id]) return false
    }
    const actor = this.scene.userData.playerVehicleCache?.active
    if (actor && !((this.manualVehicleLevels.get(actor) ?? 0) & (1 << level))) return false
    return !!this.postChain?.hasRenderPreset?.(this.quality.renderPreset(level, false))
  }

  /** Whether applying the live post settings (or restoring the post rung when shed=0) would compile a cold graph. */
  postGraphNeedsBuild(shedOverride?: number): boolean {
    return !!this.postChain?.needsLiveBuild?.(shedOverride)
  }

  /** The caller installs the opaque veil before starting this operation. */
  async prepareManualQuality(apply: () => void, signal: AbortSignal, progress: (phase: string) => void = () => {},
    prepareGlass = false, onShadingTimeout?: () => void): Promise<void> {
    if (signal.aborted) return
    const stop = new AbortController()
    let release!: () => void
    const cancelled = new Promise<void>(resolve => { release = resolve })
    const cancel = () => { stop.abort(); release() }
    signal.addEventListener('abort', cancel, { once: true })
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    let applied = false
    // The level this change replaces, with the pin and settings that belong to it, for putting
    // back if the new one cannot be prepared.
    const restoreLevel = this.quality.holdLevel(apply)
    this.holdPresentedWorldSize()
    this.applyingQuality = true
    try {
      const prepare = async () => {
        await frame()
        await frame() // Give the browser a paint opportunity before changing the preset.
        stop.signal.throwIfAborted()
        applied = true
        apply()
        this.quality.takePixelRatio() // under the veil: the new scale at once
        this.quality.settleCoveredPostBudget()
        if (this.systems) for (const system of this.systems) system.prepareClimb?.(true)
        await frame()
        await frame() // Let normal system updates adopt the new geometry and effects.
        stop.signal.throwIfAborted()
        await this.warmVisibleQuality(stop.signal, progress, prepareGlass, !!onShadingTimeout)
        this.quality?.markVehicleShadingWarmed?.(vehicleShading.value)
        if (this.quality.governor.level === this.incompleteEntryLevel) this.incompleteEntryLevel = undefined
      }
      // MANUAL_PREPARE_SOFT_MS is a point to tell the player it is taking a while, not a cut-off:
      // stopping the warm there lowered the veil with looks unbuilt, to compile in view. The veil
      // stays until the preparation (and the pipelines its batch already requested) has finished,
      // up to MANUAL_PREPARE_HARD_MS; past that the level is not kept, and the previous one returns.
      const work = Promise.race([prepare(), cancelled])
      let result = await withDeadline(work, MANUAL_PREPARE_SOFT_MS)
      if (!result.ok && result.reason === 'timeout' && !signal.aborted) {
        console.warn('Manual graphics preparation passed', MANUAL_PREPARE_SOFT_MS, 'ms; still preparing')
        progress('Preparing graphics')
        result = await withDeadline(work, MANUAL_PREPARE_HARD_MS - MANUAL_PREPARE_SOFT_MS)
      }
      if (!result.ok && !signal.aborted) {
        console.warn('Manual graphics preparation', result.reason, onShadingTimeout ? '- vehicle shading' : applied ? '- returning to the previous level' : '')
        // Shading was written synchronously, even if the first two frames stalled.
        if ((applied || onShadingTimeout) && result.reason === 'timeout') {
          stop.abort()
          this.manualQualityFallbacks++
          if (onShadingTimeout) { onShadingTimeout(); return }
          // Only a level that changed is put back; the shell queues that behind its veil (Shell.ts
          // manualChange), where the previous level, live a moment ago, prepares at once. With no
          // level change (glass, a post effect, Auto) the veil lifts and every setting stays (#931).
          if (restoreLevel()) progress('Could not prepare this level: staying at the previous one')
        } else if (!applied) apply()
      }
    } finally {
      stop.abort()
      signal.removeEventListener('abort', cancel)
      this.applyingQuality = false
      this.settlingQuality = false
    }
  }

  private async warmVisibleQuality(signal: AbortSignal, progress: (phase: string) => void, prepareGlass: boolean,
    shadingOnly: boolean): Promise<void> {
    const frame = () => new Promise<void>((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return }
      let rafId: number | undefined
      const onAbort = () => {
        if (rafId !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId)
        rafId = undefined
        reject(signal.reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      rafId = requestAnimationFrame(() => {
        rafId = undefined
        signal.removeEventListener('abort', onAbort)
        resolve()
      })
    })
    const submit = () => {
      signal.throwIfAborted()
      const hidden: THREE.Object3D[] = []
      const drawRanges: SavedDrawRange[] = []
      const seenRanges = new Set<THREE.BufferGeometry>()
      try {
        for (const system of this.systems) {
          if (!system.precompileQualityMeshes) continue
          for (const mesh of system.precompileQualityMeshes()) {
            exposePrecompileDrawRange(mesh, drawRanges, seenRanges)
            for (let o: THREE.Object3D | null = mesh; o && o !== this.scene; o = o.parent) {
              if (!o.visible) { hidden.push(o); o.visible = true }
            }
          }
        }
        for (const system of this.systems) system.prepareWorldDraw?.()
        this.postChain?.setCovered?.(true)
        runGuarded(this.renderer as unknown as GuardedRenderer, () => {
          drawFrame(this.renderer, this.scene, this.camera, this.postChain, 16)
          if (!this.postChain) warmRideHullDirectFallback(this.renderer)
        })
      } finally {
        this.postChain?.setCovered?.(false)
        for (let i = hidden.length - 1; i >= 0; i--) hidden[i].visible = false
        restorePrecompileDrawRanges(drawRanges)
      }
    }
    progress('Preparing visible surfaces')
    await frame()
    signal.throwIfAborted()
    const batch = CoveredPipelines.forRenderer(this.renderer, this.scene)
    if (batch) {
      batch.run(true, submit)
      progress('Compiling graphics pipelines')
      await batch.ready()
      signal.throwIfAborted()
    }
    // A player enabling Liquid mid-drive missed entry's covered preset sweep.
    // Reserve the lower eligible presets before any automatic quality change can reveal them.
    const chain = this.postChain
    if (prepareGlass && chain?.warmCovered) {
      for (let level = this.quality.governor.level - 1; level >= 2; level--) {
        const preset = this.quality.renderPreset(level as QualityLevel, true)
        for (const target of [preset, { ...preset, shed: true }]) {
          signal.throwIfAborted()
          await chain.warmCovered({ yieldFrame: async () => { await frame(); signal.throwIfAborted() },
            draw: () => { if (batch) batch.run(true, submit); else submit() } }, target)
        }
      }
      if (batch) { await batch.ready(); signal.throwIfAborted() }
    }
    // Every look of every bot kind and every parked player vehicle at the new level. This draws
    // only what is on screen now: a look no bot shows at this moment (another detail level, another
    // paint), or a vehicle the player has not switched to yet, would otherwise build its pipelines
    // for the new level's passes (ambient occlusion, indirect light, a larger shadow tier, another
    // shading tier) when it first appears, in play.
    // Through the covered batch where the backend has one: each look's pipelines are requested
    // and compile in parallel (WebGPU, or WebGL with parallel shader compile), every pose in one
    // frame, then one wait for them all. One look a frame where it has not.
    for (const system of this.systems) {
      if (!system.warmClimbLooks) continue
      signal.throwIfAborted()
      progress('Preparing vehicles')
      // Only the bot reserve owns drawReliefFleet. Stage its full manual sweep and
      // confirm each pose with a fresh set for the selected shading tier.
      if (shadingOnly && batch && system.drawReliefFleet) {
        try {
          const complete = await warmCoveredFleet(warm => system.warmClimbLooks!(warm), new Set(), batch,
            async () => signal.throwIfAborted(), work => work, submit, () => undefined)
          signal.throwIfAborted()
          if (complete) continue
        } catch (error) {
          signal.throwIfAborted()
          console.warn('Grouped bot preparation failed, preparing individual poses', error)
          await batch.ready()
          signal.throwIfAborted()
        }
        // A missing owner or failed group must still get the ordinary individual draws.
      }
      await system.warmClimbLooks({
        draw: () => { if (batch) batch.run(true, submit); else submit() },
        yieldFrame: async () => { if (!batch) await frame(); signal.throwIfAborted() },
      })
      signal.throwIfAborted()
      if (batch) { await batch.ready(); signal.throwIfAborted() }
    }
    signal.throwIfAborted()
    progress('Drawing the new level')
    await frame()
    signal.throwIfAborted()
    submit()
    await this.finishWorldFrame(signal, () => signal.throwIfAborted(), false)
    signal.throwIfAborted()
    // Let the ordinary camera, governor and post chain present both temporal targets
    // behind the veil. A slow GPU drain can leave the camera far from its last draw.
    // Keep isApplyingQuality true through these settle frames so #719 classifies any
    // behind-the-veil shader work as covered until the veil lowers.
    this.settlingQuality = true
    this.applyingQuality = false
    let clean = 0
    for (let i = 0; i < 12 && clean < 2; i++) {
      const before = shaderWorkCount()
      const beforeDraws = this.draws
      await frame()
      signal.throwIfAborted()
      if (!this.paused && this.draws === beforeDraws) continue
      clean = shaderWorkCount() === before ? clean + 1 : 0
    }
    this.settlingQuality = false
  }

  /**
   * Build the shaders and pipelines for everything in the scene before play shows it, by
   * drawing two real frames through the post chain with culling off, so what the camera cannot
   * see yet (the far side, the view on the way down, the ground behind the vehicle) is built
   * too. three's compileAsync is not used: in r187 it built shared uniform bind groups for its
   * own render context, and materials it built read camera uniforms that never updated.
   */
  async precompile(progress?: (label: string) => void): Promise<void> {
    // Take over the lobby tap's early requests (#904). Its discovery must have left the scene and
    // the fleet's warm state before this warm-up starts its own; its pipelines keep compiling and
    // warmEntry waits for them beside its own batch.
    const early = this.tapPasses?.splice(0) ?? []
    let tapCut = false
    if (early.length) {
      for (const pass of early) pass.stop.abort()
      // A stopped pass ends at its next check: every wait inside it (its frame yield, a vehicle
      // body load through warm.wait, the post chain's warm) settles on the stop, so only one
      // synchronous slice can remain. Wait for that, by the entry's own 15 s limit and not a
      // shorter guess: starting while a system's warm is still the tap's would hand this warm-up
      // that warm's promise (the vehicle cache keeps one in flight), and its poses would be
      // staged into the tap pass and never confirmed here.
      const handover = performance.now()
      tapCut = !(await withDeadline(Promise.all(early.map(pass => pass.discovered)), 15_000)).ok
      try { performance.measure('mira:tap pipelines handover', { start: handover, end: performance.now(), detail: { cut: tapCut } }) } catch { /* Older engines. */ }
      // Only a slice that never returns or a system waiting on something outside the pass gets
      // here. The entry then counts as incomplete at this level, as a timed-out warm-up does.
      if (tapCut) recordEntryWarmIssue('Tap pipeline discovery did not stop')
    }
    if (this.lobbyWarm?.pending) {
      this.lobbyWarm.cancel()
      await this.lobbyWarm.pending
    }
    if (this.holdDraws && this.climbJob) await this.climbJob
    this.finishHeldClimb()
    this.quality?.prepareForEntry?.()
    // A rotation during the pan only measured the canvas. Warm the actual target
    // size behind the cloud before the first frame the player will see.
    this.quality?.takePixelRatio?.()
    this.viewFit?.fit()
    this.entryQualityLevel = this.quality?.governor.level
    this.incompleteEntryLevel = this.entryQualityLevel
    this.quality?.beginEntryLoad?.()
    const start = performance.now()
    recordEntryStep('before precompile', start)
    const stop = new AbortController()
    const limit = 15_000
    // A finite set of required vehicle poses can take longer than the scenery budget.
    // Each operation must still make progress within 15 seconds, including skin and GPU waits.
    const sceneryBudget = MANUAL_PREPARE_HARD_MS * (this.backend === 'webgl' ? 2 : 1)
    let hardDeadline = Infinity
    let deadline = start + limit
    const phase = (label?: string) => {
      deadline = Math.min(hardDeadline, performance.now() + limit)
      if (label !== undefined) progress?.(label)
    }
    this.preparingWorld = true
    try {
      const work = this.warmEntry(stop.signal, () => deadline, phase, () => {
        hardDeadline = performance.now() + sceneryBudget
        phase()
      }, undefined, early)
      let result = await withDeadline(work, limit)
      while (!result.ok && result.reason === 'timeout' && performance.now() < deadline) {
        result = await withDeadline(work, Math.max(1, deadline - performance.now()))
      }
      if ((this.renderer as unknown as GuardedRenderer)._isDeviceLost) {
        recordEntryWarmIssue('GPU device lost during entry')
      } else if (!result.ok) {
        recordEntryWarmIssue(result.reason === 'timeout' || performance.now() >= deadline ? 'Entry warm-up timed out' : 'Entry warm-up failed')
        if (result.reason === 'rejected') console.warn('Covered entry warm-up failed', result.error)
      } else if (!tapCut) this.incompleteEntryLevel = undefined
    } finally {
      this.preparingWorld = false
      // A skin load or frame callback may settle after the overlay has gone.
      stop.abort()
      if (!(this.renderer as unknown as GuardedRenderer)._isDeviceLost) this.quality?.finishEntryLoad?.()
      const end = performance.now()
      recordEntryStep('precompile exit', end)
      recordStartupPrecompile(end - start)
      try { performance.measure('mira:precompile', { start, end }) } catch { /* Older engines. */ }
    }
  }

  /** Start non-GPU entry fleet downloads (Cyber/Omega GLBs and tread modules) after Play is clicked. */
  prefetchEntryFleet(): void {
    for (const system of this.systems) system.prefetchEntryFleet?.()
  }

  private tapPasses: TapPass[] = []
  /**
   * An experiment for #904 (gfx.entryTapPipelines, off by default). Between the lobby tap and the
   * cloud covering the view the game scene is complete, hidden and idle, and the browser's
   * pipeline compiler has nothing to do; every request used to wait until the world was built.
   * This asks now, in discovery only, for what does not depend on the world: the sky and
   * reflection helpers, the post chain's graphs and the fleet's vehicle looks. Terrain, water and
   * scenery are left to the entry warm-up, which still requests and confirms everything it did
   * before: a pipeline asked for here is simply found already requested, and precompile waits for
   * this batch beside its own. No world or vehicle draw is submitted (the post chain's own
   * target clears and one-shot texture generators run as in any discovery) and the canvas stays hidden.
   *
   * It runs one slice per animation frame so the dive keeps drawing, stops when the hold ends,
   * the device is lost or the cloud covers the view (stopTapPipelines), and never throws.
   * Measures for a phone rig: `mira:tap pipelines discovery` (tap to the last request) and
   * `mira:tap pipelines built` (tap to the batch settling), each with `detail.requested`.
   */
  requestTapPipelines(): void {
    try {
      if (!entryTapPipelines.value || !this.holdDraws || this.applyingQuality || this.climbJob || this.lobbyWarm?.pending ||
          (this.renderer as unknown as GuardedRenderer)._isDeviceLost) return
      // A hot device enters at a lower level (quality.prepareForEntry, run by precompile). Pipelines
      // requested at the level held now would be built and thrown away, so leave it to the entry.
      if (thermalGuard.value && (thermalStatus() ?? 0) >= GOVERNOR.thermalDropAt) return
      let touch: (() => void) | undefined
      const batch = CoveredPipelines.forRenderer(this.renderer, this.scene, () => touch?.())
      if (!batch) return
      const earlier = (this.tapPasses ??= []).map(pass => { pass.stop.abort(); return pass.discovered })
      const stop = new AbortController()
      const generation = this.drawHoldGeneration
      const start = performance.now()
      // warmEntry checks its deadline at every step. An ended or restarted hold reads as expired.
      const held = () => generation === this.drawHoldGeneration && this.holdDraws
      const measure = (name: string, detail: object) => {
        try { performance.measure(name, { start, end: performance.now(), detail }) } catch { /* Older engines. */ }
      }
      const discovered = (async () => {
        await Promise.all(earlier)
        try {
          await this.warmEntry(stop.signal, () => held() ? Infinity : 0, undefined, undefined, batch)
        } catch (error) {
          if (!stop.signal.aborted && held() && !(this.renderer as unknown as GuardedRenderer)._isDeviceLost) console.warn('Tap pipeline discovery stopped', error)
        }
      })()
      const ready = discovered.then(async () => {
        const requested = batch.pendingCount
        measure('mira:tap pipelines discovery', { requested, complete: !stop.signal.aborted && held() })
        const ok = await batch.ready()
        measure('mira:tap pipelines built', { requested, ok })
        return ok
      }).catch(() => false)
      const pass: TapPass = { stop, batch, discovered, ready, set touch(value: (() => void) | undefined) { touch = value } }
      this.tapPasses.push(pass)
      // A stopped pass whose pipelines have all settled has nothing left for an entry to wait for
      // (a cancelled dive, or a slow world build). Drop it so passes do not pile up.
      void ready.then(() => {
        if (!stop.signal.aborted) return
        const index = this.tapPasses.indexOf(pass)
        if (index >= 0) this.tapPasses.splice(index, 1)
      })
    } catch (error) {
      console.warn('Tap pipeline request failed', error)
    }
  }
  /** End the tap pass's discovery (the world may now be rebuilt). What it requested keeps compiling. */
  stopTapPipelines(): void {
    for (const pass of this.tapPasses ?? []) pass.stop.abort()
  }

  /**
   * `tapBatch` makes this the lobby tap's discovery-only pass (requestTapPipelines): no entry
   * records, no world draw, no confirmation. `early` are tap passes the real warm-up waits for.
   */
  private async warmEntry(signal: AbortSignal, deadline: () => number, progress?: (label?: string) => void, beginScenery?: () => void,
    tapBatch?: CoveredPipelines, early: readonly TapPass[] = []): Promise<void> {
    // Traverse the game passes with the cover opaque. The first sweep issues pipelines
    // with the live light set, geometry, material side and render target. After they
    // settle the second sweep exercises the real draws for those same configurations.
    const touchProgress = () => progress?.()
    let batch = tapBatch ?? CoveredPipelines.forRenderer(this.renderer, this.scene, touchProgress)
    // A pipeline the tap pass requested reports its progress to this warm-up's watchdog from here on.
    for (const pass of early) pass.touch = touchProgress
    const check = () => {
      signal.throwIfAborted()
      if ((this.renderer as unknown as GuardedRenderer)._isDeviceLost) throw new Error('GPU device lost during entry')
      if (performance.now() >= deadline()) throw new Error('Entry warm-up timed out')
    }
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
    let sliceStart = performance.now()
    let confirmSliceStart = sliceStart
    let lastShaderWork = shaderWorkCount()
    let discover = !!batch
    let confirmationDraws = 0
    const yieldFrame = async (label: string, discovery = discover) => {
      check()
      progress?.(label)
      if (tapBatch) {
        // The galaxy is animating on this thread. Give it a frame between every slice, and let a
        // stop end the wait at once (a hidden tab has no animation frames).
        await new Promise<void>(resolve => {
          requestAnimationFrame(() => resolve())
          signal.addEventListener('abort', () => resolve(), { once: true })
        })
      } else if (!batch) {
        await nextFrame()
      } else if (!discovery) {
        // Confirmation submits real GPU draws. Pace across animation frames, and drain the
        // queue on warm/throttled devices so stacked draws cannot trip a 2s GPU watchdog.
        // On cool WebGPU devices, avoid empty pre-draw rAF bubbles and batch fast pose groups within entrySliceMs.
        const warmDevice = (thermalStatus() ?? 0) >= 2
        if (confirmationDraws > 0 && warmDevice) {
          await this.finishWorldFrame(signal, check, false)
        }
        const needRaf = this.backend !== 'webgpu' || (confirmationDraws > 0 && (warmDevice || performance.now() - confirmSliceStart >= entrySliceMs.value))
        if (needRaf) {
          await nextFrame()
          confirmSliceStart = performance.now()
        } else if (confirmationDraws === 0) {
          confirmSliceStart = performance.now()
        }
        sliceStart = performance.now()
        lastShaderWork = shaderWorkCount()
      } else if (performance.now() - sliceStart >= entrySliceMs.value && shaderWorkCount() !== lastShaderWork) {
        // Give pending input and paint a turn without requiring a refresh for every batch.
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        sliceStart = performance.now()
        lastShaderWork = shaderWorkCount()
      }
      check()
    }
    let helpersDiscovered = false
    // Discover off-screen helper pipelines (SkyViewLut, SkyEnvironmentMap capture + GGX filter,
    // WaterRipples) asynchronously inside this batch once (#151).
    const discoverHelpers = () => {
      if (helpersDiscovered) return
      helpersDiscovered = true
      runGuarded(this.renderer as unknown as GuardedRenderer, () => {
        batch!.runHelpers(() => {
          for (const system of this.systems) system.discoverCoveredHelpers?.()
        })
      })
      // Bind scene.environment onto already-attached showroom materials (including unlit
      // MeshBasicNodeMaterial canopies) BEFORE the primary world draw so Cockpit force field
      // compiles once with envMap instead of twice across world + fleet (#151).
      syncShowroomEnvironment()
    }
    const draw = (vehicleKind?: string, view: 'all' | 'entry' | 'quality' | 'settled' = 'all', vehicleRoot?: THREE.Object3D, omit?: THREE.Object3D[]) => {
      check()
      const drawStart = longFrames.start()
      longFrames.event('Covered precompile')
      if (discover && batch) {
        // Helper pipelines first, then the remaining CPU world/covered syncs (e.g. volcanics
        // binding scene.environment) before scene pipeline discovery (#151).
        discoverHelpers()
        for (const system of this.systems) {
          if (!system.discoverCoveredHelpers) {
            system.prepareCoveredDraw?.()
            system.prepareWorldDraw?.()
          }
        }
      } else {
        for (const system of this.systems) system.prepareCoveredDraw?.()
        for (const system of this.systems) system.prepareWorldDraw?.()
        syncShowroomEnvironment()
      }
      const culled: THREE.Object3D[] = []
      if (view === 'all' || view === 'entry') (vehicleRoot ?? this.scene).traverse(o => { if (o.frustumCulled) { o.frustumCulled = false; culled.push(o) } })
      const hidden: THREE.Object3D[] = []
      const drawRanges: SavedDrawRange[] = []
      const seenRanges = new Set<THREE.BufferGeometry>()
      const layerMasks: number[] = []
      try {
        const expose = (meshes?: Iterable<THREE.Object3D>) => {
          if (!meshes) return
          for (const mesh of meshes) {
            exposePrecompileDrawRange(mesh, drawRanges, seenRanges)
            for (let object: THREE.Object3D | null = mesh; object && object !== this.scene; object = object.parent) {
              if (!object.visible) { hidden.push(object); object.visible = true }
            }
          }
        }
        const systemsWithHiddenMeshes = view === 'settled' ? [] : this.systems
        for (const system of systemsWithHiddenMeshes) {
          // The world sweep covers hidden scenery. Only vehicle-specific fixtures (such as
          // the arrival silhouette registered when the buggy skin attaches) change with a pose.
          expose(vehicleRoot ? system.precompileVehicleMeshes?.(vehicleRoot)
            : view === 'quality' ? system.precompileQualityMeshes?.() : system.precompileMeshes?.())
          if (view === 'entry') expose(system.precompileFirstMeshes?.())
        }
        if (omit) for (const unit of omit) {
          layerMasks.push(unit.layers.mask)
          unit.layers.disableAll()
        }
        this.postChain?.setCovered?.(this.holdDraws || this.applyingQuality)
        const submit = () => {
          drawFrame(this.renderer, this.scene, this.camera, this.postChain, 16)
          if (!this.postChain && !vehicleRoot) warmRideHullDirectFallback(this.renderer)
        }
        runGuarded(this.renderer as unknown as GuardedRenderer, () => {
          if (batch) batch.run(discover, submit)
          else submit()
        })
        if (!discover) confirmationDraws++
        // A synchronous driver link can outlast the idle guard. A returned draw is
        // progress, even when the browser could not paint a new status in between.
        progress?.()
      } finally {
        this.postChain?.setCovered?.(false)
        if (omit) for (let i = 0; i < layerMasks.length; i++) omit[i].layers.mask = layerMasks[i]
        for (let j = hidden.length - 1; j >= 0; j--) hidden[j].visible = false
        restorePrecompileDrawRanges(drawRanges)
        for (const o of culled) o.frustumCulled = true
        if (vehicleKind) recordCoveredVehicleDraw(vehicleKind, performance.now() - drawStart)
        longFrames.end('Covered precompile', drawStart)
      }
    }
    const preparedLevels = new Set<QualityLevel>()
    const preparedShades = new Set<number>()
    const bots = this.systems.find(system => system.drawReliefFleet)
    const effects = this.systems.find(system => system.drawReliefEffects)
    const gear = this.systems.find(system => system.drawCoveredGear)
    const withGear = (submit: () => void) => gear?.drawCoveredGear ? gear.drawCoveredGear(submit) : submit()
    const withArrivals = (submit: () => void, destination?: QualityLevel) => {
      if (effects?.drawReliefEffects) effects.drawReliefEffects(submit, destination)
      else submit()
    }
    const drawFleet = (destination: QualityLevel | undefined, allLooks: boolean, submit: () => void, nextPose?: (roots: readonly THREE.Object3D[]) => void) => {
      if (!bots?.drawReliefFleet) return withArrivals(submit, destination)
      let firstPose = true
      bots.drawReliefFleet(allLooks, roots => {
        if (firstPose) {
          firstPose = false
          withArrivals(submit, destination)
        } else if (nextPose) nextPose(roots)
        else submit()
      })
    }
    const warmCurrentWorld = async () => {
      if (discover) {
        // With an async pipeline batch (WebGPU createRenderPipelineAsync or WebGL 2
        // KHR_parallel_shader_compile), discovery issues non-blocking compilation calls without GPU
        // draws, so one sweep dispatches the heaviest world shaders (water, terrain, reefs, caves)
        // immediately instead of slicing across 6 redundant scene traversals.
        if (batch) {
          await yieldFrame('Preparing world')
          withArrivals(() => draw(undefined, 'entry'))
          return
        }
        // Share actual materials across the draws. A single scenery group can contain most
        // of the cold shaders. Layer masks leave child lights and transforms intact.
        const groups = Array.from({ length: CLIMB_SHARES }, () => [] as THREE.Object3D[])
        const materials = new Map<THREE.Material | THREE.Material[], number>()
        withArrivals(() => this.scene.traverse(object => {
          const material = (object as THREE.Mesh).material
          if (!material) return
          const index = materials.get(material) ?? materials.size % groups.length
          materials.set(material, index)
          groups[index].push(object)
        }))
        for (const group of groups) {
          if (!group.length) continue
          await yieldFrame('Preparing world')
          withArrivals(() => draw(undefined, 'entry', undefined, groups.filter(other => other !== group).flat()))
        }
      } else {
        const passes = batch ? 1 : 2
        for (let i = 0; i < passes; i++) {
          await yieldFrame('Preparing world')
          withArrivals(() => draw(undefined, 'entry'))
        }
      }
    }
    const warmAlternates = async () => {
      const chain = this.postChain
      const governor = this.quality?.governor
      if (chain?.warmCovered && governor?.auto) {
        const full = this.quality.renderPreset(governor.level, true)
        const shed = this.quality.renderPreset(governor.level, true, true)
        if (chain.coveredVariantKey?.(full) !== chain.coveredVariantKey?.(shed)) {
          // The fleet is already parked. On this target the first pose includes the
          // whole world, gear and arrival effects. Gear changes and LODs after it
          // only require the selected actors on the same normals and beauty passes.
          const fullDraw = () => draw(undefined, 'quality')
          const nextPose = (roots: readonly THREE.Object3D[]) => {
            check()
            let submitted = false
            const pose = () => { submitted = this.drawVehicleLook(16, 'fleet', undefined, roots) }
            if (batch) batch.run(discover, pose)
            else pose()
            if (!submitted) { fullDraw(); return }
            if (!discover) confirmationDraws++
            progress?.()
          }
          await chain.warmCovered({ yieldFrame, draw: () => withGear(() =>
            drawFleet(undefined, true, fullDraw, chain.drawCoveredVehicle ? nextPose : undefined)) }, shed)
        }
      }
      const warmRemainingSystems = async () => {
        const warm: CoveredWarm = {
          draw: (kind, root) => draw(kind, 'all', root),
          yieldFrame,
        }
        for (const [index, system] of [...this.systems].entries()) {
          check()
          if (!system.warmCovered || system.warmInLobby) continue
          try {
            await system.warmCovered(warm)
          } catch (error) {
            check()
            recordEntryWarmIssue('System warm-up failed', index + 1)
            console.warn('Covered system warm-up failed', systemName(system), error)
          }
        }
      }
      const warmReliefLevels = async () => {
        // Match the destination pass for the visible room, reserved bots and departures.
        // Use exact destination targets, including the direct-to-canvas Minimal path.
        if (!chain?.warmCovered || !governor?.auto || governor.levelPinned) return
        const entryLevel = governor.level
        // Cinematic and Ultra change cascade counts; phones/tablets and severely throttled devices
        // only pre-warm their immediate lower relief level to avoid long hot shader-compile boots.
        const mobile = deviceClassSync() !== 'desktop'
        const severeThermal = (thermalStatus() ?? 0) >= 3
        const lowest = entryLevel > 3 || severeThermal || mobile ? Math.max(0, entryLevel - 1) : 0
        for (let lower = entryLevel - 1; lower >= lowest; lower--) {
          const level = lower as QualityLevel
          const preset = this.quality.renderPreset(level, true)
          const shade = Number(preset.value(vehicleShading.def.id))
          // Uncovered Auto drops from Medium+ clamp gfx.vehicleShading to an already-warmed tier
          // (QualityController.resolveVehicleShading, #408), and manual switches to Low run behind
          // the quality veil. Skip compiling unused shade = 0 Low fleet pipelines during cold entry
          // while still warming the lower level's PostChain (base/off) and world passes (#151).
          const skipLowShade = entryLevel >= 2 && shade === 0
          const existingPreview = entryLevel > 3 || (entryLevel < 3 && lower === entryLevel - 1)
          const drawView = () => draw(undefined, existingPreview ? 'all' : 'quality')
          const drawVariants = () => (!skipLowShade && (shade === 0 || shade === 1 || shade === 2))
            ? drawCoveredShowroomVariant(this.scene, shade, drawView) : drawView()
          // Medium entry only warms parked Low models on WebGPU when shade = 0 is actually warmed.
          const fleet = !skipLowShade && existingPreview && this.backend === 'webgpu' && level === 1 && shade === 0
            ? this.systems.find(system => system.drawCoveredLowFleet) : undefined
          let submit = () => fleet?.drawCoveredLowFleet ? fleet.drawCoveredLowFleet(drawVariants) : drawVariants()
          if (entryLevel <= 3) {
            const playerDraw = submit
            submit = () => drawFleet(level, level === 0 && this.backend === 'webgpu', playerDraw)
          }
          if (level === 0) {
            for (const system of this.systems) {
              if (!system.drawCoveredMinimal) continue
              const inner = submit
              submit = () => system.drawCoveredMinimal!(inner)
            }
          }
          const seen = new Set<string>()
          for (const target of [preset, { ...preset, shed: true }]) {
            const key = chain.coveredVariantKey?.(target)
            if (key && seen.has(key)) continue
            if (key) seen.add(key)
            await chain.warmCovered({ yieldFrame, draw: level === 0 ? submit : () => withGear(submit) }, target)
          }
          preparedLevels.add(level)
          if (!skipLowShade) preparedShades.add(shade)
        }
      }
      // Longest-Job-First async discovery: dispatch heavy lower-level relief PostChain + world
      // passes ahead of smaller non-lobby system warms so the driver compiles them in parallel (#151).
      if (discover && batch) {
        await warmReliefLevels()
        await warmRemainingSystems()
      } else {
        await warmRemainingSystems()
        await warmReliefLevels()
      }
    }
    // Request and confirm these live scene pipelines before scenery or the parked fleet
    // can exhaust the covered entry budget. Keep lights in their normal camera layers.
    const volcanics = this.systems.find(system => system.drawEntryMist)
    const submarine = this.systems.find(system => system.drawEntrySubmarine)
    let drewPriority = false
    const drawOnly = (root: THREE.Object3D, kind?: string) => {
      drewPriority = true
      const keep = new Set<THREE.Object3D>()
      root.traverse(object => keep.add(object))
      const omit: THREE.Object3D[] = []
      this.scene.traverse(object => {
        if ((object as THREE.Mesh).material && !keep.has(object)) omit.push(object)
      })
      // "settled" uses precisely the visible mist, including both transparent sides.
      draw(kind, kind ? 'all' : 'settled', root, omit)
    }
    const drawPriority = () => {
      volcanics?.drawEntryMist?.(mesh => {
        progress?.('Preparing waterfall mist')
        drawOnly(mesh)
      })
      submarine?.drawEntrySubmarine?.(root => {
        progress?.('Preparing submarine fittings')
        drawOnly(root, 'hovercraft')
      })
    }
    // Retain the inclusive browser measures for existing probes. In the first
    // Play timeline only their component steps count, never the parent too.
    const markPhase = (name: EntryStep, from: number, inclusive = false) => {
      if (!inclusive) recordEntryStep(name)
      try { performance.measure(`mira:precompile:${name}`, { start: from, end: performance.now() }) } catch { /* Older engines. */ }
      return performance.now()
    }
    let phaseAt = performance.now()
    if (!tapBatch) {
      recordEntryStep('precompile setup', phaseAt)
      drawPriority()
    }
    const fleet = this.systems.filter(system => system.warmInLobby)
    // A cold autoplay can arrive before there has been a live scene target. One
    // normal covered draw establishes the production graph. The priority draws
    // above already did that if the world has mist or the player has submarine fittings.
    // With an async CoveredPipelines batch (WebGPU or WebGL 2 KHR_parallel_shader_compile),
    // the unified discovery pass runs draw(undefined, 'settled') directly before fleet staging,
    // so skip the redundant settled draw before discovery.
    const establish = !drewPriority && fleet.length > 0 && !!this.postChain?.drawCoveredVehicle && !batch
    if (establish) draw(undefined, 'settled')
    if (!tapBatch) phaseAt = markPhase('priority', phaseAt)
    const wait = <T>(work: Promise<T>) => new Promise<T>((resolve, reject) => {
      check()
      const abort = () => reject(signal.reason)
      signal.addEventListener('abort', abort, { once: true })
      work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    })
    // Track poses staged during near-fleet discovery so the distant-fleet sweep skips duplicates
    // even when both sweeps overlap into one WebGPU async batch.
    const directNear = new Set<string>()
    const stageFleet = async (near: boolean, sharedBatch: CoveredPipelines | null): Promise<StagedCoveredFleet | null> => {
      if (!fleet.length) return null
      let fleetDiscovery = false
      return stageCoveredFleet(async warm => {
        if (near && warm.stage) {
          const stage = warm.stage
          warm.stage = pose => { directNear.add(pose.key); stage(pose) }
        } else if (!near && directNear.size) {
          const prepared = warm.prepared
          warm.prepared = key => directNear.has(key) || !!prepared?.(key)
        }
        const tasks: Promise<void>[] = []
        for (const system of fleet) {
          const prepare = near ? system.warmEntryFleet ?? system.warmCovered : system.warmCovered
          if (!prepare || (!near && (!system.warmEntryFleet || prepare === system.warmEntryFleet))) continue
          check()
          tasks.push(prepare.call(system, warm))
        }
        if (tapBatch) {
          // A stopped tap pass must leave no system mid-warm (the vehicle cache and the bots each
          // keep one warm in flight), so let every one settle before reporting the stop.
          const failed = (await Promise.allSettled(tasks)).find(result => result.status === 'rejected')
          if (failed) throw (failed as PromiseRejectedResult).reason
        } else await Promise.all(tasks)
      }, this.confirmedVehicleLooks(), sharedBatch,
      (label, discovery) => { fleetDiscovery = discovery; return yieldFrame(label, discovery) },
      wait, roots => {
        check()
        this.drawVehicleLook(16, 'fleet', undefined, roots)
        if (!fleetDiscovery) confirmationDraws++
        progress?.()
      }, !!tapBatch)
    }
    const warmFleet = async (near: boolean) => {
      if (!fleet.length) return
      let fleetDiscovery = false
      const ok = await warmCoveredFleet(async warm => {
        if (!batch && near && warm.stage) {
          const stage = warm.stage
          warm.stage = pose => { directNear.add(pose.key); stage(pose) }
        } else if (!near && directNear.size) {
          const prepared = warm.prepared
          warm.prepared = key => directNear.has(key) || !!prepared?.(key)
        }
        const tasks: Promise<void>[] = []
        for (const system of fleet) {
          const prepare = near ? system.warmEntryFleet ?? system.warmCovered : system.warmCovered
          if (!prepare || (!near && (!system.warmEntryFleet || prepare === system.warmEntryFleet))) continue
          check()
          tasks.push(prepare.call(system, warm))
        }
        await Promise.all(tasks)
      }, this.confirmedVehicleLooks(), CoveredPipelines.forRenderer(this.renderer, this.scene),
      (label, discovery) => { fleetDiscovery = discovery; return yieldFrame(label, discovery) },
      wait, roots => {
        check()
        this.drawVehicleLook(16, 'fleet', undefined, roots)
        if (!fleetDiscovery) confirmationDraws++
        progress?.()
      }, () => this.startupWarm)
      if (!ok) recordEntryWarmIssue('Vehicle look did not submit')
    }
    const runSweep = async (sweep: () => Promise<void>) => {
      discover = !!batch
      await sweep()
      if (!batch) return
      if (!await wait(batch.ready())) recordEntryWarmIssue('Pipeline compilation failed')
      check()
      discover = false
      if (batch.needsConfirmation) await sweep()
    }
    let cpuWarmDone = false
    const runCpuWarm = async (duringBatch: boolean): Promise<void> => {
      if (cpuWarmDone) return
      cpuWarmDone = true
      const cpuYield = async (label: string) => {
        check()
        if (duringBatch) progress?.()
        else progress?.(label)
        await new Promise<void>(resolve => setTimeout(resolve, 0))
        check()
      }
      for (const system of this.systems) {
        if (!system.warmCpuDuringBatch) continue
        check()
        try {
          await system.warmCpuDuringBatch(cpuYield)
        } catch (error) {
          check()
          console.warn('Covered CPU warm-up failed', systemName(system), error)
        }
      }
    }
    // Draw the post chain alone: every mesh is masked, so only its own quads reach the batch.
    const drawPostOnly = () => {
      check()
      const omit: THREE.Object3D[] = []
      const layerMasks: number[] = []
      this.scene.traverse(object => {
        if ((object as THREE.Mesh).material) {
          omit.push(object)
          layerMasks.push(object.layers.mask)
          object.layers.disableAll()
        }
      })
      try {
        this.postChain?.setCovered?.(this.holdDraws || this.applyingQuality)
        const submit = () => drawFrame(this.renderer, this.scene, this.camera, this.postChain, 16)
        runGuarded(this.renderer as unknown as GuardedRenderer, () => {
          if (batch) batch.run(discover, submit)
          else submit()
        })
        progress?.()
      } finally {
        this.postChain?.setCovered?.(false)
        for (let i = 0; i < omit.length; i++) omit[i].layers.mask = layerMasks[i]
      }
    }
    // Pre-dispatch every distinct shed and relief PostChain graph right after drawPriority()
    // (including lower relief levels on unpinned Auto alongside shed) using an empty-scene pass
    // so ONLY PostChain's own resolve quads compile in parallel with worldDiscovery without
    // compiling scene meshes (e.g. Cockpit force field) under base post (#151).
    const preTargetPost = async () => {
      const chain = this.postChain, governor = this.quality?.governor
      if (!chain?.warmCovered || !governor?.auto) return
      const entryLevel = governor.level
      const full = this.quality.renderPreset(entryLevel, true)
      const shed = this.quality.renderPreset(entryLevel, true, true)
      const seen = new Set<string>()
      const fullKey = chain.coveredVariantKey?.(full)
      if (fullKey) seen.add(fullKey)
      const preTargets: (typeof full)[] = []
      const addPreTarget = (preset: typeof full) => {
        const key = chain.coveredVariantKey?.(preset)
        if (!key || key === 'off' || seen.has(key)) return
        seen.add(key)
        preTargets.push(preset)
      }
      addPreTarget(shed)
      if (!governor.levelPinned && entryLevel >= 2) {
        const mobile = deviceClassSync() !== 'desktop'
        const severeThermal = (thermalStatus() ?? 0) >= 3
        const lowest = entryLevel > 3 || severeThermal || mobile ? Math.max(0, entryLevel - 1) : 0
        for (let lower = entryLevel - 1; lower >= lowest; lower--) {
          const preset = this.quality.renderPreset(lower as QualityLevel, true)
          addPreTarget(preset)
          addPreTarget({ ...preset, shed: true })
        }
      }
      for (const target of preTargets) {
        check()
        if (!this.quality) break
        await chain.warmCovered({ yieldFrame, draw: drawPostOnly }, target)
      }
    }
    if (tapBatch) {
      // The lobby tap's pass (#904): discovery only, for what does not depend on the world.
      discover = true
      await yieldFrame('')
      discoverHelpers()
      await yieldFrame('')
      // The fleet's looks belong to the live post graph's scene pass. On a first visit nothing has
      // drawn yet, so build that graph with every mesh masked: only its own quads are requested.
      // This is the live render path on purpose, the same one the entry's own first draw takes
      // (draw(undefined, 'settled') below, through PostChain.render). A warmCovered draw would park
      // its graph and leave drawCoveredVehicle refusing every fleet look (it needs a drawn live
      // graph), so the fleet would request nothing. The live path tells the governor post effects
      // are active (PostChain.reportActive, QualityController.setPostActive), as the entry's first
      // draw would a few seconds later under the same hold: the ladder it settles is the same.
      drawPostOnly()
      await preTargetPost()
      await stageFleet(true, batch)
      await stageFleet(false, batch)
      return
    }
    // Longest-Job-First async discovery (WebGPU createRenderPipelineAsync + WebGL 2
    // KHR_parallel_shader_compile): dispatch relief PostChain quads and primary visible world
    // (terrain, water, sky, visible reefs, player Buggy) at t = 0, then near fleet, hidden world FX,
    // alternates, and distant fleet poses behind ONE batch.ready() barrier (#151).
    if (batch) {
      discover = true
      this.prefetchEntryFleet()
      const worldStart = performance.now()
      recordEntryStep('fleet prefetch', worldStart)
      await preTargetPost()
      // Dispatch primary visible world (terrain, water, sky, visible reefs, player Buggy) first,
      // then stageFleet(true) immediately so heavy vehicle pipelines (#85 Mid suspension, #86 glass)
      // compile in Dawn in parallel while warmCurrentWorld() exposes smaller hidden world FX (#151).
      await yieldFrame('Preparing world')
      draw(undefined, 'settled')
      const nearStart = markPhase('worldPrimaryDiscovery', worldStart)
      const nearStaged = await stageFleet(true, batch)
      markPhase('nearStaging', nearStart)
      phaseAt = markPhase('fleetNear', phaseAt, true)
      await warmCurrentWorld()
      markPhase('worldDiscovery', worldStart)
      beginScenery?.()
      discover = true
      await warmAlternates()
      phaseAt = markPhase('alternatesDiscovery', phaseAt)
      const farStaged = await stageFleet(false, batch)
      phaseAt = markPhase('fleetFar', phaseAt)
      progress?.('Compiling graphics pipelines')
      const earlyReady = Promise.all(early.map(pass => wait(pass.ready)))
      const [batchOk, , earlyOk] = await Promise.all([wait(batch.ready()), runCpuWarm(true), earlyReady])
      if (!batchOk || earlyOk.includes(false)) recordEntryWarmIssue('Pipeline compilation failed')
      // A pipeline still pending in a tap batch was neither requested nor drawn by this batch's
      // discovery, so this batch may not know its objects are unconfirmed.
      if (early.some(pass => pass.batch.needsConfirmation)) batch.needsConfirmation = true
      recordEntryStep('pipeline wait')
      check()
      const startup = this.startupWarm
      if (startup) await wait(startup)
      recordEntryStep('startup wait')
      discover = false
      if (drewPriority) drawPriority()
      recordEntryStep('priority confirmation')
      if (nearStaged && !await nearStaged.confirm()) recordEntryWarmIssue('Vehicle look did not submit')
      recordEntryStep('near confirmation')
      if (farStaged && !await farStaged.confirm()) recordEntryWarmIssue('Vehicle look did not submit')
      recordEntryStep('far confirmation')
      if (batch.needsConfirmation) await warmCurrentWorld()
      recordEntryStep('world confirmation')
      phaseAt = markPhase('world', phaseAt, true)
      if (batch.needsConfirmation) await warmAlternates()
      phaseAt = markPhase('alternates', phaseAt)
    } else {
      await warmFleet(true)
      phaseAt = markPhase('fleetNear', phaseAt)
      beginScenery?.()
      await runSweep(warmCurrentWorld)
      phaseAt = markPhase('world', phaseAt)
      await warmFleet(false)
      phaseAt = markPhase('fleetFar', phaseAt)
      await runSweep(warmAlternates)
      phaseAt = markPhase('alternates', phaseAt)
    }
    if (!cpuWarmDone) await runCpuWarm(false)
    if (batch) {
      // The confirmation draws can leave partially filled world and shadow targets.
      // Refresh them from the settled scene before lifting cover.
      batch = null
      await yieldFrame('Preparing first frame')
      // Discovery and confirmation have already visited hidden effects and off-camera meshes.
      // Restore the WebGL targets with the scene the camera will actually show.
      draw(undefined, this.backend === 'webgl' ? 'settled' : 'all')
    }
    // Submission can return before Metal finishes work for the first draw. Drain our
    // world queue while the cover is still opaque, independently of the galaxy renderer.
    await yieldFrame('Finishing graphics')
    markPhase('final', phaseAt)
    await this.finishWorldFrame(signal, check, true)
    this.quality?.markVehicleShadingWarmed?.(vehicleShading.value)
    recordEntryStep('queue drain')
    for (const level of preparedLevels) this.rememberVehicleLevel(level)
    for (const shade of preparedShades) this.quality?.markVehicleShadingWarmed?.(shade)
  }

  private async finishWorldFrame(signal: AbortSignal, check: () => void, entry: boolean): Promise<void> {
    const backend = this.renderer.backend as { device?: GPUDevice; gl?: WebGL2RenderingContext }
    if (backend.device) {
      const result = await withDeadline(backend.device.queue.onSubmittedWorkDone(), 2_000)
      if (entry && !signal.aborted && !result.ok) recordEntryWarmIssue(result.reason === 'timeout' ? 'GPU completion timed out' : 'GPU completion failed')
    } else if (backend.gl) {
      const gl = backend.gl
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      if (fence) {
        try {
          gl.flush()
          const deadline = performance.now() + 2_000
          while (!gl.isContextLost() && gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) {
            if (performance.now() >= deadline) {
              if (entry) recordEntryWarmIssue('GPU completion timed out')
              break
            }
            check()
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          }
        } finally { gl.deleteSync(fence) }
      }
    }
  }

  private postChain: (PostChain<THREE.WebGPURenderer, THREE.Scene, THREE.PerspectiveCamera> & {
    readonly activeGraphKey?: string | null
    readonly drawnPostTier?: PostTier
    readonly vehicleWarmContext?: object | null
    invalidateHistory?(): void
    restartHistory?(): void
    drawCoveredVehicle?(renderer: THREE.WebGPURenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera): boolean
    withoutGlass?<T>(draw: () => T): T
    warmCovered?(warm: CoveredWarm, preset: AdjacentRenderPreset): Promise<void>
    coveredVariantKey?(preset: AdjacentRenderPreset): string | undefined
    hasRenderPreset?(preset: AdjacentRenderPreset): boolean
    needsLiveBuild?(shedOverride?: number): boolean
  }) | null = null
  get drawnPostTier(): PostTier | undefined { return this.postChain ? this.postChain.drawnPostTier : 'off' }

  /**
   * Hand every frame to a post-processing chain, or pass null to draw straight through the
   * renderer again. With no chain the frame is `renderer.render(scene, camera)`, unchanged.
   * The chain is not called on frames Game skips (the world hidden behind the galaxy lobby).
   */
  setPostChain(chain: Game['postChain']): void {
    this.postChain = chain
    if (chain) disposeSharedRideHullFallback()
    this.quality.governor.canClimbVisible = level => {
      const last = this.quality.levelChanges.at(-1)
      if (last?.from !== level) return false
      const target = this.quality.renderPreset(level, true)
      // Only a change in cascade count invalidates the shadow shader. Low keeps the two Medium cascades idle.
      return Math.max(1, Number(target.value('gfx.shadowQuality'))) === Math.max(1, Number(params.get('gfx.shadowQuality')?.value)) &&
        !!chain?.hasRenderPreset?.(target)
    }
  }
  private lastDraw = 0
  private lastRafTime = 0
  private liveVsyncMs = 0
  private readonly vsyncRing = new Float64Array(7)
  private readonly vsyncScratch = new Float64Array(7)
  private vsyncIndex = 0
  private vsyncCount = 0
  private pendingPhysicsMs = 0
  private readonly framePacer = new FramePacer()
  private updateDt = 0
  private renderDt = 0
  /** World draws so far; the frame-rate meter counts these while a cap paces play (FrameMetrics.draws). */
  private draws = 0
  private canvasHidden = false
  private setCanvasHidden(hidden: boolean): void {
    if (this.canvasHidden === hidden) return
    this.canvasHidden = hidden
    this.canvas.style.visibility = hidden ? 'hidden' : ''
  }
  private shell: Element | null = null
  /**
   * True while the player can see the world: not behind the opaque lobby or galaxy, and the canvas
   * not held or hidden. A change of meshes that would be seen waits for this to be false
   * (Vehicle.whenUnseen, #1025).
   */
  get worldInView(): boolean {
    return !this.holdDraws && !this.canvasHidden && this.view() !== 'covered'
  }
  /** True while the opaque lobby covers the world and no world draw is due (visual-only systems may skip updates). */
  get coveredIdle(): boolean {
    return this.holdDraws || (this.view() === 'covered' && !this.worldDrawDue('covered'))
  }
  /**
   * Whether the world is drawn this frame, the view allowing: always in play; behind the opaque
   * galaxy only for the first startup frames and while a quality level loads. Systems that must
   * prepare before the world's first draw (Environment's first sky capture) ask this in update.
   */
  worldDrawDue(view = this.view()): boolean {
    if (this.holdDraws || (view === 'covered' && this.startupWarm)) return false
    if (view === 'covered' && this.isPreEntry?.() && !lobbyWorldPreload.value) return false
    return view !== 'covered' || this.startupFrames < 3 || this.quality.isLoading
  }
  /**
   * The startup pipelines being built, from the first covered frame until they are; null once
   * built, not applicable (WebGL 2, nothing pending) or taken by a real draw; undefined before.
   */
  private startupWarm: Promise<void> | null | undefined
  private startupWarmPasses = 0
  private lobbyWarm?: LobbyWarm

  private drawVehicleLook(frameMs: number, kind?: string, root?: THREE.Object3D, parts: readonly THREE.Object3D[] = []): boolean {
    const start = performance.now()
    // A newly attached buggy skin can supply fresh materialization fixtures. The
    // water manager and volcano batches already ran for the ordinary covered draw.
    for (const system of this.systems) if (system.precompileVehicleMeshes) system.prepareCoveredDraw?.()
    let submitted = false
    try {
      this.postChain?.setCovered?.(this.holdDraws || this.applyingQuality)
      drawLobbyLook(this.scene, root, parts, () => runGuarded(this.renderer as unknown as GuardedRenderer, () => {
        if (this.postChain?.drawCoveredVehicle) submitted = this.postChain.drawCoveredVehicle(this.renderer, this.scene, this.camera)
        else {
          drawFrame(this.renderer, this.scene, this.camera, this.postChain, frameMs)
          submitted = true
        }
      }))
      return submitted
    } finally {
      this.postChain?.setCovered?.(false)
      if (kind) recordCoveredVehicleDraw(kind, performance.now() - start)
    }
  }

  private confirmedVehicleLooks(): Set<string> {
    const lobby = this.lobbyWarm ??= new LobbyWarm()
    const context = this.postChain?.vehicleWarmContext ?? this.renderer
    const settings = [this.quality?.governor?.level, vehicleShading.value, this.renderer.samples,
      params.get('gfx.shadowQuality')?.value, curveParam.value > 0].join('/')
    return lobby.looks(context, settings)
  }
  /**
   * The first startup frame behind the opaque galaxy drew the world for real, and that draw
   * created every pipeline of the level synchronously: on a Galaxy Z Fold8 at High, 165 draws'
   * pipelines took the GPU process 22 s (frame 1 render end to GPU work done, 4 December 2026),
   * during which it presented nothing, so the lobby that had just appeared stood frozen for about
   * 16 s. This frame instead runs that draw through CoveredPipelines in discovery, the entry
   * warm-up's path (warmEntry): three requests each pipeline with createRenderPipelineAsync, which
   * the browser builds beside its GPU thread, in parallel, while the galaxy keeps drawing, and
   * submits no world draw while one is pending. World draws are held until the requests settle
   * (worldDrawDue); the three startup draws then find their pipelines built. Returns null when the
   * path is unavailable (WebGL 2) or nothing was pending: the real draws follow this frame as before.
   */
  private requestStartupPipelines(frameMs: number, alpha: number,
    phase: 'vehicles' | 'world' | 'catch-up' = this.startupFrames >= 3 ? 'vehicles' : 'world'): Promise<void> | null {
    if (this.holdDraws) return null
    if (phase === 'vehicles') {
      if (!lobbyVehiclePreload.value || (!this.startupWarmPasses && !this.startupFrames) ||
          (this.postChain && this.postChain.activeGraphKey !== 'off' && !this.postChain.vehicleWarmContext)) return null
      const confirmed = this.confirmedVehicleLooks()
      const idle = () => lobbyVehiclePreload.value && !this.holdDraws && !this.paused && !this.isApplyingQuality && !document.hidden &&
        this.view() === 'covered' &&
        !(this.renderer as unknown as GuardedRenderer)._isDeviceLost && this.confirmedVehicleLooks() === confirmed
      // A reserve can register equipment as it is made. Visit gear after the actual vehicles.
      const systems = this.systems.filter(system => system.warmInLobby && !system.drawCoveredGear)
      const gear = this.systems.find(system => system.warmInLobby && system.drawCoveredGear)
      if (gear) systems.push(gear)
      this.lobbyWarm!.start(systems, confirmed, idle, () => CoveredPipelines.forRenderer(this.renderer, this.scene),
        (kind, root, _look, parts) => this.drawVehicleLook(frameMs, kind, root, parts), () => this.startupWarm)
      return null
    }
    const batch = CoveredPipelines.forRenderer(this.renderer, this.scene)
    if (!batch) return null
    this.startupWarmPasses++
    const start = performance.now()
    const list = this.renderUpdateSystems
    for (let i = 0; i < list.length; i++) list[i].renderUpdate?.(0, alpha)
    this.quality.takePixelRatio(); this.viewFit?.fit()
    for (const system of this.systems) system.prepareCoveredDraw?.()
    for (const system of this.systems) system.prepareWorldDraw?.()
    if (phase === 'catch-up') {
      batch.run(true, () => drawFrame(this.renderer, this.scene, this.camera, this.postChain, frameMs))
      if (batch.pendingCount === 0) return null
      recordStartupPhase('frame 1 straggler pipelines requested asynchronously', start, `${batch.pendingCount} pipelines`)
      return batch.ready().then(ok => {
        recordStartupPhase('frame 1 straggler pipelines built', start, ok ? undefined : 'a pipeline failed; the real draw retries it')
        this.startupWarm = null
      })
    }
    // Partition scene meshes by material into 3 slices with macrotask yields so TSL node-graph
    // construction does not freeze the lobby opening while keeping repeated post-chain traversal overhead low.
    const STARTUP_SLICES = 3
    const groups = Array.from({ length: STARTUP_SLICES }, () => [] as THREE.Object3D[])
    const materials = new Map<THREE.Material | THREE.Material[], number>()
    this.scene.traverse(object => {
      const material = (object as THREE.Mesh).material
      if (!material) return
      const index = materials.get(material) ?? materials.size % groups.length
      materials.set(material, index)
      groups[index].push(object)
    })
    const activeGroups = groups.filter(g => g.length > 0)
    const runSlice = (groupIndex: number) => {
      const omit = activeGroups.filter((_, i) => i !== groupIndex).flat()
      const masks = omit.map(o => o.layers.mask)
      for (const o of omit) o.layers.disableAll()
      try {
        batch.run(true, () => drawFrame(this.renderer, this.scene, this.camera, this.postChain, frameMs))
      } finally {
        for (let i = 0; i < omit.length; i++) omit[i].layers.mask = masks[i]
      }
    }
    if (activeGroups.length <= 1) {
      batch.run(true, () => drawFrame(this.renderer, this.scene, this.camera, this.postChain, frameMs))
      if (!batch.needsConfirmation) return null
      recordStartupPhase('frame 1 pipelines requested asynchronously (built beside the GPU thread)', start)
      return batch.ready().then(ok => {
        recordStartupPhase('frame 1 pipelines built', start, ok ? undefined : 'a pipeline failed; the real draw retries it')
        this.startupWarm = null
      })
    }
    runSlice(0)
    const generation = this.drawHoldGeneration
    const yieldTurn = () => new Promise<void>(resolve => setTimeout(resolve, 0))
    return (async () => {
      let submitted = 1
      for (let i = 1; i < activeGroups.length; i++) {
        await yieldTurn()
        // A planet tap can land between slices. Discard this scene's remaining groups,
        // even if its flight has since been cancelled and the lobby is visible again.
        if (generation !== this.drawHoldGeneration) { this.startupWarmPasses = 0; break }
        if ((this.renderer as unknown as GuardedRenderer)._isDeviceLost) break
        runSlice(i)
        submitted++
      }
      recordStartupPhase('frame 1 pipelines requested asynchronously (built beside the GPU thread)', start, `${submitted} slices`)
      const ok = await batch.ready()
      recordStartupPhase('frame 1 pipelines built', start, ok ? undefined : 'a pipeline failed; the real draw retries it')
      this.startupWarm = null
    })()
  }
  /** See viewState. The shell element is looked up until it exists, then kept. */
  private view() {
    if (typeof document === 'undefined') return 'playing' as const
    this.shell ??= document.querySelector('.mira-shell')
    return viewState(this.shell?.classList)
  }

  /**
   * The first frames compile every shader and pipeline in the scene. Time the update and the
   * render call apart, count pipelines, and record when the GPU and the next animation
   * frame confirm the first frame was presented.
   */
  private recordStartupFrame(updateStart: number, renderStart: number): void {
    const n = ++this.startupFrames
    recordStartupPhase(`frame ${n} systems update`, updateStart, undefined, renderStart)
    const drawn = recordStartupPhase(`frame ${n} render call (shader and pipeline compile)`, renderStart, `${this.renderer.info.render.drawCalls} draws`)
    const pipelines = (this.renderer as unknown as { _pipelines?: { caches?: Map<unknown, { isComputePipeline?: boolean }>; programs?: { vertex: Map<unknown, unknown>; fragment: Map<unknown, unknown> } } })._pipelines
    if (pipelines?.caches && pipelines.programs) {
      let compute = 0
      for (const p of pipelines.caches.values()) if (p.isComputePipeline) compute++
      startupTiming.pipelines = { render: pipelines.caches.size - compute, compute, vertexShaders: pipelines.programs.vertex.size, fragmentShaders: pipelines.programs.fragment.size }
    }
    if (n !== 1) return
    requestAnimationFrame(() => recordStartupPhase('frame 1 render end to next animation frame', drawn))
    const device = (this.renderer.backend as unknown as { device?: GPUDevice }).device
    device?.queue.onSubmittedWorkDone().then(() => recordStartupPhase('frame 1 render end to GPU work done', drawn), () => {})
  }
}

/** A readable name for a system in the startup table. Minified builds may shorten it. */
function systemName(system: System): string {
  const name = (system as { constructor?: { name?: string } }).constructor?.name
  return name && name !== 'Object' ? name : Object.keys(system).slice(0, 3).join(',') || 'object'
}
