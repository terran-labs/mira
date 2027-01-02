/**
 * World arch (#993): visual looks during a crossing between worlds.
 *
 * Three candidate looks, selected by the client development setting `arch.crossingLook`:
 *  - 0: none (default, zero extra shaders compiled, zero draws).
 *  - 1: WRAP. The ring's two wound Helix bands continue past the surface as twin ribbons of
 *       light that wind round the car (both nearer and farther than the car via depth test) and
 *       the screen edge in the ring's own proportions, carrying forward motion at the car's entry
 *       speed and unwinding forward into the new world on release.
 *  - 2: POOL. An expanding wave starts where the car touches the surface, spreads across the view
 *       like still water stood on edge carrying the new world behind it, keeps live outward motion
 *       during long holds, and peels a thin film of light off the view on release.
 *  - 3: ORBIT. The sun, departing world and next world on their solar orbits from `solarOrder`
 *       (`planetRecipes.ts`) and `lobbyLook` (`lobbyLook.ts`). Forward starlight carries drive
 *       momentum through long holds while the next world grows until its sky opens over the view.
 *
 * Rules:
 *  - Loaded only from `WorldArch.ts` (lazy-loaded by `archSlot.ts`), so with `world.arch` off
 *    not one byte loads or runs.
 *  - Only the chosen look builds and compiles its material, behind the loading cover or settings
 *    veil (`precompileMeshes`), so nothing compiles in view.
 *  - Draws at `ARCH_SHEET_WIPE_ORDER + 2` with `depthTest: true, depthWrite: false` in front of
 *    `uHoldDepth`, keeping the vehicle cleanly in front and the far world readable behind.
 *  - Preserves destination alpha (`blendSrcAlpha = Zero, blendDstAlpha = One`) so the held
 *    picture's `glowShare` marks stay intact.
 *  - Scales light by `dayScale / exposure` so daytime clarity stays crisp and night exposure rises
 *    never burn out or blow bloom.
 *  - Never lengthens a crossing: exit finishes inside `FarView`'s existing 0.6 s dissolve.
 */
import * as THREE from 'three/webgpu'
import {
  Fn, If, abs, atan, attribute, cameraProjectionMatrix, clamp, cos, dot, exp, float, floor,
  fract, length, max, min, mix, normalize, pow, select, sin, smoothstep, sqrt, uniform,
  vec2, vec3, vec4,
} from 'three/tsl'
import { defineParam } from '../../../shared/params'
import { fastNoise3 } from '../../core/shaderF16'
import { lobbyLook } from '../lobbyLook'
import { LOBBY_ORBIT_HIDDEN, ORDINARY_BODY, PLANETS, planetById, solarOrder } from '../planetRecipes'
import { MONUMENT_ACCENT_HEX } from '../terrain/monumentShapes'
import { biomeColour } from './archGlyphs'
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

export interface CrossingStartInfo {
  readonly fromRecipe: string
  readonly toRecipe: string
  readonly fromLook: number
  /** Vehicle entry speed in metres per second, so crossing light carries the car's momentum. */
  readonly speed?: number
}

/** Helix ring proportions from archShapes.ts RINGS[2]: 3 half-turns, split twin rails. */
const HELIX_HALF_TURNS = 3
const WRAP_SEGMENTS_DESKTOP = 80
const WRAP_SEGMENTS_MOBILE = 44
const WRAP_ACROSS = 2
const WATER_EXEMPT = 'world arch crossing overlay, drawn over the held picture and never beyond water'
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

  // Pick up to MAX_NEIGHBORS other planets on their real solarOrder lanes for authentic system context.
  const neighbors: { laneFrac: number; angle: number; size: number; color: number }[] = []
  for (let l = 0; l < order.length && neighbors.length < MAX_NEIGHBORS; l++) {
    const p = offered[order[l]]
    if (p.id === fromRecipe || p.id === toRecipe) continue
    const look = lobbyLook(p.id)
    const laneFrac = (l + 0.5) / laneCount
    // Spread angles deterministically using golden angle offset so neighbors sit cleanly in view.
    const angle = -0.7 + ((l * 2.399963) % (Math.PI * 1.4))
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
  private readonly meshes = new Map<CrossingMode, THREE.Mesh>()
  private active = false
  private mode: CrossingMode = 0
  private elapsed = 0
  private releasing = false
  private readonly carView = new THREE.Vector3()
  private readonly carClip = new THREE.Vector3()
  private readonly invView = new THREE.Matrix4()
  private readonly sunView = new THREE.Vector3()
  private readonly tmpColor = new THREE.Color()
  private cachedMatchMedia: typeof matchMedia | null = null
  private reducedMotionQuery: MediaQueryList | null = null

  // Shared uniforms across looks (updated on CPU once per frame only while crossing).
  private readonly uTime: N = uniform(0)
  private readonly uRelease: N = uniform(0)
  private readonly uCalm: N = uniform(0)
  private readonly uSpeed: N = uniform(1)
  private readonly uHoldDepth: N = uniform(20)
  /** (aspect, tanHalfFov, nearZ, farZ) of the current frame's camera. */
  private readonly uViewMetrics: N = uniform(new THREE.Vector4(16 / 9, Math.tan(Math.PI / 6), 0.85, 18))
  /** Vehicle center in camera view space: (x, y, z) where z < 0 is ahead of the camera. */
  private readonly uCarView: N = uniform(new THREE.Vector3(0, -1.1, -8))
  /** Vehicle contact point in NDC space: (x, y) in [-1, 1]. */
  private readonly uCarNdc: N = uniform(new THREE.Vector2(0, -0.18))
  /** Exposure-compensated display gain (attenuated slightly at night so dark worlds never burn out). */
  private readonly uGain: N = uniform(3.2)
  /** Ring inlay accent colors of the departing and destination worlds. */
  private readonly uFromColor: N = uniform(new THREE.Color(0x9ad4f5))
  private readonly uToColor: N = uniform(new THREE.Color(0xb8c8e8))
  /** Sky light colors sampled from the two worlds' recipes and live scene lighting. */
  private readonly uFromSky: N = uniform(new THREE.Color(0x7cb8e8))
  private readonly uToSky: N = uniform(new THREE.Color(0x9ab0cc))
  private readonly uSunTint: N = uniform(new THREE.Color(0xfff1dc))
  private readonly uSun2d: N = uniform(new THREE.Vector2(0.45, 0.7))

  // ORBIT-specific uniforms populated from `solarOrder` and `lobbyLook` on `begin()`.
  private readonly uFromLand: N = uniform(new THREE.Color(0x5f8a3a))
  private readonly uFromSea: N = uniform(new THREE.Color(0x1c5f9a))
  private readonly uFromAir: N = uniform(new THREE.Vector4(0.55, 0.75, 0.95, 1))
  /** (landShare, cloud, gloss, nightGlowKind) */
  private readonly uFromSurface: N = uniform(new THREE.Vector4(0.6, 0.45, 0.2, 0))
  private readonly uToLand: N = uniform(new THREE.Color(0xa6a6a8))
  private readonly uToSea: N = uniform(new THREE.Color(0x3a3a3e))
  private readonly uToAir: N = uniform(new THREE.Vector4(0.7, 0.75, 0.85, 0))
  private readonly uToSurface: N = uniform(new THREE.Vector4(1.0, 0.0, 0.0, 0))
  /** (fromLaneFrac, toLaneFrac, isMoonHop, laneCount) */
  private readonly uOrbitLayout: N = uniform(new THREE.Vector4(0.5, 0.5, 1, 7))
  /** (fromSize, toSize, 0, 0) */
  private readonly uBodySizes: N = uniform(new THREE.Vector2(1.0, 0.42))
  /** Up to 4 neighbor planets: (laneFrac, baseAngle, size, 1=active) and RGB color. */
  private readonly uNeighbors: readonly N[] = Array.from({ length: MAX_NEIGHBORS }, () => uniform(new THREE.Vector4(0.2, 0, 0.8, 0)))
  private readonly uNeighborColors: readonly N[] = Array.from({ length: MAX_NEIGHBORS }, () => uniform(new THREE.Color(0x8899aa)))

  constructor(scene: THREE.Scene, mobile: () => boolean) {
    this.scene = scene
    this.mobile = mobile
  }

  get selectedMode(): CrossingMode {
    const raw = Math.round(Number(archCrossingLook.value) || 0)
    return (raw >= 1 && raw <= 3 ? raw : 0) as CrossingMode
  }

  owns(object: object): boolean {
    for (const mesh of this.meshes.values()) if (mesh === object) return true
    return false
  }

  /** Build and yield only the currently selected look so nothing compiles while at default 0. */
  *precompileMeshes(): Iterable<THREE.Mesh> {
    const mode = this.selectedMode
    if (mode === 0) return
    const mesh = this.ensureMesh(mode)
    if (mesh) yield mesh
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

  /** Full-screen quad placed at `-0.985 * uHoldDepth` (behind the vehicle, in front of `heldMesh`). */
  private quadVertexNode(): N {
    const pos: N = attribute('position', 'vec3')
    return Fn(() => {
      const ahead: N = cameraProjectionMatrix.mul(vec4(0, 0, this.uHoldDepth.mul(-0.985), 1))
      return vec4(pos.x, pos.y, ahead.z.div(ahead.w), 1)
    })()
  }

  /**
   * Look 1 (WRAP): two wound Helix bands continuing past the ring plane round the car (both in
   * front of and behind it via depth test) and the screen edge, unwinding forward on release.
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
      const rel: N = this.uRelease
      const calm: N = this.uCalm
      const spd: N = this.uSpeed
      const easeRel: N = rel.mul(rel).mul(float(3).sub(rel.mul(2))).toVar()
      const aspect: N = this.uViewMetrics.x
      const tanHalfFov: N = this.uViewMetrics.y
      const nearZ: N = this.uViewMetrics.z
      const farZ: N = this.uViewMetrics.w

      // On release, the ribbons glide forward into the new world and unwind outward past the edges.
      const sFlow: N = clamp(sAttr.add(easeRel.mul(0.32)), 0, 1).toVar()
      // Span from right past the lens (in front of the car) to just ahead of heldMesh (behind the car).
      const depthCurve: N = sFlow.mul(sFlow).mul(0.45).add(sFlow.mul(0.55)).toVar()
      const z: N = mix(nearZ, farZ, depthCurve).negate().toVar()
      const depth: N = z.negate().toVar()

      // Visible frustum half-extents at this depth keep proportions balanced on desktop and upright phones.
      const halfH: N = depth.mul(tanHalfFov).toVar()
      const halfW: N = halfH.mul(aspect).toVar()

      // Smoothly ease the tunnel axis from screen center at the ring edge round the car and lift gently on release so ribbons clear the deck.
      const carWeight: N = sin(sFlow.mul(Math.PI)).mul(0.76).toVar()
      const cx: N = this.uCarView.x.mul(carWeight)
      const cy: N = this.uCarView.y.mul(mix(float(0.14), float(0.76), carWeight)).add(easeRel.mul(1.55))

      // Radial envelope: hugs the screen border near s=0, wraps round the car mid-way, tapers ahead.
      const live: N = float(1).sub(calm)
      const breathe: N = live.mul(sin(t.mul(0.67).mul(spd).add(sFlow.mul(3.6))).mul(0.035).add(sin(t.mul(1.13).sub(sFlow.mul(2.3))).mul(0.02)))
      const envNear: N = mix(float(0.95), float(0.56), smoothstep(0.0, 0.46, sFlow))
      const envFar: N = mix(envNear, float(0.32), smoothstep(0.42, 1.0, sFlow)).toVar()
      const openOut: N = float(1).add(easeRel.mul(1.85))
      const rxRaw: N = halfW.mul(envFar.add(breathe)).mul(openOut)
      const ryRaw: N = halfH.mul(envFar.add(breathe)).mul(openOut)
      // Keep generous clearance around the car body while staying inside narrow portrait phone edges.
      const nearCar: N = exp(sFlow.sub(0.42).mul(sFlow.sub(0.42)).mul(-14.0))
      const minClearX: N = min(float(2.45), halfW.mul(0.88))
      const rx: N = max(rxRaw, mix(float(0.22), minClearX, nearCar)).toVar()
      const ry: N = max(ryRaw, mix(float(0.22), float(2.15), nearCar)).toVar()

      // Helix double-band orbit: 3 half-turns along the run, unwinding smoothly during release.
      const twistSpan: N = float(Math.PI * HELIX_HALF_TURNS * 0.58).mul(float(1).sub(easeRel.mul(0.82)))
      const spin: N = live.mul(t.mul(0.38).mul(spd))
      const baseAngle: N = float(0.35).add(band.mul(Math.PI * 0.5).add(float(Math.PI * 0.5)))
      const angle: N = baseAngle.add(sFlow.mul(twistSpan)).add(spin).add(strand.mul(0.14).mul(band)).toVar()
      const ca: N = cos(angle).toVar()
      const sa: N = sin(angle).toVar()

      const spineX: N = cx.add(ca.mul(rx))
      const spineY: N = cy.add(sa.mul(ry))
      const rad: N = vec3(ca, sa, 0).toVar()
      const tan: N = vec3(sa.negate(), ca, 0).toVar()

      // Local Helix twist of the band cross-section (matches oculusFrame's 3 half-turns).
      const localTwist: N = sFlow.mul(Math.PI * HELIX_HALF_TURNS).add(band.mul(0.8)).add(spin.mul(1.45)).mul(float(1).sub(easeRel.mul(0.78))).toVar()
      const ct: N = cos(localTwist).toVar()
      const st: N = sin(localTwist).toVar()

      // Split rail offset along the twisted frame (Helix split = 1 vs half = 0.63 -> open sky between rails).
      const scaleUnit: N = min(halfW, halfH).mul(0.145).mul(mix(float(1.15), float(0.62), sFlow)).toVar()
      const splitOffset: N = mix(float(-0.55), float(0.82), strand).mul(scaleUnit).toVar()
      const offDir: N = rad.mul(ct).add(tan.mul(st)).toVar()
      const widthDir: N = rad.mul(st.negate()).add(tan.mul(ct)).add(vec3(0, 0, ct.mul(0.28))).toVar()

      const tipTaper: N = smoothstep(0.0, 0.08, sAttr).mul(float(1).sub(smoothstep(0.78, 1.0, sAttr))).mul(0.78).add(0.22)
      const halfWidth: N = mix(float(1.05), float(0.46), strand).mul(scaleUnit).mul(tipTaper).mul(float(1).add(easeRel.mul(0.25)))
      const pos: N = vec3(spineX, spineY, z).add(offDir.mul(splitOffset)).add(widthDir.mul(vAttr.mul(halfWidth)))
      return cameraProjectionMatrix.mul(vec4(pos, 1))
    })()

    const shaded: N = Fn(() => {
      const s: N = sAttr
      const v: N = vAttr
      const t: N = this.uTime
      const rel: N = this.uRelease
      const calm: N = this.uCalm
      const spd: N = this.uSpeed
      const easeRel: N = rel.mul(rel).mul(float(3).sub(rel.mul(2))).toVar()

      // First 0.3 s grows forward from the ring touch point at the car's entry speed.
      const entryProgress: N = float(1).sub(exp(t.mul(-3.8).mul(spd))).toVar()
      const leadEdge: N = smoothstep(s.sub(0.16), s.add(0.06), entryProgress.mul(1.22))
      const entryFade: N = smoothstep(0.0, 0.10, t)
      const relClear: N = float(1).sub(smoothstep(0.0, 0.80, easeRel))
      const relSweep: N = smoothstep(easeRel.mul(0.85).sub(0.14), easeRel.mul(0.85).add(0.18), s)
      const ends: N = smoothstep(0.0, 0.10, s).mul(float(1).sub(smoothstep(0.66, 0.98, s)))
      const envelope: N = leadEdge.mul(entryFade).mul(relClear).mul(relSweep).mul(ends).toVar()

      // Soft feathered width profile: zero hard edges, crisp Helix inlay filament inside a silken aura.
      const edgeMask: N = float(1).sub(smoothstep(0.60, 1.0, abs(v)))
      const silk: N = exp(v.mul(v).mul(-4.2)).mul(edgeMask).toVar()
      const inlayPos: N = mix(float(0.32), float(0.0), strand)
      const inlayDist: N = v.sub(inlayPos)
      const core: N = exp(inlayDist.mul(inlayDist).mul(mix(float(-52.0), float(-36.0), strand))).mul(edgeMask).toVar()
      const subThread: N = exp(v.add(0.36).mul(v.add(0.36)).mul(-34.0)).mul(float(1).sub(strand)).mul(edgeMask)

      // Continuous forward-traveling filaments scaled by entry speed so a 10 s hold stays vividly alive.
      const flowT: N = t.mul(spd).mul(float(1).sub(calm))
      const w1: N = sin(s.mul(14.0).sub(flowT.mul(3.4)).add(band.mul(1.7)).add(v.mul(1.9)))
      const w2: N = sin(s.mul(22.63).sub(flowT.mul(5.51)).sub(v.mul(3.1)).add(strand.mul(2.3)))
      const w3: N = mobile ? float(0) : sin(s.mul(8.67).sub(flowT.mul(2.11)).add(v.mul(2.5)))
      const stream: N = w1.mul(0.24).add(w2.mul(0.18)).add(w3.mul(0.12)).add(0.76).toVar()
      const pulse: N = clamp(w1.mul(0.5).add(0.5), 0, 1).mul(clamp(w2.mul(0.5).add(0.5), 0, 1)).toVar()

      // Hue shifts cleanly from the departing world's ring inlay + sky to the destination world's colors.
      const worldMix: N = smoothstep(0.14, 0.86, s).toVar()
      const ringHue: N = mix(this.uFromColor, this.uToColor, worldMix)
      const skyHue: N = mix(this.uFromSky, this.uToSky, worldMix)
      const hue: N = mix(ringHue, skyHue, 0.24).toVar()
      const coreTint: N = mix(ringHue, this.uSunTint, 0.36)

      const strandGain: N = mix(float(1.0), float(0.74), strand)
      const bodyLight: N = hue.mul(silk.mul(0.42).add(subThread.mul(0.32))).mul(stream)
      const coreLight: N = coreTint.mul(core.mul(float(1.05).add(pulse.mul(0.38))))
      const preGain: N = clamp(bodyLight.add(coreLight).mul(envelope).mul(strandGain), vec3(0), vec3(2.2))
      const rgb: N = preGain.mul(this.uGain)
      const alpha: N = clamp(silk.mul(0.22).add(core.mul(0.14)).mul(envelope).mul(strandGain), 0, 0.38)
      return vec4(rgb, alpha)
    })().toVar()

    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-crossing-wrap'
    return mesh
  }

  /**
   * Look 2 (POOL): a wave starts where the car touches the vertical mirror, spreads across the
   * whole view carrying the new world behind it, keeps live outward ripples through long holds,
   * and peels a thin film of light off the view on release.
   */
  private createPoolMesh(): THREE.Mesh {
    const mobile = this.mobile()
    const geo = new THREE.PlaneGeometry(2, 2)
    const m = new THREE.MeshBasicNodeMaterial()
    m.name = 'world-arch-crossing-pool'
    m.fog = false
    m.side = THREE.DoubleSide
    setPremulPreserveAlpha(m)
    m.vertexNode = this.quadVertexNode()

    const shaded: N = Fn(() => {
      const t: N = this.uTime
      const rel: N = this.uRelease
      const calm: N = this.uCalm
      const spd: N = this.uSpeed
      const live: N = float(1).sub(calm)
      const easeRel: N = rel.mul(rel).mul(float(3).sub(rel.mul(2))).toVar()
      const aspect: N = this.uViewMetrics.x

      // Aspect-corrected NDC offset from where the car touches the plane (position.xy is exact NDC on WebGPU and WebGL 2).
      const ndc: N = attribute('position', 'vec3').xy
      const p: N = vec2(ndc.x.sub(this.uCarNdc.x).mul(aspect), ndc.y.sub(this.uCarNdc.y)).toVar()
      const r: N = length(p).toVar()
      const dir: N = p.div(max(r, 0.001)).toVar()
      const maxSpan: N = max(aspect, float(1.15)).mul(1.38).toVar()

      // Curved low-frequency water swells (inspired by farPool.ts) bend the wave front organically.
      const flowT: N = t.mul(spd).mul(live)
      const wA: N = sin(p.x.mul(2.15).add(p.y.mul(1.45)).add(flowT.mul(0.95)))
      const wB: N = sin(p.x.mul(-1.65).add(p.y.mul(2.55)).sub(flowT.mul(0.71)))
      const warp: N = wA.mul(0.055).add(wB.mul(0.042)).mul(smoothstep(0.0, 0.35, r)).toVar()
      const rW: N = r.add(warp).toVar()

      // 1. Expanding primary impact wave starting at the car's touch point at t = 0 with entry speed.
      const impactR: N = float(1).sub(exp(t.mul(-1.75).mul(spd))).mul(maxSpan.mul(1.16)).add(t.mul(0.16).mul(spd)).toVar()
      const distFront: N = rW.sub(impactR).toVar()
      const entryMask: N = smoothstep(0.0, 0.05, t)
      const frontAlive: N = float(1).sub(smoothstep(maxSpan.mul(0.78), maxSpan.mul(1.32), impactR)).mul(live)

      // Outside the wave front: lingering vertical mirror surface of the departing world, swept cleanly away.
      const outsideMask: N = smoothstep(float(-0.08), float(0.14), distFront).mul(frontAlive).toVar()
      // Right on the expanding wave crest: dark refractive trough + sunlit Fresnel ridge + trailing capillary ripples.
      const crestBand: N = exp(distFront.mul(distFront).div(-0.0042)).mul(frontAlive).toVar()
      const troughBand: N = exp(distFront.sub(0.055).mul(distFront.sub(0.055)).div(-0.0068)).mul(frontAlive).toVar()
      const trailEnv: N = smoothstep(float(-0.46), float(-0.03), distFront).mul(float(1).sub(smoothstep(float(-0.05), float(0.03), distFront))).mul(frontAlive)
      const trailRipples: N = pow(max(sin(distFront.mul(30.0)).mul(0.5).add(0.5), 0.0001), 2.2).mul(trailEnv).toVar()

      // 2. Continuous outward-traveling swells behind the front so a 10 s hold stays vividly alive.
      // The center around the car and road ahead stays clear; swells strengthen smoothly toward the edges.
      const rimWeight: N = smoothstep(0.22, maxSpan.mul(0.78), r).toVar()
      const swell1Phase: N = rW.mul(7.6).sub(flowT.mul(2.35)).add(wA.mul(0.85))
      const swell1: N = sin(swell1Phase).toVar()
      const swell1Crest: N = pow(max(swell1.mul(0.5).add(0.5), 0.0001), 3.0).toVar()
      const swell2Phase: N = dot(p, vec2(0.39, 0.92)).mul(5.8).sub(flowT.mul(1.42)).add(wB.mul(0.75))
      const swell2: N = sin(swell2Phase).toVar()
      const swell2Crest: N = pow(max(swell2.mul(0.5).add(0.5), 0.0001), 3.2).toVar()
      const swell3Crest: N = mobile ? float(0) : pow(max(sin(dot(p, vec2(-0.84, 0.54)).mul(4.7).add(flowT.mul(0.87))).mul(0.5).add(0.5), 0.0001), 3.5)

      // Directional 2D wave-slope lighting gives the standing water real 3D liquid relief.
      const radialFace: N = smoothstep(-0.35, 0.95, dot(dir, this.uSun2d)).toVar()
      const slope2d: N = dir.mul(cos(swell1Phase).mul(0.65)).add(vec2(0.39, 0.92).mul(cos(swell2Phase).mul(0.35))).toVar()
      const sunFace: N = smoothstep(0.15, 0.95, dot(normalize(slope2d.add(vec2(0.001, 0.001))), this.uSun2d).mul(0.5).add(0.5)).toVar()

      // 3. Release peel: a thin luminous film peels outward from the car's point past the screen corners.
      const peelR: N = mix(float(0.08), maxSpan.mul(1.22), easeRel).toVar()
      const peelDelta: N = rW.sub(peelR).toVar()
      const stillCovered: N = select(rel.greaterThan(0.001), smoothstep(float(-0.07), float(0.11), peelDelta), float(1)).toVar()
      const peelFade: N = float(1).sub(smoothstep(0.68, 0.96, easeRel))
      const peelAngle: N = atan(p.y, p.x)
      const peelBreak: N = sin(peelAngle.mul(7.0).add(flowT.mul(2.1))).mul(0.24).add(sin(peelAngle.mul(13.0).sub(r.mul(9.0))).mul(0.16)).add(0.80)
      const peelLip: N = select(rel.greaterThan(0.001), exp(peelDelta.mul(peelDelta).div(-0.0046)).mul(peelFade).mul(peelBreak), float(0)).toVar()
      const globalFade: N = entryMask.mul(float(1).sub(smoothstep(0.84, 1.0, easeRel))).toVar()

      // World-derived liquid palette: departing sky outside the front, transitioning to destination sky and ring accents.
      const toShare: N = smoothstep(0.0, 2.0, t)
      const skyHue: N = mix(this.uFromSky, this.uToSky, toShare).toVar()
      const ringHue: N = mix(this.uFromColor, this.uToColor, toShare).toVar()
      const waterTint: N = mix(skyHue, ringHue, 0.38).toVar()

      // Outer meniscus film clinging gently to the frame edge during hold (and the calm state for reduced motion).
      const edgeFilm: N = smoothstep(maxSpan.mul(0.45), maxSpan.mul(0.96), rW).toVar()
      const activeSwells: N = swell1Crest.mul(0.48).add(swell2Crest.mul(0.32)).add(swell3Crest.mul(0.20)).mul(rimWeight).mul(live).toVar()
      const calmFilm: N = edgeFilm.mul(0.42).mul(calm)

      // Restrained exposed radiance: glassy departing mirror sheen, sculpted sunlit wave crest, delicate peeling rim.
      const crestLit: N = mix(waterTint.mul(0.38), mix(waterTint, this.uSunTint, 0.55), radialFace.mul(0.75).add(0.25))
      const frontSpec: N = crestLit.mul(crestBand.mul(0.88).add(trailRipples.mul(0.32)))
      const mirrorRipple: N = wA.mul(0.16).add(wB.mul(0.12)).add(0.82)
      const outsideSheen: N = mix(this.uFromSky, this.uFromColor, 0.35).mul(outsideMask.mul(0.18).mul(mirrorRipple))
      const holdWaves: N = waterTint.mul(activeSwells.mul(0.38).add(edgeFilm.mul(0.08)).add(calmFilm.mul(0.22)))
        .add(this.uSunTint.mul(activeSwells.mul(sunFace).mul(0.34)))
      const peelGlow: N = mix(this.uToColor, this.uSunTint, radialFace.mul(0.45).add(0.15)).mul(peelLip.mul(0.68))

      const preGain: N = clamp(frontSpec.add(outsideSheen).add(holdWaves).mul(stillCovered).add(peelGlow).mul(globalFade), vec3(0), vec3(2.0))
      const rgb: N = preGain.mul(this.uGain)
      // Refractive trough darkening on the wave crest and delicate translucent tint on the departing mirror film.
      const alpha: N = clamp(
        troughBand.mul(0.34).add(outsideMask.mul(0.30)).add(crestBand.mul(0.16))
          .add(edgeFilm.mul(0.14).add(activeSwells.mul(0.11)).add(calmFilm.mul(0.20)))
          .mul(stillCovered)
          .add(peelLip.mul(0.16))
          .mul(globalFade),
        0,
        0.54,
      )
      return vec4(rgb, alpha)
    })().toVar()

    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-crossing-pool'
    return mesh
  }

  /**
   * Look 3 (ORBIT): the sun, the departing world and the next world on their solar orbits
   * (`solarOrder` + `lobbyLook`). Forward starlight carries drive speed during long holds while
   * the destination world grows until its sky sweeps open across the view on release.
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
      const aa: N = float(0.012).div(max(rad, 0.04))
      const disc: N = float(1).sub(smoothstep(float(1).sub(aa), float(1).add(aa), rn)).toVar()

      // Soft Rayleigh / horizon halo just outside the sphere limb.
      const airDepth: N = airVec.w
      const halo: N = exp(max(rn.sub(0.96), 0).mul(-7.5)).mul(smoothstep(0.65, 1.0, rn)).mul(airDepth.mul(0.55).add(0.14)).toVar()
      const col: N = vec3(0).toVar()

      If(rn.lessThan(1.04), () => {
        const xy: N = q.div(max(rad, 0.0005))
        const zz: N = sqrt(max(float(1).sub(dot(xy, xy)), 0.0001))
        const n: N = normalize(vec3(xy.x, xy.y, zz)).toVar()

        // Rotate surface sample gently about planet's polar axis.
        const cs: N = cos(spin), ss: N = sin(spin)
        const p3: N = vec3(n.x.mul(cs).sub(n.z.mul(ss)), n.y, n.x.mul(ss).add(n.z.mul(cs))).toVar()
        const n1: N = fastNoise3(p3.mul(2.85).add(vec3(1.3, 0.7, 2.1))).toVar()
        const n2: N = isMobile ? float(0) : fastNoise3(p3.mul(6.4).add(vec3(5.2, 1.9, 3.7))).mul(0.45)
        const height: N = n1.add(n2).mul(0.5).add(0.5).toVar()

        // Land vs sea from lobbyLook.landShare; dry worlds like the Moon reveal dark basins/maria in low relief.
        const isDry: N = smoothstep(0.92, 0.99, surf.x)
        const wetLand: N = smoothstep(float(1).sub(surf.x).sub(0.12), float(1).sub(surf.x).add(0.12), height)
        const dryMaria: N = smoothstep(0.32, 0.58, height).mul(0.68).add(0.32)
        const landMask: N = mix(wetLand, dryMaria, isDry).toVar()
        const craterRing: N = float(1).sub(abs(n2).mul(0.25).mul(isDry))
        const detail: N = n1.mul(0.18).add(n2.mul(0.22)).add(0.92).mul(craterRing)
        const baseAlbedo: N = mix(seaCol, landCol, landMask).mul(detail).toVar()

        // Cloud layer from lobbyLook.cloud.
        const cloudNoise: N = fastNoise3(p3.mul(3.6).add(vec3(spin.mul(0.4), 4.1, 1.7))).mul(0.5).add(0.5)
        const cloudMask: N = smoothstep(float(1.05).sub(surf.y.mul(0.75)), float(1.12).sub(surf.y.mul(0.32)), cloudNoise).mul(surf.y)
        const albedo: N = mix(baseAlbedo, vec3(0.92, 0.94, 0.97), cloudMask).toVar()

        // Sunlit hemisphere + crisp terminator + soft ambient fill on the night side.
        const ndl: N = dot(n, sunDir3).toVar()
        const lit: N = smoothstep(-0.08, 0.24, ndl).mul(0.88).add(0.10).toVar()
        const diffuse: N = albedo.mul(lit)

        // Subtle ocean/ice specular glint facing sun + viewer.
        const halfVec: N = normalize(sunDir3.add(vec3(0, 0, 1)))
        const spec: N = pow(max(dot(n, halfVec), 0.0001), 28.0).mul(mix(float(0.65), surf.z, landMask)).mul(float(1).sub(cloudMask)).mul(max(ndl, 0)).mul(0.42)

        // Night-side volcanic lava or mire bioluminescence (lobbyLook.night).
        const darkSide: N = float(1).sub(smoothstep(-0.18, 0.12, ndl))
        const lavaVein: N = smoothstep(0.62, 0.85, height).mul(darkSide).mul(select(surf.w.greaterThan(0.5), float(1), float(0)))
        const nightGlow: N = mix(vec3(1.0, 0.34, 0.08), vec3(0.35, 0.85, 0.55), smoothstep(1.2, 1.8, surf.w)).mul(lavaVein).mul(0.55)

        // Atmospheric Fresnel limb scattering (lobbyLook.air & airDepth).
        const fresnel: N = pow(max(float(1).sub(clamp(n.z, 0, 1)), 0.0001), 2.6).toVar()
        const limbLight: N = airVec.xyz.mul(fresnel).mul(airDepth.mul(0.85).add(0.12)).mul(smoothstep(-0.35, 0.35, ndl).mul(0.85).add(0.15))

        col.assign(diffuse.add(this.uSunTint.mul(spec)).add(nightGlow).add(limbLight))
      })

      return { color: col, coverage: disc, rimGlow: airVec.xyz.mul(halo) }
    }

    const shaded: N = Fn(() => {
      const t: N = this.uTime
      const rel: N = this.uRelease
      const calm: N = this.uCalm
      const spd: N = this.uSpeed
      const live: N = float(1).sub(calm)
      const easeRel: N = rel.mul(rel).mul(float(3).sub(rel.mul(2))).toVar()
      const aspect: N = this.uViewMetrics.x

      // Aspect-corrected NDC coordinates (origin at screen center, y in [-1, 1] bottom-to-top on both backends).
      const ndc: N = attribute('position', 'vec3').xy.toVar()
      const p: N = vec2(ndc.x.mul(aspect), ndc.y).toVar()
      const carP: N = vec2(this.uCarNdc.x.mul(aspect), this.uCarNdc.y)
      const fromCar: N = length(p.sub(carP)).toVar()
      const maxSpan: N = max(aspect, float(1.15)).mul(1.45).toVar()

      // First 0.3 s opens smoothly outward from where the car touches the ring plane, at the car's speed.
      const openR: N = float(1).sub(exp(t.mul(-3.6).mul(spd))).mul(maxSpan.mul(1.35)).toVar()
      const entryOpen: N = float(1).sub(smoothstep(openR.sub(0.18), openR.add(0.14), fromCar)).mul(smoothstep(0.0, 0.08, t)).toVar()

      // Release sweep: the cosmic chart fades smoothly as the destination sky opens above the horizon.
      const relFade: N = float(1).sub(smoothstep(0.06, 0.68, easeRel)).toVar()
      const spaceFade: N = entryOpen.mul(relFade).toVar()

      // Keep the lower foreground road deck crisp and un-stippled while deepening the cosmic sky above the horizon.
      const skyLift: N = smoothstep(-0.74, 0.18, ndc.y).toVar()
      const edgeBias: N = smoothstep(0.15, maxSpan.mul(0.85), fromCar).mul(0.30).add(0.70)
      const veilAlpha: N = clamp(skyLift.mul(edgeBias).mul(0.68).mul(spaceFade), 0, 0.72).toVar()
      // Deep space tinted gently by both worlds' sky air rather than fixed blue/violet.
      const spaceTint: N = mix(this.uFromAir.xyz, this.uToAir.xyz, 0.5).mul(0.042).add(vec3(0.010, 0.013, 0.020)).toVar()

      // Crisp screen-scale pinpoint parallax starlight (never stretched into fuzzy bokeh dots near edges).
      const vanish: N = vec2(0.0, 0.16)
      const relP: N = p.sub(vanish).toVar()
      const starAng: N = atan(relP.y, relP.x)
      const starRad: N = max(length(relP), 0.04).toVar()
      const angBins: N = float(28.0 / Math.PI)
      const starLogR: N = sqrt(starRad).mul(14.0).sub(t.mul(0.82).mul(spd).mul(live))
      const starGrid: N = vec2(starAng.mul(angBins), starLogR).toVar()
      const cellId: N = floor(starGrid)
      const cellF: N = fract(starGrid).sub(0.5)
      const hash: N = fract(sin(dot(cellId, vec2(127.1, 311.7))).mul(43758.5453)).toVar()
      const hash2: N = fract(sin(dot(cellId, vec2(269.5, 183.3))).mul(43758.5453))
      const jitter: N = vec2(hash.sub(0.5).mul(0.58), hash2.sub(0.5).mul(0.58))
      const deltaCell: N = cellF.sub(jitter)
      // Convert angular and radial cell offsets back into true screen-space units for sharp 2 px pinpoints + subtle radial warp streak.
      const dScreenAng: N = deltaCell.x.mul(starRad).div(angBins)
      const dScreenRad: N = deltaCell.y.mul(sqrt(starRad)).div(7.0)
      const streakScale: N = mix(float(1.0), float(0.45), live)
      const starPin: N = exp(dScreenAng.mul(dScreenAng).mul(-24000.0).add(dScreenRad.mul(dScreenRad).mul(-24000.0).mul(streakScale)))
        .mul(smoothstep(0.56, 0.96, hash))
        .mul(smoothstep(0.08, 0.30, starRad))
        .mul(skyLift)
        .toVar()
      const starsLight: N = mix(vec3(0.88, 0.92, 1.0), this.uSunTint, hash2.mul(0.45)).mul(starPin.mul(0.75)).mul(spaceFade)

      // Orbital plane layout anchored around the Sun in upper-left.
      const sunPos: N = vec2(aspect.mul(-0.46), float(0.38)).toVar()
      const tiltCos: N = float(0.978)
      const tiltSin: N = float(-0.208)
      const orbitTiltY: N = float(0.38)
      const orbitBaseR: N = max(aspect, float(0.9)).mul(0.24).toVar()
      const orbitSpanR: N = max(aspect, float(0.9)).mul(0.82).toVar()

      // Transform pixel into tilted orbital-plane polar coordinates about the Sun.
      const ds: N = p.sub(sunPos).toVar()
      const rotOrb: N = vec2(ds.x.mul(tiltCos).sub(ds.y.mul(tiltSin)), ds.x.mul(tiltSin).add(ds.y.mul(tiltCos)))
      const ellR: N = length(vec2(rotOrb.x, rotOrb.y.div(orbitTiltY))).toVar()

      // Sun corona (pure soft exponential optics, zero hard disc cutout).
      const dSun: N = length(ds).toVar()
      const sunCore: N = exp(dSun.mul(dSun).mul(-460.0)).mul(1.55)
      const sunCorona: N = exp(dSun.mul(-9.5)).mul(0.52).add(exp(dSun.mul(-3.2)).mul(0.14))
      const sunLight: N = mix(this.uSunTint, vec3(1.0, 0.98, 0.92), clamp(sunCore, 0, 1)).mul(sunCore.add(sunCorona)).mul(spaceFade)

      // Keplerian solar orbit lines (using exact solarOrder lane count) + highlighted transfer lane.
      const laneCount: N = this.uOrbitLayout.w
      const laneCoord: N = ellR.sub(orbitBaseR).div(max(orbitSpanR, 0.1)).mul(laneCount).toVar()
      const inLanes: N = smoothstep(-0.08, 0.05, laneCoord).mul(float(1).sub(smoothstep(laneCount.sub(0.05), laneCount.add(0.08), laneCoord)))
      const toLine: N = abs(fract(laneCoord).sub(0.5))
      const orbitArc: N = exp(toLine.mul(toLine).mul(-1650.0)).mul(inLanes).mul(0.18)
      const toLaneR: N = orbitBaseR.add(this.uOrbitLayout.y.mul(orbitSpanR))
      const transferArc: N = exp(ellR.sub(toLaneR).mul(ellR.sub(toLaneR)).mul(-5200.0)).mul(0.28)
      const orbitLines: N = mix(this.uFromColor, this.uToColor, 0.6).mul(orbitArc.add(transferArc)).mul(skyLift.mul(0.75).add(0.25)).mul(spaceFade)

      // Neighbor planets on their real solarOrder lanes (subtle sunlit context dots).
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
        const nbRad: N = nb.z.mul(0.018)
        const nbDot: N = exp(nbDist.mul(nbDist).div(max(nbRad.mul(nbRad), 0.0001)).mul(-2.2)).mul(nb.w)
        neighborLight.addAssign(this.uNeighborColors[i].mul(nbDot.mul(0.82)).mul(spaceFade))
      }

      // Travel progress: noticeable motion within 0.4 s, keeps gliding smoothly through 12 s without looping.
      const approach: N = float(1).sub(exp(t.mul(-0.85).mul(spd))).mul(0.78).add(min(t.mul(0.018).mul(spd), 0.22)).mul(live).add(calm.mul(0.55)).toVar()

      // Departing world (e.g. Alpine): starts left of center and recedes gently along its orbit.
      const fromPos: N = vec2(
        aspect.mul(mix(float(-0.32), float(-0.48), approach)),
        mix(float(-0.04), float(-0.14), approach),
      ).toVar()
      const fromRad: N = this.uBodySizes.x.mul(mix(float(0.165), float(0.11), approach)).mul(float(1).sub(easeRel.mul(0.30))).toVar()
      const fromSunDir: N = normalize(vec3(sunPos.sub(fromPos), float(0.55)))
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

      // Lunar sub-orbit arc around departing planet when hopping between planet and its moon (e.g. Alpine -> Moon).
      const dFrom: N = p.sub(fromPos)
      const lunarR: N = length(vec2(dFrom.x, dFrom.y.div(0.42)))
      const lunarArc: N = exp(lunarR.sub(fromRad.mul(2.45)).mul(lunarR.sub(fromRad.mul(2.45))).mul(-3200.0))
        .mul(this.uOrbitLayout.z).mul(0.24).mul(spaceFade)

      // Destination world (e.g. Moon): rises ahead above the car, grows smoothly during hold,
      // and on release opens into an expanding atmospheric horizon arc over the real destination sky.
      const toBasePos: N = vec2(
        aspect.mul(mix(float(0.24), float(0.04), approach)),
        mix(float(0.24), float(0.18), approach),
      )
      const toPos: N = mix(toBasePos, vec2(0.0, 0.14), easeRel).toVar()
      const toHoldRad: N = mix(float(0.135), float(0.32), approach).mul(mix(float(0.88), float(1.12), clamp(this.uBodySizes.y, 0.4, 1.2))).toVar()
      const toRad: N = mix(toHoldRad, maxSpan.mul(1.12), easeRel).toVar()
      const toSunDir: N = normalize(vec3(sunPos.sub(toPos), float(0.62)))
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

      // Subtle transfer spark gliding along the straight-curved path from departing to destination world.
      const segVec: N = toPos.sub(fromPos).toVar()
      const segLenSq: N = max(dot(segVec, segVec), 0.01)
      const projT: N = clamp(dot(p.sub(fromPos), segVec).div(segLenSq), 0, 1).toVar()
      const curveLift: N = sin(projT.mul(Math.PI)).mul(0.10)
      const pathPt: N = fromPos.add(segVec.mul(projT)).add(vec2(0, curveLift))
      const pathDist: N = length(p.sub(pathPt))
      const pathFade: N = smoothstep(0.12, 0.25, projT).mul(float(1).sub(smoothstep(0.75, 0.88, projT)))
      const sparkPhase: N = fract(t.mul(0.65).mul(spd).mul(live).add(0.35))
      const sparkPulse: N = exp(projT.sub(sparkPhase).mul(projT.sub(sparkPhase)).mul(-42.0))
      const transferGlow: N = mix(this.uFromColor, this.uToColor, projT)
        .mul(exp(pathDist.mul(pathDist).mul(-6500.0)).mul(float(0.14).add(sparkPulse.mul(0.45))).mul(pathFade).mul(spaceFade))

      // During release, the solid globe dissolves quickly into light while a thin constant-width sky horizon sweeps outward.
      const dToScreen: N = length(p.sub(toPos)).toVar()
      const relDiscFade: N = float(1).sub(smoothstep(0.0, 0.44, easeRel)).toVar()
      const relRimDelta: N = dToScreen.sub(toRad).toVar()
      const skyLimbSweep: N = select(
        rel.greaterThan(0.001),
        exp(relRimDelta.mul(relRimDelta).div(-0.0052)).mul(float(1).sub(smoothstep(0.45, 0.84, easeRel))).mul(skyLift),
        float(0),
      ).toVar()

      const toCover: N = toGlobe.coverage.mul(entryOpen).mul(relDiscFade).toVar()
      const fromCover: N = fromGlobe.coverage.mul(spaceFade).mul(float(1).sub(toCover)).toVar()

      const bgColor: N = spaceTint.mul(veilAlpha).add(starsLight).add(sunLight).add(orbitLines).add(this.uToColor.mul(lunarArc)).add(transferGlow).add(neighborLight)
      const withFrom: N = mix(bgColor, fromGlobe.color, fromCover).add(fromGlobe.rimGlow.mul(spaceFade))
      const withTo: N = mix(withFrom, toGlobe.color, toCover).add(toGlobe.rimGlow.mul(entryOpen).mul(relDiscFade))
      const limbTint: N = mix(this.uToColor, this.uToAir.xyz, clamp(this.uToAir.w, 0.25, 1.0))
      const limbLight: N = limbTint.mul(skyLimbSweep.mul(0.42))

      const preGain: N = clamp(withTo.add(limbLight), vec3(0), vec3(2.2))
      const rgb: N = preGain.mul(this.uGain)
      const alpha: N = clamp(max(veilAlpha, max(fromCover.mul(0.90), toCover.mul(0.88))).add(skyLimbSweep.mul(0.16)), 0, 0.90)
      return vec4(rgb, alpha)
    })().toVar()

    m.colorNode = shaded.xyz
    m.opacityNode = shaded.w
    const mesh = new THREE.Mesh(geo, m)
    mesh.name = 'world-arch-crossing-orbit'
    return mesh
  }

  /** Called when the vehicle passes the arch plane and the held view covers the screen. */
  begin(info: CrossingStartInfo): void {
    this.hide()
    const mode = this.selectedMode
    if (mode === 0) return
    const mesh = this.ensureMesh(mode)
    if (!mesh) return
    this.mode = mode
    this.active = true
    this.elapsed = 0
    this.releasing = false

    accentColor(info.fromRecipe, info.fromLook, this.uFromColor.value)
    accentColor(info.toRecipe, info.fromLook, this.uToColor.value)
    const speedRaw = typeof info.speed === 'number' && Number.isFinite(info.speed) ? info.speed : 16
    this.uSpeed.value = Math.max(0.55, Math.min(2.0, speedRaw / 16))

    // Populate recipe-derived sky, surface, and solar-system layout uniforms from `solarOrder` + `lobbyLook`.
    const sys = resolveOrbitSystem(info.fromRecipe, info.toRecipe)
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

    this.uTime.value = 0
    this.uRelease.value = 0
    this.uCalm.value = this.isReducedMotion() ? 1 : 0
    mesh.visible = true
  }

  /** Called when `WorldArch.fill(false)` starts the 0.6 s dissolve (or clears immediately on `atOnce`). */
  release(atOnce: boolean): void {
    if (!this.active) return
    if (atOnce) { this.hide(); return }
    this.releasing = true
  }

  /** Sample live scene sun direction and tint (lightweight CPU read once per frame while crossing). */
  private syncSceneLight(camera: THREE.PerspectiveCamera): void {
    const sun = this.scene.children.find(o => (o as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight | undefined
    if (!sun) return
    this.tmpColor.copy(sun.color)
    const maxC = Math.max(this.tmpColor.r, this.tmpColor.g, this.tmpColor.b, 0.001)
    this.uSunTint.value.copy(this.tmpColor).multiplyScalar(1 / maxC).lerp(new THREE.Color(1, 0.98, 0.92), 0.35)
    this.sunView.copy(sun.position).sub(sun.target.position).normalize().transformDirection(this.invView)
    const flat = Math.hypot(this.sunView.x, this.sunView.y) || 1
    this.uSun2d.value.set(this.sunView.x / flat, this.sunView.y / flat)
    void camera
  }

  /** Each frame while filling or handing back. Never extends `release` or blocks hand-back. */
  update(
    camera: THREE.PerspectiveCamera,
    dt: number,
    holdDepth: number,
    exposure: number,
    dissolve: number,
    carWorldPos?: THREE.Vector3,
  ): void {
    if (!this.active || this.mode === 0) return
    const mesh = this.meshes.get(this.mode)
    if (!mesh) return
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 0
    this.elapsed += step
    const rel = this.releasing ? Math.min(1, Math.max(0, dissolve)) : 0
    if (this.releasing && rel >= 0.999) { this.hide(); return }

    this.uTime.value = this.elapsed
    this.uRelease.value = rel
    this.uCalm.value = this.isReducedMotion() ? 1 : 0

    const safeHold = Math.max(6, Number.isFinite(holdDepth) && holdDepth > 0 ? holdDepth : 20)
    this.uHoldDepth.value = safeHold
    const tanHalfFov = Math.tan((camera.fov * Math.PI) / 360)
    const aspect = Number.isFinite(camera.aspect) && camera.aspect > 0.1 ? camera.aspect : 16 / 9
    const nearZ = Math.max(0.75, camera.near + 0.5)
    const farZ = Math.max(nearZ + 2, safeHold - 0.55)

    const expSafe = Number.isFinite(exposure) && exposure > 0.05 ? exposure : 0.3
    // Attenuate slightly when night exposure rises so glow stays rich in darkness and never burns out.
    const nightTrim = 0.66 + 0.34 * Math.max(0, Math.min(1, (0.65 - expSafe) / 0.35))
    this.uGain.value = nightTrim / Math.max(expSafe, 0.08)

    camera.updateMatrixWorld()
    this.invView.copy(camera.matrixWorld).invert()
    this.syncSceneLight(camera)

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

    // Keep WRAP ribbons spanning from in front of the car to just behind it so hills never slice them on release.
    const wrapFarZ = Math.min(farZ, Math.max(nearZ + 2.5, -this.carView.z + 2.4))
    this.uViewMetrics.value.set(aspect, tanHalfFov, nearZ, wrapFarZ)

    mesh.visible = true
  }

  hide(): void {
    this.active = false
    this.releasing = false
    this.mode = 0
    for (const mesh of this.meshes.values()) mesh.visible = false
  }

  dispose(): void {
    this.hide()
    for (const mesh of this.meshes.values()) {
      mesh.removeFromParent()
      mesh.geometry.dispose()
      ;(mesh.material as THREE.Material).dispose()
    }
    this.meshes.clear()
  }
}
