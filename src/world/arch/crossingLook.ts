/**
 * World arch (#993): visual looks during a crossing between worlds.
 *
 * Three candidate looks, selected by the client development setting `arch.crossingLook`:
 *  - 0: none (default, zero extra shaders compiled, zero draws, zero render targets).
 *  - 1: WRAP. Two bold solid dark basalt Helix bands matching the ring's own width and single thin
 *       bright inlay thread. At most 1.2 turns total so near parts sweep large along the outer
 *       screen edges without reading as hoops, and both ends stay off-screen or tapered to zero so
 *       no blunt cut end ever enters view.
 *  - 2: POOL. On approach from 12 m out, bends the live opening picture cleanly at the rim with
 *       zero added colour. At touch, copies the last rendered frame once (one GPU blit on WebGPU
 *       and WebGL 2 via `PostChain.drawnSceneTarget`) and matches its exact departing colour grade
 *       via `farGrade.ts` (`gradeCube`), so outside the wave the picture matches the frame before
 *       touch. One continuous monotonic wave with a thin clear refractive crest sweeps smoothly
 *       outward past the corners through the 1.2 s tail.
 *  - 3: ORBIT. Drawn strictly in the sky, occluded pixel-for-pixel by the held picture's hills
 *       during hold/dissolve and by the real scene depth buffer during the 1.2 s tail. Samples the
 *       held picture's free sky before frame 1 so both planets sit cleanly in open sky and the
 *       small sun stays clear of both. Uses the game's own planet maps (`skyPlanetMaps`), emerges
 *       both worlds from points of light on their orbits, grows the arriving world toward the
 *       viewer, lets orbits and arriving planet sink behind the mountains in the tail, and glides
 *       the small sun to the arriving world's own sun position.
 *
 * Rules:
 *  - Loaded only from `WorldArch.ts` (lazy-loaded by `archSlot.ts`), so with `world.arch` off
 *    not one byte loads or runs.
 *  - Only the chosen look builds and compiles its material, behind the loading cover or settings
 *    veil (`precompileMeshes`), so nothing compiles in view.
 *  - Never lengthens a crossing or holds release back: the 1.2 s tail runs freely while the
 *    player drives over the real world with the middle third open.
 *  - Brightness stays at or below the ring's own inlay thread by day and the sun's disc by night,
 *    and preserves destination alpha (`blendSrcAlpha = Zero, blendDstAlpha = One`) for `glowShare`.
 *  - Every transparent mesh declares `userData.waterSortExempt`.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, asin, atan, attribute, cameraProjectionMatrix, cameraProjectionMatrixInverse,
  cameraWorldMatrix, clamp, cos, dot, exp, float, floor, fract, getViewPosition, length, max,
  min, mix, normalize, pow, screenUV, select, sin, smoothstep, sqrt, texture, texture3D, uniform,
  vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { fastNoise3 } from '../../core/shaderF16'
import { orthonormalPortalFrame } from '../../gear/portal/portalMath'
import { lobbyLook } from '../lobbyLook'
import { LOBBY_ORBIT_HIDDEN, ORDINARY_BODY, PLANETS, planetById, solarOrder } from '../planetRecipes'
import { SKY_ATLAS_COLS, SKY_ATLAS_ROWS, skyPlanetMaps } from '../sky/skyPlanetAtlas'
import { MONUMENT_ACCENT_HEX } from '../terrain/monumentShapes'
import { biomeColour } from './archGlyphs'
import { ARCH_OPENING_HEIGHT, ARCH_RING_CENTRE, ARCH_RING_CENTRE_Y, ARCH_RING_RADIUS, type PortalPose } from './contract'
import { FAR_GRADE_SIDE, copyGrade, frameGrade, frameTone, gradeCube, noGrade, sameGrade } from './farGrade'
import { ARCH_SHEET_WIPE_ORDER } from './FarView'
import { worldArch } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
type FarGrade = ReturnType<typeof noGrade>

/** Development selector for crossing looks: 0 none (default), 1 WRAP, 2 POOL, 3 ORBIT. */
export const archCrossingLook = defineParam({
  id: 'arch.crossingLook',
  label: 'World arch crossing look: 0 none, 1 wrap, 2 pool, 3 orbit',
  group: 'Graphics',
  scope: 'client',
  get hidden() { return !worldArch.value },
  default: 0,
  min: 0,
  max: 3,
  step: 1,
})

export type CrossingMode = 0 | 1 | 2 | 3

export interface CrossingPostSource {
  drawnSceneTarget?(): THREE.RenderTarget | null
  readonly shadowToe?: number
}

export interface CrossingFarSkyState {
  readonly planeTexture: THREE.Texture | null
  readonly uR: THREE.Vector3
  readonly uU: THREE.Vector3
  readonly uN: THREE.Vector3
  readonly uWin: THREE.Vector4
  readonly uPart: THREE.Vector4
  readonly sunWorld: THREE.Vector3
}

export interface CrossingFarSource {
  poolApproachLean: number
  crossingSkyState?(outSun: THREE.Vector3): CrossingFarSkyState
  farSkyProfile?(camera: THREE.PerspectiveCamera, outCols: Float32Array): boolean
}

export interface CrossingStartInfo {
  readonly fromRecipe: string
  readonly toRecipe: string
  readonly fromLook: number
  /** Vehicle entry speed in metres per second, so crossing motion carries the car's speed. */
  readonly speed?: number
  /** Opening pose at touch, so WRAP starts at the ring's exact screen size and place. */
  readonly face?: PortalPose | null
  /** Camera at touch, used with `face` to lock the ring's starting view-space position. */
  readonly camera?: THREE.PerspectiveCamera
  /** Renderer exposure at the touch frame, so POOL's copied last frame matches brightness cleanly. */
  readonly exposure?: number
}

/** Helix ring proportions from archShapes.ts RINGS[2]: 3 half-turns, orbit radius ~16.22 m. */
const HELIX_HALF_TURNS = 3
const HELIX_ORBIT_RADIUS = ARCH_RING_RADIUS + 2.22
const WRAP_SEGMENTS_DESKTOP = 120
const WRAP_SEGMENTS_MOBILE = 64
const WRAP_ACROSS = 4
const APPROACH_RANGE_M = 13
const TAIL_SECONDS = 1.2
const WATER_EXEMPT = 'world arch crossing overlay, drawn over the held picture or opening and never beyond water'
const MAX_NEIGHBORS = 4
const SKY_PROFILE_COLS = 8

/** 1x1 transparent black fallback texture so TSL texture nodes always have a valid GPU binding. */
function makeBlankTexture(srgb: boolean): THREE.DataTexture {
  const tex = new THREE.DataTexture(new Uint8Array(4), 1, 1, THREE.RGBAFormat)
  tex.minFilter = THREE.LinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  tex.generateMipmaps = false
  tex.needsUpdate = true
  return tex
}

/** Build one procedural BufferGeometry containing the two solid wound Helix stone bands. */
function buildWrapGeometry(mobile: boolean): THREE.BufferGeometry {
  const segs = mobile ? WRAP_SEGMENTS_MOBILE : WRAP_SEGMENTS_DESKTOP
  const cols = WRAP_ACROSS + 1
  const rows = segs + 1
  const bands = 2
  const totalVerts = bands * rows * cols
  const positions = new Float32Array(totalVerts * 3)
  const wrapData = new Float32Array(totalVerts * 4)
  const indices: number[] = []

  let vOffset = 0
  for (let bandIdx = 0; bandIdx < bands; bandIdx++) {
    const band = bandIdx === 0 ? -1 : 1
    const base = vOffset
    for (let i = 0; i <= segs; i++) {
      const s = i / segs
      for (let j = 0; j <= WRAP_ACROSS; j++) {
        const v = (j / WRAP_ACROSS) * 2 - 1
        const p3 = vOffset * 3
        positions[p3] = v * 0.5
        positions[p3 + 1] = band * 0.5
        positions[p3 + 2] = -1 - s * 10
        const d4 = vOffset * 4
        wrapData[d4] = s
        wrapData[d4 + 1] = v
        wrapData[d4 + 2] = band
        wrapData[d4 + 3] = bandIdx
        vOffset++
      }
    }
    for (let i = 0; i < segs; i++) {
      for (let j = 0; j < WRAP_ACROSS; j++) {
        const a = base + i * cols + j
        const b = a + 1
        const c = a + cols
        const d = c + 1
        indices.push(a, c, b, b, c, d)
      }
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('wrapData', new THREE.BufferAttribute(wrapData, 4))
  geo.setIndex(indices)
  return geo
}

/**
 * Build a circular disc in the opening's local XY plane (radius R, cut level at the deck sill y = -ARCH_RING_CENTRE),
 * used for ORBIT's 12 m approach response drawn right on the ring opening (zero draw cost beyond 13 m).
 */
function buildOpeningDiscGeometry(radius: number, segs: number): THREE.BufferGeometry {
  const sillY = -ARCH_RING_CENTRE
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []
  positions.push(0, 0, 0)
  uvs.push(0, 0)
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2
    const x = Math.cos(a) * radius
    const y = Math.max(sillY, Math.sin(a) * radius)
    positions.push(x, y, 0)
    uvs.push(x / radius, y / radius)
  }
  for (let i = 1; i <= segs; i++) indices.push(0, i, i + 1)
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  return geo
}

/** Build the two solid Helix approach bands seated on the ring perimeter that lean forward toward the car from 12 m out. */
function buildWrapApproachGeometry(mobile: boolean): THREE.BufferGeometry {
  const segs = mobile ? 40 : 72
  const rings = 2
  const cols = 5
  const rows = segs + 1
  const totalVerts = rings * rows * cols
  const positions = new Float32Array(totalVerts * 3)
  const data = new Float32Array(totalVerts * 4)
  const indices: number[] = []
  const sillY = -ARCH_RING_CENTRE

  let vOffset = 0
  for (let bandIdx = 0; bandIdx < rings; bandIdx++) {
    const band = bandIdx === 0 ? -1 : 1
    const base = vOffset
    for (let i = 0; i <= segs; i++) {
      const s = i / segs
      const angle = (s - 0.5) * Math.PI * 1.48
      const cx = Math.sin(angle) * HELIX_ORBIT_RADIUS
      const cy = Math.max(sillY + 0.3, Math.cos(angle) * HELIX_ORBIT_RADIUS)
      const rx = Math.sin(angle), ry = Math.cos(angle)
      for (let j = 0; j < cols; j++) {
        const v = (j / (cols - 1)) * 2 - 1
        const twist = s * Math.PI * HELIX_HALF_TURNS + (band > 0 ? Math.PI : 0)
        const off = Math.cos(twist) * 0.98
        const p3 = vOffset * 3
        positions[p3] = cx + rx * (off + v * 0.85)
        positions[p3 + 1] = cy + ry * (off + v * 0.85)
        positions[p3 + 2] = Math.sin(twist) * 0.98
        const d4 = vOffset * 4
        data[d4] = s
        data[d4 + 1] = v
        data[d4 + 2] = band
        data[d4 + 3] = Math.sin(s * Math.PI)
        vOffset++
      }
    }
    for (let i = 0; i < segs; i++) {
      for (let j = 0; j < cols - 1; j++) {
        const a = base + i * cols + j
        const b = a + 1
        const c = a + cols
        const d = c + 1
        indices.push(a, c, b, b, c, d)
      }
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('approachData', new THREE.BufferAttribute(data, 4))
  geo.setIndex(indices)
  return geo
}

/** Configure premultiplied RGB blending while leaving the scene's `glowShare` alpha untouched. */
function setPremulPreserveAlpha(material: THREE.Material): void {
  material.transparent = true
  material.depthTest = true
  material.depthWrite = false
  material.blending = THREE.CustomBlending
  material.blendEquation = THREE.AddEquation
  material.blendSrc = THREE.OneFactor
  material.blendDst = THREE.OneMinusSrcAlphaFactor
  material.blendEquationAlpha = THREE.AddEquation
  material.blendSrcAlpha = THREE.ZeroFactor
  material.blendDstAlpha = THREE.OneFactor
}

function accentColor(recipe: string, lookFallback: number, out: THREE.Color): THREE.Color {
  const planet = planetById(recipe)
  const look = typeof planet?.values['terrain.look'] === 'number' ? planet.values['terrain.look'] : lookFallback
  const hex = MONUMENT_ACCENT_HEX[look]
  if (hex !== undefined) return out.setHex(hex)
  const [r, g, b] = biomeColour(recipe as never)
  return out.setRGB(r, g, b)
}

function hexToLinearColor(hex: number, out: THREE.Color): THREE.Color {
  return out.setHex(hex)
}

/**
 * Resolve orbital layout from the lobby's own `solarOrder` and `lobbyLook` data.
 * Gives lane fractions (0 innermost to 1 outermost) and up to 4 neighbor bodies.
 */
function resolveOrbitSystem(fromRecipe: string, toRecipe: string) {
  const offered = PLANETS.filter(p => !LOBBY_ORBIT_HIDDEN.has(p.id))
  const { order, moons } = solarOrder(offered.map(p => ({ id: p.id, ...(p.body ?? ORDINARY_BODY) })))
  const laneCount = Math.max(2, order.length)

  const findLane = (id: string): { lane: number; size: number } => {
    const idx = offered.findIndex(p => p.id === id)
    if (idx >= 0) {
      const direct = order.indexOf(idx)
      if (direct >= 0) return { lane: direct, size: offered[idx].body?.size ?? 1 }
      for (const [parentIdx, kids] of moons.entries()) {
        if (kids.includes(idx)) {
          return { lane: Math.max(0, order.indexOf(parentIdx)), size: offered[idx].body?.size ?? 0.42 }
        }
      }
    }
    return { lane: Math.floor(laneCount / 2), size: 0.9 }
  }

  const fromInfo = findLane(fromRecipe)
  const toInfo = findLane(toRecipe)

  const neighbors: { laneFrac: number; angle: number; size: number; color: number }[] = []
  for (let l = 0; l < order.length && neighbors.length < MAX_NEIGHBORS; l++) {
    const p = offered[order[l]]
    if (p.id === fromRecipe || p.id === toRecipe) continue
    const look = lobbyLook(p.id)
    const laneFrac = (l + 0.5) / laneCount
    const angle = -0.65 + ((l * 2.399963) % (Math.PI * 1.4))
    neighbors.push({
      laneFrac,
      angle,
      size: Math.max(0.45, Math.min(1.25, p.body?.size ?? 0.9)),
      color: look.landShare > 0.5 ? look.land : look.sea,
    })
  }

  return {
    laneCount,
    fromLaneFrac: (fromInfo.lane + 0.5) / laneCount,
    toLaneFrac: (toInfo.lane + 0.5) / laneCount,
    fromSize: Math.max(0.42, Math.min(1.25, fromInfo.size)),
    toSize: Math.max(0.42, Math.min(1.25, toInfo.size)),
    fromLook: lobbyLook(fromRecipe),
    toLook: lobbyLook(toRecipe),
    neighbors,
  }
}

/**
 * Pick uncluttered free-sky screen positions for the arriving planet, departing planet, and small
 * sun from the held picture's coarse skyline profile (`skyCols`: max ground `ndcY` in each of
 * `SKY_PROFILE_COLS` columns from left to right). Exported for unit tests.
 */
export function chooseOrbitSkyLayout(
  skyCols: Float32Array,
  aspect: number,
  horizonY: number,
): {
  readonly fromStart: readonly [number, number]
  readonly fromEnd: readonly [number, number]
  readonly toStart: readonly [number, number]
  readonly toEnd: readonly [number, number]
  readonly sunStart: readonly [number, number]
} {
  const n = skyCols.length
  const colCenterNx = (i: number): number => ((i + 0.5) / n) * 2 - 1
  const groundAt = (i: number): number => {
    const idx = Math.max(0, Math.min(n - 1, i))
    return Math.max(horizonY - 0.12, skyCols[idx])
  }
  const freeAt = (i: number): number => Math.max(0, 0.92 - groundAt(i))

  // 1. Arriving planet (`to`): pick the column in [1..n-2] with the broadest open sky above ground.
  let bestToCol = Math.min(n - 2, Math.max(1, Math.round(n * 0.6)))
  let bestToScore = -Infinity
  for (let i = 1; i <= n - 2; i++) {
    const nx = colCenterNx(i)
    const free = freeAt(i)
    const neigh = Math.min(freeAt(i - 1), freeAt(i + 1))
    // Prefer open sky strongly; break ties gently toward center-right.
    const score = free * 0.62 + neigh * 0.38 - Math.abs(nx - 0.08) * 0.14
    if (score > bestToScore) {
      bestToScore = score
      bestToCol = i
    }
  }
  const toNx = colCenterNx(bestToCol)
  const toGround = Math.max(groundAt(bestToCol), Math.min(groundAt(bestToCol - 1), groundAt(bestToCol + 1)))
  const toStartY = Math.max(0.16, Math.min(0.64, Math.max(toGround + 0.30, horizonY + 0.34)))
  const toEndY = Math.max(0.06, Math.min(0.46, Math.max(toGround + 0.18, horizonY + 0.16)))
  // Slight gentle drift toward center while staying cleanly inside the open sky corridor.
  const toEndNx = toNx * 0.72

  // 2. Departing planet (`from`): cleanly separated from `to` in open sky.
  let bestFromCol = toNx >= 0 ? 1 : n - 2
  let bestFromScore = -Infinity
  for (let i = 1; i <= n - 2; i++) {
    const nx = colCenterNx(i)
    if (Math.abs(nx - toNx) < 0.42) continue
    const free = freeAt(i)
    const neigh = Math.min(freeAt(i - 1), freeAt(i + 1))
    const score = free * 0.65 + neigh * 0.35 + Math.min(0.9, Math.abs(nx - toNx)) * 0.12
    if (score > bestFromScore) {
      bestFromScore = score
      bestFromCol = i
    }
  }
  const fromNx = colCenterNx(bestFromCol)
  const fromGround = groundAt(bestFromCol)
  const fromStartY = Math.max(0.16, Math.min(0.62, Math.max(fromGround + 0.24, horizonY + 0.28)))
  const fromEndNx = Math.max(-0.78, Math.min(0.78, fromNx + (fromNx <= toNx ? -0.10 : 0.10)))
  const fromEndY = Math.max(0.10, Math.min(0.56, fromStartY - 0.06))

  const fromStart: [number, number] = [fromNx * aspect, fromStartY]
  const fromEnd: [number, number] = [fromEndNx * aspect, fromEndY]
  const toStart: [number, number] = [toNx * aspect, toStartY]
  const toEnd: [number, number] = [toEndNx * aspect, toEndY]

  // 3. Small sun: pick an open-sky spot strictly clear of BOTH planets (start and mid-hold).
  const fromMidX = (fromStart[0] + fromEnd[0]) * 0.5
  const fromMidY = (fromStart[1] + fromEnd[1]) * 0.5
  const toMidX = (toStart[0] + toEnd[0]) * 0.5
  const toMidY = (toStart[1] + toEnd[1]) * 0.5

  let bestSunX = -0.36 * aspect
  let bestSunY = Math.max(0.50, Math.min(0.76, horizonY + 0.48))
  let bestSunScore = -Infinity
  const candNxs = [-0.74, -0.54, -0.34, -0.12, 0.12, 0.34, 0.54, 0.74]
  const candYs = [0.46, 0.60, 0.74]
  for (const cnx of candNxs) {
    const col = Math.max(0, Math.min(n - 1, Math.floor((cnx + 1) * 0.5 * n)))
    const colGround = groundAt(col)
    for (const cy of candYs) {
      if (cy < colGround + 0.18) continue
      const cx = cnx * aspect
      const dFrom = Math.min(Math.hypot(cx - fromStart[0], cy - fromStart[1]), Math.hypot(cx - fromMidX, cy - fromMidY))
      const dTo = Math.min(Math.hypot(cx - toStart[0], cy - toStart[1]), Math.hypot(cx - toMidX, cy - toMidY))
      const clearance = Math.min(dFrom - 0.22, dTo - 0.28)
      const skyHeadroom = cy - colGround
      // Prefer strong clearance from both globes and high open sky.
      const score = clearance * 2.2 + Math.min(0.55, skyHeadroom) * 0.5 - Math.abs(cy - 0.60) * 0.15
      if (score > bestSunScore) {
        bestSunScore = score
        bestSunX = cx
        bestSunY = cy
      }
    }
  }

  return {
    fromStart,
    fromEnd,
    toStart,
    toEnd,
    sunStart: [bestSunX, bestSunY],
  }
}

export class CrossingLook {
  private readonly scene: THREE.Scene
  private readonly mobile: () => boolean
  private readonly renderer?: THREE.WebGPURenderer
  private readonly post?: CrossingPostSource
  private readonly graded: () => boolean
  private readonly meshes = new Map<CrossingMode, THREE.Mesh>()
  private readonly approachMeshes = new Map<CrossingMode, THREE.Mesh>()
  private active = false
  private mode: CrossingMode = 0
  private elapsed = 0
  private tailing = false
  private tailElapsed = 0
  private approachTime = 0
  private approachPaletteKey = ''
  private curFromRecipe = ''
  private curToRecipe = ''

  // POOL one-shot snapshot target, exact departing colour grade LUT (`farGrade.ts`), and monotonic wave.
  private poolSnapTarget: THREE.RenderTarget | null = null
  private poolSnapTexNode: N = null
  private poolGradeTex: THREE.Data3DTexture | null = null
  private readonly departGrade: FarGrade = noGrade()
  private departExposure = 0.3
  private hasDepartFrame = false
  private readonly poolSnapGrade: FarGrade = noGrade()
  private readonly poolCurGrade: FarGrade = noGrade()
  private readonly poolTmpGrade: FarGrade = noGrade()
  private poolGradeTone = -1
  private poolSnapExposure = 0.3
  private poolWaveR = 0.04
  private poolTailStartR = 0.04
  private lastApproachFar: CrossingFarSource | null = null

  // ORBIT live texture bindings (swapped by `.value` without ever recompiling shaders) and free-sky layout.
  private readonly blankMaskTex = makeBlankTexture(false)
  private readonly blankPlanetTex = makeBlankTexture(true)
  private readonly farPlaneTexNode: N = texture(this.blankMaskTex)
  private readonly planetMapsTexNode: N = texture(this.blankPlanetTex)
  private readonly skyCols = new Float32Array(SKY_PROFILE_COLS)
  private orbitPicked = false

  private readonly carView = new THREE.Vector3()
  private readonly carClip = new THREE.Vector3()
  private readonly invView = new THREE.Matrix4()
  private readonly sunView = new THREE.Vector3()
  private readonly farSunDir = new THREE.Vector3(0.3, 0.6, 0.2)
  private readonly tmpColor = new THREE.Color()
  private readonly tmpV = new THREE.Vector3()
  private readonly tmpDir = new THREE.Vector3()
  private readonly tmpRight = new THREE.Vector3()
  private readonly tmpMat = new THREE.Matrix4()
  private readonly tmpRx = new THREE.Vector3()
  private readonly tmpRy = new THREE.Vector3()
  private readonly tmpRz = new THREE.Vector3()
  private cachedMatchMedia: typeof matchMedia | null = null
  private reducedMotionQuery: MediaQueryList | null = null

  // Shared uniforms across looks (updated on CPU once per frame only while approaching or crossing).
  private readonly uTime: N = uniform(0)
  /** 0 during hold, 0..1 across the 1.2 s tail after control returns. */
  private readonly uTail: N = uniform(0)
  /** 0 during hold, 0..1 across FarView's 0.6 s dissolve, 1 after dissolve ends. */
  private readonly uRelease: N = uniform(0)
  private readonly uCalm: N = uniform(0)
  private readonly uSpeed: N = uniform(1)
  /** 1 while FarView holds/dissolves, 0 once the real world is fully uncovered during tail. */
  private readonly uInHold: N = uniform(1)
  /** Z depth for full-screen quads: -0.985 * holdDepth in hold, sky or near-edge during tail. */
  private readonly uQuadZ: N = uniform(-18)
  /** (aspect, tanHalfFov, nearZ, farZ) of the current frame's camera. */
  private readonly uViewMetrics: N = uniform(new THREE.Vector4(16 / 9, Math.tan(Math.PI / 6), 0.85, 18))
  /** Vehicle center in camera view space: (x, y, z) where z < 0 is ahead of the camera. */
  private readonly uCarView: N = uniform(new THREE.Vector3(0, -1.1, -8))
  /** Vehicle contact point in NDC space: (x, y) in [-1, 1]. */
  private readonly uCarNdc: N = uniform(new THREE.Vector2(0, -0.18))
  /** Exact ring center in view space captured at touch so WRAP aligns with the ring. */
  private readonly uRingView: N = uniform(new THREE.Vector3(0, 8.5, -8))
  /** Real horizon Y coordinate in NDC [-1, 1], computed every frame from the camera's pitch. */
  private readonly uHorizonY: N = uniform(0.18)
  /** Exposure-compensated display gain capped to ring thread by day and sun disc by night. */
  private readonly uGain: N = uniform(2.4)
  /** Approach strength 0..1 from 13 m out to the opening plane. */
  private readonly uApproach: N = uniform(0)
  /** POOL snapshot active flag (1 when last frame was copied via GPU blit, 0 on no-post fallback). */
  private readonly uHasSnap: N = uniform(0)
  /** Departing frame's exact toneMappingExposure (frame 124) and this frame's live exposure. */
  private readonly uSnapExposure: N = uniform(0.3)
  private readonly uCurExposure: N = uniform(0.3)
  /** POOL strictly monotonic outward wave radius and exact corner distance in aspect-corrected NDC space. */
  private readonly uWaveR: N = uniform(0.04)
  private readonly uCornerSpan: N = uniform(2.3)

  /** Ring inlay accent colors of the departing and destination worlds. */
  private readonly uFromColor: N = uniform(new THREE.Color(0x9ad4f5))
  private readonly uToColor: N = uniform(new THREE.Color(0xb8c8e8))
  /** Sky air colors sampled from the two worlds' recipes. */
  private readonly uFromSky: N = uniform(new THREE.Color(0x7cb8e8))
  private readonly uToSky: N = uniform(new THREE.Color(0x9ab0cc))
  private readonly uSunTint: N = uniform(new THREE.Color(0xfff1dc))
  private readonly uSun2d: N = uniform(new THREE.Vector2(0.45, 0.7))

  // ORBIT sky occlusion from FarView's live/low-rate plane render target.
  private readonly uHasFarPlane: N = uniform(0)
  private readonly uFarR: N = uniform(new THREE.Vector3(1, 0, 0))
  private readonly uFarU: N = uniform(new THREE.Vector3(0, 1, 0))
  private readonly uFarN: N = uniform(new THREE.Vector3(0, 0, 1))
  private readonly uFarWin: N = uniform(new THREE.Vector4(1, 1, 0, 0))
  private readonly uFarPart: N = uniform(new THREE.Vector4(1, 1, 0, 0))
  /** Free-sky screen anchors picked before frame 1: (startX, startY, endX, endY) in aspect-corrected NDC. */
  private readonly uFromAnchor: N = uniform(new THREE.Vector4(-0.62, 0.44, -0.82, 0.36))
  private readonly uToAnchor: N = uniform(new THREE.Vector4(0.38, 0.48, 0.08, 0.24))
  private readonly uSunStart: N = uniform(new THREE.Vector2(-0.55, 0.64))
  /** Arriving world's real sun target in aspect-corrected screen space (x, y) and visibility flag (z). */
  private readonly uTargetSun: N = uniform(new THREE.Vector3(-0.3, 0.35, 0))
  /** Atlas slot indices in `skyPlanetMaps` for (fromRecipe, toRecipe); -1 falls back to procedural globe. */
  private readonly uPlanetSlots: N = uniform(new THREE.Vector2(-1, -1))

  // ORBIT-specific uniforms populated from `solarOrder` and `lobbyLook`.
  private readonly uFromLand: N = uniform(new THREE.Color(0x5f8a3a))
  private readonly uFromSea: N = uniform(new THREE.Color(0x1c5f9a))
  private readonly uFromAir: N = uniform(new THREE.Vector4(0.55, 0.75, 0.95, 1))
  private readonly uFromSurface: N = uniform(new THREE.Vector4(0.6, 0.45, 0.2, 0))
  private readonly uToLand: N = uniform(new THREE.Color(0xa6a6a8))
  private readonly uToSea: N = uniform(new THREE.Color(0x3a3a3e))
  private readonly uToAir: N = uniform(new THREE.Vector4(0.7, 0.75, 0.85, 0))
  private readonly uToSurface: N = uniform(new THREE.Vector4(1.0, 0.0, 0.0, 0))
  private readonly uOrbitLayout: N = uniform(new THREE.Vector4(0.5, 0.5, 0, 7))
  private readonly uBodySizes: N = uniform(new THREE.Vector2(1.0, 0.42))
  private readonly uNeighbors: readonly N[] = Array.from({ length: MAX_NEIGHBORS }, () => uniform(new THREE.Vector4(0.2, 0, 0.8, 0)))
  private readonly uNeighborColors: readonly N[] = Array.from({ length: MAX_NEIGHBORS }, () => uniform(new THREE.Color(0x8899aa)))

  constructor(
    scene: THREE.Scene,
    mobile: () => boolean,
    renderer?: THREE.WebGPURenderer,
    post?: CrossingPostSource,
    graded: () => boolean = () => true,
  ) {
    this.scene = scene
    this.mobile = mobile
    this.renderer = renderer
    this.post = post
    this.graded = graded
  }

  get selectedMode(): CrossingMode {
    const raw = Math.round(Number(archCrossingLook.value) || 0)
    return (raw >= 1 && raw <= 3 ? raw : 0) as CrossingMode
  }

  /** True during Hold and the 1.2 s Tail so WorldArch keeps ticking the effect until it finishes. */
  get isActive(): boolean {
    return this.active
  }

  owns(object: object): boolean {
    for (const mesh of this.meshes.values()) if (mesh === object) return true
    for (const mesh of this.approachMeshes.values()) if (mesh === object) return true
    return false
  }

  /**
   * Cache the departing world's exact colour grade and exposure on the frames before touch
   * (no-op unless POOL is selected), so at touch POOL reproduces the pre-touch frame identically.
   */
  recordDepartFrame(plain: boolean, shadowToe: number, exposure: number): void {
    if (this.active || this.selectedMode !== 2) return
    frameGrade(plain, this.departGrade, 0)
    this.departGrade.toe = plain ? 0 : shadowToe
    this.departExposure = Number.isFinite(exposure) && exposure > 0.02 ? exposure : 0.3
    this.hasDepartFrame = true
  }

  /** Build and yield only the currently selected look (crossing + approach) so nothing compiles at default 0. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const mode = this.selectedMode
    if (mode === 0) return
    const mesh = this.ensureMesh(mode)
    if (mesh) yield mesh
    const approach = this.ensureApproachMesh(mode)
    if (approach) yield approach
  }

  private isReducedMotion(): boolean {
    try {
      if (typeof matchMedia !== 'function') return false
      if (this.cachedMatchMedia !== matchMedia) {
        this.cachedMatchMedia = matchMedia
        this.reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)')
      }
      return this.reducedMotionQuery?.matches ?? false
    } catch {
      return false
    }
  }

  private ensurePoolSnapTarget(): THREE.RenderTarget {
    if (!this.poolSnapTarget) {
      this.poolSnapTarget = new THREE.RenderTarget(1, 1, {
        type: THREE.HalfFloatType,
        format: THREE.RGBAFormat,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        generateMipmaps: false,
      })
      this.poolSnapTarget.texture.name = 'world-arch-pool-snap'
      this.poolSnapTexNode = texture(this.poolSnapTarget.texture)
    }
    return this.poolSnapTarget
  }

  private ensurePoolGradeTex(): THREE.Data3DTexture {
    if (!this.poolGradeTex) {
      const tex = new THREE.Data3DTexture(
        new Uint16Array(FAR_GRADE_SIDE ** 3 * 4),
        FAR_GRADE_SIDE,
        FAR_GRADE_SIDE,
        FAR_GRADE_SIDE,
      )
      tex.format = THREE.RGBAFormat
      tex.type = THREE.HalfFloatType
      tex.minFilter = THREE.LinearFilter
      tex.magFilter = THREE.LinearFilter
      tex.generateMipmaps = false
      this.poolGradeTex = tex
      this.writePoolGradeCube(gradeCube(frameTone(), this.poolCurGrade, this.poolSnapGrade))
    }
    return this.poolGradeTex
  }

  private writePoolGradeCube(cube: Float32Array): void {
    if (!this.poolGradeTex) return
    const data = this.poolGradeTex.image.data as unknown as Uint16Array
    for (let i = 0; i < cube.length; i++) data[i] = THREE.DataUtils.toHalfFloat(cube[i])
    this.poolGradeTex.needsUpdate = true
  }

  private syncPoolGrade(): void {
    if (!this.poolGradeTex || this.uHasSnap.value <= 0.5) return
    const plain = !this.graded()
    const tone = frameTone()
    frameGrade(plain, this.poolTmpGrade, 0)
    this.poolTmpGrade.toe = plain ? 0 : (this.post?.shadowToe ?? 0)
    if (tone === this.poolGradeTone && sameGrade(this.poolTmpGrade, this.poolCurGrade)) return
    this.poolGradeTone = tone
    copyGrade(this.poolTmpGrade, this.poolCurGrade)
    this.writePoolGradeCube(gradeCube(tone, this.poolCurGrade, this.poolSnapGrade))
  }

  private ensureMesh(mode: CrossingMode): THREE.Mesh | null {
    if (mode === 0) return null
    const existing = this.meshes.get(mode)
    if (existing) return existing
    let mesh: THREE.Mesh | null = null
    if (mode === 1) mesh = this.createWrapMesh()
    else if (mode === 2) mesh = this.createPoolMesh()
    else if (mode === 3) mesh = this.createOrbitMesh()
    if (!mesh) return null
    mesh.renderOrder = ARCH_SHEET_WIPE_ORDER + 2
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.userData.waterSortExempt = WATER_EXEMPT
    this.scene.add(mesh)
    this.meshes.set(mode, mesh)
    return mesh
  }

  private ensureApproachMesh(mode: CrossingMode): THREE.Mesh | null {
    // POOL approach bends the live opening directly in FarView with zero added colour and zero extra mesh.
    if (mode === 0 || mode === 2) return null
    const existing = this.approachMeshes.get(mode)
    if (existing) return existing
    let mesh: THREE.Mesh | null = null
    if (mode === 1) mesh = this.createWrapApproachMesh()
    else if (mode === 3) mesh = this.createOrbitApproachMesh()
    if (!mesh) return null
    mesh.renderOrder = ARCH_SHEET_WIPE_ORDER + 1
    mesh.frustumCulled = false
    mesh.visible = false
    mesh.userData.waterSortExempt = WATER_EXEMPT
    this.scene.add(mesh)
    this.approachMeshes.set(mode, mesh)
    return mesh
  }

  /** Full-screen quad placed at `uQuadZ` (behind vehicle during hold, sky or near-edge during tail). */
  private quadVertexNode(): N {
    const pos: N = attribute('position', 'vec3')
    return Fn(() => {
      const ahead: N = cameraProjectionMatrix.mul(vec4(0, 0, this.uQuadZ, 1))
      return vec4(pos.x, pos.y, ahead.z.div(ahead.w), 1)
    })()
  }

  /**
   * Look 1 (WRAP) Approach: two solid dark-polished Helix stone arcs seated on the real ring
   * perimeter that lean gently forward toward the car from 12 m out. Drawn only inside 13 m.
   */
  private createWrapApproachMesh(): THREE.Mesh {
    const geo = buildWrapApproachGeometry(this.mobile())
    const m = new THREE.MeshBasicNodeMaterial()
    m.name = 'world-arch-approach-wrap'
    m.fog = false
    m.side = THREE.DoubleSide
    setPremulPreserveAlpha(m)

    const aData: N = attribute('approachData', 'vec4')
    const posAttr: N = attribute('position', 'vec3')
    m.positionNode = Fn(() => {
      const ap: N = this.uApproach
      const live: N = float(1).sub(this.uCalm)
      const s: N = aData.x
      const band: N = aData.z
      const reach: N = ap.mul(ap).mul(4.5).mul(aData.w)
      const ripple: N = live.mul(sin(s.mul(9.0).sub(this.uTime.mul(3.4)).add(band.mul(1.5))).mul(0.24).mul(ap))
      return vec3(posAttr.x, posAttr.y, posAttr.z.add(reach).add(ripple))
    })()

    const shaded: N = Fn(() => {
      const v: N = aData.y
      const s: N = aData.x
      const ap: N = this.uApproach
      const env: N = ap.mul(smoothstep(0.0, 0.14, s)).mul(float(1).sub(smoothstep(0.86, 1.0, s)))
      const edge: N = float(1).sub(smoothstep(0.76, 1.0, abs(v)))
      const dThread: N = v.sub(0.14)
      const thread: N = exp(dThread.mul(dThread).mul(-280.0)).mul(edge)
      const bevel: N = exp(abs(v).sub(0.74).mul(abs(v).sub(0.74)).mul(-120.0)).mul(edge).mul(0.05)
      const stoneAlpha: N = edge.mul(0.92).mul(env)
      const stoneRgb: N = vec3(0.018, 0.023, 0.030).add(this.uFromSky.mul(0.024))
      const glow: N = mix(this.uFromColor, this.uToColor, ap.mul(0.45)).mul(thread.mul(0.52).add(bevel))
      const rgb: N = clamp(stoneRgb.mul(stoneAlpha).add(glow.mul(env)), vec3(0), vec3(0.68)).mul(this.uGain)
      const alpha: N = clamp(stoneAlpha.add(thread.mul(0.18).mul(env)), 0, 0.94)
      return vec4(rgb, alpha)
    })().toVar()
    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-approach-wrap'
    return mesh
  }

  /**
   * Look 3 (ORBIT) Approach: delicate hairline orbit arcs emerging quietly in the upper sky
   * of the opening from 12 m out.
   */
  private createOrbitApproachMesh(): THREE.Mesh {
    const geo = buildOpeningDiscGeometry(ARCH_RING_RADIUS, this.mobile() ? 36 : 56)
    const m = new THREE.MeshBasicNodeMaterial()
    m.name = 'world-arch-approach-orbit'
    m.fog = false
    m.side = THREE.DoubleSide
    setPremulPreserveAlpha(m)

    const uvAttr: N = attribute('uv', 'vec2')
    const shaded: N = Fn(() => {
      const ap: N = this.uApproach
      const r: N = length(uvAttr).toVar()
      const inside: N = float(1).sub(smoothstep(0.94, 1.0, r)).mul(smoothstep(0.02, 0.30, uvAttr.y))
      const q: N = uvAttr.sub(vec2(-0.32, 0.32))
      const ell: N = length(vec2(q.x, q.y.div(0.36)))
      const arc: N = exp(abs(fract(ell.mul(3.5)).sub(0.5)).mul(abs(fract(ell.mul(3.5)).sub(0.5))).mul(-2600.0)).mul(0.15)
      const tint: N = mix(this.uFromColor, this.uToColor, 0.65)
      const rgb: N = clamp(tint.mul(arc).mul(inside).mul(ap), vec3(0), vec3(0.36)).mul(this.uGain)
      const alpha: N = clamp(arc.mul(inside).mul(ap), 0, 0.22)
      return vec4(rgb, alpha)
    })().toVar()
    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-approach-orbit'
    return mesh
  }

  /**
   * Look 1 (WRAP): two bold solid dark basalt stone bands matching the real Helix ring's width and
   * single bright inlay thread. At most 1.2 turns along the entire passage (never concentric thin
   * hoops), broadside width that sweeps large along the outer screen edges near the camera, near
   * end anchored 1.95x outside the screen border and far end tapered to zero so no blunt cut end
   * ever enters view.
   */
  private createWrapMesh(): THREE.Mesh {
    const mobile = this.mobile()
    const geo = buildWrapGeometry(mobile)
    const m = new THREE.MeshBasicNodeMaterial()
    m.name = 'world-arch-crossing-wrap'
    m.fog = false
    m.side = THREE.DoubleSide
    setPremulPreserveAlpha(m)

    const data: N = attribute('wrapData', 'vec4')
    const sAttr: N = data.x
    const vAttr: N = data.y
    const band: N = data.z

    m.vertexNode = Fn(() => {
      const t: N = this.uTime
      const tail: N = this.uTail
      const calm: N = this.uCalm
      const spd: N = this.uSpeed
      const live: N = float(1).sub(calm)
      const easeTail: N = tail.mul(tail).mul(float(3).sub(tail.mul(2))).toVar()
      const aspect: N = this.uViewMetrics.x
      const tanHalfFov: N = this.uViewMetrics.y
      const nearZ: N = this.uViewMetrics.z
      const farZ: N = this.uViewMetrics.w

      // Monotonic depth from right behind the lens border (-0.30 m) to far vanishing distance (-54 m).
      const sPow: N = pow(max(sAttr, 0.0001), 1.55).toVar()
      const zPhys: N = mix(float(-0.30), float(-54.0), sPow).toVar()
      const depthPhys: N = zPhys.negate().toVar()

      // Gentle perspective center aligned with the real horizon vanishing point, lifting slightly in tail.
      const vanishY: N = this.uHorizonY.mul(depthPhys).mul(tanHalfFov)
      const cy: N = vanishY.add(easeTail.mul(depthPhys.mul(tanHalfFov).mul(0.24)))

      // Guaranteed zero cut ends in view:
      // - Near end (s = 0): starts at 1.95x viewport radius (completely outside [-1, 1] NDC on all sides).
      // - Near-mid (s ~ 0.18..0.35): sweeps bold and large right along the outer screen edges (~0.94..1.05x).
      // - Far (s -> 1): narrows to 0.50x keeping the middle third open while width and opacity taper smoothly to 0.
      const halfHPhys: N = depthPhys.mul(tanHalfFov).toVar()
      const halfWPhys: N = halfHPhys.mul(aspect).toVar()
      const nearOvershoot: N = float(1).sub(smoothstep(0.0, 0.24, sAttr)).mul(0.98)
      const edgeToFar: N = mix(float(0.98), float(0.50), smoothstep(0.18, 0.88, sAttr))
      const tailOpen: N = float(1).add(easeTail.mul(1.15))
      const rFrac: N = edgeToFar.add(nearOvershoot).mul(tailOpen).toVar()
      const rx: N = halfWPhys.mul(rFrac).toVar()
      const ry: N = halfHPhys.mul(rFrac).toVar()

      // At most 1.2 turns total across the whole depth (~0.85 visible turn before far fade), flowing
      // continuously forward at entry speed (still when reduced motion).
      const travelPhase: N = live.mul(t).mul(spd.mul(2.15)).add(easeTail.mul(2.4)).toVar()
      const baseAngle: N = select(band.greaterThan(0), float(0.15), float(Math.PI + 0.15))
      const angle: N = baseAngle.add(sAttr.mul(Math.PI * 2 * 1.20)).sub(travelPhase).toVar()
      const ca: N = cos(angle).toVar()
      const sa: N = sin(angle).toVar()

      const spineX: N = ca.mul(rx)
      const spineY: N = cy.add(sa.mul(ry))
      const rad: N = vec3(ca, sa, 0).toVar()

      // Broadside radial width as wide as the real Helix ring (~170 px passing near screen edges,
      // ~115 px mid-near, tapering cleanly to 0 at far end so no blunt cut end ever shows).
      const farWidthTaper: N = float(1).sub(smoothstep(0.68, 0.98, sAttr))
      const bandHalf: N = mix(float(0.24), float(0.055), sPow).mul(halfHPhys).mul(farWidthTaper).toVar()
      const widthDir: N = normalize(rad.add(vec3(0, 0, float(0.18))))
      const posPhys: N = vec3(spineX, spineY, zPhys).add(widthDir.mul(vAttr.mul(bandHalf))).toVar()

      // Ray-preserving depth compression: exact 3D perspective on screen while near parts pass in front of the car
      // and far parts compress cleanly behind the car and in front of heldMesh.
      const carDepth: N = this.uCarView.z.negate().toVar()
      const behindFrac: N = clamp(depthPhys.sub(carDepth).div(float(48.0)), 0, 1)
      const maxBufDepth: N = mix(min(farZ, carDepth.add(2.0)), farZ, this.uInHold)
      const zBufDepth: N = select(
        depthPhys.lessThan(carDepth),
        max(depthPhys, nearZ),
        mix(carDepth.add(0.25), max(carDepth.add(0.5), maxBufDepth), behindFrac),
      ).toVar()
      const rayScale: N = zBufDepth.div(max(depthPhys, 0.30))
      const posOut: N = posPhys.mul(rayScale)
      return cameraProjectionMatrix.mul(vec4(posOut, 1))
    })()

    const shaded: N = Fn(() => {
      const s: N = sAttr
      const v: N = vAttr
      const t: N = this.uTime
      const tail: N = this.uTail
      const calm: N = this.uCalm
      const spd: N = this.uSpeed
      const live: N = float(1).sub(calm)
      const easeTail: N = tail.mul(tail).mul(float(3).sub(tail.mul(2))).toVar()

      const sPow: N = pow(max(s, 0.0001), 1.55)
      const depthPhys: N = mix(float(0.30), float(54.0), sPow).toVar()
      const travelM: N = live.mul(t).mul(spd.mul(18.0)).add(easeTail.mul(32.0)).toVar()

      // Smooth fade at touch, smooth far vanish before s = 1 (zero blunt ends), smooth exit in tail.
      const entryFade: N = smoothstep(0.0, 0.16, t)
      const farFade: N = float(1).sub(smoothstep(0.60, 0.92, s))
      const tailFade: N = float(1).sub(smoothstep(0.58, 1.0, easeTail))
      const envelope: N = entryFade.mul(farFade).mul(tailFade).toVar()

      // Solid dressed dark basalt band with crisp bevelled shoulders.
      const bandMask: N = float(1).sub(smoothstep(0.80, 1.0, abs(v))).toVar()

      const worldMix: N = smoothstep(float(4.0), float(38.0), depthPhys).toVar()
      const ringHue: N = mix(this.uFromColor, this.uToColor, worldMix).toVar()
      const skyHue: N = mix(this.uFromSky, this.uToSky, worldMix).toVar()

      const coursePhase: N = depthPhys.sub(travelM).mul(0.85)
      const courseSeam: N = smoothstep(0.92, 0.995, abs(sin(coursePhase))).mul(0.015)
      const sheenWave: N = sin(coursePhase.mul(0.45).add(band.mul(1.4)).add(v.mul(1.5)))
      const stoneSheen: N = pow(max(sheenWave.mul(0.5).add(0.5), 0.0001), 5.0).mul(0.065)
      const bevel: N = exp(abs(v).sub(0.76).mul(abs(v).sub(0.76)).mul(-140.0)).mul(bandMask).mul(0.08)
      const darkStone: N = vec3(0.015, 0.019, 0.025)
        .add(skyHue.mul(0.022))
        .add(mix(skyHue, this.uSunTint, 0.45).mul(stoneSheen))
        .sub(vec3(courseSeam))
        .toVar()

      // ONE crisp luminous Helix inlay thread per band.
      const dThread: N = v.sub(0.16)
      const threadCore: N = exp(dThread.mul(dThread).mul(-320.0)).mul(bandMask).toVar()
      const threadFlow: N = live.mul(sin(coursePhase.mul(1.3).add(band.mul(1.1))).mul(0.14)).add(0.86)
      const threadLight: N = ringHue.mul(threadCore.mul(0.50).mul(threadFlow))
      const bevelLight: N = mix(skyHue, ringHue, 0.35).mul(bevel)

      const stoneAlpha: N = bandMask.mul(0.94).mul(envelope).toVar()
      const preGain: N = clamp(max(darkStone, vec3(0.008)).mul(stoneAlpha).add(threadLight.add(bevelLight).mul(envelope)), vec3(0), vec3(0.74))
      const rgb: N = preGain.mul(this.uGain)
      const alpha: N = clamp(stoneAlpha.add(threadCore.mul(0.16).mul(envelope)), 0, 0.96)
      return vec4(rgb, alpha)
    })().toVar()

    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-crossing-wrap'
    return mesh
  }

  /**
   * Look 2 (POOL): copies the departing world's last rendered frame once at touch (`copyTextureToTexture`),
   * bends its linear HDR light through `farGrade.ts` (`gradeCube`) so PostChain's arriving biome grade
   * reproduces the pre-touch frame identically outside the wave, and sweeps ONE continuous monotonic
   * outward wave with a thin clear refractive crest smoothly past the corners through the 1.2 s tail.
   */
  private createPoolMesh(): THREE.Mesh {
    const mobile = this.mobile()
    this.ensurePoolSnapTarget()
    const gradeTex = this.ensurePoolGradeTex()
    const geo = new THREE.PlaneGeometry(2, 2)
    const m = new THREE.MeshBasicNodeMaterial()
    m.name = 'world-arch-crossing-pool'
    m.fog = false
    m.side = THREE.DoubleSide
    setPremulPreserveAlpha(m)
    m.vertexNode = this.quadVertexNode()

    const snapNode: N = this.poolSnapTexNode

    const shaded: N = Fn(() => {
      const t: N = this.uTime
      const calm: N = this.uCalm
      const spd: N = this.uSpeed
      const live: N = float(1).sub(calm)
      const aspect: N = this.uViewMetrics.x
      const cornerSpan: N = this.uCornerSpan

      // Exact NDC [-1, 1] bottom-to-top; top-left screen UV for sampling the copied RenderTarget texture on both backends.
      const ndc: N = attribute('position', 'vec3').xy
      const baseUv: N = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5))).toVar()
      const p: N = vec2(ndc.x.sub(this.uCarNdc.x).mul(aspect), ndc.y.sub(this.uCarNdc.y)).toVar()
      const r: N = length(p).toVar()
      const dir: N = p.div(max(r, 0.001)).toVar()

      // Gentle organic liquid curvature bends the circular wave front naturally.
      const flowT: N = t.mul(spd).mul(live)
      const wA: N = sin(p.x.mul(2.3).add(p.y.mul(1.5)).add(flowT.mul(1.15)))
      const wB: N = sin(p.x.mul(-1.7).add(p.y.mul(2.6)).sub(flowT.mul(0.82)))
      const warp: N = wA.mul(0.036).add(wB.mul(0.026)).mul(smoothstep(0.0, 0.25, r)).toVar()
      const rW: N = r.add(warp).toVar()

      // Single strictly monotonic outward wave radius driven from CPU (`uWaveR`) across Hold and Tail.
      // `frontAlive` stays 1 until the wave front has physically swept past the outermost screen corners.
      const waveR: N = this.uWaveR
      const distFront: N = rW.sub(waveR).toVar()
      const frontAlive: N = float(1).sub(smoothstep(cornerSpan.mul(1.08), cornerSpan.mul(1.24), waveR)).toVar()

      // Crisp clean transition from copied old world (outside wave) to live held new world (inside wave).
      const outsideMask: N = smoothstep(float(-0.014), float(0.018), distFront).mul(frontAlive).toVar()
      // Thin clear liquid lens (~14 px) + razor-thin specular caustic edge (~6 px), zero smoke ring!
      const crestBand: N = exp(distFront.mul(distFront).div(-0.00018)).mul(frontAlive).mul(live).toVar()
      const causticLine: N = exp(distFront.mul(distFront).div(-0.000042)).mul(frontAlive).mul(live).toVar()
      const trailDist: N = distFront.add(0.048)
      const trailRipple: N = exp(trailDist.mul(trailDist).div(-0.000055))
        .mul(frontAlive)
        .mul(live)
        .mul(smoothstep(float(0.10), float(0.28), waveR))
        .toVar()

      // Refractive lens bend of the copied departing world right along the thin crest (subtle chromatic spread on desktop).
      const bendStrength: N = crestBand.mul(0.048).add(trailRipple.mul(0.009)).toVar()
      const uvDir: N = vec2(dir.x.div(max(aspect, 0.35)), dir.y.negate()).toVar()
      const bentUv: N = clamp(baseUv.add(uvDir.mul(bendStrength)), vec2(0.002), vec2(0.998)).toVar()
      let snapRaw: N
      if (mobile) {
        snapRaw = snapNode.sample(bentUv).level(float(0)).rgb.toVar()
      } else {
        const chroma: N = crestBand.mul(0.0055)
        const uvR: N = clamp(bentUv.add(uvDir.mul(chroma)), vec2(0.002), vec2(0.998))
        const uvB: N = clamp(bentUv.sub(uvDir.mul(chroma)), vec2(0.002), vec2(0.998))
        const sR: N = snapNode.sample(uvR).level(float(0)).r
        const sG: N = snapNode.sample(bentUv).level(float(0)).g
        const sB: N = snapNode.sample(uvB).level(float(0)).b
        snapRaw = vec3(sR, sG, sB).toVar()
      }

      // Exact pre-touch colour parity (`farGrade.ts`): convert copied HDR light into departing frame's
      // exposed light, invert the arriving PostChain grade into the departing grade via 3D LUT, then
      // divide by this frame's live exposure so PostChain reproduces the frame before touch identically.
      const exposedOld: N = max(snapRaw.mul(this.uSnapExposure), vec3(0)).toVar()
      const packedOld: N = sqrt(exposedOld.div(exposedOld.add(1)))
      const bentPacked: N = texture3D(
        gradeTex,
        packedOld.mul((FAR_GRADE_SIDE - 1) / FAR_GRADE_SIDE).add(0.5 / FAR_GRADE_SIDE),
        float(0),
      ).rgb.toVar()
      const bentQ: N = bentPacked.mul(bentPacked)
      const bentExposed: N = bentQ.div(max(float(1).sub(bentQ), 1 / 64))
      const snapMatched: N = bentExposed.div(max(this.uCurExposure, 0.02)).toVar()

      // Fallback when post chain is off (no scene target): quiet translucent departing sky tint, never grey or white.
      const fallbackOld: N = mix(this.uFromSky, this.uFromColor, 0.30).mul(0.12).mul(this.uGain)
      const oldWorldRgb: N = mix(fallbackOld, snapMatched, this.uHasSnap).toVar()
      const oldAlpha: N = mix(outsideMask.mul(0.28), outsideMask, this.uHasSnap).toVar()

      // Narrow bright optical rim colored by what lies behind and at the wave front (ZERO flat grey smoke).
      const radialFace: N = smoothstep(-0.30, 0.95, dot(dir, this.uSun2d)).toVar()
      const behindTint: N = mix(this.uToSky, this.uToColor, 0.52).toVar()
      const sampleTint: N = clamp(exposedOld, vec3(0.04), vec3(0.65))
      const edgeHue: N = mix(behindTint, mix(sampleTint, this.uSunTint, 0.25), 0.48)
      const rimStrength: N = causticLine.mul(0.44).add(crestBand.mul(0.08)).add(trailRipple.mul(0.11))
      const crestLight: N = clamp(edgeHue.mul(rimStrength).mul(radialFace.mul(0.50).add(0.50)), vec3(0), vec3(0.56)).mul(this.uGain)

      // Completely transparent behind the wave (zero corner blotches, zero second ring).
      const fxAlpha: N = clamp(causticLine.mul(0.14).add(crestBand.mul(0.04)).add(trailRipple.mul(0.04)), 0, 0.22)
      const rgb: N = oldWorldRgb.mul(oldAlpha).add(crestLight)
      const alpha: N = clamp(oldAlpha.add(fxAlpha.mul(float(1).sub(oldAlpha))), 0, 1)
      return vec4(rgb, alpha)
    })().toVar()

    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-crossing-pool'
    return mesh
  }

  /**
   * Look 3 (ORBIT): drawn strictly in the sky (masked pixel-for-pixel by FarView's held land alpha
   * during Hold/Dissolve and by the real depth buffer during the 1.2 s Tail). Places both planets
   * and the small sun in free sky chosen from the held picture before frame 1, emerges both globes
   * from points of light on their orbits, grows the arriving planet toward the viewer before it
   * sinks behind the mountains/ground in the tail, and glides the small sun to the arriving world's
   * own sun position.
   */
  private createOrbitMesh(): THREE.Mesh {
    const mobile = this.mobile()
    const geo = new THREE.PlaneGeometry(2, 2)
    const m = new THREE.MeshBasicNodeMaterial()
    m.name = 'world-arch-crossing-orbit'
    m.fog = false
    m.side = THREE.DoubleSide
    setPremulPreserveAlpha(m)
    m.vertexNode = this.quadVertexNode()

    const farPlaneNode: N = this.farPlaneTexNode
    const planetMapsNode: N = this.planetMapsTexNode

    /** Shade a 3D sunlit planet sphere using the game's own `skyPlanetMaps` atlas (with realistic procedural fallback). */
    const shadePlanet = (
      q: N,
      rad: N,
      sunDir3: N,
      slotIdx: N,
      landCol: N,
      seaCol: N,
      airVec: N,
      surf: N,
      spin: N,
      isMobile: boolean,
    ): { color: N; coverage: N; rimGlow: N } => {
      const d: N = length(q).toVar()
      const rn: N = d.div(max(rad, 0.0005)).toVar()
      const aa: N = float(0.008).div(max(rad, 0.04))
      const disc: N = float(1).sub(smoothstep(float(1).sub(aa), float(1).add(aa), rn)).toVar()

      // Subtle thin atmospheric limb only on worlds with air (no puffy cartoon halo).
      const airDepth: N = airVec.w
      const halo: N = exp(max(rn.sub(0.985), 0).mul(-22.0)).mul(smoothstep(0.86, 1.0, rn)).mul(airDepth.mul(0.18)).toVar()
      const col: N = vec3(0).toVar()

      If(rn.lessThan(1.03), () => {
        const xy: N = q.div(max(rad, 0.0005))
        const zz: N = sqrt(max(float(1).sub(dot(xy, xy)), 0.0001))
        const n: N = normalize(vec3(xy.x, xy.y, zz)).toVar()

        const cs: N = cos(spin), ss: N = sin(spin)
        const p3: N = vec3(n.x.mul(cs).sub(n.z.mul(ss)), n.y, n.x.mul(ss).add(n.z.mul(cs))).toVar()
        const fine1: N = fastNoise3(p3.mul(5.8).add(vec3(1.7, 0.9, 2.3))).toVar()
        const fine2: N = isMobile ? float(0) : fastNoise3(p3.mul(14.5).add(vec3(4.1, 2.8, 1.2))).mul(0.45)
        const microRelief: N = fine1.mul(0.11).add(fine2.mul(0.10)).add(1.0).toVar()

        const albedo: N = vec3(0.5).toVar()
        const nightEmissive: N = float(0).toVar()
        const oceanMask: N = float(0).toVar()

        If(slotIdx.greaterThanEqual(0), () => {
          // Exact equirectangular atlas UV from AlienSkyMesh.ts `celestialAtlasUvFn`.
          const uLocal: N = fract(atan(p3.x, p3.z).mul(1 / (Math.PI * 2)).add(0.5))
          const vLocal: N = clamp(asin(clamp(p3.y, -1, 1)).mul(1 / Math.PI).add(0.5), 0.02, 0.98)
          const row: N = floor(slotIdx.mul(1 / SKY_ATLAS_COLS))
          const colIdx: N = slotIdx.sub(row.mul(SKY_ATLAS_COLS))
          const uTile: N = colIdx.add(mix(float(0.01), float(0.99), uLocal)).mul(1 / SKY_ATLAS_COLS)
          const vTile: N = row.add(mix(float(0.02), float(0.98), float(1).sub(vLocal))).mul(1 / SKY_ATLAS_ROWS)
          const sampled: N = planetMapsNode.sample(vec2(uTile, vTile)).level(float(0)).toVar()
          albedo.assign(sampled.rgb.mul(microRelief))
          nightEmissive.assign(sampled.a)
          oceanMask.assign(smoothstep(0.03, 0.14, sampled.b.sub(max(sampled.r, sampled.g))).mul(float(1).sub(smoothstep(0.90, 0.99, surf.x))))
        }).Else(() => {
          // High-detail procedural fallback when atlas tile is unavailable (e.g. phone without maps).
          const n0: N = fastNoise3(p3.mul(2.4).add(vec3(1.1, 0.6, 1.9))).toVar()
          const n1: N = fine1.mul(0.45)
          const n2: N = fine2.mul(0.28)
          const h: N = n0.add(n1).add(n2).mul(0.42).add(0.5).toVar()
          const isDry: N = smoothstep(0.92, 0.99, surf.x)
          const wetLand: N = smoothstep(float(1).sub(surf.x).sub(0.08), float(1).sub(surf.x).add(0.08), h)
          const dryMaria: N = smoothstep(0.36, 0.62, h).mul(0.62).add(0.38)
          const landMask: N = mix(wetLand, dryMaria, isDry).toVar()
          const polarIce: N = smoothstep(0.70, 0.90, abs(p3.y).add(n1.mul(0.35))).mul(airDepth).mul(float(1).sub(isDry))
          const baseCol: N = mix(mix(seaCol, landCol, landMask), vec3(0.84, 0.90, 0.95), polarIce).mul(microRelief)
          const cNoise: N = fastNoise3(vec3(p3.x.mul(3.8).add(n1), p3.y.mul(7.2), p3.z.mul(3.8).sub(spin.mul(0.3)))).mul(0.5).add(0.5)
          const clouds: N = smoothstep(float(1.06).sub(surf.y.mul(0.72)), float(1.18).sub(surf.y.mul(0.28)), cNoise).mul(surf.y)
          albedo.assign(mix(baseCol, vec3(0.88, 0.91, 0.95), clouds))
          oceanMask.assign(float(1).sub(landMask).mul(float(1).sub(clouds)).mul(float(1).sub(isDry)))
          nightEmissive.assign(smoothstep(0.66, 0.86, h).mul(select(surf.w.greaterThan(0.5), float(1), float(0))))
        })

        // Crisp directional solar illumination with realistic dark night hemisphere.
        const ndl: N = dot(n, sunDir3).toVar()
        const lit: N = smoothstep(-0.05, 0.24, ndl).mul(0.60).add(0.024).toVar()
        const diffuse: N = albedo.mul(lit)

        const halfVec: N = normalize(sunDir3.add(vec3(0, 0, 1)))
        const spec: N = pow(max(dot(n, halfVec), 0.0001), 36.0).mul(oceanMask).mul(max(ndl, 0)).mul(0.26)

        // Night-side molten lava or mire veins where present.
        const darkSide: N = float(1).sub(smoothstep(-0.14, 0.08, ndl))
        const lavaLight: N = mix(vec3(0.95, 0.34, 0.08), vec3(0.30, 0.78, 0.50), smoothstep(1.2, 1.8, surf.w))
          .mul(nightEmissive.mul(darkSide).mul(0.34))

        // Delicate Rayleigh atmospheric rim strictly on the sunlit side.
        const fresnel: N = pow(max(float(1).sub(clamp(n.z, 0, 1)), 0.0001), 3.6).toVar()
        const limbLight: N = airVec.xyz.mul(fresnel).mul(airDepth.mul(0.32)).mul(smoothstep(-0.18, 0.38, ndl))

        col.assign(diffuse.add(this.uSunTint.mul(spec)).add(lavaLight).add(limbLight))
      })

      return { color: col, coverage: disc, rimGlow: airVec.xyz.mul(halo) }
    }

    const shaded: N = Fn(() => {
      const t: N = this.uTime
      const tail: N = this.uTail
      const calm: N = this.uCalm
      const spd: N = this.uSpeed
      const live: N = float(1).sub(calm)
      const easeTail: N = tail.mul(tail).mul(float(3).sub(tail.mul(2))).toVar()
      const aspect: N = this.uViewMetrics.x
      const horizonY: N = this.uHorizonY

      // Exact NDC [-1, 1] bottom-to-top on both WebGPU and WebGL 2.
      const ndc: N = attribute('position', 'vec3').xy.toVar()
      const p: N = vec2(ndc.x.mul(aspect), ndc.y).toVar()

      // Pixel-exact sky mask from FarView's held land texture during Hold/Dissolve (depth buffer masks Tail).
      const viewPos: N = (getViewPosition as N)(screenUV, float(0.5), cameraProjectionMatrixInverse)
      const sight: N = normalize(cameraWorldMatrix.mul(vec4(viewPos, 0)).xyz).toVar()
      const fAcross: N = dot(sight, this.uFarR)
      const fUp: N = dot(sight, this.uFarU)
      const fOut: N = max(dot(sight, this.uFarN).negate(), 1e-4)
      const farUv: N = clamp(
        vec2(fAcross.div(fOut).sub(this.uFarWin.z), this.uFarWin.w.sub(fUp.div(fOut))).mul(this.uFarWin.xy),
        this.uFarPart.zw,
        float(1).sub(this.uFarPart.zw),
      ).mul(this.uFarPart.xy)
      const farLandA: N = farPlaneNode.sample(farUv).level(float(0)).a
      const planeSkyOpen: N = float(1).sub(smoothstep(0.06, 0.52, farLandA))
      const paintedSkyFallback: N = smoothstep(horizonY.sub(0.02), horizonY.add(0.04), ndc.y)
      const holdSkyMask: N = mix(paintedSkyFallback, planeSkyOpen, this.uHasFarPlane)
      const skyMask: N = mix(float(1), holdSkyMask, this.uInHold).toVar()

      const carP: N = vec2(this.uCarNdc.x.mul(aspect), this.uCarNdc.y)
      const fromCar: N = length(p.sub(carP)).toVar()
      const maxSpan: N = max(aspect, float(1.15)).mul(1.42).toVar()

      // Smooth opening from the car at touch; NO grey veil over the sky!
      const openR: N = float(1).sub(exp(t.mul(-4.0).mul(spd))).mul(maxSpan.mul(1.38))
      const entryOpen: N = float(1).sub(smoothstep(openR.sub(0.16), openR.add(0.12), fromCar)).mul(smoothstep(0.0, 0.05, t)).toVar()

      // Both planets emerge smoothly from two bright points of light on their orbits over the first 0.42 s.
      const emergeRaw: N = smoothstep(0.0, 0.42, t).toVar()
      const emerge: N = emergeRaw.mul(emergeRaw).mul(float(3).sub(emergeRaw.mul(2))).toVar()
      const pointGleam: N = smoothstep(0.02, 0.12, t).mul(float(1).sub(smoothstep(0.12, 0.55, t))).toVar()

      // Orbits sink gently downward behind the arriving hills during the 1.2 s tail (NO horizontal bar!).
      const orbitSinkY: N = easeTail.mul(easeTail).mul(0.58)
      const orbitsFade: N = entryOpen.mul(float(1).sub(smoothstep(0.18, 0.88, easeTail))).toVar()
      const planetsFade: N = entryOpen.mul(float(1).sub(smoothstep(0.16, 0.72, easeTail))).toVar()

      // Small Sun starts strictly clear of both planets in free sky and glides to the arriving world's real sun.
      const sunStartPos: N = this.uSunStart
      const orbitCenter: N = sunStartPos.sub(vec2(0, orbitSinkY)).toVar()
      const sunGlide: N = smoothstep(0.0, 0.84, easeTail).toVar()
      const sunTargetPos: N = this.uTargetSun.xy
      const sunPos: N = mix(sunStartPos, sunTargetPos, sunGlide).toVar()
      const sunFade: N = entryOpen.mul(float(1).sub(smoothstep(mix(float(0.28), float(0.62), this.uTargetSun.z), 1.0, easeTail))).toVar()

      const tiltCos: N = float(0.985)
      const tiltSin: N = float(-0.174)
      const orbitTiltY: N = float(0.32)
      const orbitBaseR: N = max(aspect, float(0.85)).mul(0.20).toVar()
      const orbitSpanR: N = max(aspect, float(0.85)).mul(0.76).toVar()

      const dOrb: N = p.sub(orbitCenter).toVar()
      const rotOrb: N = vec2(dOrb.x.mul(tiltCos).sub(dOrb.y.mul(tiltSin)), dOrb.x.mul(tiltSin).add(dOrb.y.mul(tiltCos)))
      const ellR: N = length(vec2(rotOrb.x, rotOrb.y.div(orbitTiltY))).toVar()

      // Small crisp Sun gliding to the arriving world's real sun disc.
      const dSun: N = length(p.sub(sunPos)).toVar()
      const sunTight: N = mix(float(1600.0), float(2800.0), sunGlide.mul(this.uTargetSun.z))
      const sunCore: N = exp(dSun.mul(dSun).mul(sunTight.negate())).mul(0.54)
      const sunCorona: N = exp(dSun.mul(-22.0)).mul(0.13)
      const sunLight: N = mix(this.uSunTint, vec3(1.0, 0.97, 0.90), clamp(sunCore.mul(1.8), 0, 1)).mul(sunCore.add(sunCorona)).mul(sunFade)

      // Thin hairline Keplerian solar orbit arcs using exact solarOrder lane count, sinking behind hills in tail.
      const laneCount: N = this.uOrbitLayout.w
      const laneCoord: N = ellR.sub(orbitBaseR).div(max(orbitSpanR, 0.1)).mul(laneCount).toVar()
      const inLanes: N = smoothstep(-0.06, 0.04, laneCoord).mul(float(1).sub(smoothstep(laneCount.sub(0.04), laneCount.add(0.06), laneCoord)))
      const toLine: N = abs(fract(laneCoord).sub(0.5))
      const orbitArc: N = exp(toLine.mul(toLine).mul(-4600.0)).mul(inLanes).mul(0.14)
      const orbitLines: N = mix(this.uFromColor, this.uToColor, 0.55).mul(orbitArc).mul(orbitsFade)

      // Neighbor planets on their real solarOrder lanes (tiny sunlit points).
      const neighborLight: N = vec3(0).toVar()
      const neighborCount = mobile ? 2 : MAX_NEIGHBORS
      for (let i = 0; i < neighborCount; i++) {
        const nb: N = this.uNeighbors[i]
        const nbR: N = orbitBaseR.add(nb.x.mul(orbitSpanR))
        const nbAng: N = nb.y.add(t.mul(0.045).mul(live).div(max(nb.x, 0.15)))
        const ox: N = cos(nbAng).mul(nbR)
        const oy: N = sin(nbAng).mul(nbR).mul(orbitTiltY)
        const nbPos: N = orbitCenter.add(vec2(ox.mul(tiltCos).add(oy.mul(tiltSin)), ox.mul(tiltSin.negate()).add(oy.mul(tiltCos))))
        const nbDist: N = length(p.sub(nbPos))
        const nbRad: N = nb.z.mul(0.013)
        const nbDot: N = exp(nbDist.mul(nbDist).div(max(nbRad.mul(nbRad), 0.0001)).mul(-2.4)).mul(nb.w)
        neighborLight.addAssign(this.uNeighborColors[i].mul(nbDot.mul(0.42)).mul(orbitsFade))
      }

      // Approach progress: brisk growth even during a short hold, continuing smoothly into the tail so the next world
      // visibly swells toward you and then gives way behind the rising ground.
      const holdProg: N = float(1).sub(exp(t.mul(-1.30).mul(spd))).mul(0.78).add(min(t.mul(0.018).mul(spd), 0.22)).mul(live).add(calm.mul(0.55)).toVar()
      const totalProg: N = clamp(holdProg.add(easeTail.mul(0.55)), 0, 1.35).toVar()
      const prog01: N = min(totalProg, float(1.0)).toVar()

      // Departing world: placed in free sky clear of both the arriving planet and sun, emerging from a point of light.
      const fromPos: N = mix(this.uFromAnchor.xy, this.uFromAnchor.zw, prog01).sub(vec2(0, orbitSinkY.mul(0.65))).toVar()
      const fromTargetRad: N = mix(float(0.15), float(0.095), prog01).mul(mix(float(0.85), float(1.12), clamp(this.uBodySizes.x, 0.4, 1.2)))
      const fromRad: N = mix(float(0.012), fromTargetRad, emerge).toVar()
      const fromSunDir: N = normalize(vec3(sunPos.sub(fromPos), float(0.42)))
      const fromGlobe = shadePlanet(
        p.sub(fromPos),
        fromRad,
        fromSunDir,
        this.uPlanetSlots.x,
        this.uFromLand,
        this.uFromSea,
        this.uFromAir,
        this.uFromSurface,
        t.mul(0.18).mul(live),
        mobile,
      )

      // Arriving world: placed in the broadest free sky chosen before frame 1, emerging from a point of light,
      // growing toward the viewer, and sinking behind the mountains/ground in the 1.2 s tail.
      const toPos: N = mix(this.uToAnchor.xy, this.uToAnchor.zw, prog01).sub(vec2(0, easeTail.mul(0.46))).toVar()
      const toTargetRad: N = mix(float(0.12), float(0.36), prog01)
        .add(max(totalProg.sub(1.0), 0).mul(0.28))
        .mul(mix(float(0.90), float(1.12), clamp(this.uBodySizes.y, 0.4, 1.2)))
      const toRad: N = mix(float(0.012), toTargetRad, emerge).toVar()
      const toSunDir: N = normalize(vec3(sunPos.sub(toPos), float(0.48)))
      const toGlobe = shadePlanet(
        p.sub(toPos),
        toRad,
        toSunDir,
        this.uPlanetSlots.y,
        this.uToLand,
        this.uToSea,
        this.uToAir,
        this.uToSurface,
        t.mul(0.22).mul(live).add(0.8),
        mobile,
      )

      // Two crisp emerging points of light on the orbits that blossom into the departing and arriving globes.
      const dFromPt: N = length(p.sub(fromPos))
      const dToPt: N = length(p.sub(toPos))
      const fromSpark: N = exp(dFromPt.mul(dFromPt).mul(-3200.0)).mul(pointGleam).mul(0.56)
      const toSpark: N = exp(dToPt.mul(dToPt).mul(-2800.0)).mul(pointGleam).mul(0.62)
      const birthSparks: N = mix(this.uFromColor, this.uSunTint, 0.45).mul(fromSpark)
        .add(mix(this.uToColor, this.uSunTint, 0.45).mul(toSpark))

      // Subtle hairline transfer arc connecting departing world to arriving world.
      const segVec: N = toPos.sub(fromPos).toVar()
      const segLenSq: N = max(dot(segVec, segVec), 0.01)
      const projT: N = clamp(dot(p.sub(fromPos), segVec).div(segLenSq), 0, 1).toVar()
      const pathPt: N = fromPos.add(segVec.mul(projT)).add(vec2(0, sin(projT.mul(Math.PI)).mul(0.07)))
      const pathDist: N = length(p.sub(pathPt))
      const pathMask: N = smoothstep(0.16, 0.28, projT).mul(float(1).sub(smoothstep(0.72, 0.84, projT)))
      const sparkPhase: N = fract(t.mul(0.76).mul(spd).mul(live).add(0.30))
      const sparkPulse: N = exp(projT.sub(sparkPhase).mul(projT.sub(sparkPhase)).mul(-52.0))
      const transferGlow: N = mix(this.uFromColor, this.uToColor, projT)
        .mul(exp(pathDist.mul(pathDist).mul(-11000.0)).mul(float(0.09).add(sparkPulse.mul(0.28))).mul(pathMask).mul(planetsFade))

      // Pure sky between planets, masked strictly by `skyMask` so hills and terrain ALWAYS occlude planets and orbits.
      const toCover: N = toGlobe.coverage.mul(planetsFade).toVar()
      const fromCover: N = fromGlobe.coverage.mul(planetsFade).mul(float(1).sub(toCover)).toVar()

      const lineSum: N = sunLight.add(orbitLines).add(transferGlow).add(neighborLight).add(birthSparks)
      const withFrom: N = mix(lineSum, fromGlobe.color, fromCover).add(fromGlobe.rimGlow.mul(planetsFade).mul(emerge))
      const withTo: N = mix(withFrom, toGlobe.color, toCover).add(toGlobe.rimGlow.mul(planetsFade).mul(emerge))

      const preGain: N = clamp(withTo, vec3(0), vec3(0.70)).mul(skyMask)
      const rgb: N = preGain.mul(this.uGain)
      const lineAlpha: N = clamp(orbitArc.mul(orbitsFade).mul(0.32).add(sunCore.mul(sunFade).mul(0.45)).add(fromSpark.add(toSpark).mul(0.45)), 0, 0.34)
      const alpha: N = clamp(max(lineAlpha, max(fromCover.mul(0.96), toCover.mul(0.96))).mul(skyMask), 0, 0.96)
      return vec4(rgb, alpha)
    })().toVar()

    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-crossing-orbit'
    return mesh
  }

  /** Refresh live `skyPlanetMaps` atlas slots for ORBIT without allocating textures or stalling. */
  private syncPlanetMaps(): void {
    const atlas = skyPlanetMaps()
    if (atlas) {
      this.planetMapsTexNode.value = atlas.texture
      this.uPlanetSlots.value.set(
        this.curFromRecipe ? atlas.guestSlot(this.curFromRecipe, true) : -1,
        this.curToRecipe ? atlas.guestSlot(this.curToRecipe, true) : -1,
      )
    } else {
      this.planetMapsTexNode.value = this.blankPlanetTex
      this.uPlanetSlots.value.set(-1, -1)
    }
  }

  /** Populate world-recipe colors, orbit layout, and surface properties from `fromRecipe` and `toRecipe`. */
  private applyPalette(fromRecipe: string, toRecipe: string, fromLook: number): void {
    this.curFromRecipe = fromRecipe
    this.curToRecipe = toRecipe
    accentColor(fromRecipe, fromLook, this.uFromColor.value)
    accentColor(toRecipe, fromLook, this.uToColor.value)

    const sys = resolveOrbitSystem(fromRecipe, toRecipe)
    this.uFromSky.value.setRGB(...sys.fromLook.air)
    this.uToSky.value.setRGB(...sys.toLook.air)
    hexToLinearColor(sys.fromLook.land, this.uFromLand.value)
    hexToLinearColor(sys.fromLook.sea, this.uFromSea.value)
    this.uFromAir.value.set(sys.fromLook.air[0], sys.fromLook.air[1], sys.fromLook.air[2], sys.fromLook.airDepth)
    this.uFromSurface.value.set(sys.fromLook.landShare, sys.fromLook.cloud, sys.fromLook.gloss, sys.fromLook.night)

    hexToLinearColor(sys.toLook.land, this.uToLand.value)
    hexToLinearColor(sys.toLook.sea, this.uToSea.value)
    this.uToAir.value.set(sys.toLook.air[0], sys.toLook.air[1], sys.toLook.air[2], sys.toLook.airDepth)
    this.uToSurface.value.set(sys.toLook.landShare, sys.toLook.cloud, sys.toLook.gloss, sys.toLook.night)

    this.uOrbitLayout.value.set(sys.fromLaneFrac, sys.toLaneFrac, 0, sys.laneCount)
    this.uBodySizes.value.set(sys.fromSize, sys.toSize)
    for (let i = 0; i < MAX_NEIGHBORS; i++) {
      const nb = sys.neighbors[i]
      if (nb) {
        this.uNeighbors[i].value.set(nb.laneFrac, nb.angle, nb.size, 1)
        hexToLinearColor(nb.color, this.uNeighborColors[i].value)
      } else {
        this.uNeighbors[i].value.set(0.2, 0, 0.5, 0)
      }
    }
    this.syncPlanetMaps()
  }

  /** Capture the last drawn scene frame once via GPU texture blit for POOL (`mode === 2`). */
  private capturePoolSnapshot(exposure: number): void {
    this.uHasSnap.value = 0
    const fallbackExp = Number.isFinite(exposure) && exposure > 0.02 ? exposure : 0.3
    this.poolSnapExposure = this.hasDepartFrame ? this.departExposure : fallbackExp
    if (this.hasDepartFrame) {
      copyGrade(this.departGrade, this.poolSnapGrade)
    } else {
      const plain = !this.graded()
      frameGrade(plain, this.poolSnapGrade, 0)
      this.poolSnapGrade.toe = plain ? 0 : (this.post?.shadowToe ?? 0)
    }
    this.poolGradeTone = -1
    this.uSnapExposure.value = this.poolSnapExposure
    this.uCurExposure.value = fallbackExp

    const srcTarget = this.post?.drawnSceneTarget?.() ?? null
    if (!srcTarget || !this.renderer || typeof this.renderer.copyTextureToTexture !== 'function') return
    const w = srcTarget.width, h = srcTarget.height
    if (!(w > 1 && h > 1)) return
    try {
      const dst = this.ensurePoolSnapTarget()
      this.ensurePoolGradeTex()
      if (dst.texture.type !== srcTarget.texture.type || dst.texture.format !== srcTarget.texture.format) {
        dst.texture.type = srcTarget.texture.type
        dst.texture.format = srcTarget.texture.format
        dst.dispose()
      }
      if (dst.width !== w || dst.height !== h) dst.setSize(w, h)
      this.renderer.initRenderTarget(dst)
      this.renderer.copyTextureToTexture(srcTarget.texture, dst.texture)
      this.uHasSnap.value = 1
    } catch {
      this.uHasSnap.value = 0
    }
  }

  /**
   * Phase 1 (Approach): called when driving normally near the ring. Zero draws beyond 13 m or at mode 0.
   * Awakens the ring opening from ~12 m out so the ring visibly answers the approaching car.
   */
  updateApproach(
    camera: THREE.PerspectiveCamera,
    dt: number,
    face: PortalPose | null,
    carPos: THREE.Vector3 | undefined,
    carVel: { x: number; y: number; z: number } | undefined,
    exposure: number,
    fromRecipe: string,
    toRecipe: string,
    fromLook: number,
    farView?: CrossingFarSource | null,
  ): void {
    if (this.active) return
    const mode = this.selectedMode
    if (mode === 0 || !face || !carPos) {
      this.hideApproach()
      if (farView) farView.poolApproachLean = 0
      return
    }
    const dx = carPos.x - face.p[0], dy = carPos.y - face.p[1], dz = carPos.z - face.p[2]
    const dist = dx * face.n[0] + dy * face.n[1] + dz * face.n[2]
    const latSq = Math.max(0, dx * dx + dy * dy + dz * dz - dist * dist)
    const vIn = carVel ? -(carVel.x * face.n[0] + carVel.y * face.n[1] + carVel.z * face.n[2]) : 0
    if (!(dist > -0.8 && dist < APPROACH_RANGE_M && latSq < 225 && vIn > 0.4)) {
      this.hideApproach()
      if (farView) farView.poolApproachLean = 0
      return
    }

    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.approachTime += step
    const tNorm = Math.max(0, Math.min(1, (APPROACH_RANGE_M - dist) / APPROACH_RANGE_M))
    const smoothAp = tNorm * tNorm * (3 - 2 * tNorm)
    const calm = this.isReducedMotion()
    this.uApproach.value = smoothAp
    this.uTime.value = this.approachTime
    this.uCalm.value = calm ? 1 : 0
    this.updateGain(exposure)

    const palKey = `${fromRecipe}|${toRecipe}|${fromLook}`
    if (palKey !== this.approachPaletteKey) {
      this.approachPaletteKey = palKey
      this.applyPalette(fromRecipe, toRecipe, fromLook)
    }

    // POOL approach: bend the live opening picture cleanly at the rim with ZERO added colour or grey haze.
    if (mode === 2) {
      for (const mObj of this.approachMeshes.values()) mObj.visible = false
      if (farView) {
        farView.poolApproachLean = calm ? 0 : smoothAp * Math.min(0.18, 0.62 / Math.max(dist, 2.5))
        this.lastApproachFar = farView
      }
      void camera
      return
    }

    if (farView) farView.poolApproachLean = 0
    const mesh = this.ensureApproachMesh(mode)
    if (!mesh) return
    for (const [mKey, mObj] of this.approachMeshes) if (mKey !== mode) mObj.visible = false

    // Seat the approach mesh directly in the ring's exact world frame (centered at ring centre).
    const f = orthonormalPortalFrame(face.n, face.up)
    this.tmpRx.set(f.right[0], f.right[1], f.right[2])
    this.tmpRy.set(f.up[0], f.up[1], f.up[2])
    this.tmpRz.set(f.n[0], f.n[1], f.n[2])
    this.tmpMat.makeBasis(this.tmpRx, this.tmpRy, this.tmpRz)
    mesh.position.set(
      face.p[0] + f.up[0] * ARCH_RING_CENTRE_Y + f.n[0] * 0.08,
      face.p[1] + f.up[1] * ARCH_RING_CENTRE_Y + f.n[1] * 0.08,
      face.p[2] + f.up[2] * ARCH_RING_CENTRE_Y + f.n[2] * 0.08,
    )
    mesh.quaternion.setFromRotationMatrix(this.tmpMat)
    mesh.visible = true
    void camera
  }

  private hideApproach(): void {
    this.uApproach.value = 0
    if (this.lastApproachFar) {
      this.lastApproachFar.poolApproachLean = 0
      this.lastApproachFar = null
    }
    for (const mesh of this.approachMeshes.values()) mesh.visible = false
  }

  /** Compute exposure-compensated gain capped so nothing exceeds the ring's thread by day or sun disc by night. */
  private updateGain(exposure: number): void {
    const expSafe = Number.isFinite(exposure) && exposure > 0.05 ? exposure : 0.3
    const nightTrim = 0.58 + 0.42 * Math.max(0, Math.min(1, (0.65 - expSafe) / 0.35))
    this.uGain.value = nightTrim / Math.max(expSafe, 0.08)
  }

  /** Phase 2 (Hold): called when the vehicle passes the arch plane and the held view covers the screen. */
  begin(info: CrossingStartInfo): void {
    this.hide()
    const mode = this.selectedMode
    if (mode === 0) return
    const mesh = this.ensureMesh(mode)
    if (!mesh) return
    this.mode = mode
    this.active = true
    this.elapsed = 0
    this.tailing = false
    this.tailElapsed = 0
    this.poolWaveR = 0.04
    this.poolTailStartR = 0.04
    this.orbitPicked = false

    const speedRaw = typeof info.speed === 'number' && Number.isFinite(info.speed) ? info.speed : 16
    this.uSpeed.value = Math.max(0.55, Math.min(2.0, speedRaw / 16))
    this.applyPalette(info.fromRecipe, info.toRecipe, info.fromLook)

    // Snapshot the real ring's view-space center at touch so WRAP aligns with the ring.
    if (info.face && info.camera) {
      info.camera.updateMatrixWorld()
      this.invView.copy(info.camera.matrixWorld).invert()
      const f = orthonormalPortalFrame(info.face.n, info.face.up)
      this.tmpV.set(
        info.face.p[0] + f.up[0] * ARCH_RING_CENTRE_Y,
        info.face.p[1] + f.up[1] * ARCH_RING_CENTRE_Y,
        info.face.p[2] + f.up[2] * ARCH_RING_CENTRE_Y,
      ).applyMatrix4(this.invView)
      this.uRingView.value.copy(this.tmpV)
    } else {
      this.uRingView.value.set(0, ARCH_RING_CENTRE - 2.5, -8)
    }

    if (mode === 2) this.capturePoolSnapshot(info.exposure ?? 0.3)

    this.uTime.value = 0
    this.uTail.value = 0
    this.uRelease.value = 0
    this.uInHold.value = 1
    this.uWaveR.value = this.poolWaveR
    this.uCalm.value = this.isReducedMotion() ? 1 : 0
    mesh.visible = true
  }

  /**
   * Phase 3 (Tail): called when `WorldArch.fill(false)` returns control to the player.
   * Starts the 1.2 s free-driving tail (or clears immediately when `atOnce` drops an invalid picture).
   */
  release(atOnce: boolean): void {
    if (!this.active) return
    if (atOnce) { this.hide(); return }
    this.tailing = true
    this.tailElapsed = 0
    this.poolTailStartR = this.poolWaveR
  }

  /** Sample live scene sun direction and tint (lightweight CPU read once per frame while crossing). */
  private syncSceneLight(): THREE.Vector3 | null {
    const sun = this.scene.children.find(o => (o as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight | undefined
    if (!sun) return null
    this.tmpColor.copy(sun.color)
    const maxC = Math.max(this.tmpColor.r, this.tmpColor.g, this.tmpColor.b, 0.001)
    this.uSunTint.value.copy(this.tmpColor).multiplyScalar(1 / maxC).lerp(new THREE.Color(1, 0.98, 0.92), 0.35)
    this.farSunDir.copy(sun.position).sub(sun.target.position).normalize()
    this.sunView.copy(this.farSunDir).transformDirection(this.invView)
    const flat = Math.hypot(this.sunView.x, this.sunView.y) || 1
    this.uSun2d.value.set(this.sunView.x / flat, this.sunView.y / flat)
    return this.farSunDir
  }

  /** Sync ORBIT's free-sky layout (once before frame 1), held-sky mask, and arriving-world sun target. */
  private syncOrbitSky(
    camera: THREE.PerspectiveCamera,
    aspect: number,
    inHold: boolean,
    farView: CrossingFarSource | null | undefined,
    liveSunWorld: THREE.Vector3 | null,
  ): void {
    this.syncPlanetMaps()
    if (!this.orbitPicked) {
      this.orbitPicked = true
      this.skyCols.fill(-1)
      farView?.farSkyProfile?.(camera, this.skyCols)
      const layout = chooseOrbitSkyLayout(this.skyCols, aspect, this.uHorizonY.value)
      this.uFromAnchor.value.set(layout.fromStart[0], layout.fromStart[1], layout.fromEnd[0], layout.fromEnd[1])
      this.uToAnchor.value.set(layout.toStart[0], layout.toStart[1], layout.toEnd[0], layout.toEnd[1])
      this.uSunStart.value.set(layout.sunStart[0], layout.sunStart[1])
    }

    let targetSunWorld: THREE.Vector3 | null = liveSunWorld
    if (inHold && farView?.crossingSkyState) {
      const state = farView.crossingSkyState(this.farSunDir)
      if (state.planeTexture) {
        this.farPlaneTexNode.value = state.planeTexture
        this.uHasFarPlane.value = 1
        this.uFarR.value.copy(state.uR)
        this.uFarU.value.copy(state.uU)
        this.uFarN.value.copy(state.uN)
        this.uFarWin.value.copy(state.uWin)
        this.uFarPart.value.copy(state.uPart)
      } else {
        this.farPlaneTexNode.value = this.blankMaskTex
        this.uHasFarPlane.value = 0
      }
      targetSunWorld = state.sunWorld
    } else {
      this.uHasFarPlane.value = 0
    }

    // Project the arriving world's real sun direction into aspect-corrected screen space so the small sun glides to it.
    if (targetSunWorld && Number.isFinite(targetSunWorld.x + targetSunWorld.y + targetSunWorld.z)) {
      camera.getWorldDirection(this.tmpDir)
      const ahead = targetSunWorld.dot(this.tmpDir)
      if (ahead > 0.08) {
        this.tmpV.copy(camera.position).addScaledVector(targetSunWorld, 500).project(camera)
        if (Number.isFinite(this.tmpV.x + this.tmpV.y) && this.tmpV.y > this.uHorizonY.value - 0.15) {
          this.uTargetSun.value.set(
            Math.max(-aspect * 1.05, Math.min(aspect * 1.05, this.tmpV.x * aspect)),
            Math.max(-0.35, Math.min(0.92, this.tmpV.y)),
            1,
          )
          return
        }
      }
      // Sun is behind camera or below horizon (night): glide smoothly down toward the horizon on the sunward side.
      this.tmpRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize()
      const side = Math.max(-1, Math.min(1, targetSunWorld.dot(this.tmpRight)))
      this.uTargetSun.value.set(side * aspect * 0.55, this.uHorizonY.value - 0.16, 0)
    } else {
      this.uTargetSun.value.set(-aspect * 0.44, this.uHorizonY.value - 0.16, 0)
    }
  }

  /** Each frame through Hold and the 1.2 s Tail. Never extends `release` or blocks driving. */
  update(
    camera: THREE.PerspectiveCamera,
    dt: number,
    holdDepth: number,
    exposure: number,
    dissolve: number,
    carWorldPos?: THREE.Vector3,
    inHold = true,
    farView?: CrossingFarSource | null,
  ): void {
    if (!this.active || this.mode === 0) return
    const mesh = this.meshes.get(this.mode)
    if (!mesh) return
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.elapsed += step

    if (this.tailing) {
      this.tailElapsed += step
      if (this.tailElapsed >= TAIL_SECONDS) {
        this.hide()
        return
      }
    }

    const tailFrac = this.tailing ? Math.min(1, Math.max(0, this.tailElapsed / TAIL_SECONDS)) : 0
    const rel = this.tailing ? (inHold ? Math.min(1, Math.max(0, dissolve)) : 1) : 0
    const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0.1 ? camera.aspect : 16 / 9

    const safeHold = Math.max(6, Number.isFinite(holdDepth) && holdDepth > 0 ? holdDepth : 20)
    const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360)
    const nearZ = Math.max(0.75, camera.near + 0.5)
    const farZ = Math.max(nearZ + 2, safeHold - 0.55)

    camera.updateMatrixWorld()
    this.invView.copy(camera.matrixWorld).invert()
    const liveSunWorld = this.syncSceneLight()

    // Compute exact NDC Y of the real world horizon from camera forward flattened to horizontal.
    camera.getWorldDirection(this.tmpDir)
    const flatLen = Math.hypot(this.tmpDir.x, this.tmpDir.z)
    if (flatLen > 1e-4) {
      this.tmpV.set(
        camera.position.x + (this.tmpDir.x / flatLen) * 500,
        camera.position.y,
        camera.position.z + (this.tmpDir.z / flatLen) * 500,
      ).project(camera)
      if (Number.isFinite(this.tmpV.y)) {
        this.uHorizonY.value = Math.max(-0.55, Math.min(0.65, this.tmpV.y))
      }
    }

    if (carWorldPos) {
      this.carView.copy(carWorldPos).applyMatrix4(this.invView)
      this.carView.z = Math.min(-2.5, Math.max(-(farZ - 1.2), this.carView.z))
      this.uCarView.value.copy(this.carView)
      this.carClip.copy(carWorldPos).project(camera)
      if (Number.isFinite(this.carClip.x + this.carClip.y)) {
        this.uCarNdc.value.set(
          Math.max(-0.65, Math.min(0.65, this.carClip.x)),
          Math.max(-0.65, Math.min(0.5, this.carClip.y)),
        )
      }
    } else {
      this.carView.set(0, -1.0, -Math.min(8, farZ * 0.5))
      this.uCarView.value.copy(this.carView)
      this.uCarNdc.value.set(0, -0.18)
    }

    // POOL single monotonic outward wave with non-zero release velocity so it sweeps smoothly past all
    // corners during the 1.2 s tail even after a very short (0.13 s) hold.
    if (this.mode === 2) {
      const cornerSpan = Math.hypot(aspect + Math.abs(this.uCarNdc.value.x) * aspect, 1 + Math.abs(this.uCarNdc.value.y)) + 0.14
      this.uCornerSpan.value = cornerSpan
      if (!this.tailing) {
        const holdCap = cornerSpan * 0.86
        const remain = Math.max(0, holdCap - this.poolWaveR)
        const rate = Math.max(0.014, remain * 1.45 * this.uSpeed.value)
        this.poolWaveR = Math.min(cornerSpan * 0.96, this.poolWaveR + step * rate)
      } else {
        const easeOut = 1 - Math.pow(1 - tailFrac, 1.55)
        const targetR = this.poolTailStartR + (cornerSpan * 1.26 - this.poolTailStartR) * easeOut
        this.poolWaveR = Math.max(this.poolWaveR, targetR)
      }
      this.uWaveR.value = this.poolWaveR
    }

    this.uTime.value = this.elapsed
    this.uTail.value = tailFrac
    this.uRelease.value = rel
    this.uInHold.value = inHold ? 1 : 0
    this.uCalm.value = this.isReducedMotion() ? 1 : 0

    const expSafe = Number.isFinite(exposure) && exposure > 0.02 ? exposure : 0.3
    this.updateGain(expSafe)
    if (this.mode === 2) {
      this.uCurExposure.value = expSafe
      this.syncPoolGrade()
    } else if (this.mode === 3) {
      this.syncOrbitSky(camera, aspect, inHold, farView, liveSunWorld)
    }

    // Quad depth placement:
    // - During hold/dissolve: just in front of heldMesh (-0.985 * safeHold), cleanly behind the vehicle.
    // - During real-world tail: ORBIT sits deep in the real sky (-180 m) so hills and terrain occlude it
    //   via the depth buffer; POOL sits near the lens (-nearZ - 0.35) while its single wave clears the corners.
    if (inHold) {
      this.uQuadZ.value = -safeHold * 0.985
    } else if (this.mode === 3) {
      this.uQuadZ.value = -Math.min(180, Math.max(40, camera.far * 0.15))
    } else {
      this.uQuadZ.value = -(nearZ + 0.35)
    }

    const wrapFarZ = inHold ? farZ : Math.max(nearZ + 2.5, -this.carView.z + 2.0)
    this.uViewMetrics.value.set(aspect, tanHalfFov, nearZ, wrapFarZ)
    mesh.visible = true
  }

  hide(): void {
    this.active = false
    this.tailing = false
    this.tailElapsed = 0
    this.mode = 0
    this.orbitPicked = false
    this.uHasSnap.value = 0
    this.uHasFarPlane.value = 0
    this.hideApproach()
    for (const mesh of this.meshes.values()) mesh.visible = false
    // Shrink snapshot target back to 1x1 so steady-state phone VRAM returns to near zero.
    if (this.poolSnapTarget && (this.poolSnapTarget.width > 1 || this.poolSnapTarget.height > 1)) {
      this.poolSnapTarget.setSize(1, 1)
    }
  }

  dispose(): void {
    this.hide()
    for (const mesh of this.meshes.values()) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
    this.meshes.clear()
    for (const mesh of this.approachMeshes.values()) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
    this.approachMeshes.clear()
    if (this.poolSnapTarget) {
      this.poolSnapTarget.dispose()
      this.poolSnapTarget = null
      this.poolSnapTexNode = null
    }
    if (this.poolGradeTex) {
      this.poolGradeTex.dispose()
      this.poolGradeTex = null
    }
    this.blankMaskTex.dispose()
    this.blankPlanetTex.dispose()
  }
}

export { ARCH_OPENING_HEIGHT }
