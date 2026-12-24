/**
 * World arch (#993): the far view. Through the opening you see the other world as it is.
 *
 * The opening is clear air onto another place, a door in a wall: no film, no swirl. A small
 * separate scene holds a coarse true copy of the destination (`farWorld.ts`): its ground, its
 * sea, its sky with its own sun, and its own haze. It is seen from the far arch, looking out
 * along its normal, and the picture is shown in a mesh that fills the near arch's opening.
 *
 * Three ways to make the picture, by the `arch.farView` setting:
 *  - painted: the far scene is drawn once into a cube and read by the direction of each sight
 *    line through the opening, so it turns correctly as the driver moves. Redrawn only when the
 *    destination changes.
 *  - low rate: a 256 px picture drawn about ten times a second by a camera at the driver's own
 *    place carried through the arch, with the opening as its window, so near ground slides against
 *    far ground as it would through a real door.
 *  - live: the same at 512 px every frame.
 *
 * Before the far ground is ready the opening shows the destination's own sky over its own
 * horizon haze, still and dim (available at once: the sky needs no terrain), and the ground
 * clears out of that haze when it arrives. A change of destination dims to the frame's light,
 * swaps and returns. The opening is never blank.
 *
 * Cost out of range or out of view: nothing. No generation, no render pass, no draw.
 * Invariants: no binary assets, no material or pipeline built in view (`warm` and
 * `precompileMeshes` are for the covered preparation), one draw for the opening, three in the
 * far scene.
 */
import * as THREE from 'three/webgpu'
import {
  Discard, Fn, If, abs, asin, atan, attribute, cameraPosition, cameraProjectionMatrixInverse, cameraWorldMatrix, clamp, cos, cubeTexture, dot, exp,
  float, getViewPosition, length, max, min, mix, modelViewProjection, modelWorldMatrix, normalize, positionGeometry, positionLocal, positionWorld, pow, reflect, screenUV, select, sin,
  smoothstep, sqrt, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl'
import { fastFractalNoise3, fastNoise3 } from '../../core/shaderF16'
import { orthonormalPortalFrame } from '../../gear/portal/portalMath'
import { applyCurve } from '../curve'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import {
  ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, FAR_VIEW_LIVE, FAR_VIEW_LOW_RATE, FAR_VIEW_PAINTED,
  type ArchDestination, type ArchSite, type FarViewTier, type PortalPose,
} from './contract'
import { FAR_FINE_REACH, FAR_MESH_SIDE, FAR_OPENING_MARGIN, buildFarFineMesh, buildFarMesh, buildFarOpening, emptyFarMesh, farMeshIndices, type FarMesh } from './farMesh'
import { FAR_DEPTH_SPAN, FAR_FINE_SIDE, FAR_SKY_AZ, FAR_SKY_EL, FAR_WORLD_CELLS, farHeightAt, farPlanetRadius, farRecipe, farSky, farWorldSteps, type FarWorld } from './farWorld'
import type { FarWorldRequest, FarWorldResponse } from './farWorld.worker'
import {
  FAR_CUBE_SIZE, FAR_LONG_TAN, FAR_LOW_RATE_INTERVAL, FAR_PAINTED_AS, FAR_PAINT_GROW, FAR_PICTURE_HEIGHT, FAR_PICTURE_SAMPLES, FAR_PICTURE_WIDTH, FAR_PLANE_SAMPLES, FAR_PLANE_WIDTH, FAR_WIDE_TAN, archFarAir, archFarPaint, archFarDetail, archFarExposure, archFarRange, farViewTargetBytes, farViewTier,
} from './farViewParams'

type N = any // TSL node

/**
 * The far world's air is the game's own uniform fog: `weather.fogDensity` per metre, squared
 * exponential (`weather/fog.ts`), so a hill a kilometre off is as clear here as from inside that
 * world. 1: no strength of its own. The game's low height haze (`weather.hazeDensity`) is not drawn.
 */
const AIR_GAIN = 1
/** How many times its own size the window grows as the far view fills the screen, where the screen's own reach on the opening's plane cannot be found. */
const FILL_WINDOW = 6
/** The window drawn past the screen's edge as the far view fills it, as a share of the screen. */
const FILL_PAD = 0.03
/** The least the eye may be from the far arch's plane, metres: closer, the window's frustum opens flat. */
const MIN_EYE = 0.25
const FAR_PLANE = 60000
/** How far the far arch's footing goes down below its sill, as the far view draws it, metres. */
const DECK_DEPTH = 8
/** The far sea, a disc of rings round the eye: this far out, by this many rings and spokes. On a round planet it is hidden long before its edge. */
const SEA_REACH = 3200, SEA_RINGS = 56, SEA_SPOKES = 72
/** The still pictures' near plane, metres, and the down tangents their shape gives. */
const PICTURE_NEAR = 0.5
const PICTURE_SHAPE = FAR_PICTURE_HEIGHT / FAR_PICTURE_WIDTH

/** The far sea's disc: fine rings near the eye, where the surface curves away fastest on screen. */
function seaGeometry(): THREE.BufferGeometry {
  const positions = new Float32Array((SEA_RINGS * SEA_SPOKES + 1) * 3)
  for (let i = 0; i < SEA_RINGS; i++) {
    const radius = 3 * Math.pow(SEA_REACH / 3, i / (SEA_RINGS - 1))
    for (let j = 0; j < SEA_SPOKES; j++) {
      const a = (j / SEA_SPOKES) * Math.PI * 2, o = (1 + i * SEA_SPOKES + j) * 3
      positions[o] = Math.cos(a) * radius; positions[o + 2] = Math.sin(a) * radius
    }
  }
  const indices: number[] = []
  for (let j = 0; j < SEA_SPOKES; j++) indices.push(0, 1 + (j + 1) % SEA_SPOKES, 1 + j)
  for (let i = 0; i + 1 < SEA_RINGS; i++) for (let j = 0; j < SEA_SPOKES; j++) {
    const a = 1 + i * SEA_SPOKES + j, b = 1 + i * SEA_SPOKES + (j + 1) % SEA_SPOKES, c = a + SEA_SPOKES, d = b + SEA_SPOKES
    indices.push(a, b, c, b, d, c)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setIndex(indices)
  return geo
}
/** Milliseconds of generation a frame may spend where there is no worker. */
const SLICE_MS = 3
const W = ARCH_OPENING_WIDTH, H = ARCH_OPENING_HEIGHT
/** The picture's window: the opening and the margin the sheet overshoots it by, so no sight line through the sheet falls outside the picture. */
const WW = W + FAR_OPENING_MARGIN * 2, HH = H + FAR_OPENING_MARGIN * 2

/**
 * The far scene's colours are stored as sqrt(c / (1 + c)), c the light after the far world's own
 * exposure: light well over 1 (the sun) in eight bits.
 */
const encodeFar = (c: N): N => sqrt(c.div(c.add(1)))
const decodeFar = (s: N): N => { const q = s.mul(s); return q.div(max(float(1).sub(q), 1 / 64)) }

/** A camera whose frustum is a window: the opening, seen from wherever the eye is. */
class WindowCamera extends THREE.PerspectiveCamera {
  win: [number, number, number, number, number] | undefined
  setWindow(left: number, right: number, top: number, bottom: number, near: number): void {
    this.win = [left, right, top, bottom, near]
    this.updateProjectionMatrix()
  }
  override updateProjectionMatrix(): void {
    const w = this.win
    if (!w) { super.updateProjectionMatrix(); return }
    const reversed = (this as unknown as { reversedDepth?: boolean }).reversedDepth === true
    this.projectionMatrix.makePerspective(w[0], w[1], w[2], w[3], w[4], FAR_PLANE, this.coordinateSystem, reversed)
    this.projectionMatrixInverse.copy(this.projectionMatrix).invert()
  }
}

export interface FarViewOptions {
  renderer: THREE.WebGPURenderer
  /** The tier to draw at; read every update, so a change of quality level is picked up behind its veil. Default: the `arch.farView` setting. */
  tier?: () => FarViewTier
  /** Bend the opening with the planet curve as the world's other objects are. Off for a flat test scene. */
  curve?: boolean
  /** Generate in a worker (default) or in slices on the main thread. */
  worker?: boolean
  /** The frame's own light, which the far view dims to between destinations. */
  glow?: THREE.ColorRepresentation
  /** Bench only: never generate the ground, to look at the sky-and-haze view shown before it arrives. */
  holdGround?: boolean
  /**
   * Bench only: a magenta post in the far world, 30 m out from the far arch, 8 m to the left as
   * the driver sees it and centred on the opening's foot, so a capture can tell a mirrored or upturned picture from a true one.
   */
  benchMarker?: boolean
}

type Phase = 'idle' | 'swap' | 'wait' | 'dip' | 'show'

export class FarView {
  /** Fills the opening and shows the far view. Add it to the scene; FarView places it from the pose given to `update`. */
  readonly apertureMesh: THREE.Mesh
  /** 0 the opening as it stands, 1 the far view over the whole screen. The crossing drives it. */
  fill = 0
  /**
   * 0 the far view solid, 1 gone: how far the picture has dissolved into what is drawn behind it.
   * For the hand-back after a crossing: with `fill` at 1, ease this to 1 (or call `release`) and the
   * full-screen picture gives way to the real far world. Nothing else is drawn: no flash, no effect.
   */
  dissolve = 0
  /** The frame's light colour. */
  readonly glow = new THREE.Color(0xbfd8ff)
  /**
   * The driver's eye carried through the arch, in the far world's own coordinates, and the way it
   * looks from there. Set by `update` while the opening is in view: the place from which the far
   * world itself would show the same picture. For the bench's comparison and the crossing's arrival.
   */
  readonly farEye = new THREE.Vector3()
  readonly farLook = new THREE.Vector3(0, 0, -1)
  /** The far world's own exposure at its hour: what the game's renderer would use standing there. */
  farExposure = 0.3
  /** Counters for tests and tools. */
  readonly stats = { generations: 0, renders: 0, paints: 0, generationMs: 0, sliced: false }

  private readonly renderer: THREE.WebGPURenderer
  private readonly tierOf: () => FarViewTier
  private readonly curve: boolean
  private readonly useWorker: boolean
  private readonly holdGround: boolean
  private tier: FarViewTier
  private readonly scene = new THREE.Scene()
  private readonly ground: THREE.Mesh
  private readonly fine: THREE.Mesh
  private marker: THREE.Mesh | null = null
  private readonly sheet: THREE.Mesh
  private readonly dome: THREE.Mesh
  private readonly skyTex: THREE.DataTexture
  private readonly depthTex: THREE.DataTexture
  private cube: THREE.CubeRenderTarget | null = null
  private cubeCam: THREE.CubeCamera | null = null
  /** The painted tier's two stills from the far arch: 120 degrees across, and 40. */
  private wide: THREE.RenderTarget | null = null
  private long: THREE.RenderTarget | null = null
  private readonly wideCam = new WindowCamera(60, 1 / PICTURE_SHAPE, PICTURE_NEAR, FAR_PLANE)
  private readonly longCam = new WindowCamera(60, 1 / PICTURE_SHAPE, PICTURE_NEAR, FAR_PLANE)
  /** Copies the many-sample picture a still is painted through into the still itself. */
  private readonly blitFrom: N
  private readonly blit: THREE.QuadMesh
  private readonly deck: THREE.Mesh
  private readonly deckBase: Float32Array
  private readonly deckBaseNormals: Float32Array
  private deckKey = ''
  /** The radius the far world's planet is drawn with, metres (Infinity: flat). */
  farRadius = Infinity
  private plane: THREE.RenderTarget | null = null
  private readonly windowCam = new WindowCamera(60, WW / HH, 1, FAR_PLANE)
  private material: THREE.NodeMaterial | null = null

  private dest: ArchDestination | null = null
  /** The far arch's pose as handed in, if it was; else the one found on the coarse copy is used. */
  private given: ArchSite | null = null
  /** The pose in use: the one handed in, the coarse copy's own once it arrives, or a stand-in until then. */
  private site: ArchSite | null = null
  private releasing = 0
  private releaseSeconds = 0.6
  private hour: number | undefined
  private sun: [number, number, number] | null = null
  /** The far arch's place on its world (x, z) once it is known: the sun is found for an observer there. */
  private sunPlace: [number, number] | null = null
  /** What is on show: the destination key whose sky and ground are loaded. */
  private skyKey = ''
  private worldKey = ''
  private pendingWorld: { key: string; world: FarWorld; mesh: FarMesh; fine: FarMesh } | null = null
  private phase: Phase = 'idle'
  private dim = 0
  private haze = 1
  private wanted = false
  private requested = ''
  private requestId = 0
  private worker: Worker | null = null
  private steps: { key: string; gen: Generator<string, FarWorld, void>; centre: [number, number] | undefined } | null = null
  private paintDirty = true
  private sinceRender = Infinity
  private disposed = false

  // Shared uniforms. Far scene.
  private readonly uSun: N = uniform(new THREE.Vector3(0.3, 0.6, 0.2))
  private readonly uSunlight: N = uniform(new THREE.Vector3(1, 1, 1))
  /** The far planet's radius and 1 / radius (0: flat). */
  private readonly uRadius: N = uniform(1e9)
  private readonly uInvR: N = uniform(0)
  private readonly uFogToward: N = uniform(new THREE.Vector3(1, 1, 1))
  private readonly uFogAway: N = uniform(new THREE.Vector3(1, 1, 1))
  private readonly uFogSide: N = uniform(new THREE.Vector3(1, 1, 1))
  /** The sun's bearing on the ground, unit length. */
  private readonly uSunFlat: N = uniform(new THREE.Vector3(1, 0, 0))
  private readonly uFillSky: N = uniform(new THREE.Vector3(0.2, 0.3, 0.6))
  private readonly uFillGround: N = uniform(new THREE.Vector3(0.1, 0.1, 0.1))
  /** The far world's own exposure: what the game's tone mapping exposure would be standing there. */
  private readonly uExpose: N = uniform(0.3)
  private readonly uClouds: N = uniform(0)
  private readonly uAir: N = uniform(0.0006)
  private readonly uHaze: N = uniform(1)
  private readonly uDetail: N = uniform(1)
  private readonly uEdge: N = uniform(2000)
  private readonly uSeaCut: N = uniform(-1e9)
  private readonly uTime: N = uniform(0)
  private readonly uRockDark: N = uniform(new THREE.Color())
  private readonly uRockLight: N = uniform(new THREE.Color())
  private readonly uBanded: N = uniform(0)
  private readonly uInlandLava: N = uniform(0)
  private readonly uDeep: N = uniform(new THREE.Color())
  private readonly uShallow: N = uniform(new THREE.Color())
  private readonly uFloor: N = uniform(new THREE.Color())
  /** Weights of the sea's kind: water, lava, ice, none. */
  private readonly uKind: N = uniform(new THREE.Vector4(0, 0, 0, 1))
  /** World (x, z) of the far scene's origin and 1 / tile size, for the depth map. */
  private readonly uTile: N = uniform(new THREE.Vector3(0, 0, 1 / 2048))
  // The opening.
  private readonly uP: N = uniform(new THREE.Vector3())
  private readonly uR: N = uniform(new THREE.Vector3(1, 0, 0))
  private readonly uU: N = uniform(new THREE.Vector3(0, 1, 0))
  private readonly uN: N = uniform(new THREE.Vector3(0, 0, 1))
  private readonly uTurn: N = uniform(new THREE.Matrix3())
  private readonly uFill: N = uniform(0)
  private readonly uDim: N = uniform(0)
  private readonly uGlow: N = uniform(new THREE.Color())
  private readonly uGain: N = uniform(1)
  private readonly uAlpha: N = uniform(1)
  /** The picture's window on the opening's plane: 1 / width, 1 / height, its left edge and its top edge, metres from the opening's centre. */
  private readonly uWin: N = uniform(new THREE.Vector4(1 / WW, 1 / HH, -WW / 2, HH / 2))
  /** The eye the picture is read from, in the near arch's frame: along right, along up, and out from the plane. */
  private readonly uEye: N = uniform(new THREE.Vector3(0, 0, 10))

  private readonly frustum = new THREE.Frustum()
  private readonly sphere = new THREE.Sphere(new THREE.Vector3(), Math.hypot(WW, HH) / 2)
  private readonly m4 = new THREE.Matrix4()
  private readonly v = new THREE.Vector3()
  private readonly v2 = new THREE.Vector3()
  private readonly box: [number, number, number, number] = [0, 0, 0, 0]
  /** The least height the far viewpoint may have: the coarse copy's own ground there, so it is never under it. */
  private farFloor = -Infinity
  private readonly farP = new THREE.Vector3()
  private readonly farR = new THREE.Vector3()
  private readonly farU = new THREE.Vector3()
  private readonly farN = new THREE.Vector3()

  constructor(options: FarViewOptions) {
    this.renderer = options.renderer
    this.tierOf = options.tier ?? (() => farViewTier())
    this.curve = options.curve !== false
    this.useWorker = options.worker !== false && typeof Worker !== 'undefined'
    this.holdGround = options.holdGround === true
    if (options.glow !== undefined) this.glow.set(options.glow)
    this.tier = this.tierOf()

    // The sky as a small table of the scattering model's own radiance, read by direction.
    this.skyTex = new THREE.DataTexture(new Uint16Array(FAR_SKY_AZ * FAR_SKY_EL * 4), FAR_SKY_AZ, FAR_SKY_EL, THREE.RGBAFormat, THREE.HalfFloatType)
    this.skyTex.wrapS = THREE.RepeatWrapping
    this.skyTex.wrapT = THREE.ClampToEdgeWrapping
    this.skyTex.minFilter = this.skyTex.magFilter = THREE.LinearFilter
    this.skyTex.generateMipmaps = false
    this.skyTex.needsUpdate = true
    // Depth of the sea over each sample of the tile. One texel fewer than the copy's samples a side: the last repeats the first.
    const dn = FAR_WORLD_CELLS - 1
    this.depthTex = new THREE.DataTexture(new Uint8Array(dn * dn).fill(255), dn, dn, THREE.RedFormat, THREE.UnsignedByteType)
    this.depthTex.wrapS = this.depthTex.wrapT = THREE.RepeatWrapping
    this.depthTex.minFilter = this.depthTex.magFilter = THREE.LinearFilter
    this.depthTex.generateMipmaps = false
    this.depthTex.needsUpdate = true

    const empty = emptyFarMesh()
    const groundGeo = new THREE.BufferGeometry()
    groundGeo.setAttribute('position', new THREE.BufferAttribute(empty.positions, 3))
    groundGeo.setAttribute('normal', new THREE.BufferAttribute(empty.normals, 3))
    groundGeo.setAttribute('farColor', new THREE.BufferAttribute(empty.colors, 4, true))
    groundGeo.setIndex(new THREE.BufferAttribute(farMeshIndices(), 1))
    this.ground = new THREE.Mesh(groundGeo, this.groundMaterial(true))
    this.ground.frustumCulled = false
    this.ground.visible = false
    this.ground.renderOrder = 2
    this.sheet = new THREE.Mesh(seaGeometry(), this.sheetMaterial())
    this.sheet.frustumCulled = false
    this.sheet.renderOrder = 1
    this.dome = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 3), this.domeMaterial())
    // Far enough out to clear the window camera's near plane, which is the eye's whole distance from the arch.
    this.dome.scale.setScalar(FAR_PLANE * 0.5)
    this.dome.frustumCulled = false
    this.dome.renderOrder = 0
    // The finer ring round the far arch: the same shader, its own shape. The coarse ground is not drawn inside it.
    const emptyFine = emptyFarMesh(FAR_FINE_SIDE)
    const fineGeo = new THREE.BufferGeometry()
    fineGeo.setAttribute('position', new THREE.BufferAttribute(emptyFine.positions, 3))
    fineGeo.setAttribute('normal', new THREE.BufferAttribute(emptyFine.normals, 3))
    fineGeo.setAttribute('farColor', new THREE.BufferAttribute(emptyFine.colors, 4, true))
    fineGeo.setIndex(new THREE.BufferAttribute(farMeshIndices(FAR_FINE_SIDE), 1))
    this.fine = new THREE.Mesh(fineGeo, this.groundMaterial(false))
    this.fine.frustumCulled = false
    this.fine.visible = false
    this.fine.renderOrder = 3
    // The far arch's own footing: a plain slab at its sill, so the near sill meets stone running on, not water or dune.
    const slab = new THREE.BoxGeometry(ARCH_DECK_HALF_WIDTH * 2, DECK_DEPTH, ARCH_DECK_FRONT + ARCH_DECK_BACK).toNonIndexed()
    slab.translate(0, -DECK_DEPTH / 2, (ARCH_DECK_FRONT - ARCH_DECK_BACK) / 2)
    this.deckBase = new Float32Array(slab.getAttribute('position').array)
    this.deckBaseNormals = new Float32Array(slab.getAttribute('normal').array)
    this.deck = new THREE.Mesh(slab, this.deckMaterial())
    this.deck.frustumCulled = false
    this.deck.visible = false
    this.deck.renderOrder = 4
    this.scene.add(this.dome, this.sheet, this.ground, this.fine, this.deck)
    const copy = this.bare()
    copy.depthTest = false
    copy.depthWrite = false
    this.blitFrom = texture(this.skyTex, screenUV)
    copy.colorNode = vec4(this.blitFrom.rgb, 1)
    this.blit = new THREE.QuadMesh(copy)
    if (options.benchMarker) {
      const post = this.bare()
      post.depthTest = false
      this.bend(post)
      post.colorNode = vec4(encodeFar(vec3(1.2, 0, 1.2)), 1) // already exposed: the same magenta in every world
      this.marker = new THREE.Mesh(new THREE.BoxGeometry(2.5, 7, 2.5), post)
      this.marker.frustumCulled = false
      this.marker.renderOrder = 9
      this.scene.add(this.marker)
    }

    const opening = buildFarOpening()
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(opening.positions, 3))
    geo.setAttribute('farSquare', new THREE.BufferAttribute(opening.square, 2))
    geo.setIndex(new THREE.BufferAttribute(opening.indices, 1))
    geo.computeBoundingSphere()
    this.apertureMesh = new THREE.Mesh(geo)
    this.apertureMesh.name = 'world-arch-far-view'
    this.apertureMesh.visible = false
    registerAcrossWater(this.apertureMesh, 'auto')
    this.buildTier()
  }

  /** True once the destination's real ground is on show (or about to clear out of the haze). */
  get ready(): boolean { return this.dest !== null && this.worldKey === keyOf(this.dest, this.given) }

  /**
   * Where the far view looks out from: the pose handed in, or the arch site found on the coarse
   * copy once the far world is ready (null before that). The crossing can aim its arrival by it.
   */
  get farSite(): ArchSite | null { return this.given ?? (this.ready ? this.site : null) }

  /** True while `release` is dissolving the picture. */
  get isReleasing(): boolean { return this.releasing > 0 }

  /**
   * The hand-back: dissolve the full-screen picture into the real world over `seconds`, then put
   * `fill` and `dissolve` back to 0. Keep calling `update` with the same pose until `isReleasing` is false.
   */
  release(seconds = 0.6): void {
    this.releaseSeconds = Math.max(0.05, seconds)
    this.releasing = 1e-6
  }

  /** Give the true far pose once it is known (or null to go back to the coarse copy's own). */
  setFarSite(site: ArchSite | null): void {
    if (this.dest) this.setDestination(this.dest, site, this.hour)
  }

  /**
   * Toward the destination's sun, as its own clock and the far arch's place on its globe give it
   * (null: the hour handed to `setDestination`, or the hour the recipe opens at). The game's sun
   * moves with both, so the caller that knows the destination room's clock should hand this in.
   * Call when the sun has moved enough to see: it refills the sky table and redraws the picture.
   *
   * Nothing calls this yet. Until the server sends a destination room's day anchor (`sun.timeOfDay`,
   * `sun.dayEpoch`, `sun.dayLength`) with the destination, the far view shows the recipe's hour at
   * the far site. That is exact for a public world nobody has entered. An occupied room whose host
   * moved its day anchor shows a different hour through the arch than the player arrives in.
   */
  setSun(sun: readonly [number, number, number] | null): void {
    this.sun = sun ? [sun[0], sun[1], sun[2]] : null
    if (!this.dest || this.skyKey === '') return
    this.applySky(this.skyNow())
    this.paintDirty = true
  }

  /** The tier in use and the bytes of GPU memory its picture takes. */
  get targetBytes(): number { return farViewTargetBytes(this.tier, WW / HH) }

  /**
   * The world to show. `farSite` is where its arch stands, if the caller knows; left out, the far
   * world's generation finds the site on its coarse copy and the view looks out from there. Cheap: nothing is generated until a player
   * is near and looking (`prepare`, or `update` in range). `hour` is the destination's hour of
   * day if it is known; absent, the hour its recipe opens at.
   */
  setDestination(dest: ArchDestination, farSite?: ArchSite | null, hour?: number): void {
    const given = farSite ?? null
    const same = this.dest !== null && this.dest.recipe === dest.recipe && this.dest.seed === dest.seed && keyOf(dest, given) === keyOf(this.dest, this.given) && hour === this.hour
    if (same) return
    this.dest = { recipe: dest.recipe, seed: dest.seed }
    this.given = given
    // Until the coarse copy brings its own site, only the sky shows: any upright pose will do for that.
    this.site = given ?? STAND_IN
    this.hour = hour
    this.pendingWorld = null
    this.steps = null
    this.phase = 'swap'
    if (this.wanted) this.request()
  }

  /** Start generating the destination now. Call when a player is near and looking; `update` calls it too. */
  prepare(): void {
    this.wanted = true
    if (this.dest) this.request()
  }

  /**
   * Once a frame, before the world is drawn. `nearArchPose` is this world's arch. Out of range or
   * out of view this returns at once and the opening is not drawn.
   */
  update(camera: THREE.PerspectiveCamera, nearArchPose: PortalPose, dt: number): void {
    if (this.disposed) return
    const mesh = this.apertureMesh
    const want = this.tierOf()
    if (want !== this.tier) { this.tier = want; this.buildTier() }
    if (!this.dest || !this.site) { mesh.visible = false; return }

    const near = orthonormalPortalFrame(nearArchPose.n, nearArchPose.up)
    const p = nearArchPose.p
    this.uP.value.set(p[0], p[1], p[2])
    this.uR.value.fromArray(near.right); this.uU.value.fromArray(near.up); this.uN.value.fromArray(near.n)
    mesh.position.set(p[0], p[1], p[2])
    this.m4.makeBasis(this.uR.value, this.uU.value, this.uN.value)
    mesh.quaternion.setFromRotationMatrix(this.m4)
    mesh.updateMatrixWorld()

    const eye = camera.getWorldPosition(this.v)
    const dx = eye.x - p[0], dy = eye.y - p[1], dz = eye.z - p[2]
    const dist = Math.sqrt(dx * dx + dy * dy + dz * dz)
    const range = archFarRange.value
    const front = dx * near.n[0] + dy * near.n[1] + dz * near.n[2]
    if (this.releasing > 0) {
      this.releasing += Math.min(dt, 0.1) / this.releaseSeconds
      const k = Math.min(1, this.releasing)
      this.dissolve = k * k * (3 - 2 * k)
      if (this.releasing >= 1) { this.releasing = 0; this.fill = 0; this.dissolve = 0 }
    }
    const filling = this.fill > 0
    const inRange = dist < range && (front > 0 || filling)
    mesh.visible = inRange
    mesh.frustumCulled = !filling
    if (!inRange) return
    if (!filling) {
      this.frustum.setFromProjectionMatrix(this.m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse), camera.coordinateSystem)
      this.sphere.center.set(p[0], p[1], p[2])
      if (!this.frustum.intersectsSphere(this.sphere)) return
    }

    this.prepare()
    this.pump()
    this.advance(dt)

    // The far arch's frame, and the turn that carries a sight line through: -n in, +n out, up to up.
    const far = orthonormalPortalFrame(this.site.pose.n, this.site.pose.up)
    this.farR.fromArray(far.right); this.farU.fromArray(far.up); this.farN.fromArray(far.n)
    const fp = this.site.pose.p
    // The far scene's origin is the far arch's ground point: small numbers, exact at any world size.
    this.farP.set(0, Math.max(fp[1], this.farFloor), 0)
    this.uTile.value.set(fp[0], fp[2], this.uTile.value.z)
    this.placeDeck()
    // The driver's left is +right of the far arch: a sight line through the opening turns half round.
    this.marker?.position.copy(this.farP).addScaledVector(this.farN, 30).addScaledVector(this.farR, 8).addScaledVector(this.farU, -H / 2)
    const r1 = near.right, u1 = near.up, n1 = near.n, r2 = far.right, u2 = far.up, n2 = far.n
    const t = this.uTurn.value.elements // column major: turn = -r2 r1^T + u2 u1^T - n2 n1^T
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) t[c * 3 + r] = -r2[r] * r1[c] + u2[r] * u1[c] - n2[r] * n1[c]

    const fill = Math.min(1, Math.max(0, this.fill))
    this.uFill.value = fill
    this.uDim.value = this.dim
    this.uGlow.value.copy(this.glow)
    this.uHaze.value = this.haze
    this.uDetail.value = archFarDetail.value
    // The picture holds the far world's light at the far world's own exposure. Divided by this
    // world's exposure here, the main scene's tone mapping multiplies it back: what reaches the
    // screen is the far world exposed and tone mapped exactly as the game shows it from inside.
    const exposure = this.renderer.toneMappingExposure > 1e-3 ? this.renderer.toneMappingExposure : 1
    this.uGain.value = archFarExposure.value / exposure
    this.uAlpha.value = (filling ? 1 : Math.min(1, (range - dist) / (range * 0.12))) * (1 - Math.min(1, Math.max(0, this.dissolve)))
    this.uTime.value += dt
    this.uExpose.value = this.farExposure

    // The eye carried through the arch: (a, b, c) in the near frame is (-a, b, -c) in the far frame.
    const a = dx * r1[0] + dy * r1[1] + dz * r1[2], b = dx * u1[0] + dy * u1[1] + dz * u1[2]
    const depth = Math.max(front, MIN_EYE)
    this.uEye.value.set(a, b, depth)
    this.farEye.set(fp[0], this.farP.y, fp[2]).addScaledVector(this.farR, -a).addScaledVector(this.farU, b).addScaledVector(this.farN, -depth)
    this.farLook.set(0, 0, -1).transformDirection(camera.matrixWorld).applyMatrix3(this.uTurn.value).normalize()

    if (this.tier === FAR_VIEW_PAINTED) {
      if (this.paintDirty) this.paint()
      return
    }
    this.sinceRender += dt
    if (this.tier === FAR_VIEW_LOW_RATE && this.sinceRender < FAR_LOW_RATE_INTERVAL && !this.paintDirty) return
    const cam = this.windowCam
    cam.position.copy(this.farP).addScaledVector(this.farR, -a).addScaledVector(this.farU, b).addScaledVector(this.farN, -depth)
    // Looking out along the far normal: camera x is n x up (which is -right), y is up, z is -n.
    this.v.copy(this.farR).negate()
    this.m4.makeBasis(this.v, this.farU, this.v2.copy(this.farN).negate())
    cam.quaternion.setFromRotationMatrix(this.m4)
    cam.updateMatrixWorld()
    // The window: the opening, and as the far view fills the screen, the screen's own reach on the
    // opening's plane, so the picture's pixels are spent on what the screen shows.
    let left = -WW / 2, right = WW / 2, top = HH / 2, bottom = -HH / 2
    if (fill > 0) {
      const box = this.screenOnPlane(camera, r1, u1, n1, a, b, depth)
      if (box && fill >= 1) { left = box[0]; right = box[1]; top = box[2]; bottom = box[3] }
      else if (box) { left = Math.min(left, box[0]); right = Math.max(right, box[1]); top = Math.max(top, box[2]); bottom = Math.min(bottom, box[3]) }
      else { const s = 1 + fill * FILL_WINDOW; left *= s; right *= s; top *= s; bottom *= s }
    }
    cam.setWindow(left - a, right - a, top - b, bottom - b, depth)
    this.uWin.value.set(1 / (right - left), 1 / (top - bottom), left, top)
    this.draw(() => {
      this.renderer.setRenderTarget(this.plane)
      this.renderer.render(this.scene, cam)
    })
    this.stats.renders++
    this.sinceRender = 0
    this.paintDirty = false
  }

  /** Stand the far arch's footing at the far sill, in the far scene's own coordinates. Only when the far pose moves. */
  private placeDeck(): void {
    const key = `${this.farP.y.toFixed(2)}:${this.farN.x.toFixed(4)},${this.farN.z.toFixed(4)}`
    if (key === this.deckKey) return
    this.deckKey = key
    const position = this.deck.geometry.getAttribute('position') as THREE.BufferAttribute
    const normal = this.deck.geometry.getAttribute('normal') as THREE.BufferAttribute
    const at = position.array as Float32Array, to = normal.array as Float32Array
    const r = this.farR, u = this.farU, n = this.farN, sill = this.farP.y - H / 2
    for (let i = 0; i < this.deckBase.length; i += 3) {
      const x = this.deckBase[i], y = this.deckBase[i + 1], z = this.deckBase[i + 2]
      at[i] = this.farP.x + r.x * x + u.x * y + n.x * z
      at[i + 1] = sill + r.y * x + u.y * y + n.y * z
      at[i + 2] = this.farP.z + r.z * x + u.z * y + n.z * z
      const nx = this.deckBaseNormals[i], ny = this.deckBaseNormals[i + 1], nz = this.deckBaseNormals[i + 2]
      to[i] = r.x * nx + u.x * ny + n.x * nz; to[i + 1] = r.y * nx + u.y * ny + n.y * nz; to[i + 2] = r.z * nx + u.z * ny + n.z * nz
    }
    position.needsUpdate = true
    normal.needsUpdate = true
    this.paintDirty = true
  }

  /**
   * Where the screen's four corners meet the opening's plane, seen from the eye at (a, b, depth) in
   * the near arch's frame: left, right, top, bottom in metres from the opening's centre, a little
   * past the screen's edge. Null when a corner's sight line does not reach the plane.
   */
  private screenOnPlane(camera: THREE.PerspectiveCamera, r1: readonly number[], u1: readonly number[], n1: readonly number[], a: number, b: number, depth: number): [number, number, number, number] | null {
    let left = Infinity, right = -Infinity, top = -Infinity, bottom = Infinity
    for (let i = 0; i < 4; i++) {
      const d = this.v2.set(i & 1 ? 1 : -1, i & 2 ? 1 : -1, 0.5).applyMatrix4(camera.projectionMatrixInverse).normalize().transformDirection(camera.matrixWorld)
      const toward = -(d.x * n1[0] + d.y * n1[1] + d.z * n1[2])
      if (toward < 0.08) return null
      const k = depth / toward
      const x = a + (d.x * r1[0] + d.y * r1[1] + d.z * r1[2]) * k, y = b + (d.x * u1[0] + d.y * u1[1] + d.z * u1[2]) * k
      left = Math.min(left, x); right = Math.max(right, x); top = Math.max(top, y); bottom = Math.min(bottom, y)
    }
    const px = (right - left) * FILL_PAD, py = (top - bottom) * FILL_PAD
    const box = this.box
    box[0] = left - px; box[1] = right + px; box[2] = top + py; box[3] = bottom - py
    return box
  }

  /**
   * Covered preparation: draws the far scene once into this tier's picture, so its pipelines exist
   * before a player can see the arch. Call during world entry and behind the settings veil.
   */
  warm(): void {
    if (this.disposed) return
    const ground = this.ground.visible
    this.ground.visible = this.fine.visible = this.deck.visible = true
    try {
      if (this.tier === FAR_VIEW_PAINTED) this.paint()
      else this.draw(() => { this.renderer.setRenderTarget(this.plane); this.renderer.render(this.scene, this.windowCam) })
    } finally { this.ground.visible = this.fine.visible = this.deck.visible = ground }
    this.paintDirty = true
  }

  /** The opening, for the game's covered precompile of the main scene. */
  precompileMeshes(): Iterable<THREE.Mesh> { return [this.apertureMesh] }
  precompileQualityMeshes(): Iterable<THREE.Mesh> { return this.precompileMeshes() }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    unregisterAcrossWater(this.apertureMesh)
    this.apertureMesh.removeFromParent()
    this.worker?.terminate()
    this.worker = null
    this.steps = null
    this.cube?.dispose(); this.plane?.dispose(); this.wide?.dispose(); this.long?.dispose()
    ;(this.blit.material as THREE.Material).dispose()
    this.material?.dispose()
    this.apertureMesh.geometry.dispose()
    for (const m of [this.ground, this.fine, this.sheet, this.dome, this.deck]) { m.geometry.dispose(); (m.material as THREE.Material).dispose() }
    this.skyTex.dispose(); this.depthTex.dispose()
  }

  // -------------------------------------------------------------------------------------
  // Generation
  // -------------------------------------------------------------------------------------

  private request(): void {
    const dest = this.dest, site = this.given
    if (!dest || this.holdGround) return
    const key = keyOf(dest, site) + '@' + (this.hour ?? '')
    if (this.requested === key) return
    this.requested = key
    this.stats.generations++
    const centre: [number, number] | undefined = site ? [site.pose.p[0], site.pose.p[2]] : undefined
    if (this.useWorker) {
      try {
        this.worker ??= this.startWorker()
        const message: FarWorldRequest = { id: ++this.requestId, dest, centre, hour: this.hour }
        this.worker.postMessage(message)
        return
      } catch { this.worker = null }
    }
    this.stats.sliced = true
    this.steps = { key, gen: farWorldSteps(dest, this.hour, undefined, centre), centre }
  }

  private startWorker(): Worker {
    const worker = new Worker(new URL('./farWorld.worker.ts', import.meta.url), { type: 'module' })
    worker.onmessage = (event: MessageEvent<FarWorldResponse>) => {
      const data = event.data
      if (data.id !== this.requestId || this.disposed) return
      if ('error' in data) { this.fallBack(); return }
      this.stats.generationMs = data.ms
      this.pendingWorld = { key: this.requested, world: data.world, mesh: data.mesh, fine: data.fine }
    }
    worker.onerror = () => { this.fallBack() }
    return worker
  }

  /** The worker failed: generate in slices instead, from the start. */
  private fallBack(): void {
    this.worker?.terminate()
    this.worker = null
    if (!this.dest || this.disposed) return
    this.stats.sliced = true
    const centre: [number, number] | undefined = this.given ? [this.given.pose.p[0], this.given.pose.p[2]] : undefined
    this.steps = { key: this.requested, gen: farWorldSteps(this.dest, this.hour, undefined, centre), centre }
  }

  /** A few milliseconds of sliced generation, where there is no worker. */
  private pump(): void {
    const s = this.steps
    if (!s) return
    const start = performance.now()
    while (performance.now() - start < SLICE_MS) {
      const r = s.gen.next()
      if (!r.done) continue
      this.steps = null
      const cx = s.centre ? s.centre[0] : r.value.site.pose.p[0], cz = s.centre ? s.centre[1] : r.value.site.pose.p[2]
      if (s.key === this.requested) this.pendingWorld = { key: s.key, world: r.value, mesh: buildFarMesh(r.value, cx, cz), fine: buildFarFineMesh(r.value, cx, cz) }
      return
    }
  }

  // -------------------------------------------------------------------------------------
  // What is on show
  // -------------------------------------------------------------------------------------

  /** Dim, swap and clear. The opening always shows something true of the destination. */
  private advance(dt: number): void {
    const step = Math.min(dt, 0.1)
    const toward = (v: number, target: number, rate: number) => (v < target ? Math.min(target, v + rate * step) : Math.max(target, v - rate * step))
    const key = keyOf(this.dest!, this.given) + '@' + (this.hour ?? '')
    const arrived = this.pendingWorld !== null && this.pendingWorld.key === key
    if (this.phase === 'swap') {
      this.dim = toward(this.dim, 0.1, 5)
      if (this.dim <= 0.1) {
        // The destination's sky and horizon: instant, no terrain needed.
        this.sunPlace = this.given ? [this.given.pose.p[0], this.given.pose.p[2]] : null
        this.applySky(this.skyNow())
        this.ground.visible = this.fine.visible = this.deck.visible = false
        this.farFloor = -Infinity
        this.haze = 1
        this.skyKey = key
        this.worldKey = ''
        this.paintDirty = true
        this.phase = 'wait'
      }
    } else if (this.phase === 'wait') {
      this.dim = toward(this.dim, 0.5, 2)
      // A painted picture cannot clear gradually, and a view that takes its pose from the arriving world turns as it loads: both dim first.
      if (arrived) this.phase = this.tier === FAR_VIEW_PAINTED || !this.given ? 'dip' : 'show'
      if (arrived && this.phase === 'show') this.load()
    } else if (this.phase === 'dip') {
      this.dim = toward(this.dim, 0.1, 4)
      if (this.dim <= 0.1) { this.load(); if (this.tier === FAR_VIEW_PAINTED) this.haze = 0; this.phase = 'show' }
    } else if (this.phase === 'show') {
      this.dim = toward(this.dim, 1, 2.2)
      const before = this.haze
      this.haze = toward(this.haze, 0, 1.3)
      if (this.haze !== before && this.tier !== FAR_VIEW_PAINTED) this.paintDirty = true
      if (this.dim >= 1 && this.haze <= 0) this.phase = 'idle'
    }
  }

  /** The destination's sky for the sun handed in, or for its hour. */
  private skyNow(): ReturnType<typeof farSky> {
    return farSky(farRecipe(this.dest!), { hour: this.hour, sun: this.sun ?? undefined, place: this.sunPlace ?? undefined })
  }

  private applySky(s: ReturnType<typeof farSky>): void {
    const { sky, air } = s
    const out = this.skyTex.image.data as Uint16Array
    for (let i = 0, n = FAR_SKY_AZ * FAR_SKY_EL; i < n; i++) {
      out[i * 4] = THREE.DataUtils.toHalfFloat(sky.dome[i * 3]); out[i * 4 + 1] = THREE.DataUtils.toHalfFloat(sky.dome[i * 3 + 1])
      out[i * 4 + 2] = THREE.DataUtils.toHalfFloat(sky.dome[i * 3 + 2]); out[i * 4 + 3] = THREE.DataUtils.toHalfFloat(1)
    }
    this.skyTex.needsUpdate = true
    this.uSun.value.fromArray(sky.sun)
    this.uSunlight.value.fromArray(sky.sunlight)
    this.uFogToward.value.fromArray(sky.fog.toward); this.uFogAway.value.fromArray(sky.fog.away); this.uFogSide.value.fromArray(sky.fog.side)
    this.farRadius = this.dest ? farPlanetRadius(farRecipe(this.dest)) : Infinity
    const round = Number.isFinite(this.farRadius) && this.farRadius > 0
    this.uRadius.value = round ? this.farRadius : 1e9
    this.uInvR.value = round ? 1 / this.farRadius : 0
    const flat = Math.hypot(sky.sun[0], sky.sun[2])
    if (flat > 1e-5) this.uSunFlat.value.set(sky.sun[0] / flat, 0, sky.sun[2] / flat)
    this.uFillSky.value.fromArray(sky.fillSky)
    this.uFillGround.value.fromArray(sky.fillGround)
    this.farExposure = sky.exposure
    this.uExpose.value = sky.exposure
    this.uClouds.value = sky.clouds
    this.uAir.value = air.density * AIR_GAIN * archFarAir.value
  }

  /** Put the arrived world's ground and sea into the far scene. */
  private load(): void {
    const arrived = this.pendingWorld
    if (!arrived) return
    this.pendingWorld = null
    const { world, mesh } = arrived
    const fill = (geo: THREE.BufferGeometry, from: FarMesh) => {
      const set = (name: string, array: Float32Array | Uint8Array) => {
        const attr = geo.getAttribute(name) as THREE.BufferAttribute
        if (attr.array.length === array.length) { attr.array = array; attr.needsUpdate = true }
      }
      set('position', from.positions); set('normal', from.normals); set('farColor', from.colors)
    }
    fill(this.ground.geometry, mesh)
    fill(this.fine.geometry, arrived.fine)
    // The depth map drops the copy's last row and column, which repeat its first.
    const n = world.resolution, dn = FAR_WORLD_CELLS - 1, depth = this.depthTex.image.data as Uint8Array
    if (n === FAR_WORLD_CELLS) for (let z = 0; z < dn; z++) depth.set(world.depth.subarray(z * n, z * n + dn), z * dn)
    this.depthTex.needsUpdate = true
    { const at = (this.given ?? world.site).pose.p; this.sunPlace = [at[0], at[2]] }
    this.applySky(this.skyNow())
    const kind = world.liquid.kind
    this.uKind.value.set(kind === 'water' ? 1 : 0, kind === 'lava' ? 1 : 0, kind === 'ice' ? 1 : 0, kind === 'none' ? 1 : 0)
    this.uDeep.value.setHex(world.liquid.deep); this.uShallow.value.setHex(world.liquid.shallow)
    this.uRockDark.value.setHex(world.rock.dark); this.uRockLight.value.setHex(world.rock.light)
    this.uFloor.value.setHex(world.rock.dark).lerp(new THREE.Color(world.rock.light), 0.5)
    this.uBanded.value = world.rock.banded ? 1 : 0
    this.uInlandLava.value = world.inlandLava ? 1 : 0
    this.uTile.value.z = 1 / world.size
    this.uEdge.value = (FAR_MESH_SIDE - 1) / 2 * world.cell
    // A sea hides the ground under it by a cut in the ground's own shader: an exact shoreline at any distance.
    this.uSeaCut.value = kind === 'none' ? -1e9 : world.liquid.level
    this.sheet.position.y = kind === 'none' ? world.lowest - 1 : world.liquid.level
    if (!this.given) this.site = world.site
    // A site handed in was found on the real ground; the coarse copy's ground there may stand a little higher.
    this.farFloor = farHeightAt(world, this.site!.pose.p[0], this.site!.pose.p[2]) + 1.6
    this.ground.visible = this.fine.visible = this.deck.visible = true
    this.worldKey = keyOf(this.dest!, this.given)
    this.paintDirty = true
  }

  // -------------------------------------------------------------------------------------
  // Drawing the far scene
  // -------------------------------------------------------------------------------------

  /** Run `body` with the renderer set for an offscreen draw, then put everything back. */
  private draw(body: () => void): void {
    const r = this.renderer
    const mrtHost = r as unknown as { getMRT?: () => unknown; setMRT?: (mrt: unknown) => void }
    const saved = { target: r.getRenderTarget(), face: r.getActiveCubeFace(), mip: r.getActiveMipmapLevel(), autoClear: r.autoClear, mrt: mrtHost.getMRT?.() }
    try {
      mrtHost.setMRT?.(null)
      r.autoClear = true
      const eye = this.tier === FAR_VIEW_PAINTED ? this.farP : this.windowCam.position
      this.dome.position.copy(eye)
      this.sheet.position.x = eye.x; this.sheet.position.z = eye.z
      body()
    } finally {
      mrtHost.setMRT?.(saved.mrt ?? null)
      r.autoClear = saved.autoClear
      r.setRenderTarget(saved.target, saved.face, saved.mip)
    }
  }

  /**
   * Paint the far scene from the far arch, once per destination. As two stills: each drawn through
   * a many-sample picture that lives only for this call, then copied into the still. As a cube: six small draws.
   */
  private paint(): void {
    if (this.wide && this.long) {
      // Four samples a pixel where the level affords the memory. Else one sample in a picture 1.4 times the
      // size each way, which the copy below smooths down: WebGPU has no two-sample picture, only one or four.
      const fine = archFarPaint.value >= 0.5
      const grow = fine ? 1 : FAR_PAINT_GROW
      const through = new THREE.RenderTarget(Math.round(FAR_PICTURE_WIDTH * grow), Math.round(FAR_PICTURE_HEIGHT * grow), { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: false, depthBuffer: true, samples: fine ? FAR_PICTURE_SAMPLES : 0 })
      through.texture.minFilter = through.texture.magFilter = THREE.LinearFilter
      try {
        this.draw(() => {
          const stills: [WindowCamera, number, THREE.RenderTarget][] = [[this.wideCam, FAR_WIDE_TAN, this.wide!], [this.longCam, FAR_LONG_TAN, this.long!]]
          for (const [cam, tan, into] of stills) {
            // At the far arch, looking out along its normal: camera x is -right, y is up, z is -n.
            cam.position.copy(this.farP)
            this.m4.makeBasis(this.v.copy(this.farR).negate(), this.farU, this.v2.copy(this.farN).negate())
            cam.quaternion.setFromRotationMatrix(this.m4)
            cam.updateMatrixWorld()
            const across = PICTURE_NEAR * tan, down = across * PICTURE_SHAPE
            cam.setWindow(-across, across, down, -down, PICTURE_NEAR)
            this.renderer.setRenderTarget(through)
            this.renderer.render(this.scene, cam)
            this.blitFrom.value = through.texture
            this.renderer.setRenderTarget(into)
            this.blit.render(this.renderer)
          }
        })
      } finally {
        this.blitFrom.value = this.skyTex
        through.dispose()
      }
      this.stats.paints++
      this.paintDirty = false
      return
    }
    if (!this.cube || !this.cubeCam) return
    this.cubeCam.position.copy(this.farP)
    this.cubeCam.updateMatrixWorld()
    this.draw(() => { this.cubeCam!.update(this.renderer as never, this.scene) })
    this.stats.paints++
    this.paintDirty = false
  }

  /** Make this tier's picture and the opening's material for it. Only ever behind a cover. */
  private buildTier(): void {
    this.cube?.dispose(); this.cube = null; this.cubeCam = null
    this.wide?.dispose(); this.wide = null
    this.long?.dispose(); this.long = null
    this.plane?.dispose(); this.plane = null
    this.material?.dispose()
    if (this.tier === FAR_VIEW_PAINTED && FAR_PAINTED_AS === 'pictures') {
      const still = (): THREE.RenderTarget => {
        const t = new THREE.RenderTarget(FAR_PICTURE_WIDTH, FAR_PICTURE_HEIGHT, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: false, depthBuffer: false, samples: 0 })
        t.texture.minFilter = t.texture.magFilter = THREE.LinearFilter
        return t
      }
      this.wide = still()
      this.long = still()
    } else if (this.tier === FAR_VIEW_PAINTED) {
      this.cube = new THREE.CubeRenderTarget(FAR_CUBE_SIZE, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: false, depthBuffer: true })
      this.cube.texture.minFilter = this.cube.texture.magFilter = THREE.LinearFilter
      this.cubeCam = new THREE.CubeCamera(0.5, FAR_PLANE, this.cube)
    } else {
      const w = FAR_PLANE_WIDTH[this.tier], h = Math.round(w * HH / WW)
      this.plane = new THREE.RenderTarget(w, h, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, generateMipmaps: false, depthBuffer: true, samples: FAR_PLANE_SAMPLES })
      this.plane.texture.minFilter = this.plane.texture.magFilter = THREE.LinearFilter
    }
    this.material = this.openingMaterial()
    this.apertureMesh.material = this.material
    this.paintDirty = true
    this.sinceRender = Infinity
  }

  // -------------------------------------------------------------------------------------
  // Materials. One of each for every world: a change of destination changes numbers, never a shader.
  // -------------------------------------------------------------------------------------

  /** Sky radiance toward a unit direction, from the table. Below the horizon it is the horizon's. */
  private skyAt(dir: N): N {
    const az = atan(dir.z, dir.x).div(Math.PI * 2).add(0.5 / FAR_SKY_AZ)
    const el = asin(clamp(dir.y, 0, 1))
    const row = sqrt(el.div(Math.PI / 2)).mul(FAR_SKY_EL - 1)
    return texture(this.skyTex, vec2(az, row.add(0.5).div(FAR_SKY_EL))).rgb
  }

  /** `rgb` at `world` seen through the far world's own air, which thickens to all haze while the ground is not ready. */
  private aired(rgb: N, world: N, edge: N): N {
    const sight = world.sub(cameraPosition)
    const dist = length(sight)
    const flat = normalize(vec3(sight.x, 0, sight.z).add(vec3(1e-4, 0, 0)))
    const thick = dist.mul(this.uAir)
    const f = max(max(float(1).sub(exp(thick.mul(thick).negate())), edge), this.uHaze)
    // The fog's colour as the game gives it: the horizon to the sun's side, leaning to the horizon
    // away from the sun or, in a lobe round its bearing, toward it. Each capped as the game caps it.
    const bearing = dot(flat, this.uSunFlat)
    const fog = mix(mix(this.uFogSide, this.uFogAway, max(bearing.negate(), 0)), this.uFogToward, pow(max(bearing, 0), 4))
    return mix(rgb, fog, f)
  }

  /** Light in the far world's units, exposed as that world exposes it and packed for the picture. */
  private stored(rgb: N): N { return encodeFar(rgb.mul(this.uExpose)) }

  /** A far scene vertex where it really is, on the flat ground the world is generated as. */
  private flatWorld(): N { return modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz }

  /**
   * Draw a far material on the round planet: the game's own mapping (curve.ts `curveOffsetAt`),
   * with the far eye as its anchor and the far world's radius. A point d away along the ground
   * goes to angle d / R on the sphere: sideways to (R + y) sin(t), down by (R + y)(1 - cos(t)).
   * The far scene's meshes are only ever moved, never turned or scaled, so a move in the world is the same move in the mesh.
   */
  private bend(m: THREE.NodeMaterial): void {
    const flat = this.flatWorld()
    const delta = flat.xz.sub(cameraPosition.xz)
    const d = max(length(delta), 1e-4)
    const t = min(d.mul(this.uInvR), Math.PI)
    const r = this.uRadius.add(flat.y)
    const k = r.mul(sin(t)).div(d).sub(1)
    const move = vec3(delta.x.mul(k), r.mul(cos(t).sub(1)), delta.y.mul(k))
    m.positionNode = positionGeometry.add(select(this.uInvR.greaterThan(0), move, vec3(0, 0, 0)))
  }

  /** The far arch's footing: plain dark stone in the far world's light and air. */
  private deckMaterial(): THREE.NodeMaterial {
    const m = this.bare()
    this.bend(m)
    m.colorNode = Fn(() => {
      const world = this.flatWorld().toVarying('farFlat')
      const n = normalize(attribute('normal', 'vec3'))
      const albedo = vec3(0.075, 0.078, 0.086).mul(float(1).add(fastNoise3(world.mul(0.9)).mul(0.14)))
      const fill = mix(this.uFillGround, this.uFillSky, n.y.mul(0.5).add(0.5))
      const lit = albedo.mul(this.uSunlight.mul(max(dot(n, this.uSun), 0)).add(fill)).div(Math.PI)
      return vec4(this.stored(this.aired(lit, world, float(0))), 1)
    })()
    return m
  }

  private bare(): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial()
    m.fog = false
    m.toneMapped = false
    m.lights = false
    return m
  }

  private domeMaterial(): THREE.NodeMaterial {
    const m = this.bare()
    m.side = THREE.BackSide
    m.depthTest = false
    m.depthWrite = false
    m.colorNode = Fn(() => {
      const dir = normalize(positionLocal)
      const sky = this.skyAt(dir).toVar()
      const cosS = max(dot(dir, this.uSun), 0)
      // The sun's disc, a little larger than life so a 512 px picture holds it. Its glow is the sky model's own.
      const disc = smoothstep(0.99985, 0.99995, cosS).mul(40)
      sky.addAssign(this.uSunlight.mul(disc))
      // High thin cloud from the recipe's cover: still, and lit by that world's sun.
      const up = max(dir.y, 0.0)
      const at = vec3(dir.x, dir.z, 0.37).div(up.add(0.14)).mul(0.9)
      const puff = fastFractalNoise3(at, 3).mul(0.5).add(0.5)
      const cover = smoothstep(float(1.02).sub(this.uClouds.mul(0.75)), float(1.32).sub(this.uClouds.mul(0.75)), puff.add(0.25))
        .mul(smoothstep(0.015, 0.2, dir.y)).mul(smoothstep(0, 0.05, this.uClouds))
      // White cloud lit as ground is: the sun from a middling angle and the sky's fill.
      const lit = this.uSunlight.mul(0.5).add(this.uFillSky).mul(0.9 / Math.PI)
      sky.assign(mix(sky, lit, cover.mul(0.8)))
      return vec4(this.stored(sky), 1)
    })()
    return m
  }

  /** The far ground. `coarse`: the two-tile copy, which leaves the finer ring's square to the ring. */
  private groundMaterial(coarse: boolean): THREE.NodeMaterial {
    const m = this.bare()
    this.bend(m)
    m.colorNode = Fn(() => {
      const world = this.flatWorld().toVarying('farFlat')
      If(world.y.lessThan(this.uSeaCut), () => { Discard() })
      if (coarse) If(max(abs(world.x), abs(world.z)).lessThan(FAR_FINE_REACH - 6), () => { Discard() })
      const tint = attribute('farColor', 'vec4')
      const base = normalize(attribute('normal', 'vec3'))
      // Between the coarse samples: grain at two scales, strata on banded cliffs, and a bent normal for the light to catch.
      const g1 = fastNoise3(world.mul(0.045)), g2 = fastNoise3(world.mul(0.31).add(7.3)), g3 = fastNoise3(world.mul(0.31).add(31.7))
      // And at the scale of a boulder field or a dune's ripple, which a 16 m sample cannot hold.
      const g4 = fastNoise3(world.mul(0.11).add(13.1)), g5 = fastNoise3(world.mul(0.11).add(57.9))
      // Close to the doorway the ground needs grain at the scale of a hand and a boot, or it reads as a smear.
      const close = smoothstep(140, 16, length(world.sub(cameraPosition)))
      const grain = fastNoise3(world.mul(1.9)).mul(0.13).add(fastNoise3(world.mul(6.7).add(3.1)).mul(0.09)).mul(close)
      const albedo = pow(tint.rgb, vec3(2.2)).mul(float(1).add(g1.mul(0.12).add(g2.mul(0.14)).add(grain).mul(this.uDetail))).toVar()
      const slope = float(1).sub(base.y)
      // Cliffs are the game's own rock (terrain/material.ts): the palette's two rock colours, mixed
      // by strata that follow height and by the rock's grain. The coarse shape's slopes are gentler
      // than the real ground's, so rock begins at a gentler slope here.
      const strata = sin(world.y.mul(0.3).add(g1.mul(7)).add(g4.mul(2.5))).mul(0.5).add(0.5)
      const rock = mix(this.uRockDark, this.uRockLight, clamp(strata.mul(0.22).add(g4.mul(0.45)).add(0.35), 0, 1))
      albedo.assign(mix(albedo, rock, smoothstep(0.1, 0.34, slope)))
      const n = normalize(base.add(vec3(g2, 0, g3).mul(float(0.45).mul(this.uDetail))).add(vec3(g4, 0, g5).mul(float(0.55).mul(this.uDetail))))
      // Lit as the game lights its ground: the sun's light by the angle it strikes at, and the
      // sky's hemisphere fill, both over pi for a matt surface. No strength of its own to tune.
      const sun = max(dot(n, this.uSun), 0)
      const fill = mix(this.uFillGround, this.uFillSky, n.y.mul(0.5).add(0.5))
      const lit = albedo.mul(this.uSunlight.mul(sun).add(fill)).div(Math.PI).toVar()
      // A lake, river or pool: molten where the world's inland liquid is, else a mirror of its sky.
      const sight: N = normalize(world.sub(cameraPosition))
      const mirror = this.skyAt(reflect(sight, vec3(0, 1, 0))).mul(0.55).add(albedo.mul(this.uFillSky).mul(0.25 / Math.PI))
      // Molten rock makes its own light, whatever the hour: bright enough to hold at a day exposure.
      lit.assign(mix(mix(mirror, albedo.mul(14), this.uInlandLava), lit, tint.a))
      // The far ground ends two tiles out: it melts into the horizon before its edge.
      const edge = smoothstep(this.uEdge.mul(0.7), this.uEdge.mul(0.97), length(world.xz))
      return vec4(this.stored(this.aired(lit, world, edge)), 1)
    })()
    return m
  }

  private sheetMaterial(): THREE.NodeMaterial {
    const m = this.bare()
    m.depthWrite = false
    m.side = THREE.DoubleSide
    this.bend(m)
    m.colorNode = Fn(() => {
      const world = this.flatWorld().toVarying('farFlat')
      const uv = world.xz.add(this.uTile.xy).mul(this.uTile.z).add(0.5).add(0.5 / (FAR_WORLD_CELLS - 1))
      const deepness = texture(this.depthTex, uv).r
      const sight: N = normalize(world.sub(cameraPosition))
      const g1 = fastNoise3(vec3(world.x.mul(0.09), this.uTime.mul(0.12), world.z.mul(0.09)))
      const g2 = fastNoise3(vec3(world.x.mul(0.021), 3.7, world.z.mul(0.021)))
      const g3 = fastNoise3(vec3(world.x.mul(0.09).add(40), this.uTime.mul(0.12), world.z.mul(0.09)))
      const light = this.uSunlight.mul(max(this.uSun.y, 0)).add(this.uFillSky).div(Math.PI)
      // Water: pale over the shallows, its sky in it at a low angle, and the sun's road.
      const up = normalize(vec3(g1.mul(0.05), 1, g3.mul(0.05)))
      const bounce = reflect(sight, up)
      // The game's calm water (water/calmOptics.ts): 2% of the sky head on, rising by the fourth-and-a-bit
      // power toward grazing, less over the shallows, and 0.72 of the sky's light kept. On the round
      // planet a surface d away has turned from the eye by d / R, half of which the sight line shares.
      const away = length(world.xz.sub(cameraPosition.xz))
      const cosine = clamp(dot(sight.negate(), up).sub(away.mul(this.uInvR).mul(0.5)), 0, 1)
      const fresnel = float(0.0204).add(pow(float(1).sub(cosine), 4.4).mul(1 - 0.0204).mul(smoothstep(0.025, 0.56, deepness.mul(FAR_DEPTH_SPAN))))
      const body = mix(this.uShallow, this.uDeep, smoothstep(0.0, 0.5, deepness)).mul(light)
      const water = mix(body, this.skyAt(bounce).mul(0.72), fresnel).add(this.uSunlight.mul(pow(max(dot(bounce, this.uSun), 0), 420).mul(3)))
      // Lava: dark crust, bright cracks, and a glow where it meets the shore.
      const crack = smoothstep(0.09, 0.0, abs(g2)).add(smoothstep(0.05, 0.0, abs(g1)).mul(0.5))
      const lava = this.uDeep.mul(0.35).mul(light).add(this.uShallow.mul(crack.mul(10).add(pow(float(1).sub(deepness), 6).mul(11))))
      // Ice: floes in two whites with blue cracks, matt.
      const ice = mix(this.uDeep, this.uShallow, smoothstep(-0.2, 0.25, g2)).mul(float(1).sub(smoothstep(0.035, 0.0, abs(g1)).mul(0.5))).mul(light)
      // No sea: the plain beyond the far ground's edge.
      const plain = this.uFloor.mul(light)
      const k = this.uKind
      const rgb = water.mul(k.x).add(lava.mul(k.y)).add(ice.mul(k.z)).add(plain.mul(k.w))
      return vec4(this.stored(this.aired(rgb, world, float(0))), 1)
    })()
    return m
  }

  /** The opening: reads the far picture along each sight line, and opens out to the whole screen with `fill`. */
  private openingMaterial(): THREE.NodeMaterial {
    const m = this.bare()
    m.fog = true // the near world's own air lies over the opening, as over everything else at that distance
    m.transparent = true
    m.depthWrite = true
    m.side = THREE.FrontSide
    if (this.curve) applyCurve(m)
    const webgpu = this.renderer.coordinateSystem === THREE.WebGPUCoordinateSystem
    const reversed = (this.renderer as unknown as { reversedDepthBuffer?: boolean }).reversedDepthBuffer === true
    const nearZ = webgpu ? (reversed ? 1 : 0) : -1
    const square = attribute('farSquare', 'vec2')
    const open = smoothstep(0, 1, this.uFill)
    m.vertexNode = (mix as N)(modelViewProjection, vec4(square.x, square.y, nearZ, 1), open)
    const cube = this.cube, plane = this.plane, wide = this.wide, long = this.long
    m.colorNode = Fn(() => {
      // The sight line: to this point of the opening while it stands in its frame (the flat world's
      // own position, untouched by the planet curve), and by the screen once it opens out.
      const standing = normalize(positionWorld.sub(cameraPosition))
      const view = (getViewPosition as N)(screenUV, float(0.5), cameraProjectionMatrixInverse)
      const byScreen = normalize(cameraWorldMatrix.mul(vec4(view, 0)).xyz)
      const sight = select(this.uFill.greaterThan(0.001), byScreen, standing)
      let far: N
      if (wide && long) {
        // The sight line in the far arch's frame: across, up and out. Each still is a flat picture
        // of those, so a place in it is across / out and up / out over its half angle's tangent.
        const outward = max(dot(sight, this.uN).negate(), 1e-4)
        const across = dot(sight, this.uR).div(outward), up = dot(sight, this.uU).div(outward)
        const place = (tan: number): N => vec2(across.div(tan), up.div(tan * PICTURE_SHAPE))
        const inWide = place(FAR_WIDE_TAN), inLong = place(FAR_LONG_TAN)
        const read = (still: THREE.RenderTarget, at: N): N => texture(still.texture, clamp(vec2(at.x.mul(0.5).add(0.5), float(0.5).sub(at.y.mul(0.5))), 0.001, 0.999)).rgb
        // The long picture gives way to the wide one over its outer quarter: the same scene from the same place, so only the sharpness changes, and gradually.
        const sharp = float(1).sub(smoothstep(0.74, 0.97, max(abs(inLong.x), abs(inLong.y))))
        far = mix(read(wide, inWide), read(long, inLong), sharp)
      } else if (cube) far = cubeTexture(cube.texture, this.uTurn.mul(sight)).rgb
      else {
        // Where the sight line meets the opening's plane, from the eye the picture is read from, as a
        // place in the window the picture was drawn through. The eye never comes nearer the plane than
        // the window camera does, so the picture holds as the driver passes through it.
        const reach = this.uEye.z.div(max(dot(sight, this.uN).negate(), 1e-4))
        const x = this.uEye.x.add(dot(sight, this.uR).mul(reach)), y = this.uEye.y.add(dot(sight, this.uU).mul(reach))
        // v runs down the picture: a render target's first row is its top.
        const uv = clamp(vec2(x.sub(this.uWin.z), this.uWin.w.sub(y)).mul(this.uWin.xy), 0.002, 0.998)
        far = texture(plane!.texture, uv).rgb
      }
      const seen = decodeFar(far).mul(this.uGain).mul(this.uDim.mul(this.uDim))
      // Nothing lies over the view. Only between destinations does the opening hold a little of the frame's own light.
      const between = this.uGlow.mul(float(1).sub(this.uDim).mul(0.05))
      return vec4(seen.add(between), this.uAlpha)
    })()
    return m
  }
}

const STAND_IN: ArchSite = { pose: { p: [0, 0, 0], n: [0, 0, 1], up: [0, 1, 0] }, groundY: 0, wet: false }

function keyOf(dest: ArchDestination, site: ArchSite | null): string {
  if (!site) return `${dest.recipe}:${dest.seed}:own`
  const p = site?.pose.p ?? [0, 0, 0], n = site?.pose.n ?? [0, 0, 1]
  return `${dest.recipe}:${dest.seed}:${p[0].toFixed(1)},${p[1].toFixed(1)},${p[2].toFixed(1)}:${n[0].toFixed(3)},${n[2].toFixed(3)}`
}

export { FAR_VIEW_LIVE, FAR_VIEW_LOW_RATE, FAR_VIEW_PAINTED }
