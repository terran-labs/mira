/**
 * The look of one vehicle arrival (Materialize.ts owns the timing and the particles).
 *
 * The owner, 16 November 2026: "put a little more work into the glowing cloud when vehicles
 * swap or materialize. It's pretty weak at the moment." Everything here is generated in the
 * shaders from a sphere, a terrain patch, an open cylinder and the vehicle's own meshes: no textures.
 *
 *  - Volume. A sphere drawn as a thick glowing cloud: two layers of noise streaming inward
 *    toward the centre, densest where the line of sight through the sphere is longest, with a
 *    white-hot core that grows as it gathers. On release it flings out into a thin shell of
 *    light and thins away.
 *  - Ground. A patch on the surface under it: a pool of the cloud's light while it gathers, and
 *    on release a bright ring that runs outward, the shock of the let-go.
 *  - Beam. A narrow ripple of light travels down the column and across the hull. The
 *    column grows taller from far away without widening.
 *  - Silhouette. The vehicle's own meshes, drawn again as a Prismatic White-Ice Grid hologram:
 *    a translucent ice-blue core with a drifting 3D world-space lattice and bright Fresnel edge
 *    that resolves into the real vehicle from the bottom up during the hold, edged by crisp scan lines.
 *  - The player's colours throughout: body colour in the cloud's depth, accent at its glow.
 *
 * Normal blending with HDR colour rather than additive: additive light washes out to nothing
 * over a sunlit desert, while a bright colour drawn over the scene reads at noon and glows at
 * night (hotExposureNode keeps it from bleaching under the night exposure). Reduced motion
 * slows the streaming, fades the silhouette in instead of sweeping it, and holds the ring
 * still. Graphics level 0 uses one noise octave and a coarser sphere.
 */
import * as T from 'three/webgpu'
import type {Terrain} from '../../world/Terrain'
import type { GroundPatch } from '../../world/terrain/groundPatch'
import {Fn,If,abs,clamp,dot,exp,float,fract,fwidth,mix,modelScale,normalView,normalViewGeometry,positionLocal,positionViewDirection,positionWorld,renderGroup,sin,smoothstep,time,uniform,uv,vec2,vec3,vec4} from 'three/tsl'
import { fastFractal3 } from './fastFractal'
import {hotExposureNode} from '../skins/hotExposure'
import {luminousEnergyNode, pickEnergyTint} from './energyTint'
import {fxLuminousEnergy} from '../../../shared/previewParams'
import {vehicleNightAmount} from '../skins/nightReadability'
import {skyExposure} from '../../world/sky/skyParams'
import { retire } from '../../core/retire'
import { columnRadius, columnDayGain, materializeBeamDown, materializeColumnDay, materializeScanIn, materializeXray, materializeXrayGlow, materializeXrayGrid, solidifyProgress, xrayScanInProgress } from './materializeParams'
import { registerAcrossWater, unregisterAcrossWater } from '../../world/water/acrossSurface'

// TSL nodes are dynamically typed; sprites.ts uses the same alias.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any

const hermite = (x: N, e0: number | N, invSpan: number): T.Node<'float'> => {
  const t = clamp(e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan), 0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: N, e1: number | N, invSpan: number): T.Node<'float'> =>
  float(1).sub(hermite(x, e1, invSpan))

/** Seconds the release (shock ring, flung shell, silhouette fade) takes. */
export const RELEASE_SECONDS = .9
/** Share of a departure spent undoing the release before it undoes the gather. */
const DEPART_RELEASE = .3
/** Seconds a cancelled arrival takes to fade. */
const CANCEL_SECONDS = .25
/** Beyond about 1 / FAR_SCALE metres (at size 1) the cloud grows and the column gets taller. */
const FAR_SCALE = 1 / 25
/**
 * Metres outside the column's wall over which it clears for a lens coming close (#831). The column
 * stands on the vehicle's own axis, and a driver's eye can be inside it: the Buggy's is on the axis
 * and Rey's 14 cm from it. Seen from inside, its two-sided wall is an opaque sheet of light on
 * every side: the world washed out in Ride view through the hold and vanished at the release.
 */
const COLUMN_LENS_GAP = .15, COLUMN_LENS_CLEAR = .85
/**
 * How much of the light column a lens `d` metres from its axis sees: none within its wall and just
 * outside it, all of it from COLUMN_LENS_CLEAR metres beyond the wall.
 */
export function columnShare(d: number, radius: number): number {
  return Number.isFinite(d) ? ease((d - radius - COLUMN_LENS_GAP) / (COLUMN_LENS_CLEAR - COLUMN_LENS_GAP)) : 1
}
/** At most this many of the vehicle's meshes are drawn again as the silhouette. */
const MAX_GHOSTS = 32
const FLASH_SEGMENTS = 12
const STRIDE = FLASH_SEGMENTS + 1
const lifts = new Float32Array(STRIDE * STRIDE)

/** Both grids cut the same diagonal. The largest difference between their planes
 * occurs at a fine vertex. Raise only the corners supporting a protruding point.
 * Preserve the same small clearance above each crest as on level ground. */
function fitGround(heights: Float32Array, terrain: Terrain, left: number, back: number,
  pitch: number, rows: number, divisions: number): void {
  const step = pitch / divisions
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= FLASH_SEGMENTS; i++) {
    heights[j * STRIDE + i] = terrain.renderHeightAt!(left + i * pitch, back + j * pitch)
  }
  lifts.fill(0)
  for (let j = 0; j <= rows * divisions; j++) {
    const row = Math.min(rows - 1, Math.floor(j / divisions)), v = j / divisions - row
    for (let i = 0; i <= FLASH_SEGMENTS * divisions; i++) {
      const col = Math.min(FLASH_SEGMENTS - 1, Math.floor(i / divisions)), u = i / divisions - col
      if ((u === 0 || u === 1) && (v === 0 || v === 1)) continue
      const k = row * STRIDE + col
      const low = u + v <= 1
      const a = low ? k : k + STRIDE + 1, b = k + 1, c = k + STRIDE
      const wa = Math.abs(1 - u - v), wb = low ? u : 1 - v, wc = low ? v : 1 - u
      const plane = wa * heights[a] + wb * heights[b] + wc * heights[c]
      const rise = terrain.renderHeightAt!(left + i * step, back + j * step) - plane
      if (rise <= 0) continue
      if (wa) lifts[a] = Math.max(lifts[a], rise)
      if (wb) lifts[b] = Math.max(lifts[b], rise)
      if (wc) lifts[c] = Math.max(lifts[c], rise)
    }
  }
  for (let i = 0; i < (rows + 1) * STRIDE; i++) heights[i] += lifts[i]
}
const ghostBox = new T.Box3()
const ghostPartBox = new T.Box3()
const ghostOrigin = new T.Vector3()

let lastDaylightScene: T.Scene | null = null
let lastDaylightFrame = -1
let lastDaylightValue = 1
const sharedDaylight: N = uniform(1).setGroup(renderGroup).onRenderUpdate(frame => {
  const scene = frame.scene as T.Scene
  const fid = frame.frameId ?? -1
  if (scene === lastDaylightScene && fid >= 0 && fid === lastDaylightFrame) return lastDaylightValue
  lastDaylightScene = scene
  lastDaylightFrame = fid
  lastDaylightValue = 1 - vehicleNightAmount(scene)
  return lastDaylightValue
})

/**
 * 1 in daylight, 0 at night. By day the cloud is deeper coloured and more opaque, since glow
 * does not read against a bright sky; at night it glows.
 */
const daylight = (): N => sharedDaylight
/** `materialize.columnDay`, and what it multiplies the column's colour by in full daylight at this frame's exposure (#1029). */
const sharedColumnDay: N = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Math.max(0, Number(materializeColumnDay.value) || 0))
const sharedColumnDayGain: N = uniform(1).setGroup(renderGroup).onRenderUpdate(frame => columnDayGain(frame.renderer?.toneMappingExposure ?? skyExposure.value))
const sharedXrayGlow: N = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Number(materializeXrayGlow.value))
const sharedXrayGrid: N = uniform(1).setGroup(renderGroup).onRenderUpdate(() => Number(materializeXrayGrid.value))

/** Smoothstep easing, 0 to 1. */
const ease = (x: number) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t) }

interface Uniforms {
  /** Gathering, 0 at the start of the hold to 1 at its end. */
  progress: N
  /** 0 until release, then 0 to 1 over RELEASE_SECONDS. */
  release: N
  /** Overall brightness: the intensity slider, and the cancel fade. */
  strength: N
  accent: N
  body: N
  /** 1, or a quarter for reduced motion. */
  motion: N
  /** Silhouette Pass 2 solidification scan line height (world y). */
  front: N
  /** Silhouette Pass 1 X-ray scan-in: x = scan plane world y, y = direction (+1 beam-down, -1 rise, 0 inactive, #538). */
  xrayFront: N
  /** 0 close up to 1 from about 60 m: how much the beam uses its long-range daytime look. */
  far: N
  /** 1, easing to 0 as the camera enters the light column (columnShare). */
  column: N
  /** World height of the ripple, its signed strength, hull bottom and top. */
  scan: N
  flashStrength: N
  /** 1 octave on Medium/Mobile/Low/Minimal, 2 octaves + churn layer on Desktop High+. */
  octaves: N
}

export interface ArrivalState {
  progress: number
  release: number
  strength: number
  motion: number
  front: number
  xrayFront: T.Vector2
  far: number
  column: number
  scan: T.Vector4
  flashStrength: number
  octaves: number
  accent: T.Color
  body: T.Color
}

const DEFAULT_SCAN = new T.Vector4(0, 0, 0, 0)
const DEFAULT_ACCENT = new T.Color(.5, .85, 1)
const DEFAULT_BODY = new T.Color(.2, .4, .8)
const DEFAULT_XRAY_FRONT = new T.Vector2(0, 0)

function flashMaterial(u: Uniforms): T.MeshBasicNodeMaterial {
  const m = new T.MeshBasicNodeMaterial({name: 'arrival-flash', transparent: true, blending: T.AdditiveBlending, depthWrite: false})
  m.fog = false
  m.colorNode = u.accent.mul(hotExposureNode()).mul(float(1).add(luminousEnergyNode().mul(0.25)))
  const flashP = uv().mul(2).sub(1)
  const flashOp: N = Fn(() => {
    const out = float(0).toVar()
    const r2 = flashP.lengthSq().toVar()
    // Skip sqrt and smoothstep on the 21.5% transparent outer corners (r >= 1).
    If(r2.lessThan(1.0), () => {
      const f = invHermite(r2.sqrt(), 0, 1).toVar()
      out.assign(f.mul(f).mul(u.flashStrength))
    })
    return out
  })()
  m.opacityNode = flashOp
  return m
}

/**
 * Shared shader materials for a pool of ArrivalLooks. Every mesh tags `userData.arrival` with its
 * own ArrivalState so all pooled looks compile one set of shaders instead of four identical copies.
 */
export class ArrivalMaterials {
  private readonly u: Uniforms
  readonly volume: T.MeshBasicNodeMaterial
  readonly ground: T.MeshBasicNodeMaterial
  readonly flash: T.MeshBasicNodeMaterial
  readonly beam: T.MeshBasicNodeMaterial
  readonly ghost: T.MeshBasicNodeMaterial
  private readonly releaseGhost: () => void
  constructor() {
    const read = (object: T.Object3D | null | undefined) => object?.userData?.arrival as ArrivalState | undefined
    this.u = {
      progress: uniform(0).onObjectUpdate(({ object }) => read(object)?.progress ?? 0),
      release: uniform(0).onObjectUpdate(({ object }) => read(object)?.release ?? 0),
      strength: uniform(1).onObjectUpdate(({ object }) => read(object)?.strength ?? 1),
      motion: uniform(1).onObjectUpdate(({ object }) => read(object)?.motion ?? 1),
      front: uniform(0).onObjectUpdate(({ object }) => read(object)?.front ?? 0),
      xrayFront: uniform(DEFAULT_XRAY_FRONT).onObjectUpdate(({ object }) => read(object)?.xrayFront ?? DEFAULT_XRAY_FRONT),
      far: uniform(0).onObjectUpdate(({ object }) => read(object)?.far ?? 0),
      scan: uniform(DEFAULT_SCAN).onObjectUpdate(({ object }) => read(object)?.scan ?? DEFAULT_SCAN),
      column: uniform(1).onObjectUpdate(({ object }) => read(object)?.column ?? 1),
      flashStrength: uniform(0).onObjectUpdate(({ object }) => read(object)?.flashStrength ?? 0),
      octaves: uniform(1).onObjectUpdate(({ object }) => read(object)?.octaves ?? 1),
      accent: uniform(DEFAULT_ACCENT).onObjectUpdate(({ object }) => read(object)?.accent ?? DEFAULT_ACCENT),
      body: uniform(DEFAULT_BODY).onObjectUpdate(({ object }) => read(object)?.body ?? DEFAULT_BODY),
    }
    this.volume = volumeMaterial(this.u)
    this.ground = groundMaterial(this.u)
    this.flash = flashMaterial(this.u)
    this.beam = beamMaterial(this.u)
    this.ghost = ghostMaterial(this.u)
    // Ghosts mount as children of arriving vehicles. If a vehicle disposes mid-arrival
    // (such as a rapid remote switch), external material.dispose() walks must not evict
    // the shared arrival-ghost pipelines from Three's renderer cache (#408).
    this.ghost.userData.sharedArrivalMaterial = true
    this.releaseGhost = this.ghost.dispose.bind(this.ghost)
    this.ghost.dispose = () => {}
  }
  volumeFor(_octaves: number): T.MeshBasicNodeMaterial {
    return this.volume
  }
  dispose(): void {
    this.volume.dispose()
    this.ground.dispose()
    this.flash.dispose()
    this.beam.dispose()
    this.releaseGhost()
  }
}

/** Copy a silhouette layout without owning the vehicle's geometry or instance buffers. */
export function arrivalSilhouette(mesh: T.Mesh, material: T.Material): T.Mesh {
  if (mesh instanceof T.InstancedMesh) {
    const copy = new T.InstancedMesh(mesh.geometry, material, mesh.count)
    copy.instanceMatrix = mesh.instanceMatrix
    // instanceMatrix belongs to the live vehicle mesh; only fire Object3D#dispose on the ghost.
    copy.dispose = T.Object3D.prototype.dispose
    return copy
  }
  return new T.Mesh(mesh.geometry, material)
}

/** The local ride look can swap the draw material; scans still use the authored surface. */
export const rideAuthoredMaterials = new WeakMap<T.Mesh, T.Material | T.Material[]>()

function volumeMaterial(u: Uniforms): T.MeshBasicNodeMaterial {
  const m = new T.MeshBasicNodeMaterial({name: 'arrival-volume', transparent: true, depthWrite: false})
  m.fog = false
  const dir = positionLocal.normalize().toVar()
  const t: N = time.mul(u.motion).toVar()
  // A feature at q appears at q - dir * t: the pattern streams in toward the centre.
  // A lumpy outline: the sphere's surface heaves with slow noise, so its edge is never a circle.
  m.positionNode = positionLocal.mul(fastFractal3(dir.mul(1.6).add(vec3(0, t.mul(.35), 0)), 1, 2, .5).mul(.28).add(1))
  // Facing the viewer straight on, the sight line crosses the whole sphere: thick. At the rim, thin.
  const facing: N = abs(dot(normalView, positionViewDirection)).toVar()
  const live = float(1).sub(u.release).toVar()
  const live2 = live.mul(live).toVar()
  const day = daylight()
  const pBase = u.progress.max(0).toVar()
  // Hoist uniform-per-draw exposure, release powers, and day-mix factors to vertex varyings.
  const vVolA: N = vec4(
    u.progress.mul(.75).add(.25).mul(live2.mul(live)),
    pBase.mul(pBase.sqrt()).mul(live),
    u.release.greaterThan(0).select(live2, 0),
    day,
  ).toVarying('vArrVolA')
  const vVolGain: N = u.strength.mul(hotExposureNode()).mul(float(1).add(luminousEnergyNode().mul(0.25))).toVarying('vArrVolGain')
  // Merge cloud/churn, core, shell, and tint into one strength-guarded Fn so faded arrival volumes skip all noise and pow work.
  const volOut: N = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(u.strength.greaterThan(0.001), () => {
      const cloud = float(0).toVar()
      const churn = float(0).toVar()
      const needCloud = vVolA.x.greaterThan(0.001).and(facing.greaterThan(0.05))
      const needChurn = needCloud.or(vVolA.z.greaterThan(0.001)).or(vVolA.y.greaterThan(0.001).and(facing.greaterThan(0.25)))
      If(needChurn, () => {
        const inflow = float(0).toVar()
        const sampleAt = positionLocal.mul(.95).add(dir.mul(t.mul(.7))).toVar()
        // One octave + derived churn below Desktop High; full 2-octave inflow + churn at level 2.
        If(u.octaves.greaterThan(1.5), () => {
          If(needCloud, () => {
            inflow.assign(fastFractal3(sampleAt, 2, 2, .5))
          })
          churn.assign(fastFractal3(positionLocal.mul(1.9).add(vec3(t.mul(.3), t.mul(-.9), t.mul(.5))), 1, 2, .5))
        }).Else(() => {
          inflow.assign(fastFractal3(sampleAt, 1, 2, .5))
          churn.assign(inflow.mul(.6))
        })
        If(needCloud, () => {
          // Soft all the way to the rim, so it reads as a cloud and not a ball.
          // A steady fill the noise only shades, so it reads as one cloud rather than separate blots.
          const cIn = inflow.mul(.75).add(churn.mul(.35)).toVar()
          const cH = float(0).toVar()
          If(cIn.greaterThan(-.5), () => {
            If(cIn.lessThan(.5), () => { cH.assign(hermite(cIn, -.5, 1)) }).Else(() => { cH.assign(1) })
          })
          const fH = float(1).toVar()
          If(facing.lessThan(.85), () => { fH.assign(hermite(facing, .05, 1.25)) })
          const density = mix(float(.45), float(1), cH).mul(fH)
          cloud.assign(density.mul(vVolA.x))
        })
      })
      // Skip 7th-power core on outer rim (0.25^7 < 1e-4) and shell pow(2.5) during the gather phase (release == 0).
      const core = float(0).toVar()
      If(facing.greaterThan(0.25).and(vVolA.y.greaterThan(0.001)), () => {
        const f2 = facing.mul(facing).toVar(), f4 = f2.mul(f2)
        core.assign(f4.mul(f2).mul(facing).mul(vVolA.y))
      })
      const shell = float(0).toVar()
      If(vVolA.z.greaterThan(0.001), () => {
        const sf = float(1).sub(facing).max(0).toVar()
        shell.assign(sf.mul(sf).mul(sf.sqrt()).mul(vVolA.z))
      })
      // Mostly the accent; the body colour only shades the deeper folds (churn > 0.1).
      const tint = vec3(u.accent).toVar()
      If(churn.greaterThan(0.1), () => {
        const chW = float(.45).toVar()
        If(churn.lessThan(.7), () => { chW.assign(hermite(churn, .1, 1 / .6).mul(.45)) })
        tint.assign(mix(u.accent, u.body, chW))
      })
      const d = vVolA.w
      out.xyz.assign(tint.mul(cloud.mul(float(1.1).sub(d.mul(.3))).add(float(.35).sub(d.mul(.05)))).add(vec3(1, 1, 1).mul(core.mul(float(1.8).sub(d.mul(.6))))).add(u.accent.mul(shell.mul(2.5))).mul(vVolGain))
      out.w.assign(clamp(cloud.mul(d.mul(1.1).add(1.5)).add(core.mul(.7)).add(shell.mul(.9)), 0, 1).mul(clamp(u.strength, 0, 1)))
    })
    return out
  })().toVar()
  m.colorNode = volOut.xyz
  m.opacityNode = volOut.w
  return m
}

function groundMaterial(u: Uniforms): T.MeshBasicNodeMaterial {
  const m = new T.MeshBasicNodeMaterial({name: 'arrival-ground', transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2})
  m.fog = false
  const p = uv().mul(2).sub(1).mul(10 / 7).toVar() // 7 m pool on the 10 m flash patch
  const rSq = p.lengthSq()
  const live = float(1).sub(u.release)
  const livePos = live.max(0).toVar(), liveSqrt = livePos.sqrt().toVar()
  const day = daylight()
  // Hoist per-draw pool/ring gains, reach, and exposure to vertex varyings.
  const vGndA: N = vec4(
    u.progress.mul(.8).add(.2).mul(liveSqrt),
    u.release.greaterThan(0).select(livePos.mul(liveSqrt), 0),
    mix(float(.5), u.release.mul(1.05), u.motion.sub(.25).mul(1 / .75).clamp(0, 1)),
    day,
  ).toVarying('vArrGndA')
  const vGndGain: N = u.strength.mul(hotExposureNode()).mul(float(1).add(luminousEnergyNode().mul(0.25))).toVarying('vArrGndGain')
  // Skip sqrt, pow(1.6), and release ring exp() on the 21.5% outer corners (r >= 1), during gather, and when faded out.
  const gndOut: N = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const r2 = rSq.toVar()
    If(r2.lessThan(1.0).and(u.strength.greaterThan(0.001)), () => {
      const r = r2.sqrt().toVar()
      const pool = float(1).sub(r).clamp(1e-5, 1).pow(1.6).mul(vGndA.x).toVar()
      const ring = float(0).toVar()
      If(vGndA.y.greaterThan(0.001), () => {
        const dr = r.sub(vGndA.z).mul(20).toVar()
        If(dr.abs().lessThan(4.0), () => {
          ring.assign(exp(dr.mul(dr).negate()).mul(vGndA.y))
        })
      })
      // A small moving contact ring hands the descending pulse off to the wider release wave.
      const contact = r.sub(mix(float(.08), float(.32), u.progress)).mul(48).toVar()
      const spread = vGndA.x.mul(u.motion.greaterThan(.5).select(1, 0)).mul(livePos)
      ring.addAssign(exp(contact.mul(contact).negate()).mul(spread).mul(.74))
      const d = vGndA.w
      const edgeFade = float(1).toVar()
      If(r.greaterThan(.95), () => { edgeFade.assign(invHermite(r, .95, 20)) })
      out.xyz.assign(u.accent.mul(pool.mul(float(1.6).sub(d.mul(.7)))).add(mix(u.accent, vec3(1, 1, 1), .35).mul(ring.mul(4))).mul(vGndGain))
      out.w.assign(clamp(pool.mul(d.mul(.5).add(.7)).add(ring), 0, 1).mul(edgeFade).mul(clamp(u.strength, 0, 1)))
    })
    return out
  })().toVar()
  m.colorNode = gndOut.xyz
  m.opacityNode = gndOut.w
  return m
}

/** A common world-space ripple keeps the cyan seam continuous across separate hull parts. */
function rippleHeight(u: Uniforms): N {
  const phase = positionWorld.x.mul(5).add(positionWorld.z.mul(3)).add(u.progress.mul(28))
  return positionWorld.y.add(sin(phase).mul(.035).mul(u.scan.y.abs())).toVar()
}

function beamMaterial(u: Uniforms): T.MeshBasicNodeMaterial {
  const m = new T.MeshBasicNodeMaterial({name: 'arrival-beam', transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true})
  m.fog = false
  const live = float(1).sub(u.release)
  const flash = u.release.greaterThan(0).select(live.mul(1.6), 0)
  const gain = vec4(
    u.column.mul(live).mul(u.progress.mul(.6).add(.15).add(flash)),
    daylight().mul(u.far),
    u.strength.mul(hotExposureNode()).mul(float(1).add(luminousEnergyNode().mul(.25)))
      .mul(float(1).add(daylight().mul(sharedColumnDayGain.sub(1)))),
    daylight().mul(sharedColumnDay),
  ).toVarying('vArrBeam')
  // Mira's logo reveal has a hot seam, broken lines behind it and a soft outer glow.
  // Filter out subpixel lines before the column becomes a distant beacon.
  const y = rippleHeight(u)
  const delta = y.sub(u.scan.x).mul(u.scan.y.sign()).toVar()
  const pixel = fwidth(y).toVar()
  const detail = float(1).sub(smoothstep(.025, .09, pixel))
  const wake = smoothstep(-.05, .05, delta).mul(float(1).sub(smoothstep(.05, .85, delta)))
  const bands = sin(delta.mul(43).add(positionWorld.x.mul(2))).mul(.5).add(.5)
  const seam = float(1).sub(smoothstep(.015, pixel.add(.095), delta.abs()))
  const pulse = seam.add(wake.mul(bands.mul(bands)).mul(.55)).mul(detail).mul(u.scan.y.abs()).toVar()
  const face = abs(dot(normalView, positionViewDirection)).toVar()
  const radial = face.mul(face).mul(mix(face, float(1), gain.y))
  const foot = smoothstep(0, .48, uv().y.mul(modelScale.y))
  const hull = smoothstep(u.scan.z.sub(.45), u.scan.z, y)
    .mul(float(1).sub(smoothstep(u.scan.w, u.scan.w.add(.45), y)))
  const fade = foot.mul(float(1).sub(uv().y)).mul(float(1).sub(hull.mul(.64)))
  // Larger waves remain readable where the fine lines have fallen below a pixel.
  const travel = u.motion.greaterThan(.5).select(u.progress, 1)
  const reveal = smoothstep(0, .12, travel.add(uv().y.mul(.3)))
  // Keep a faint connection to the sky as the leading edge reaches the roof.
  // Ripples follow at metre intervals near the vehicle, coarser farther up.
  const height = y.sub(u.scan.w).max(0)
  const phase = height.mul(5).div(height.mul(.065).add(1)).add(travel.mul(32))
  const wave = sin(phase).mul(.5).add(.5).toVar()
  const crest = wave.mul(wave).mul(wave).mul(wave).mul(float(1).sub(smoothstep(.1, .6, pixel)))
    .mul(u.motion.greaterThan(.5).select(1, 0)).toVar()
  const sweep = crest.mul(.85).add(.56)
  const light = radial.mul(fade).mul(gain.x.mul(sweep).mul(reveal).add(pulse.mul(1.6).mul(u.column))).toVar()
  const tint = mix(u.accent, vec3(.76, .96, 1), gain.w.mul(.22).add(pulse).add(crest.mul(.55)).clamp(0, 1))
  m.colorNode = tint.mul(gain.z).mul(float(1.3).add(gain.w).add(pulse.mul(2.4)))
  m.opacityNode = light.mul(gain.y.mul(.6).add(.85)).clamp(0, 1).mul(u.strength.clamp(0, 1))
  return m
}

function ghostMaterial(u: Uniforms): T.MeshBasicNodeMaterial {
  const m = new T.MeshBasicNodeMaterial({name: 'arrival-ghost', transparent: true, depthWrite: false, side: T.DoubleSide, forceSinglePass: true})
  m.fog = false
  m.lights = false
  const y = rippleHeight(u)
  // Above the scan line the vehicle is still light; below, it has resolved. Reduced motion
  // cross-fades the whole body instead of sweeping it.
  const relBase = float(1).sub(u.release).toVar()
  const lineScale = u.motion.greaterThan(.5).select(1, 0).mul(float(1).sub(u.release.mul(4)).clamp(0, 1))
  const vGhost: N = vec4(
    u.motion.sub(.25).mul(1 / .75).clamp(0, 1),
    relBase,
    lineScale,
    u.strength.mul(hotExposureNode()).mul(sharedXrayGlow),
  ).toVarying('vArrGhost')
  const ghostOut: N = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    const rel = vGhost.y.toVar()
    If(u.strength.greaterThan(0.001).and(rel.greaterThan(0.001).or(vGhost.z.greaterThan(0.001))), () => {
      const resolveMask = float(0).toVar()
      const unresolved = float(0).toVar()
      const edge = float(0).toVar()
      const xrayMask = float(1).toVar()
      const xrayLine = float(0).toVar()
      const xrayDir = u.xrayFront.y.toVar()
      If(vGhost.x.greaterThan(0.001).and(abs(xrayDir).greaterThan(0.5)), () => {
        // Pass 1 vertical X-ray beam-down (dir > 0: visible above xrayFront.x) or rise (dir < 0: visible below).
        const behind = y.sub(u.xrayFront.x).mul(xrayDir).toVar()
        const mk = float(0).toVar()
        If(behind.greaterThan(-0.07), () => {
          If(behind.lessThan(0.07), () => { mk.assign(hermite(behind, -0.07, 1 / 0.14)) }).Else(() => { mk.assign(1) })
        })
        xrayMask.assign(mk)
        If(vGhost.z.greaterThan(0.001), () => {
          const dyX = behind.mul(1 / 0.085).toVar()
          If(dyX.abs().lessThan(4.0), () => {
            xrayLine.assign(exp(dyX.mul(dyX).negate()).mul(vGhost.z))
          })
        })
      })
      If(rel.greaterThan(0.001).and(xrayMask.greaterThan(0.001)), () => {
        const still = float(1).sub(u.progress)
        const sweep = float(0).toVar()
        If(vGhost.x.greaterThan(0.001), () => {
          const sLo = u.front.sub(.06).toVar()
          If(y.greaterThan(sLo), () => {
            If(y.lessThan(u.front.add(.06)), () => { sweep.assign(hermite(y, sLo, 1 / .12)) }).Else(() => { sweep.assign(1) })
          })
        })
        resolveMask.assign(mix(still, sweep, vGhost.x))
        unresolved.assign(resolveMask.mul(rel).mul(xrayMask))
        // Use normalViewGeometry with abs(dot(...)) so front and back faces shade identically in one pass.
        const rBase = float(1).sub(abs(dot(normalViewGeometry, positionViewDirection))).clamp(0.0001, 1).toVar()
        edge.assign(rBase.pow(1.55).mul(xrayMask))
      })
      // Guard Pass 2 weld scan-line Gaussian exp() to +/-0.22 m around u.front (~95% of silhouette skips exp()).
      const line = float(0).toVar()
      If(vGhost.z.greaterThan(0.001).and(xrayMask.greaterThan(0.001)), () => {
        const dy = y.sub(u.front).mul(1 / .055).toVar()
        If(dy.abs().lessThan(4.0), () => {
          line.assign(exp(dy.mul(dy).negate()).mul(vGhost.z).mul(xrayMask))
        })
      })
      const bodyCol = vec3(0, 0, 0).toVar()
      const gridAlpha = float(0).toVar()
      If(unresolved.greaterThan(0.001), () => {
        const gx = fract(positionWorld.x.mul(3.8)).sub(0.5).abs()
        const gy = fract(y.mul(5.2).sub(time.mul(u.motion).mul(0.45))).sub(0.5).abs()
        const gz = fract(positionWorld.z.mul(3.8)).sub(0.5).abs()
        const gridMask = clamp(
          float(1).sub(gx.mul(16)).max(0)
            .add(float(1).sub(gy.mul(14)).max(0))
            .add(float(1).sub(gz.mul(16)).max(0)),
          0,
          1,
        ).mul(sharedXrayGrid).toVar()
        const iceFill = vec3(0.24, 0.72, 1.0).mul(1.7).mul(unresolved)
        const latticeGlow = vec3(0.92, 0.99, 1.0).mul(3.1).mul(gridMask).mul(unresolved)
        bodyCol.assign(iceFill.add(latticeGlow))
        gridAlpha.assign(gridMask.clamp(0, 1.5).mul(0.42).mul(unresolved))
      })
      const rimFactor = mix(rel.mul(rel).mul(0.35), rel, resolveMask).toVar()
      const rimCol = vec3(0.78, 0.97, 1.0).mul(3.4).mul(edge).mul(rimFactor)
      const scanBright = vec3(0.88, 0.99, 1.0).mul(xrayLine.mul(4.2).add(line.mul(4.0)))
      out.xyz.assign(bodyCol.add(rimCol).add(scanBright).mul(vGhost.w))
      out.w.assign(clamp(unresolved.mul(0.20).add(gridAlpha).add(edge.mul(0.88).mul(rimFactor)).add(xrayLine).add(line), 0, 1).mul(clamp(u.strength, 0, 1)))
    })
    return out
  })().toVar()
  m.colorNode = ghostOut.xyz
  m.opacityNode = ghostOut.w
  return m
}

export class ArrivalLook {
  readonly object = new T.Group()
  private readonly materials: ArrivalMaterials
  private readonly ownsMaterials: boolean
  readonly volume: T.Mesh
  readonly ground: T.Mesh
  readonly beam: T.Mesh
  private readonly state: ArrivalState
  private readonly ghostMat: T.MeshBasicNodeMaterial
  private readonly silhouetteWarmMeshes: T.Mesh[] = []
  private readonly silhouetteWarmGeometries: T.BufferGeometry[] = []
  private readonly ghosts: T.Mesh[] = []
  private gatheringBeforeScan = false
  /** Where the cloud is (the hold point, or a moving remote copy's position). */
  readonly centre = new T.Vector3()
  /** The vehicle's lowest and highest points above its origin, for the silhouette sweep. */
  private planRadius = 0
  private low = -1
  private high = 1
  private readonly flash: T.Mesh<T.PlaneGeometry, T.MeshBasicNodeMaterial>
  private readonly patch: GroundPatch = { spacing: 0, relief: 0, morph: 0 }
  private readonly fitted = new Float32Array(STRIDE * STRIDE)
  private fitLeft = NaN
  private fitBack = NaN
  private fitPitch = 0
  private fitRows = 0
  private fitVersion?: number
  private sampledReach = 0
  private sampleAge = 0
  private releaseAge = -1
  private cancelAge = -1
  /** True between start() and the end of the release or cancel fade. */
  active = false
  /**
   * A departure: the arrival played backwards. Its `progress` (0 to 1 over the whole departure)
   * runs the release in reverse first (the ring and the flung shell close in on the vehicle),
   * then the gather in reverse (the vehicle turns to light from the top down while the cloud
   * thins outward). The caller removes the vehicle at the end, inside the cloud.
   */
  departing = false

  constructor(private level: number, private readonly terrain: Terrain, shared?: ArrivalMaterials, private groundFlash = level === 2) {
    this.materials = shared ?? new ArrivalMaterials()
    this.ownsMaterials = !shared
    const octaves = level < 2 ? 1 : 2
    this.state = {
      progress: 0, release: 0, strength: 1, motion: 1, front: 0, xrayFront: new T.Vector2(0, 0), far: 0, column: 1, scan: new T.Vector4(), flashStrength: 0, octaves,
      accent: new T.Color(.5, .85, 1), body: new T.Color(.2, .4, .8),
    }
    this.volume = new T.Mesh(new T.IcosahedronGeometry(1, level === 0 ? 2 : 4), this.materials.volumeFor(octaves))
    this.volume.renderOrder = 5
    // One sample grid serves both the pool and optional flash, including on slopes.
    const patch = new T.PlaneGeometry(2, 2, FLASH_SEGMENTS, FLASH_SEGMENTS).rotateX(-Math.PI / 2)
    this.ground = new T.Mesh(patch, this.materials.ground)
    this.ground.renderOrder = 2
    this.flash = new T.Mesh(patch, this.materials.flash)
    this.flash.renderOrder = 3
    this.flash.visible = groundFlash
    const column = new T.CylinderGeometry(1, 1, 1, 16, 1, true).translate(0, .5, 0)
    this.beam = new T.Mesh(column, this.materials.beam)
    this.beam.renderOrder = 5
    this.ghostMat = this.materials.ghost
    for (const m of [this.volume, this.ground, this.flash, this.beam]) {
      m.frustumCulled = false; m.castShadow = m.receiveShadow = false
      m.userData.arrival = this.state
    }
    this.object.add(this.volume, this.ground, this.flash, this.beam)
    this.object.visible = false
  }

  drawCoveredVolume(level: number, draw: () => void): void {
    const previous = this.state.octaves
    try {
      this.state.octaves = level < 2 ? 1 : 2
      draw()
    } finally { this.state.octaves = previous }
  }

  setLevel(level: number, groundFlash = level === 2): void {
    if (groundFlash !== this.groundFlash) {
      this.groundFlash = this.flash.visible = groundFlash
      this.state.flashStrength = 0
      this.sampledReach = 0
    }
    if (level === this.level) return
    if ((this.level === 0) !== (level === 0)) {
      this.volume.geometry.dispose()
      this.volume.geometry = new T.IcosahedronGeometry(1, level === 0 ? 2 : 4)
    }
    this.state.octaves = level === 2 ? 2 : 1
    this.level = level
    this.sampledReach = 0
  }

  /** Warm all vehicle opaque geometry layouts and their instanced wheel, fan, and track variants.
   * Keep these hidden meshes in the scene so the world applies the same planet curve to
   * their material before the covered draw as it does to a live vehicle silhouette. */
  prepareSilhouetteWarmup(): void {
    if (this.silhouetteWarmMeshes.length) return
    const withUv = this.ground.geometry
    const own = (geometry: T.BufferGeometry): T.BufferGeometry => {
      this.silhouetteWarmGeometries.push(geometry)
      return geometry
    }
    const plain = own(withUv.clone())
    plain.deleteAttribute('uv')
    const merged = own(plain.clone())
    merged.setAttribute('surfaceId', new T.Float32BufferAttribute(new Float32Array(plain.attributes.position.count), 1))
    // Merged static bodies, sculpted Omega wheels, and track hardware carry both uv and surfaceId.
    const mergedWithUv = own(withUv.clone())
    mergedWithUv.setAttribute('surfaceId', new T.Float32BufferAttribute(new Float32Array(withUv.attributes.position.count), 1))
    // Cyber's vertex shading changes the geometry key even though the ghost
    // ignores color. Cover the loose panels, static batch, calipers and wheels.
    const shaded = (base: T.BufferGeometry): T.BufferGeometry => {
      const geometry = own(base.clone())
      const rgb = new Float32Array(geometry.attributes.position.count * 3).fill(1)
      return geometry.setAttribute('color', new T.Float32BufferAttribute(rgb, 3))
    }
    const shadedBatch = shaded(mergedWithUv)
    this.addSilhouetteWarmMesh(new T.Mesh(shaded(plain), this.ghostMat))
    this.addSilhouetteWarmMesh(new T.Mesh(shadedBatch, this.ghostMat))
    this.addSilhouetteWarmMesh(new T.InstancedMesh(shaded(withUv), this.ghostMat, 1))
    this.addSilhouetteWarmMesh(new T.InstancedMesh(shadedBatch, this.ghostMat, 1))
    // Omega track belts and tank track pods carry an instanced trackScroll attribute (with or without surfaceId).
    const trackScrollUv = own(withUv.clone())
    trackScrollUv.setAttribute('trackScroll', new T.InstancedBufferAttribute(new Float32Array(1), 1))
    const mergedTrackScrollUv = own(mergedWithUv.clone())
    mergedTrackScrollUv.setAttribute('trackScroll', new T.InstancedBufferAttribute(new Float32Array(1), 1))
    // The distant hovercraft hull has positions and normals, with no UVs or index.
    // Its arrival ghost uses that vertex layout on the first frame beyond 120 metres.
    const far = own(plain.toNonIndexed())
    this.addSilhouetteWarmMesh(new T.Mesh(far, this.ghostMat))
    // Keep UV-bearing plain and merged layouts warmed for every vehicle body, wheel, and pod.
    for (const geometry of [withUv, plain, merged, mergedWithUv]) {
      this.addSilhouetteWarmMesh(new T.Mesh(geometry, this.ghostMat))
      this.addSilhouetteWarmMesh(new T.InstancedMesh(geometry, this.ghostMat, 1))
    }
    for (const geometry of [trackScrollUv, mergedTrackScrollUv]) {
      this.addSilhouetteWarmMesh(new T.InstancedMesh(geometry, this.ghostMat, 1))
    }
  }

  /** Submit a cloned instance layout with the same material as this look's live ghosts. */
  addInstancedSilhouetteWarmup(geometry: T.BufferGeometry, source: T.InstancedMesh): void {
    const mesh = new T.InstancedMesh(geometry, this.ghostMat, source.count)
    mesh.instanceMatrix.copy(source.instanceMatrix)
    this.addSilhouetteWarmMesh(mesh)
  }

  private addSilhouetteWarmMesh(mesh: T.Mesh): void {
    mesh.visible = false
    mesh.frustumCulled = false
    mesh.userData.arrivalGhost = true
    mesh.userData.arrival = this.state
    this.silhouetteWarmMeshes.push(mesh)
    this.object.add(mesh)
  }

  *getPrecompileMeshes(): Iterable<T.Mesh> {
    yield this.volume
    yield this.ground
    // Always, drawn or not: a level change in play can turn the ground light on, and its one
    // pipeline must already have been built under cover (#1029).
    yield this.flash
    yield this.beam
    yield* this.silhouetteWarmMeshes
  }

  start(vehicle: {hullPlanRadius?: () => number; object: T.Object3D; colors: {body: T.ColorRepresentation; accent: T.ColorRepresentation; trim?: T.ColorRepresentation}; energyTint?: () => string}, reducedMotion: boolean, departing = false, concealed = false): void {
    this.detachGhosts()
    this.sampledReach = 0
    this.planRadius = vehicle.hullPlanRadius?.() ?? 0
    this.active = true
    this.departing = departing
    this.releaseAge = this.cancelAge = -1
    this.state.release = 0
    this.state.progress = 0
    this.state.xrayFront.set(0, 0)
    this.state.motion = reducedMotion ? .25 : 1
    const arrivalAccent = fxLuminousEnergy.value > 0
      ? (vehicle.energyTint ? vehicle.energyTint() : pickEnergyTint(vehicle.colors.accent, [vehicle.colors.body, vehicle.colors.trim]))
      : vehicle.colors.accent
    this.state.accent.set(arrivalAccent)
    this.state.body.set(vehicle.colors.body)
    this.object.visible = true
    this.gatheringBeforeScan = concealed
    this.attachGhosts(vehicle.object, concealed)
  }

  /** Per frame while active. `progress` is the hold's share elapsed; `surface` the ground or liquid height under the centre; `eye` the camera, which the light column clears for; `aspect` the view's width over its height, which the column narrows for on a tall screen. */
  update(dt: number, progress: number, surface: number, size: number, intensity: number, distance = 0, eye?: T.Vector3, aspect?: number): void {
    if (!this.active) return
    let strength = intensity
    if (this.cancelAge >= 0) {
      this.cancelAge += dt
      strength *= Math.max(0, 1 - this.cancelAge / CANCEL_SECONDS)
      if (this.cancelAge >= CANCEL_SECONDS) { this.end(); return }
    } else if (this.releaseAge >= 0) {
      this.releaseAge += dt
      this.state.release = Math.min(1, this.releaseAge / RELEASE_SECONDS)
      if (this.releaseAge >= RELEASE_SECONDS) { this.end(); return }
    } else if (this.departing) {
      // The first part undoes the release, the rest undoes the gather.
      const split = DEPART_RELEASE
      this.state.release = progress < split ? 1 - progress / split : 0
      this.state.progress = progress < split ? 1 : 1 - (progress - split) / (1 - split)
    } else {
      this.state.progress = progress
    }
    this.state.strength = strength
    const p = this.state.progress, r = this.state.release
    const scanInShare = this.departing ? 0 : Number(materializeScanIn.value)
    if (this.gatheringBeforeScan && (p >= (scanInShare > 0 ? .01 : .2) || this.releaseAge >= 0)) {
      for (const ghost of this.ghosts) ghost.visible = true
      this.gatheringBeforeScan = false
    }
    // Gathers in from wide to vehicle sized; on release flings out to three times that.
    // Preserve the distant cloud and height cue. Width follows the hull even at long range.
    const far = Math.max(1, distance * FAR_SCALE / size)
    const sqrtFar = Math.sqrt(far)
    this.state.far = Math.min(1, Math.max(0, (distance / size - 35) / 25))
    const radius = size * (r > 0 ? 1.4 + 3.2 * ease(r) : 2.8 - 1.4 * ease(p)) * sqrtFar
    this.volume.position.copy(this.centre)
    this.volume.scale.set(radius, radius * .8, radius)
    const beamW = columnRadius(this.planRadius, size, aspect)
    this.beam.position.set(this.centre.x, surface, this.centre.z)
    this.state.column = eye ? columnShare(Math.hypot(eye.x - this.centre.x, eye.z - this.centre.z), beamW) : 1
    this.beam.scale.set(beamW, (40 + 20 * this.state.far) * size * sqrtFar, beamW)
    if (this.flash.visible) {
      const rem = 1 - r
      this.state.flashStrength = strength * (r > 0 ? 1.8 * rem * rem : .35 + .65 * p)
    }
    this.placePatch(size * 10, surface, dt)
    // Pass 1 (0..scanInShare): vertical X-ray beam-down scan-in; Beat: complete X-ray suspended;
    // Pass 2 (solidStart..1): hotter bottom-to-top solidification scan revealing the solid vehicle (#538).
    const bottom = this.centre.y + this.low - .2
    const span = this.high - this.low + .4
    const top = bottom + span
    if (scanInShare > 0 && r === 0 && this.state.motion > .5) {
      const p1 = xrayScanInProgress(p, scanInShare)
      if (p1 < 1) {
        const beamDown = Number(materializeBeamDown.value) > .5
        const t1 = ease(p1)
        this.state.xrayFront.set(beamDown ? top - span * t1 : bottom + span * t1, beamDown ? 1 : -1)
      } else {
        this.state.xrayFront.set(0, 0)
      }
    } else {
      this.state.xrayFront.set(0, 0)
    }
    const solid = solidifyProgress(p, materializeXray.value, scanInShare)
    this.state.front = bottom + span * ease(solid)
    // Keep the ripple on the very same plane as the hull seam. Fade it out
    // between passes so reversing the scan never teleports a visible band.
    const first = this.state.xrayFront.y !== 0
    const phase = first ? xrayScanInProgress(p, scanInShare) : solid
    const wave = this.state.motion > .5 ? ease(phase * 8) * ease((1 - phase) * 8) : 0
    this.state.scan.set(first ? this.state.xrayFront.x : this.state.front,
      wave * (first ? this.state.xrayFront.y : -1), bottom, top)
  }

  /** Current scan-front diagnostics for tests (#538). */
  get scanState(): { front: number; xrayFront: number; xrayDir: number; low: number; high: number } {
    return { front: this.state.front, xrayFront: this.state.xrayFront.x, xrayDir: this.state.xrayFront.y, low: this.low, high: this.high }
  }

  /** Align the patch edges and diagonals with the visible terrain triangles, including coarser LODs. */
  private placePatch(reach: number, surface: number, dt: number): void {
    const {x, z} = this.centre
    const mesh = this.flash
    this.sampleAge += dt
    // Resample stationary arrivals too: waves and the terrain mesh can move under the flash.
    if (this.sampleAge < .1 && reach === this.sampledReach && mesh.position.x === x && mesh.position.z === z && mesh.position.y === surface) return
    this.sampleAge = 0
    this.sampledReach = reach
    mesh.position.set(x, surface, z)
    this.ground.position.copy(mesh.position)
    const terrain = this.terrain
    const minPitch = 2 * reach / (FLASH_SEGMENTS - 1)
    const cell = terrain.renderCellSize ?? minPitch
    const pitch = cell / 2 ** Math.floor(Math.log2(cell / minPitch))
    const origin = -(terrain.size ?? 0) / 2
    const left = origin + pitch * Math.floor((x - reach - origin) / pitch)
    const back = origin + pitch * Math.floor((z - reach - origin) / pitch)
    const {position, uv: coords} = mesh.geometry.attributes
    const posArr = position.array as Float32Array
    const uvArr = coords.array as Float32Array
    const inv2Reach = 0.5 / reach
    const renderHeightAt = terrain.renderHeightAt
    const liquidHeightAt = terrain.liquidHeightAt
    const surfaceAt = terrain.surfaceAt
    const centerGround = renderHeightAt ? renderHeightAt.call(terrain, x, z) : terrain.heightAt(x, z)
    // When arriving beneath a #705 cavern roof or stacked crossing, keep the ground flash ring
    // on the cavern floor (`surface`) instead of warping it up onto the mountain peak overhead.
    const underRoof = Number.isFinite(centerGround) && surface < centerGround - 2
    const sample = (wx: number, wz: number, fitted?: number) => {
      if (underRoof) return surface
      const ground = fitted ?? (renderHeightAt ? renderHeightAt.call(terrain, wx, wz) : terrain.heightAt(wx, wz))
      const liquid = liquidHeightAt ? liquidHeightAt.call(terrain, wx, wz) : -Infinity
      const ice = liquid === -Infinity && surfaceAt?.call(terrain, wx, wz) === 'ice' ? terrain.heightAt(wx, wz) : -Infinity
      return Math.max(ground, ice, liquid)
    }
    // Only the bottom row of the open cylinder moves. Its UV still starts at zero
    // around the whole circumference, so the shader feathers from the local floor.
    const base = this.beam.geometry.attributes.position
    const scale = this.beam.scale
    for (let i = base.count / 2; i < base.count; i++) {
      const floor = sample(x + base.getX(i) * scale.x, z + base.getZ(i) * scale.z)
      base.setY(i, (floor - surface) / scale.y)
    }
    base.needsUpdate = true
    // The snapped grid can extend a full row or more past the flash. Neither light
    // contributes there, so skip those height queries and triangles on both draws.
    const rows = Math.min(FLASH_SEGMENTS, Math.ceil((z + reach - back) / pitch))
    mesh.geometry.setDrawRange(0, rows * FLASH_SEGMENTS * 6)
    // Cache the dry ground across a hold. Waves, ice and the beam still follow
    // their live heights. In the moving LOD strip keep sampling the moving mesh.
    const changed = terrain.updateGroundPatch?.(x, z, reach + pitch, this.patch)
    const spacing = this.patch.spacing
    const fit = !underRoof && renderHeightAt && spacing > 0 && spacing < pitch
    if (!fit) this.fitPitch = 0
    else if (changed || this.fitLeft !== left || this.fitBack !== back || this.fitPitch !== pitch ||
      this.fitRows !== rows || this.fitVersion !== terrain.version) {
      fitGround(this.fitted, terrain, left, back, pitch, rows, pitch / spacing)
      this.fitLeft = left
      this.fitBack = back
      this.fitPitch = pitch
      this.fitRows = rows
      this.fitVersion = terrain.version
    }
    let pOff = 0, uOff = 0
    for (let row = 0; row <= rows; row++) {
      const wz = back + row * pitch
      const dz = wz - z
      const vCoord = .5 + dz * inv2Reach
      for (let col = 0; col <= FLASH_SEGMENTS; col++) {
        const wx = left + col * pitch
        const dx = wx - x
        const height = sample(wx, wz, fit ? this.fitted[row * STRIDE + col] : undefined)
        posArr[pOff++] = dx; posArr[pOff++] = height - surface + .035; posArr[pOff++] = dz
        uvArr[uOff++] = .5 + dx * inv2Reach; uvArr[uOff++] = vCoord
      }
    }
    position.needsUpdate = coords.needsUpdate = true
  }

  release(): void {
    if (!this.active || this.releaseAge >= 0 || this.cancelAge >= 0) return
    this.state.progress = 1
    this.releaseAge = 0
  }

  cancel(): void {
    if (this.active && this.cancelAge < 0) this.cancelAge = 0
  }

  private end(): void {
    this.active = false
    this.object.visible = false
    this.detachGhosts()
  }

  /** The vehicle's meshes drawn again in light, as children so they move and switch detail with it. */
  private attachGhosts(root: T.Object3D, concealed: boolean): void {
    root.updateWorldMatrix(true, true)
    ghostBox.makeEmpty()
    root.traverse(o => {
      const mesh = o as T.Mesh
      if (!mesh.isMesh || this.ghosts.length >= MAX_GHOSTS || mesh.userData.arrivalGhost) return
      if (concealed) {
        for (let part: T.Object3D | null = mesh; part && part !== root; part = part.parent) {
          if (!part.visible) return
        }
      }
      const authored = rideAuthoredMaterials.get(mesh) ?? mesh.material
      const material = (Array.isArray(authored) ? authored[0] : authored) as T.Material | undefined
      if (!material || material.transparent) return
      const instanced = mesh as T.InstancedMesh
      const ghost = arrivalSilhouette(mesh, this.ghostMat)
      // The scan uses the ordinary, prewarmed mesh layout. Freeze articulated
      // vertices at the same instant as the head and the cloth instead of
      // showing the skeleton's bind pose under a posed head.
      if (mesh instanceof T.SkinnedMesh) {
        // Refresh the attached bind inverse after the arrival hold moved the root.
        mesh.updateMatrixWorld(true)
        const snapshot = mesh.geometry.clone()
        const position = snapshot.getAttribute('position')
        const point = new T.Vector3()
        for (let i = 0; i < position.count; i++) {
          mesh.getVertexPosition(i, point)
          position.setXYZ(i, point.x, point.y, point.z)
        }
        snapshot.computeBoundingBox()
        ghost.geometry = snapshot
        ghost.userData.ownsArrivalGeometry = true
      }
      ghost.userData.arrivalGhost = true
      ghost.userData.arrival = this.state
      ghost.renderOrder = 6
      ghost.frustumCulled = false
      ghost.castShadow = ghost.receiveShadow = false
      registerAcrossWater(ghost, 'auto')
      if (concealed) {
        // The held vehicle is stationary. Its scan must render outside the hidden hierarchy.
        ghost.matrixAutoUpdate = false
        ghost.visible = false
        ghost.matrix.copy(mesh.matrixWorld)
        this.object.add(ghost)
      } else mesh.add(ghost)
      this.ghosts.push(ghost)
      if (!instanced.isInstancedMesh && ghost.geometry.boundingBox === null) ghost.geometry.computeBoundingBox()
      if (!instanced.isInstancedMesh && ghost.geometry.boundingBox) ghostBox.union(ghostPartBox.copy(ghost.geometry.boundingBox).applyMatrix4(mesh.matrixWorld))
    })
    const origin = root.getWorldPosition(ghostOrigin).y
    this.low = ghostBox.isEmpty() ? -1 : Math.max(-4, ghostBox.min.y - origin)
    this.high = ghostBox.isEmpty() ? 1 : Math.min(4, Math.max(this.low + .5, ghostBox.max.y - origin))
  }

  private detachGhosts(): void {
    // Each arrival makes new ghosts: free the old ones in the renderer once they are gone. The hidden
    // warm-up meshes keep the ghost material's pipelines (addSilhouetteWarmMesh).
    for (const ghost of this.ghosts) {
      unregisterAcrossWater(ghost)
      ghost.removeFromParent()
      if (ghost.userData.ownsArrivalGeometry) ghost.geometry.dispose()
      retire(ghost)
    }
    this.ghosts.length = 0
  }

  dispose(): void {
    this.end()
    this.object.removeFromParent()
    this.volume.geometry.dispose()
    for (const m of [this.ground, this.beam]) m.geometry.dispose()
    for (const mesh of this.silhouetteWarmMeshes) {
      if (mesh instanceof T.InstancedMesh) mesh.dispose()
    }
    retire(this.object)
    this.silhouetteWarmMeshes.length = 0
    for (const geometry of this.silhouetteWarmGeometries) geometry.dispose()
    this.silhouetteWarmGeometries.length = 0
    if (this.ownsMaterials) this.materials.dispose()
  }
}
