/**
 * World arch (#993): visual looks during a crossing between worlds.
 *
 * Three candidate looks, selected by the client development setting `arch.crossingLook`:
 *  - 0: none (default, zero extra shaders compiled, zero draws, zero render targets).
 *  - 1: WRAP. A real-depth Helix passage matching the ring's two dark polished bands and thin
 *       bright inlay thread. Awakens on the ring from 12 m out, starts at the ring's exact screen
 *       position and size at touch, winds in 3D perspective round the line of travel toward the
 *       vanishing point while passing the camera large and soft at the edges, and rushes forward
 *       past the car in a 1.2 s tail while keeping the middle third clear.
 *  - 2: POOL. Copies the last rendered frame once at the touch (one GPU texture blit on WebGPU
 *       and WebGL 2 via `PostChain.drawnSceneTarget`), then lets a dark-troughed refractive water
 *       wave start at the car, bend both worlds at the front, uncover the held picture of the new
 *       world behind it, and peel a thin liquid rim off the edges over a 1.2 s tail. Zero white.
 *  - 3: ORBIT. No grey veil: the live sky itself is the space between worlds. Thin Keplerian
 *       orbit lines from `solarOrder` (`planetRecipes.ts`), a small sun, and both planets in
 *       their own `lobbyLook` colours lit from the sun's side. The next world grows toward the
 *       real horizon, and in the 1.2 s tail the last orbit line unbends into that horizon and
 *       dissolves cleanly into it.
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
  Fn, If, abs, atan, attribute, cameraProjectionMatrix, clamp, cos, dot, exp, float,
  fract, length, max, min, mix, normalize, pow, select, sin, smoothstep, sqrt, texture, uniform,
  vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { fastNoise3 } from '../../core/shaderF16'
import { orthonormalPortalFrame } from '../../gear/portal/portalMath'
import { lobbyLook } from '../lobbyLook'
import { LOBBY_ORBIT_HIDDEN, ORDINARY_BODY, PLANETS, planetById, solarOrder } from '../planetRecipes'
import { MONUMENT_ACCENT_HEX } from '../terrain/monumentShapes'
import { biomeColour } from './archGlyphs'
import { ARCH_OPENING_HEIGHT, ARCH_RING_CENTRE, ARCH_RING_CENTRE_Y, ARCH_RING_RADIUS, type PortalPose } from './contract'
import { ARCH_SHEET_WIPE_ORDER } from './FarView'
import { worldArch } from './params'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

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

/** Helix ring proportions from archShapes.ts RINGS[2]: 3 half-turns, split twin rails, orbit radius ~16.14 m. */
const HELIX_HALF_TURNS = 3
const HELIX_ORBIT_RADIUS = ARCH_RING_RADIUS + 2.14
const WRAP_SEGMENTS_DESKTOP = 88
const WRAP_SEGMENTS_MOBILE = 48
const WRAP_ACROSS = 2
const APPROACH_RANGE_M = 13
const TAIL_SECONDS = 1.2
const WATER_EXEMPT = 'world arch crossing overlay, drawn over the held picture or opening and never beyond water'
const MAX_NEIGHBORS = 4

/** Build one procedural BufferGeometry containing both wound Helix bands and their split companion rails. */
function buildWrapGeometry(mobile: boolean): THREE.BufferGeometry {
  const segs = mobile ? WRAP_SEGMENTS_MOBILE : WRAP_SEGMENTS_DESKTOP
  const cols = WRAP_ACROSS + 1
  const rows = segs + 1
  const ribbons = 4
  const totalVerts = ribbons * rows * cols
  const positions = new Float32Array(totalVerts * 3)
  const wrapData = new Float32Array(totalVerts * 4)
  const indices: number[] = []

  let vOffset = 0
  for (let bandIdx = 0; bandIdx < 2; bandIdx++) {
    const band = bandIdx === 0 ? -1 : 1
    for (let strand = 0; strand < 2; strand++) {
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
          wrapData[d4 + 3] = strand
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
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('wrapData', new THREE.BufferAttribute(wrapData, 4))
  geo.setIndex(indices)
  return geo
}

/**
 * Build a circular disc in the opening's local XY plane (radius R, cut level at the deck sill y = -ARCH_RING_CENTRE),
 * used for the 12 m approach response drawn right on the ring opening (zero draw cost beyond 13 m).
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

/** Build the two Helix approach bands seated on the ring perimeter that lean forward toward the car from 12 m out. */
function buildWrapApproachGeometry(mobile: boolean): THREE.BufferGeometry {
  const segs = mobile ? 36 : 64
  const rings = 2
  const cols = 3
  const rows = segs + 1
  const totalVerts = rings * rows * cols
  const positions = new Float32Array(totalVerts * 3)
  const data = new Float32Array(totalVerts * 4)
  const indices: number[] = []
  const sillY = -ARCH_RING_CENTRE

  let vOffset = 0
  for (let bandIdx = 0; bandIdx < 2; bandIdx++) {
    const band = bandIdx === 0 ? -1 : 1
    const base = vOffset
    for (let i = 0; i <= segs; i++) {
      const s = i / segs
      const angle = (s - 0.5) * Math.PI * 1.48
      const cx = Math.sin(angle) * HELIX_ORBIT_RADIUS
      const cy = Math.max(sillY + 0.3, Math.cos(angle) * HELIX_ORBIT_RADIUS)
      const rx = Math.sin(angle), ry = Math.cos(angle)
      for (let j = 0; j < cols; j++) {
        const v = j - 1
        const twist = s * Math.PI * HELIX_HALF_TURNS + (band > 0 ? Math.PI : 0)
        const off = Math.cos(twist) * 0.95
        const p3 = vOffset * 3
        positions[p3] = cx + rx * (off + v * 0.68)
        positions[p3 + 1] = cy + ry * (off + v * 0.68)
        positions[p3 + 2] = Math.sin(twist) * 0.95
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
 * Gives lane fractions (0 innermost to 1 outermost), moon relationship, and up to 4 neighbor bodies.
 */
function resolveOrbitSystem(fromRecipe: string, toRecipe: string) {
  const offered = PLANETS.filter(p => !LOBBY_ORBIT_HIDDEN.has(p.id))
  const { order, moons } = solarOrder(offered.map(p => ({ id: p.id, ...(p.body ?? ORDINARY_BODY) })))
  const laneCount = Math.max(2, order.length)

  const findLane = (id: string): { lane: number; moonOf: number | null; size: number } => {
    const idx = offered.findIndex(p => p.id === id)
    if (idx >= 0) {
      const direct = order.indexOf(idx)
      if (direct >= 0) return { lane: direct, moonOf: null, size: offered[idx].body?.size ?? 1 }
      for (const [parentIdx, kids] of moons.entries()) {
        if (kids.includes(idx)) {
          return { lane: Math.max(0, order.indexOf(parentIdx)), moonOf: order.indexOf(parentIdx), size: offered[idx].body?.size ?? 0.42 }
        }
      }
    }
    return { lane: Math.floor(laneCount / 2), moonOf: null, size: 0.9 }
  }

  const fromInfo = findLane(fromRecipe)
  const toInfo = findLane(toRecipe)
  const isMoonHop = (toInfo.moonOf !== null && toInfo.moonOf === fromInfo.lane) || (fromInfo.moonOf !== null && fromInfo.moonOf === toInfo.lane)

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
    isMoonHop,
    fromLook: lobbyLook(fromRecipe),
    toLook: lobbyLook(toRecipe),
    neighbors,
  }
}

export class CrossingLook {
  private readonly scene: THREE.Scene
  private readonly mobile: () => boolean
  private readonly renderer?: THREE.WebGPURenderer
  private readonly post?: CrossingPostSource
  private readonly meshes = new Map<CrossingMode, THREE.Mesh>()
  private readonly approachMeshes = new Map<CrossingMode, THREE.Mesh>()
  private active = false
  private mode: CrossingMode = 0
  private elapsed = 0
  private tailing = false
  private tailElapsed = 0
  private approachTime = 0
  private approachPaletteKey = ''

  // POOL one-shot snapshot target (only created when mode === 2 is used, shrunk to 1x1 when idle).
  private poolSnapTarget: THREE.RenderTarget | null = null
  private poolSnapTexNode: N = null
  private poolSnapExposure = 0.3

  private readonly carView = new THREE.Vector3()
  private readonly carClip = new THREE.Vector3()
  private readonly invView = new THREE.Matrix4()
  private readonly sunView = new THREE.Vector3()
  private readonly tmpColor = new THREE.Color()
  private readonly tmpV = new THREE.Vector3()
  private readonly tmpDir = new THREE.Vector3()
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
  /** Exact ring center in view space captured at touch so WRAP begins where the ring stands. */
  private readonly uRingView: N = uniform(new THREE.Vector3(0, 8.5, -8))
  /** Real horizon Y coordinate in NDC [-1, 1], computed every frame from the camera's pitch. */
  private readonly uHorizonY: N = uniform(0.18)
  /** Exposure-compensated display gain capped to ring thread by day and sun disc by night. */
  private readonly uGain: N = uniform(2.4)
  /** Approach strength 0..1 from 13 m out to the opening plane. */
  private readonly uApproach: N = uniform(0)
  /** POOL snapshot active flag (1 when last frame was copied via GPU blit, 0 on no-post fallback). */
  private readonly uHasSnap: N = uniform(0)
  /** Exposure ratio snapExposure / currentExposure so the copied old frame never jumps in brightness. */
  private readonly uSnapScale: N = uniform(1)

  /** Ring inlay accent colors of the departing and destination worlds. */
  private readonly uFromColor: N = uniform(new THREE.Color(0x9ad4f5))
  private readonly uToColor: N = uniform(new THREE.Color(0xb8c8e8))
  /** Sky air colors sampled from the two worlds' recipes. */
  private readonly uFromSky: N = uniform(new THREE.Color(0x7cb8e8))
  private readonly uToSky: N = uniform(new THREE.Color(0x9ab0cc))
  private readonly uSunTint: N = uniform(new THREE.Color(0xfff1dc))
  private readonly uSun2d: N = uniform(new THREE.Vector2(0.45, 0.7))

  // ORBIT-specific uniforms populated from `solarOrder` and `lobbyLook`.
  private readonly uFromLand: N = uniform(new THREE.Color(0x5f8a3a))
  private readonly uFromSea: N = uniform(new THREE.Color(0x1c5f9a))
  private readonly uFromAir: N = uniform(new THREE.Vector4(0.55, 0.75, 0.95, 1))
  private readonly uFromSurface: N = uniform(new THREE.Vector4(0.6, 0.45, 0.2, 0))
  private readonly uToLand: N = uniform(new THREE.Color(0xa6a6a8))
  private readonly uToSea: N = uniform(new THREE.Color(0x3a3a3e))
  private readonly uToAir: N = uniform(new THREE.Vector4(0.7, 0.75, 0.85, 0))
  private readonly uToSurface: N = uniform(new THREE.Vector4(1.0, 0.0, 0.0, 0))
  private readonly uOrbitLayout: N = uniform(new THREE.Vector4(0.5, 0.5, 1, 7))
  private readonly uBodySizes: N = uniform(new THREE.Vector2(1.0, 0.42))
  private readonly uNeighbors: readonly N[] = Array.from({ length: MAX_NEIGHBORS }, () => uniform(new THREE.Vector4(0.2, 0, 0.8, 0)))
  private readonly uNeighborColors: readonly N[] = Array.from({ length: MAX_NEIGHBORS }, () => uniform(new THREE.Color(0x8899aa)))

  constructor(
    scene: THREE.Scene,
    mobile: () => boolean,
    renderer?: THREE.WebGPURenderer,
    post?: CrossingPostSource,
  ) {
    this.scene = scene
    this.mobile = mobile
    this.renderer = renderer
    this.post = post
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
    if (mode === 0) return null
    const existing = this.approachMeshes.get(mode)
    if (existing) return existing
    let mesh: THREE.Mesh | null = null
    if (mode === 1) mesh = this.createWrapApproachMesh()
    else if (mode === 2) mesh = this.createPoolApproachMesh()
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

  /** Full-screen quad placed at `uQuadZ` (behind vehicle during hold, sky or outer edge during tail). */
  private quadVertexNode(): N {
    const pos: N = attribute('position', 'vec3')
    return Fn(() => {
      const ahead: N = cameraProjectionMatrix.mul(vec4(0, 0, this.uQuadZ, 1))
      return vec4(pos.x, pos.y, ahead.z.div(ahead.w), 1)
    })()
  }

  /**
   * Look 1 (WRAP) Approach: two dark-polished Helix arc ribbons seated on the real ring perimeter
   * that lean gently forward toward the car from 12 m out. Drawn only inside 13 m.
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
      const reach: N = ap.mul(ap).mul(4.8).mul(aData.w)
      const ripple: N = live.mul(sin(s.mul(9.0).sub(this.uTime.mul(3.2)).add(band.mul(1.5))).mul(0.28).mul(ap))
      return vec3(posAttr.x, posAttr.y, posAttr.z.add(reach).add(ripple))
    })()

    const shaded: N = Fn(() => {
      const v: N = aData.y
      const s: N = aData.x
      const ap: N = this.uApproach
      const env: N = ap.mul(smoothstep(0.0, 0.14, s)).mul(float(1).sub(smoothstep(0.86, 1.0, s)))
      const edge: N = float(1).sub(smoothstep(0.68, 1.0, abs(v)))
      const thread: N = exp(v.mul(v).mul(-140.0)).mul(edge)
      const stone: N = vec3(0.032, 0.040, 0.048).mul(edge)
      const glow: N = mix(this.uFromColor, this.uToColor, ap.mul(0.45)).mul(thread.mul(0.44))
      const rgb: N = clamp(stone.add(glow).mul(env), vec3(0), vec3(0.65)).mul(this.uGain)
      const alpha: N = clamp(edge.mul(0.65).add(thread.mul(0.25)).mul(env), 0, 0.72)
      return vec4(rgb, alpha)
    })().toVar()
    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-approach-wrap'
    return mesh
  }

  /**
   * Look 2 (POOL) Approach: quiet glassy standing-water meniscus awakening around the ring's opening
   * rim from 12 m out, rippling softly toward the approaching car. Zero white.
   */
  private createPoolApproachMesh(): THREE.Mesh {
    const geo = buildOpeningDiscGeometry(ARCH_RING_RADIUS, this.mobile() ? 36 : 56)
    const m = new THREE.MeshBasicNodeMaterial()
    m.name = 'world-arch-approach-pool'
    m.fog = false
    m.side = THREE.DoubleSide
    setPremulPreserveAlpha(m)

    const uvAttr: N = attribute('uv', 'vec2')
    const shaded: N = Fn(() => {
      const ap: N = this.uApproach
      const live: N = float(1).sub(this.uCalm)
      const r: N = length(uvAttr).toVar()
      const rimMask: N = smoothstep(0.58, 0.99, r).mul(float(1).sub(smoothstep(0.97, 1.01, r))).toVar()
      const wave: N = sin(r.mul(16.0).add(this.uTime.mul(3.6).mul(live))).mul(0.5).add(0.5)
      const ridge: N = pow(max(wave, 0.0001), 3.0).mul(rimMask)
      const tint: N = mix(this.uFromSky, this.uToColor, 0.45)
      const rgb: N = clamp(tint.mul(ridge.mul(0.24).add(rimMask.mul(0.06))).mul(ap), vec3(0), vec3(0.42)).mul(this.uGain)
      const alpha: N = clamp(rimMask.mul(0.18).add(ridge.mul(0.14)).mul(ap), 0, 0.34)
      return vec4(rgb, alpha)
    })().toVar()
    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-approach-pool'
    return mesh
  }

  /**
   * Look 3 (ORBIT) Approach: delicate hairline orbit arcs and the destination planet's distant glint
   * emerging quietly in the upper sky of the opening from 12 m out.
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
      const inside: N = float(1).sub(smoothstep(0.94, 1.0, r)).mul(smoothstep(-0.35, 0.25, uvAttr.y))
      const q: N = uvAttr.sub(vec2(-0.32, 0.26))
      const ell: N = length(vec2(q.x, q.y.div(0.40)))
      const arc: N = exp(abs(fract(ell.mul(3.5)).sub(0.5)).mul(abs(fract(ell.mul(3.5)).sub(0.5))).mul(-2200.0)).mul(0.16)
      const dPlanet: N = length(uvAttr.sub(vec2(0.24, 0.24)))
      const planetGlint: N = exp(dPlanet.mul(dPlanet).mul(-120.0)).mul(0.24)
      const tint: N = mix(this.uFromColor, this.uToColor, 0.65)
      const rgb: N = clamp(tint.mul(arc.add(planetGlint)).mul(inside).mul(ap), vec3(0), vec3(0.42)).mul(this.uGain)
      const alpha: N = clamp(arc.add(planetGlint.mul(0.4)).mul(inside).mul(ap), 0, 0.26)
      return vec4(rgb, alpha)
    })().toVar()
    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-approach-orbit'
    return mesh
  }

  /**
   * Look 1 (WRAP): real-depth Helix passage matching the ring's dark polished bands and thin bright
   * thread. Starts at the ring's exact view-space size and place at touch, winds in true 3D
   * perspective toward the vanishing point, passes the camera large and soft at the outer edges,
   * keeps the middle third clear, and travels forward past the car through the 1.2 s tail.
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
    const strand: N = data.w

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

      // True 3D passage along the line of travel: from right past the camera lens (-1.4 m)
      // through the ring's real touch depth (-8 m) to the vanishing tunnel ahead (-38 m).
      // During the 1.2 s tail, the whole passage glides smoothly forward past the camera.
      const tailAdvance: N = easeTail.mul(36.0)
      const zPhysRaw: N = mix(float(-1.4), float(-38.0), sAttr).add(tailAdvance).toVar()
      const zPhys: N = min(zPhysRaw, float(-0.45)).toVar()
      const depthPhys: N = zPhys.negate().toVar()

      // Passage center eases from the ring's true view-space center near touch toward the vanishing
      // horizon point ahead, lifting gently on the tail so bands clear the deck cleanly.
      const vanishY: N = this.uHorizonY.mul(depthPhys).mul(tanHalfFov)
      const farBlend: N = smoothstep(float(5.0), float(28.0), depthPhys)
      const cx: N = mix(this.uRingView.x, float(0), farBlend)
      const cy: N = mix(this.uRingView.y.mul(0.55), vanishY, farBlend).add(easeTail.mul(1.8))

      // Physical radius starts at the ring's real size (~14.8 m) at the ring plane, narrows slightly
      // in perspective toward the vanishing point, and stays strictly outside the middle third.
      const halfHPhys: N = depthPhys.mul(tanHalfFov)
      const halfWPhys: N = halfHPhys.mul(aspect)
      const portraitFit: N = mix(min(aspect, float(1.0)), float(1.0), 0.36)
      const baseR: N = mix(float(14.8), float(10.8), smoothstep(float(6.0), float(34.0), depthPhys)).mul(float(1).add(easeTail.mul(0.42)))
      const rx: N = max(baseR.mul(portraitFit), halfWPhys.mul(0.46)).toVar()
      const ry: N = max(baseR.mul(0.88), halfHPhys.mul(0.48)).toVar()

      // Helix double-band twist: 3 half-turns along the depth, flowing continuously toward the camera
      // at the car's entry speed so long holds carry real forward momentum (still when reduced motion).
      const flowPhase: N = live.mul(t.mul(1.15).mul(spd))
      const baseAngle: N = float(0.28).add(band.mul(Math.PI * 0.5).add(float(Math.PI * 0.5)))
      const twistSpan: N = float(Math.PI * HELIX_HALF_TURNS * 0.52).mul(float(1).sub(easeTail.mul(0.35)))
      const angle: N = baseAngle.add(sAttr.mul(twistSpan)).sub(flowPhase.mul(0.28)).add(strand.mul(0.11).mul(band)).toVar()
      const ca: N = cos(angle).toVar()
      const sa: N = sin(angle).toVar()

      const spineX: N = cx.add(ca.mul(rx))
      const spineY: N = cy.add(sa.mul(ry))
      const rad: N = vec3(ca, sa, 0).toVar()
      const tan: N = vec3(sa.negate(), ca, 0).toVar()

      // Local Helix cross-section twist (matches archShapes.ts RINGS[2] split = 1.0 m, half = 0.63 m).
      const localTwist: N = sAttr.mul(Math.PI * HELIX_HALF_TURNS).sub(flowPhase.mul(0.65)).add(band.mul(0.9)).toVar()
      const ct: N = cos(localTwist).toVar()
      const st: N = sin(localTwist).toVar()
      const splitM: N = mix(float(-0.92), float(0.92), strand)
      const bandHalfM: N = mix(float(0.76), float(0.46), strand).mul(smoothstep(0.0, 0.06, sAttr).mul(float(1).sub(smoothstep(0.84, 1.0, sAttr))).mul(0.75).add(0.25))
      const offDir: N = rad.mul(ct).add(tan.mul(st))
      const widthDir: N = rad.mul(st.negate()).add(tan.mul(ct)).add(vec3(0, 0, ct.mul(0.32)))

      const posPhys: N = vec3(spineX, spineY, zPhys).add(offDir.mul(splitM)).add(widthDir.mul(vAttr.mul(bandHalfM))).toVar()

      // Ray-preserving depth compression: screen projection is 100% exact 3D perspective at zPhys,
      // while near parts keep real depth in front of the car and far parts compress cleanly behind
      // the car and in front of heldMesh (never clipped by heldMesh or distant lunar hills).
      const carDepth: N = this.uCarView.z.negate().toVar()
      const behindFrac: N = clamp(depthPhys.sub(carDepth).div(float(32.0)), 0, 1)
      const maxBufDepth: N = mix(min(farZ, carDepth.add(2.0)), farZ, this.uInHold)
      const zBufDepth: N = select(
        depthPhys.lessThan(carDepth),
        max(depthPhys, nearZ),
        mix(carDepth.add(0.25), max(carDepth.add(0.5), maxBufDepth), behindFrac),
      ).toVar()
      const rayScale: N = zBufDepth.div(max(depthPhys, 0.45))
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

      // Match physical z to fade bands smoothly as they pass behind the camera lens and out of the vanishing point.
      const zPhysRaw: N = mix(float(-1.4), float(-38.0), s).add(easeTail.mul(36.0)).toVar()
      const nearLensSoft: N = float(1).sub(smoothstep(float(-4.8), float(-1.0), zPhysRaw))
      const behindLensCut: N = float(1).sub(smoothstep(float(-1.4), float(-0.55), zPhysRaw))
      const farFade: N = float(1).sub(smoothstep(0.76, 1.0, s))

      // Entry grows forward from the ring touch plane (s ~ 0.18) along the passage at the car's entry speed.
      const entryProg: N = float(1).sub(exp(t.mul(-4.0).mul(spd)))
      const leadEdge: N = smoothstep(s.sub(0.24), s.add(0.06), entryProg.mul(1.26))
      const tailFade: N = float(1).sub(smoothstep(0.62, 1.0, easeTail))
      const envelope: N = leadEdge.mul(behindLensCut).mul(farFade).mul(tailFade).toVar()

      // Soften band edge slightly as it rushes large past the camera lens; crisp dressed stone mid-passage.
      const edgeSharp: N = mix(float(0.68), float(0.22), float(1).sub(nearLensSoft))
      const bandMask: N = float(1).sub(smoothstep(edgeSharp, 1.0, abs(v))).toVar()

      // Dark polished basalt body (matching archMaterial.ts) + subtle moving specular sheen on the twisted stone.
      const flowT: N = t.mul(spd).mul(live)
      const sheenWave: N = sin(s.mul(11.0).add(flowT.mul(2.8)).add(band.mul(1.6)).add(v.mul(1.8)))
      const stoneSheen: N = pow(max(sheenWave.mul(0.5).add(0.5), 0.0001), 4.0).mul(0.11)
      const worldMix: N = smoothstep(0.12, 0.85, s).toVar()
      const ringHue: N = mix(this.uFromColor, this.uToColor, worldMix).toVar()
      const skyHue: N = mix(this.uFromSky, this.uToSky, worldMix)
      const darkStone: N = vec3(0.024, 0.030, 0.038).add(skyHue.mul(0.035)).add(mix(skyHue, this.uSunTint, 0.4).mul(stoneSheen)).toVar()

      // Thin bright Helix inlay thread inside the dark polished band (matches RINGS[2] hair = 10% of half-width).
      const inlayPos: N = mix(float(0.26), float(0.0), strand)
      const dThread: N = v.sub(inlayPos)
      const threadWidth: N = mix(float(-155.0), float(-110.0), strand)
      const threadCore: N = exp(dThread.mul(dThread).mul(threadWidth)).mul(bandMask).toVar()
      const threadPulse: N = live.mul(sin(s.mul(16.0).add(flowT.mul(4.8)).add(band.mul(1.2))).mul(0.16)).add(0.84)
      const threadLight: N = ringHue.mul(threadCore.mul(0.46).mul(threadPulse))

      // Subtle bevel edge glint along the dressed chamfer (never white smoke).
      const chamfer: N = exp(abs(v).sub(0.68).mul(abs(v).sub(0.68)).mul(-95.0)).mul(bandMask).mul(0.06)
      const bevelLight: N = mix(skyHue, ringHue, 0.45).mul(chamfer)

      // Premultiplied RGB: dark stone multiplied by its own opacity, plus thin glowing thread capped at ring brightness.
      const stoneAlpha: N = bandMask.mul(mix(float(0.42), float(0.76), nearLensSoft)).mul(mix(float(1.0), float(0.78), strand)).mul(envelope).toVar()
      const preGain: N = clamp(darkStone.mul(stoneAlpha).add(threadLight.add(bevelLight).mul(envelope)), vec3(0), vec3(0.75))
      const rgb: N = preGain.mul(this.uGain)
      const alpha: N = clamp(stoneAlpha.add(threadCore.mul(0.16).mul(envelope)), 0, 0.84)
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
   * then launches a dark-troughed refractive water wave from the car that bends both worlds at the front
   * and uncovers the held picture of the new world behind it, followed by a thin peeling rim in the 1.2 s tail.
   * Zero white.
   */
  private createPoolMesh(): THREE.Mesh {
    const mobile = this.mobile()
    this.ensurePoolSnapTarget()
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
      const tail: N = this.uTail
      const calm: N = this.uCalm
      const spd: N = this.uSpeed
      const live: N = float(1).sub(calm)
      const easeTail: N = tail.mul(tail).mul(float(3).sub(tail.mul(2))).toVar()
      const aspect: N = this.uViewMetrics.x

      // Exact NDC [-1, 1] bottom-to-top; top-left screen UV for sampling the copied RenderTarget texture on both backends.
      const ndc: N = attribute('position', 'vec3').xy
      const baseUv: N = vec2(ndc.x.mul(0.5).add(0.5), float(0.5).sub(ndc.y.mul(0.5))).toVar()
      const p: N = vec2(ndc.x.sub(this.uCarNdc.x).mul(aspect), ndc.y.sub(this.uCarNdc.y)).toVar()
      const r: N = length(p).toVar()
      const dir: N = p.div(max(r, 0.001)).toVar()
      const maxSpan: N = max(aspect, float(1.15)).mul(1.36).toVar()

      // Low-frequency organic liquid curvature bends the wave front naturally.
      const flowT: N = t.mul(spd).mul(live)
      const wA: N = sin(p.x.mul(2.1).add(p.y.mul(1.4)).add(flowT.mul(1.05)))
      const wB: N = sin(p.x.mul(-1.6).add(p.y.mul(2.5)).sub(flowT.mul(0.76)))
      const warp: N = wA.mul(0.050).add(wB.mul(0.036)).mul(smoothstep(0.0, 0.32, r)).toVar()
      const rW: N = r.add(warp).toVar()

      // 1. Primary wave front starting at the car's touch point at t = 0 with entry speed.
      // Once control returns (tail > 0), any remaining old-world copy accelerates swiftly off the edges.
      const impactR: N = float(1).sub(exp(t.mul(-2.1).mul(spd))).mul(maxSpan.mul(1.12))
        .add(t.mul(0.24).mul(spd))
        .add(easeTail.mul(maxSpan.mul(2.8)))
        .toVar()
      const distFront: N = rW.sub(impactR).toVar()
      const frontAlive: N = float(1).sub(smoothstep(maxSpan.mul(0.95), maxSpan.mul(1.38), impactR)).toVar()

      // Outside the wave front: the real copied departing world (alpha = 1 -> 0 across the crest).
      // Calm reduced-motion mode sweeps cleanly with a gentle radial dissolve.
      const outsideMask: N = smoothstep(float(-0.075), float(0.095), distFront).mul(frontAlive).toVar()
      // Right on the advancing wave front: sculpted dark refractive trough + subtle sky/accent liquid crest.
      const crestBand: N = exp(distFront.mul(distFront).div(-0.0038)).mul(frontAlive).mul(live).toVar()
      const troughBand: N = exp(distFront.sub(0.052).mul(distFront.sub(0.052)).div(-0.0060)).mul(frontAlive).mul(live).toVar()
      const trailEnv: N = smoothstep(float(-0.40), float(-0.03), distFront).mul(float(1).sub(smoothstep(float(-0.04), float(0.02), distFront))).mul(frontAlive).mul(live)
      const trailRipples: N = pow(max(sin(distFront.mul(32.0)).mul(0.5).add(0.5), 0.0001), 3.0).mul(trailEnv).toVar()

      // Sample copied departing world with refractive lens bend right along the wave crest!
      const bendStrength: N = crestBand.mul(0.030).add(trailRipples.mul(0.008))
      const uvDir: N = vec2(dir.x.div(max(aspect, 0.35)), dir.y.negate())
      const bentUv: N = clamp(baseUv.add(uvDir.mul(bendStrength)), vec2(0.002), vec2(0.998))
      const snapSample: N = snapNode.sample(bentUv).rgb.mul(this.uSnapScale).toVar()
      // Fallback when post chain is off (no scene target): cool translucent departing sky tint, never white.
      const fallbackOld: N = mix(this.uFromSky, this.uFromColor, 0.30).mul(0.14).mul(this.uGain)
      const oldWorldRgb: N = mix(fallbackOld, snapSample, this.uHasSnap).toVar()
      const oldAlpha: N = mix(outsideMask.mul(0.32), outsideMask, this.uHasSnap).toVar()

      // 2. Continuous outward-traveling liquid swells behind the front (outer edges only, middle third clear).
      const rimWeight: N = smoothstep(maxSpan.mul(0.46), maxSpan.mul(0.88), r).toVar()
      const swell1Phase: N = rW.mul(7.8).sub(flowT.mul(2.45)).add(wA.mul(0.8))
      const swell1Crest: N = pow(max(sin(swell1Phase).mul(0.5).add(0.5), 0.0001), 3.5).toVar()
      const swell2Phase: N = dot(p, vec2(0.42, 0.91)).mul(6.0).sub(flowT.mul(1.5)).add(wB.mul(0.7))
      const swell2Crest: N = pow(max(sin(swell2Phase).mul(0.5).add(0.5), 0.0001), 3.5).toVar()
      const swell3Crest: N = mobile ? float(0) : pow(max(sin(dot(p, vec2(-0.82, 0.57)).mul(4.9).add(flowT.mul(0.9))).mul(0.5).add(0.5), 0.0001), 3.8)
      const radialFace: N = smoothstep(-0.35, 0.95, dot(dir, this.uSun2d)).toVar()
      const slope2d: N = dir.mul(cos(swell1Phase).mul(0.65)).add(vec2(0.42, 0.91).mul(cos(swell2Phase).mul(0.35)))
      const sunFace: N = smoothstep(0.18, 0.95, dot(normalize(slope2d.add(vec2(0.001, 0.001))), this.uSun2d).mul(0.5).add(0.5)).toVar()

      // 3. 1.2 s Tail: thin glistening water meniscus peels smoothly off the outer screen edges while player drives.
      const peelR: N = mix(maxSpan.mul(0.52), maxSpan.mul(1.24), easeTail).toVar()
      const peelDelta: N = rW.sub(peelR).toVar()
      const peelFade: N = float(1).sub(smoothstep(0.58, 1.0, easeTail))
      const peelAngle: N = atan(p.y, p.x)
      const peelBreak: N = sin(peelAngle.mul(7.0).add(flowT.mul(2.0))).mul(0.22).add(sin(peelAngle.mul(13.0).sub(r.mul(8.0))).mul(0.15)).add(0.80)
      const peelLip: N = select(tail.greaterThan(0.001), exp(peelDelta.mul(peelDelta).div(-0.0042)).mul(peelFade).mul(peelBreak), float(0)).toVar()
      const holdRimFade: N = float(1).sub(smoothstep(0.0, 0.45, easeTail))

      // Restrained liquid-mirror palette (ZERO white: colored by departing/destination sky & ring inlay, capped <= ring thread).
      const toShare: N = smoothstep(0.0, 1.8, t)
      const waterTint: N = mix(mix(this.uFromSky, this.uToSky, toShare), mix(this.uFromColor, this.uToColor, toShare), 0.45).toVar()
      const crestColor: N = mix(waterTint.mul(0.26), mix(waterTint, this.uSunTint, 0.30), radialFace.mul(0.70).add(0.20))
      const crestLight: N = crestColor.mul(crestBand.mul(0.42).add(trailRipples.mul(0.18)))

      const activeSwells: N = swell1Crest.mul(0.48).add(swell2Crest.mul(0.32)).add(swell3Crest.mul(0.20)).mul(rimWeight).mul(live).mul(holdRimFade).toVar()
      const rimWavesLight: N = waterTint.mul(activeSwells.mul(0.22)).add(mix(waterTint, this.uSunTint, 0.35).mul(activeSwells.mul(sunFace).mul(0.16)))
      const peelLight: N = mix(this.uToColor, this.uToSky, 0.45).mul(peelLip.mul(0.34))

      const fxLight: N = clamp(crestLight.add(rimWavesLight).add(peelLight), vec3(0), vec3(0.55)).mul(this.uGain)
      const fxAlpha: N = clamp(troughBand.mul(0.32).add(crestBand.mul(0.14)).add(activeSwells.mul(0.10)).add(peelLip.mul(0.15)), 0, 0.44)

      // Combine premultiplied departing-world copy outside the wave with subtle refractive wave optics.
      const rgb: N = oldWorldRgb.mul(oldAlpha).add(fxLight.mul(float(1).sub(oldAlpha.mul(0.35))))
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
   * Look 3 (ORBIT): zero grey veil (the live sky itself is the space between planets), thin Keplerian
   * orbit lines, a small sun, both worlds in their own `lobbyLook` colours lit from the sun's side.
   * The destination world grows toward the real horizon, and in the 1.2 s tail the last orbit line
   * unbends into that real horizon and dissolves seamlessly away.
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

    /** Analytically shade a 3D sunlit planet sphere from lobbyLook data at screen offset `q` and radius `rad`. */
    const shadePlanet = (
      q: N,
      rad: N,
      sunDir3: N,
      landCol: N,
      seaCol: N,
      airVec: N,
      surf: N,
      spin: N,
      isMobile: boolean,
    ): { color: N; coverage: N; rimGlow: N } => {
      const d: N = length(q).toVar()
      const rn: N = d.div(max(rad, 0.0005)).toVar()
      const aa: N = float(0.010).div(max(rad, 0.04))
      const disc: N = float(1).sub(smoothstep(float(1).sub(aa), float(1).add(aa), rn)).toVar()

      // Delicate Rayleigh limb halo only on worlds with air (`airDepth`).
      const airDepth: N = airVec.w
      const halo: N = exp(max(rn.sub(0.97), 0).mul(-11.0)).mul(smoothstep(0.75, 1.0, rn)).mul(airDepth.mul(0.28)).toVar()
      const col: N = vec3(0).toVar()

      If(rn.lessThan(1.03), () => {
        const xy: N = q.div(max(rad, 0.0005))
        const zz: N = sqrt(max(float(1).sub(dot(xy, xy)), 0.0001))
        const n: N = normalize(vec3(xy.x, xy.y, zz)).toVar()

        const cs: N = cos(spin), ss: N = sin(spin)
        const p3: N = vec3(n.x.mul(cs).sub(n.z.mul(ss)), n.y, n.x.mul(ss).add(n.z.mul(cs))).toVar()
        const n1: N = fastNoise3(p3.mul(2.85).add(vec3(1.3, 0.7, 2.1))).toVar()
        const n2: N = isMobile ? float(0) : fastNoise3(p3.mul(6.4).add(vec3(5.2, 1.9, 3.7))).mul(0.45)
        const height: N = n1.add(n2).mul(0.5).add(0.5).toVar()

        // Land vs sea from lobbyLook.landShare; dry worlds reveal dark craters/maria in low relief.
        const isDry: N = smoothstep(0.92, 0.99, surf.x)
        const wetLand: N = smoothstep(float(1).sub(surf.x).sub(0.12), float(1).sub(surf.x).add(0.12), height)
        const dryMaria: N = smoothstep(0.32, 0.58, height).mul(0.68).add(0.32)
        const landMask: N = mix(wetLand, dryMaria, isDry).toVar()
        const craterRing: N = float(1).sub(abs(n2).mul(0.25).mul(isDry))
        const detail: N = n1.mul(0.18).add(n2.mul(0.22)).add(0.92).mul(craterRing)
        const baseAlbedo: N = mix(seaCol, landCol, landMask).mul(detail).toVar()

        // Cloud cover from lobbyLook.cloud.
        const cloudNoise: N = fastNoise3(p3.mul(3.6).add(vec3(spin.mul(0.4), 4.1, 1.7))).mul(0.5).add(0.5)
        const cloudMask: N = smoothstep(float(1.04).sub(surf.y.mul(0.75)), float(1.12).sub(surf.y.mul(0.30)), cloudNoise).mul(surf.y)
        const albedo: N = mix(baseAlbedo, vec3(0.86, 0.89, 0.93), cloudMask).toVar()

        // Clean directional illumination from the Sun's side with a crisp terminator and quiet night side.
        const ndl: N = dot(n, sunDir3).toVar()
        const lit: N = smoothstep(-0.08, 0.28, ndl).mul(0.56).add(0.05).toVar()
        const diffuse: N = albedo.mul(lit)

        const halfVec: N = normalize(sunDir3.add(vec3(0, 0, 1)))
        const spec: N = pow(max(dot(n, halfVec), 0.0001), 32.0).mul(mix(float(0.55), surf.z, landMask)).mul(float(1).sub(cloudMask)).mul(max(ndl, 0)).mul(0.24)

        // Night-side lava or mire glow (lobbyLook.night).
        const darkSide: N = float(1).sub(smoothstep(-0.18, 0.10, ndl))
        const lavaVein: N = smoothstep(0.64, 0.86, height).mul(darkSide).mul(select(surf.w.greaterThan(0.5), float(1), float(0)))
        const nightGlow: N = mix(vec3(0.95, 0.32, 0.08), vec3(0.30, 0.78, 0.50), smoothstep(1.2, 1.8, surf.w)).mul(lavaVein).mul(0.32)

        // Subtle atmospheric Fresnel scattering on the sunlit limb.
        const fresnel: N = pow(max(float(1).sub(clamp(n.z, 0, 1)), 0.0001), 2.8).toVar()
        const limbLight: N = airVec.xyz.mul(fresnel).mul(airDepth.mul(0.42)).mul(smoothstep(-0.25, 0.40, ndl).mul(0.85).add(0.15))

        col.assign(diffuse.add(this.uSunTint.mul(spec)).add(nightGlow).add(limbLight))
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
      const carP: N = vec2(this.uCarNdc.x.mul(aspect), this.uCarNdc.y)
      const fromCar: N = length(p.sub(carP)).toVar()
      const maxSpan: N = max(aspect, float(1.15)).mul(1.42).toVar()

      // Smooth opening from the car at touch; NO grey veil over the sky!
      const openR: N = float(1).sub(exp(t.mul(-3.8).mul(spd))).mul(maxSpan.mul(1.35))
      const entryOpen: N = float(1).sub(smoothstep(openR.sub(0.16), openR.add(0.12), fromCar)).mul(smoothstep(0.0, 0.06, t)).toVar()
      // Planets, sun, and upper orbits fade gently in the first half of the 1.2 s tail.
      const systemFade: N = entryOpen.mul(float(1).sub(smoothstep(0.0, 0.48, easeTail))).toVar()
      // Keep the lower foreground road deck clear; orbits live gracefully in the sky above/around the horizon.
      const skyArea: N = smoothstep(horizonY.sub(0.55), horizonY.add(0.05), ndc.y).toVar()

      // Tilted solar orbital plane anchored around a small Sun in upper-left sky.
      const sunPos: N = vec2(aspect.mul(-0.48), clamp(horizonY.add(0.42), 0.25, 0.68)).toVar()
      const tiltCos: N = float(0.985)
      const tiltSin: N = float(-0.174)
      const orbitTiltY: N = float(0.34)
      const orbitBaseR: N = max(aspect, float(0.85)).mul(0.22).toVar()
      const orbitSpanR: N = max(aspect, float(0.85)).mul(0.76).toVar()

      const ds: N = p.sub(sunPos).toVar()
      const rotOrb: N = vec2(ds.x.mul(tiltCos).sub(ds.y.mul(tiltSin)), ds.x.mul(tiltSin).add(ds.y.mul(tiltCos)))
      const ellR: N = length(vec2(rotOrb.x, rotOrb.y.div(orbitTiltY))).toVar()

      // Small crisp Sun (never larger or brighter than the real sun disc or ring thread).
      const dSun: N = length(ds).toVar()
      const sunCore: N = exp(dSun.mul(dSun).mul(-1600.0)).mul(0.54)
      const sunCorona: N = exp(dSun.mul(-19.0)).mul(0.14)
      const sunLight: N = mix(this.uSunTint, vec3(1.0, 0.97, 0.90), clamp(sunCore.mul(1.8), 0, 1)).mul(sunCore.add(sunCorona)).mul(systemFade)

      // Thin hairline Keplerian solar orbit arcs using exact solarOrder lane count.
      const laneCount: N = this.uOrbitLayout.w
      const laneCoord: N = ellR.sub(orbitBaseR).div(max(orbitSpanR, 0.1)).mul(laneCount).toVar()
      const inLanes: N = smoothstep(-0.06, 0.04, laneCoord).mul(float(1).sub(smoothstep(laneCount.sub(0.04), laneCount.add(0.06), laneCoord)))
      const toLine: N = abs(fract(laneCoord).sub(0.5))
      const orbitArc: N = exp(toLine.mul(toLine).mul(-3800.0)).mul(inLanes).mul(0.15)
      const orbitLines: N = mix(this.uFromColor, this.uToColor, 0.55).mul(orbitArc).mul(skyArea).mul(systemFade)

      // Neighbor planets on their real solarOrder lanes (tiny sunlit points).
      const neighborLight: N = vec3(0).toVar()
      const neighborCount = mobile ? 2 : MAX_NEIGHBORS
      for (let i = 0; i < neighborCount; i++) {
        const nb: N = this.uNeighbors[i]
        const nbR: N = orbitBaseR.add(nb.x.mul(orbitSpanR))
        const nbAng: N = nb.y.add(t.mul(0.045).mul(live).div(max(nb.x, 0.15)))
        const ox: N = cos(nbAng).mul(nbR)
        const oy: N = sin(nbAng).mul(nbR).mul(orbitTiltY)
        const nbPos: N = sunPos.add(vec2(ox.mul(tiltCos).add(oy.mul(tiltSin)), ox.mul(tiltSin.negate()).add(oy.mul(tiltCos))))
        const nbDist: N = length(p.sub(nbPos))
        const nbRad: N = nb.z.mul(0.014)
        const nbDot: N = exp(nbDist.mul(nbDist).div(max(nbRad.mul(nbRad), 0.0001)).mul(-2.4)).mul(nb.w)
        neighborLight.addAssign(this.uNeighborColors[i].mul(nbDot.mul(0.46)).mul(skyArea).mul(systemFade))
      }

      // Approach progress: clearly moving even during a 0.4 s hold and gliding smoothly through 12 s.
      const approach: N = float(1).sub(exp(t.mul(-0.90).mul(spd))).mul(0.76).add(min(t.mul(0.020).mul(spd), 0.24)).mul(live).add(calm.mul(0.55)).toVar()

      // Departing world (e.g. Tropic or Alpine) in upper-left sky, receding gently along its orbit.
      const fromPos: N = vec2(
        aspect.mul(mix(float(-0.34), float(-0.48), approach)),
        clamp(horizonY.add(mix(float(0.24), float(0.18), approach)), 0.02, 0.65),
      ).toVar()
      const fromRad: N = this.uBodySizes.x.mul(mix(float(0.135), float(0.095), approach)).toVar()
      const fromSunDir: N = normalize(vec3(sunPos.sub(fromPos), float(0.45)))
      const fromGlobe = shadePlanet(
        p.sub(fromPos),
        fromRad,
        fromSunDir,
        this.uFromLand,
        this.uFromSea,
        this.uFromAir,
        this.uFromSurface,
        t.mul(0.16).mul(live),
        mobile,
      )

      // Lunar sub-orbit arc around departing planet on planet-to-moon hops.
      const dFrom: N = p.sub(fromPos)
      const lunarR: N = length(vec2(dFrom.x, dFrom.y.div(0.40)))
      const lunarArc: N = exp(lunarR.sub(fromRad.mul(2.35)).mul(lunarR.sub(fromRad.mul(2.35))).mul(-4800.0))
        .mul(this.uOrbitLayout.z).mul(0.16).mul(systemFade)

      // Destination world (e.g. Alpine or Moon): grows smoothly toward the real horizon position!
      const toPos: N = vec2(
        aspect.mul(mix(float(0.28), float(0.04), approach)),
        horizonY.add(mix(float(0.32), float(0.14), approach)).sub(easeTail.mul(0.08)),
      ).toVar()
      const toHoldRad: N = mix(float(0.115), float(0.26), approach).mul(mix(float(0.88), float(1.12), clamp(this.uBodySizes.y, 0.4, 1.2))).toVar()
      const toRad: N = toHoldRad.mul(float(1).add(easeTail.mul(0.35))).toVar()
      const toSunDir: N = normalize(vec3(sunPos.sub(toPos), float(0.52)))
      const toGlobe = shadePlanet(
        p.sub(toPos),
        toRad,
        toSunDir,
        this.uToLand,
        this.uToSea,
        this.uToAir,
        this.uToSurface,
        t.mul(0.20).mul(live).add(0.8),
        mobile,
      )

      // Subtle transfer arc with a small moving light bead connecting departing to destination world.
      const segVec: N = toPos.sub(fromPos).toVar()
      const segLenSq: N = max(dot(segVec, segVec), 0.01)
      const projT: N = clamp(dot(p.sub(fromPos), segVec).div(segLenSq), 0, 1).toVar()
      const pathPt: N = fromPos.add(segVec.mul(projT)).add(vec2(0, sin(projT.mul(Math.PI)).mul(0.08)))
      const pathDist: N = length(p.sub(pathPt))
      const pathMask: N = smoothstep(0.14, 0.26, projT).mul(float(1).sub(smoothstep(0.74, 0.86, projT)))
      const sparkPhase: N = fract(t.mul(0.72).mul(spd).mul(live).add(0.30))
      const sparkPulse: N = exp(projT.sub(sparkPhase).mul(projT.sub(sparkPhase)).mul(-48.0))
      const transferGlow: N = mix(this.uFromColor, this.uToColor, projT)
        .mul(exp(pathDist.mul(pathDist).mul(-9500.0)).mul(float(0.11).add(sparkPulse.mul(0.32))).mul(pathMask).mul(systemFade))

      // Last orbit line -> unbends smoothly as one unbroken curve into the real horizon (`y = uHorizonY`) during the 1.2 s tail!
      const toLaneR: N = orbitBaseR.add(this.uOrbitLayout.y.mul(orbitSpanR)).toVar()
      const unbend: N = smoothstep(0.0, 0.58, easeTail).toVar()
      // Exact lower branch of the tilted destination orbit ellipse as a function of p.x, morphing monotonically into horizonY.
      const dxOrb: N = p.x.sub(sunPos.x).toVar()
      const dxRatio: N = clamp(dxOrb.div(max(toLaneR, 0.1)), -0.995, 0.995)
      const ellSag: N = sqrt(max(float(1).sub(dxRatio.mul(dxRatio)), 0.0001)).mul(toLaneR).mul(orbitTiltY)
      const yOrbitLower: N = sunPos.y.sub(ellSag).add(dxOrb.mul(tiltSin))
      const yMorphLine: N = mix(yOrbitLower, horizonY, unbend)
      const distMorphY: N = abs(ndc.y.sub(yMorphLine))
      // While unbend = 0, show the whole destination orbit; as unbend rises, hand off smoothly to the unbending lower horizon arc.
      const distFullOrbit: N = abs(ellR.sub(toLaneR))
      const fullOrbitArc: N = exp(distFullOrbit.mul(distFullOrbit).mul(-7200.0)).mul(float(1).sub(smoothstep(0.0, 0.32, easeTail))).mul(skyArea)
      const morphArcSpan: N = float(1).sub(smoothstep(toLaneR.mul(mix(float(0.92), float(3.2), unbend)), toLaneR.mul(mix(float(1.02), float(3.6), unbend)), abs(dxOrb)))
      const horizonArc: N = exp(distMorphY.mul(distMorphY).mul(mix(float(-7800.0), float(-18000.0), unbend)))
        .mul(morphArcSpan)
        .mul(smoothstep(0.0, 0.18, easeTail))
      const tailLineFade: N = entryOpen.mul(float(1).sub(smoothstep(0.55, 1.0, easeTail)))
      const lastOrbitLine: N = max(fullOrbitArc, horizonArc)
        .mul(tailLineFade)
        .mul(mix(float(0.22), float(0.26), smoothstep(0.0, 0.35, easeTail)))
      const lastOrbitGlow: N = mix(this.uToColor, this.uToAir.xyz, clamp(this.uToAir.w, 0.2, 0.85)).mul(lastOrbitLine)

      // Pure sky between planets (alpha = 0 everywhere except crisp planets and hairline orbit arcs).
      const toCover: N = toGlobe.coverage.mul(systemFade).toVar()
      const fromCover: N = fromGlobe.coverage.mul(systemFade).mul(float(1).sub(toCover)).toVar()

      const lineSum: N = sunLight.add(orbitLines).add(this.uToColor.mul(lunarArc)).add(transferGlow).add(neighborLight).add(lastOrbitGlow)
      const withFrom: N = mix(lineSum, fromGlobe.color, fromCover).add(fromGlobe.rimGlow.mul(systemFade))
      const withTo: N = mix(withFrom, toGlobe.color, toCover).add(toGlobe.rimGlow.mul(systemFade))

      const preGain: N = clamp(withTo, vec3(0), vec3(0.70))
      const rgb: N = preGain.mul(this.uGain)
      const lineAlpha: N = clamp(lastOrbitLine.mul(0.5).add(orbitArc.mul(systemFade).mul(0.35)).add(sunCore.mul(systemFade).mul(0.45)), 0, 0.32)
      const alpha: N = clamp(max(lineAlpha, max(fromCover.mul(0.95), toCover.mul(0.95))), 0, 0.96)
      return vec4(rgb, alpha)
    })().toVar()

    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-crossing-orbit'
    return mesh
  }

  /** Populate world-recipe colors, orbit layout, and surface properties from `fromRecipe` and `toRecipe`. */
  private applyPalette(fromRecipe: string, toRecipe: string, fromLook: number): void {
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

    this.uOrbitLayout.value.set(sys.fromLaneFrac, sys.toLaneFrac, sys.isMoonHop ? 1 : 0, sys.laneCount)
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
  }

  /** Capture the last drawn scene frame once via GPU texture blit for POOL (`mode === 2`). */
  private capturePoolSnapshot(exposure: number): void {
    this.uHasSnap.value = 0
    this.poolSnapExposure = Number.isFinite(exposure) && exposure > 0.05 ? exposure : 0.3
    const srcTarget = this.post?.drawnSceneTarget?.() ?? null
    if (!srcTarget || !this.renderer || typeof this.renderer.copyTextureToTexture !== 'function') return
    const w = srcTarget.width, h = srcTarget.height
    if (!(w > 1 && h > 1)) return
    try {
      const dst = this.ensurePoolSnapTarget()
      if (dst.texture.type !== srcTarget.texture.type || dst.texture.format !== srcTarget.texture.format) {
        dst.texture.type = srcTarget.texture.type
        dst.texture.format = srcTarget.texture.format
        dst.dispose()
      }
      if (dst.width !== w || dst.height !== h) dst.setSize(w, h)
      this.renderer.initRenderTarget(dst)
      this.renderer.copyTextureToTexture(srcTarget.texture, dst.texture)
      this.uHasSnap.value = 1
      this.uSnapScale.value = 1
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
  ): void {
    if (this.active) return
    const mode = this.selectedMode
    if (mode === 0 || !face || !carPos) {
      this.hideApproach()
      return
    }
    const dx = carPos.x - face.p[0], dy = carPos.y - face.p[1], dz = carPos.z - face.p[2]
    const dist = dx * face.n[0] + dy * face.n[1] + dz * face.n[2]
    const latSq = Math.max(0, dx * dx + dy * dy + dz * dz - dist * dist)
    const vIn = carVel ? -(carVel.x * face.n[0] + carVel.y * face.n[1] + carVel.z * face.n[2]) : 0
    if (!(dist > -0.8 && dist < APPROACH_RANGE_M && latSq < 225 && vIn > 0.4)) {
      this.hideApproach()
      return
    }

    const mesh = this.ensureApproachMesh(mode)
    if (!mesh) return
    for (const [mKey, mObj] of this.approachMeshes) if (mKey !== mode) mObj.visible = false

    const palKey = `${fromRecipe}|${toRecipe}|${fromLook}`
    if (palKey !== this.approachPaletteKey) {
      this.approachPaletteKey = palKey
      this.applyPalette(fromRecipe, toRecipe, fromLook)
    }

    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.approachTime += step
    const tNorm = Math.max(0, Math.min(1, (APPROACH_RANGE_M - dist) / APPROACH_RANGE_M))
    this.uApproach.value = tNorm * tNorm * (3 - 2 * tNorm)
    this.uTime.value = this.approachTime
    this.uCalm.value = this.isReducedMotion() ? 1 : 0
    this.updateGain(exposure)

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
    for (const mesh of this.approachMeshes.values()) mesh.visible = false
  }

  /** Compute exposure-compensated gain capped so nothing exceeds the ring's thread by day or sun disc by night. */
  private updateGain(exposure: number): void {
    const expSafe = Number.isFinite(exposure) && exposure > 0.05 ? exposure : 0.3
    // By day (exposure ~0.28), gain ~ 1 / exposure puts preGain 0.45 right at ring thread brightness.
    // By night (exposure ~0.9..1.5), trim to 0.58 / exposure so nothing ever burns out or blows bloom.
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

    const speedRaw = typeof info.speed === 'number' && Number.isFinite(info.speed) ? info.speed : 16
    this.uSpeed.value = Math.max(0.55, Math.min(2.0, speedRaw / 16))
    this.applyPalette(info.fromRecipe, info.toRecipe, info.fromLook)

    // Snapshot the real ring's view-space center at touch so WRAP starts in the ring's real place and size.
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
  }

  /** Sample live scene sun direction and tint (lightweight CPU read once per frame while crossing). */
  private syncSceneLight(): void {
    const sun = this.scene.children.find(o => (o as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight | undefined
    if (!sun) return
    this.tmpColor.copy(sun.color)
    const maxC = Math.max(this.tmpColor.r, this.tmpColor.g, this.tmpColor.b, 0.001)
    this.uSunTint.value.copy(this.tmpColor).multiplyScalar(1 / maxC).lerp(new THREE.Color(1, 0.98, 0.92), 0.35)
    this.sunView.copy(sun.position).sub(sun.target.position).normalize().transformDirection(this.invView)
    const flat = Math.hypot(this.sunView.x, this.sunView.y) || 1
    this.uSun2d.value.set(this.sunView.x / flat, this.sunView.y / flat)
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
    this.uTime.value = this.elapsed
    this.uTail.value = tailFrac
    this.uRelease.value = rel
    this.uInHold.value = inHold ? 1 : 0
    this.uCalm.value = this.isReducedMotion() ? 1 : 0

    const expSafe = Number.isFinite(exposure) && exposure > 0.05 ? exposure : 0.3
    this.updateGain(expSafe)
    if (this.mode === 2 && this.uHasSnap.value > 0.5) {
      this.uSnapScale.value = Math.max(0.15, Math.min(6.0, this.poolSnapExposure / expSafe))
    }

    const safeHold = Math.max(6, Number.isFinite(holdDepth) && holdDepth > 0 ? holdDepth : 20)
    const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360)
    const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0.1 ? camera.aspect : 16 / 9
    const nearZ = Math.max(0.75, camera.near + 0.5)
    const farZ = Math.max(nearZ + 2, safeHold - 0.55)

    camera.updateMatrixWorld()
    this.invView.copy(camera.matrixWorld).invert()
    this.syncSceneLight()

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

    // Quad depth placement:
    // - During hold/dissolve: just in front of heldMesh (-0.985 * safeHold), cleanly behind the vehicle.
    // - During real-world tail: ORBIT sits deep in the real sky (-120 m) so the horizon line naturally
    //   sits behind hills and car; POOL's outer-edge peel sits near the lens (-nearZ - 0.35) clear of the center.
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
    this.uHasSnap.value = 0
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
  }
}

export { ARCH_OPENING_HEIGHT }
