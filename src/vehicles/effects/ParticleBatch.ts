import {hotExposureNode} from '../skins/hotExposure'
import * as T from 'three/webgpu'
import {Fn,If,atan,attribute,cameraViewMatrix,dot,float,instanceIndex,inverseSqrt,max,mix,positionView,positionWorld,renderGroup,sin,smoothstep,uniform,uv,vec2,vec3,vec4} from 'three/tsl'
import { headlightLevel } from '../../world/headlightDaylight'
import { headlightBrightness, headlightsEnabled } from './headlights'
import {applyFireBlend,particleSeed,type PooledSpriteMeta,type Sprite} from './sprites'
import {attachWaterHalf,waterHalfWeight} from '../../world/water/sideOfSurface'
import {cutCockpit,outsideCockpit} from '../../world/water/vehicleCutout'
import {HeightEnvelope} from '../../world/water/heightEnvelope'
import { markRange } from '../../fx/updateRanges'
import { createSoftDepthTexture, dustScaleNode, particleLightingNodes, softParticleDepthFactor } from '../../fx/softDepth'
import { fireBlackbodyActiveNode, MAX_SPARK_STREAK_ASPECT, MIN_SPARK_STREAK_WIDTH } from '../../fx/blackbody'
import { midPassCopyAllowed } from '../../core/midPassCopy'
import { SNOW_GRAVITY, snowPowder, snowShape } from './snowPowder'
import { vertexStageOnly } from './vertexStage'

const batches = new WeakMap<T.Object3D, ParticleBatch>()

/** Exposed sky fill and lamp bounce for suspended snow. The ground gets a night
 * minimum but unlit sprites miss both that minimum and the headlight pools. */
export function snowLightLevels(out: T.Vector2, night: number, exposure: number, lamps: number) {
  const scale = exposure > .02 ? night / exposure : 0
  return out.set(.24 * scale, .22 * scale * lamps)
}

const snowLight = new T.Vector2()
const snowFill = uniform(snowLight).setGroup(renderGroup).onRenderUpdate(frame =>
  snowLightLevels(snowLight, frame.scene ? headlightLevel(frame.scene as T.Scene) : 0,
    frame.renderer?.toneMappingExposure ?? 1, headlightsEnabled.value ? headlightBrightness.value : 0))

const hermite = (x: T.Node<'float'>, lo: number, invSpan: number): T.Node<'float'> => {
  const s = (lo === 0 ? x : x.sub(lo)).mul(invSpan).clamp(0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}
const invHermite = (x: T.Node<'float'>, hi: number, invSpan: number): T.Node<'float'> => {
  const s = float(hi).sub(x).mul(invSpan).clamp(0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}

/** Normalized age where AAA dust finishes its smooth birth ramp and begins long atmospheric dispersion (#684). */
export const DUST_RISE_END = 0.16
/** Blend weight toward smooth quadratic ease-out `u * (2 - u)` for progressive dust expansion (#684). */
export const DUST_GROW_EASE = 0.68
const INV_DUST_RISE = 1 / DUST_RISE_END
const INV_DUST_FALL = 1 / (1 - DUST_RISE_END)

/**
 * Pure CPU mirror of the AAA dust opacity envelope in `[0, 1]` (#684):
 *  - Gentle cubic-eased ramp-in across `[0, 0.16]` (no abrupt pop-in right behind the tyre).
 *  - Zero-slope crest at `0.16` followed by a long, silky power-weighted Hermite fade across
 *    the remaining 84% of life so dust thins smoothly into air with zero pop-out.
 */
export function dustAlphaEnvelope(unit: number): number {
  if (!Number.isFinite(unit) || unit <= 0 || unit >= 1) return 0
  if (unit < DUST_RISE_END) {
    const t = unit * INV_DUST_RISE
    const r = t * t * (3 - 2 * t)
    return r * (0.4 + 0.6 * r)
  }
  const s = (1 - unit) * INV_DUST_FALL
  const h = s * s * (3 - 2 * s)
  return h * (0.62 + 0.38 * s)
}

/**
 * Pure CPU mirror of the progressive dust size-growth curve in `[0, 1]` (#684).
 * Unlike `sqrt(u)` (infinite slope at birth), `mix(u, u * (2 - u), 0.68)` has a bounded
 * initial rate and expands steadily larger throughout the plume's lifetime.
 */
export function dustGrowthProgress(unit: number): number {
  if (!Number.isFinite(unit) || unit <= 0) return 0
  if (unit >= 1) return 1
  const quad = unit * (2 - unit)
  return unit + (quad - unit) * DUST_GROW_EASE
}

function particleBuffers(capacity: number) {
  const plane = new T.PlaneGeometry(1, 1)
  const geometry = new T.InstancedBufferGeometry().copy(plane as unknown as T.InstancedBufferGeometry)
  plane.dispose()
  geometry.instanceCount = capacity
  // One birth record per particle in one buffer, its four attributes side by side, so a birth
  // (or a run of them) is one upload, not four. Streamed, to avoid a full upload every pass.
  const records = new T.InstancedInterleavedBuffer(new Float32Array(capacity * RECORD), RECORD).setUsage(T.StreamDrawUsage)
  const make = (name: string, size: number, offset: number) => {
    const attribute = new T.InterleavedBufferAttribute(records, size, offset)
    geometry.setAttribute(name, attribute)
    return attribute
  }
  make('fxOrigin', 3, ORIGIN)
  make('fxVelocity', 3, VELOCITY)
  const settings = make('fxSettings', 4, SETTINGS)
  make('fxTint', 3, TINT)
  for (let i = 0; i < capacity; i++) settings.setXYZW(i, -10000, 1, 0, 0)
  return { geometry, records, capacity }
}
/** A birth record's floats: origin, velocity, settings (birth, life, size, growth) and tint. */
const ORIGIN = 0, VELOCITY = 3, SETTINGS = 6, TINT = 10, RECORD = 13

/**
 * How a batch's particles move and are drawn beyond the plain straight line. Every field is
 * fixed for the life of the batch, so each is a literal in its shader and costs nothing when
 * absent: the dust, exhaust and plasma batches pass none and are exactly what they were.
 */
export interface ParticleMotion {
  /** Vertical acceleration, m/s2: above zero for buoyant fire, below for falling sparks. */
  lift?: number
  /** Air drag, per second: a particle's speed falls by e over one divided by this. */
  drag?: number
  /** Sideways meander, metres per second of age: embers wander as they rise. */
  wander?: number
  /** Stretch along the flight direction on screen: length grows by speed times this, seconds. */
  streak?: number
  /** Height over width of the quad. */
  aspect?: number
  /** Drawn as light plus cover (sprites.ts fireOutput), not plain added or blended colour. */
  fire?: boolean
  /** Whether scene fog applies to this batch (default true; always false when `fire` is set). */
  fog?: boolean
}

interface ParticleBatchState {
  readonly clock: { value: number }
  readonly opacity: { value: number }
  readonly spriteParam: number
  /** Per-batch fog weight (1 fogged, 0 unfogged for high-altitude fireworks), read by Underwater fogNode (#151). */
  readonly fogScale: number
  /** Vertex-stage motion constants: (lift, drag, drag > 0 ? 1/drag : 0, wander). */
  readonly motionA: T.Vector4
  /** Vertex-stage shape constants: (streak, aspect). */
  readonly motionB: T.Vector2
}

const DEFAULT_PARTICLE_BATCH_STATE: ParticleBatchState = {
  clock: { value: 0 }, opacity: { value: 1 }, spriteParam: 0, fogScale: 1,
  motionA: new T.Vector4(0, 0, 0, 0), motionB: new T.Vector2(0, 1),
}
const spriteIds = new WeakMap<Sprite, number>()
let nextSpriteId = 1
function spriteId(sprite: Sprite): string {
  const meta = (sprite as Sprite & { pooledSprite?: PooledSpriteMeta }).pooledSprite
  if (meta) return `meta:${meta.key}`
  let id = spriteIds.get(sprite)
  if (id === undefined) { id = nextSpriteId++; spriteIds.set(sprite, id) }
  return `fn:${id}`
}

/** Reference-counted pool of SpriteNodeMaterials shared across identical ParticleBatch configurations. */
const sharedParticleMaterials = new Map<string, { material: T.SpriteNodeMaterial; refs: number }>()

function readBatchState(object: T.Object3D | null | undefined): ParticleBatchState {
  return (object?.userData?.particleBatchState as ParticleBatchState | undefined) ?? DEFAULT_PARTICLE_BATCH_STATE
}

function buildPooledParticleMaterial(
  sprite: Sprite,
  additive: boolean,
  count: number,
  hasStreak: boolean,
  fire: boolean,
): T.SpriteNodeMaterial {
  const clockNode = uniform(0).onObjectUpdate(({ object }) => readBatchState(object).clock.value)
  const opacityNode = uniform(1).onObjectUpdate(({ object }) => readBatchState(object).opacity.value)
  const motionA = uniform(new T.Vector4(0, 0, 0, 0)).onObjectUpdate(({ object }) => readBatchState(object).motionA)
  const motionB = uniform(new T.Vector2(0, 1)).onObjectUpdate(({ object }) => readBatchState(object).motionB)
  const liftU = motionA.x, dragU = motionA.y, invDragU = motionA.z, wanderU = motionA.w
  const streakU = motionB.x, aspectU = motionB.y
  const meta = (sprite as Sprite & { pooledSprite?: PooledSpriteMeta }).pooledSprite
  const activeSprite = meta
    ? meta.makeBase(uniform(0).onObjectUpdate(({ object }) => readBatchState(object).spriteParam))
    : sprite
  const cfg = attribute('fxSettings', 'vec4')
  const age = clockNode.sub(cfg.x).toVar()
  const unit = age.div(cfg.y).clamp(0, 1).toVar()
  const aliveBool = age.greaterThanEqual(0).and(age.lessThan(cfg.y)).toVar()
  // Nothing once its life is over (or before it starts): a zero-size quad is never rasterised.
  const isDust = !additive && !fire
  const t = age.max(0).toVar(), birthVelocity = attribute('fxVelocity', 'vec3')
  // Dust clouds expand progressively via smooth finite-slope billow `dustGrowthProgress(unit)` and obey live fx.dustScale (#684).
  const growTime = isDust ? mix(unit, unit.mul(float(2).sub(unit)), DUST_GROW_EASE).mul(cfg.y) : t
  // A birth size is nonnegative. Store the snow bit in its sign to keep the same ring layout,
  // shared pipeline and varying count for snow, dust and submerged silt.
  const snow = cfg.z.lessThan(0)
  const spray = snow.and(cfg.w.lessThan(0))
  const growth = isDust ? snow.select(cfg.w.abs(), cfg.w) : cfg.w
  const rawSize = (isDust ? cfg.z.abs() : cfg.z).add(growth.mul(growTime)).max(0)
  const scaledSize = isDust ? rawSize.mul(dustScaleNode()) : rawSize
  const size = scaledSize.mul(aliveBool.select(1, 0)).toVar()
  // Motion is solved in closed form from the birth record, so nothing uploads after emission:
  // drag integrates to (1 - e^-kt) / k, lift is a constant acceleration, wander two slow sines.
  const slowed = Fn(() => {
    const r = float(1).toVar()
    If(aliveBool.and(dragU.greaterThan(0)), () => { r.assign(t.mul(dragU.negate()).exp()) })
    return r
  })().toVar()
  const seedVert = Fn(() => {
    const s = vec2(0, 0).toVar()
    If(aliveBool, () => { s.assign(particleSeed(cfg.x, float(instanceIndex))) })
    return s
  })().toVar()
  const travel = dragU.greaterThan(0).select(float(1).sub(slowed).mul(invDragU), t)
  const positionNode: T.Node<'vec3'> = Fn(() => {
    const pos = attribute('fxOrigin', 'vec3').add(birthVelocity.mul(travel)).toVar()
    if (isDust) If(aliveBool.and(snow), () => {
      If(spray, () => { pos.y.subAssign(t.mul(t).mul(SNOW_GRAVITY * .5)) })
        .Else(() => {
          // Powder initially skims the snow, then rolls up as the wake entrains it.
          pos.y.subAssign(birthVelocity.y.mul(travel).mul(smoothstep(0, .32, unit).oneMinus()).mul(.67))
        })
    })
    If(liftU.notEqual(0), () => {
      pos.y.addAssign(t.mul(t).mul(liftU.mul(.5)))
    })
    If(aliveBool.and(wanderU.notEqual(0)), () => {
      const drift = vec3(sin(t.mul(2.3).add(seedVert.x.mul(40))), 0, sin(t.mul(1.7).add(seedVert.y.mul(40)))).mul(t.mul(wanderU))
      pos.addAssign(drift)
    })
    return pos
  })().toVar()
  // On screen flight direction and speed, for sparks drawn as streaks along their path.
  const flight = hasStreak ? Fn(() => {
    const v = vec2(0, 0).toVar()
    If(aliveBool, () => { v.assign(cameraViewMatrix.mul(vec4(birthVelocity.mul(slowed).add(vec3(0, t.mul(liftU), 0)), 0)).xy) })
    return v
  })().toVar() : null
  const m = new T.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: additive ? T.AdditiveBlending : T.NormalBlending })
  // Draws with an explicit fog override still share the particle material and program.
  m.userData.fogScaleNode = uniform(1).onObjectUpdate(({ object }) => readBatchState(object).fogScale)
  // Vertex work only: see vertexStage.ts (the fragment stage builds a zero for the curve's unread copy).
  m.positionNode = vertexStageOnly(positionNode, vec3(0))
  // Evaluate waterHalfWeight only on live particle vertices (skipping 10 wave sines on dead
  // ring slots) and collapse wrong-side or zero-opacity quads to zero size so inactive halves
  // and transparent particles (e.g. daytime firework smoke, birth/death edges) rasterize 0 pixels.
  const halfWeight: T.Node<'float'> = Fn(() => {
    const w = float(0).toVar()
    If(aliveBool.and(opacityNode.greaterThan(0.001)), () => { w.assign(waterHalfWeight(positionNode, 'auto')) })
    return w
  })().toVar()
  const visible = aliveBool.and(halfWeight.greaterThan(0.001)).toVar()
  const bbOn = fireBlackbodyActiveNode()
  const flightLen = flight ? Fn(() => {
    const len = float(0).toVar()
    If(visible, () => { len.assign(flight.length()) })
    return len
  })().toVar() : null
  // Energy-conserving spark streak metrics (#1577): when blackbody mode is active, stretching a
  // fast spark along its projected velocity narrows width slightly and scales radiance by
  // 1 / (aspectRatio * widthScale) so integrated radiant flux stays constant.
  const streakMetrics = flightLen ? Fn(() => {
    const out = vec3(1, aspectU.add(flightLen.mul(streakU)), 1).toVar()
    If(bbOn.greaterThan(0.5), () => {
      const safeAspect = aspectU.max(1e-4)
      const ratio = out.y.div(safeAspect).clamp(1, MAX_SPARK_STREAK_ASPECT).toVar()
      const stretchT = ratio.sub(1).div(float(MAX_SPARK_STREAK_ASPECT - 1)).clamp(0, 1)
      const wScale = mix(float(1), float(MIN_SPARK_STREAK_WIDTH), stretchT).toVar()
      out.x.assign(wScale)
      out.y.assign(safeAspect.mul(ratio))
      out.z.assign(float(1).div(ratio.mul(wScale)))
    })
    return out
  })().toVar() : null
  // Pack per-instance tint*lighting and life*opacity*waterHalf into one vec4 varying inside one
  // visible guard so both dead slots and the inactive water-half clone skip exposure/unlit lighting,
  // sin(unit*PI)/smoothsteps, flight length, and atan rotation ALU.
  const partVal = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    If(visible, () => {
      const baseC = isDust ? attribute('fxTint', 'vec3') : attribute('fxTint', 'vec3').mul(hotExposureNode())
      const c = streakMetrics ? baseC.mul(streakMetrics.z) : baseC
      let a: T.Node<'float'>
      if (fire) {
        const env = float(1).toVar()
        // Rise [0, 0.1] and fall [0.72, 1.0] never overlap: skip both Hermites across middle 62% of life.
        If(unit.lessThan(0.1), () => { env.assign(hermite(unit, 0, 10)) })
          .ElseIf(unit.greaterThan(0.72), () => { env.assign(invHermite(unit, 1, 1 / 0.28)) })
        a = env.mul(opacityNode).mul(halfWeight)
      } else if (isDust) {
        // AAA dust envelope (#684): gentle cubic-eased birth [0, 0.16], long silky atmospheric dispersion [0.16, 1.0].
        const env = float(0).toVar()
        If(unit.lessThan(DUST_RISE_END), () => {
          const r = hermite(unit, 0, INV_DUST_RISE).toVar()
          env.assign(r.mul(r.mul(0.6).add(0.4)))
        }).Else(() => {
          const s = float(1).sub(unit).mul(INV_DUST_FALL).clamp(0, 1).toVar()
          const h = s.mul(s).mul(float(3).sub(s.mul(2)))
          env.assign(h.mul(s.mul(0.38).add(0.62)))
        })
        // Contact snow is visible at the tread. The regular dust ramp would
        // move the visible origin several metres behind a fast wheel.
        If(snow, () => {
          const fade = smoothstep(.04, 1, unit).oneMinus()
          env.assign(fade.mul(spray.select(1.85, 1.16)))
        })
        a = opacityNode.mul(env).mul(0.48).mul(halfWeight)
      } else {
        a = opacityNode.mul(unit.mul(Math.PI).sin().max(0).mul(.8)).mul(halfWeight)
      }
      out.assign(vec4(c, a))
    })
    return out
  })().toVar()
  const drawn = partVal.w.greaterThan(0.001).toVar()
  // Exclude dust/silt plumes from closed vehicle cabins (#534): collapse centres inside the
  // active CockpitVolume in vertex stage and clip any overlapping billboard pixels in fragment.
  const keepCab = isDust ? outsideCockpit(positionNode, float(0.08)) : float(1)
  const visibleSize = size.mul(drawn.select(keepCab, float(0))).toVar()
  const vPart = partVal.toVarying('vPart')
  // Pack per-instance seed, clamped age, and life unit into one vec4 varying so fragments skip
  // per-pixel particleSeed hashing, clock subtraction, and lifetime division.
  // Preserve the sign of the spray flag in the existing life varying.
  const packedUnit = isDust ? spray.select(unit.max(.0001).negate(), unit) : unit
  const vPartMeta = vec4(seedVert.x, seedVert.y, t, packedUnit).toVarying('vPartMeta')
  // Carry computed world billboard size into fragment for depth-aware soft fading without forwarding fxSettings.
  const signedSize = isDust ? cfg.z.lessThan(0).select(visibleSize.negate(), visibleSize) : visibleSize
  const vPartSize = signedSize.toVarying('vPartSize')
  const depthTex = midPassCopyAllowed() ? createSoftDepthTexture() : undefined
  const dustLight = isDust ? particleLightingNodes() : null
  m.scaleNode = vertexStageOnly(streakMetrics ? vec2(visibleSize.mul(streakMetrics.x), visibleSize.mul(streakMetrics.y)) : vec2(visibleSize, visibleSize.mul(aspectU)), vec2(0))
  if (isDust) {
    const shape = Fn(() => {
      const result = vec3(1, aspectU, 0).toVar()
      If(drawn.and(snow), () => { result.assign(snowShape(birthVelocity, slowed, t, seedVert, spray)) })
      return result
    })().toVar()
    m.scaleNode = vertexStageOnly(shape.xy.mul(visibleSize), vec2(0))
    m.rotationNode = vertexStageOnly(shape.z, float(0))
  }
  // The quad's own up axis turned onto the flight direction (a tiny bias keeps atan defined at rest).
  if (flight) m.rotationNode = vertexStageOnly(Fn(() => {
    const rot = float(0).toVar()
    If(drawn, () => { rot.assign(atan(flight.y, flight.x.add(1e-5)).sub(Math.PI / 2)) })
    return rot
  })(), float(0))
  const p = uv().mul(2).sub(1).toVar()
  const pLenSq = p.lengthSq().toVar()
  // Round mask is identically 0 outside the inscribed disc (|p| >= 1, 21.5% of every quad);
  // guard sprite(), volumetric lighting, and soft depth reads so outer corners pay zero ALU or depth fetches.
  const looked = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar()
    // The powder field uses the full projected sheet. Other effects keep their
    // inscribed disc and skip the snow graph entirely.
    if (isDust) If(vPartSize.lessThan(0).and(vPart.w.greaterThan(.001)), () => {
      const powder = snowPowder(p, vPartMeta, count, dustLight!, snowFill)
      If(powder.w.greaterThan(.001), () => {
        const soft = softParticleDepthFactor(vPartSize.abs().mul(.32), {
          depthTex, minRange: .13, maxRange: 1.25,
        })
        out.assign(vec4(powder.rgb, powder.w.mul(vPart.w).mul(soft)))
      })
    })
    const ordinary = pLenSq.lessThan(1.0).and(vPart.w.greaterThan(0.001))
    If(isDust ? ordinary.and(vPartSize.greaterThanEqual(0)) : ordinary, () => {
      const pLen = pLenSq.sqrt().toVar()
      // Inner 70.6% of the disc (pLen <= 0.84, pLenSq <= 0.7056) has round === 1: skip Hermite.
      const round = float(1).toVar()
      If(pLenSq.greaterThan(0.7056), () => {
        round.assign(invHermite(pLen, 1, 1 / 0.16))
      })
      const s = activeSprite(p, vPartMeta.xy, vPartMeta.z, count, vPartMeta.w, pLen)
      const soft = softParticleDepthFactor(vPartSize.abs().mul(fire ? 0.5 : isDust ? 0.55 : 0.4), {
        depthTex,
        nearFade: true,
        nearStart: isDust ? 0.6 : 0.45,
        nearEnd: isDust ? 2.2 : 1.6,
        minRange: 0.35,
        maxRange: 3.5,
        scaleByFlameSoftness: fire,
        bias: isDust ? 0.12 : 0,
      }).toVar()
      if (fire) {
        const w = vPart.w.mul(round).mul(soft).toVar()
        out.assign(vec4(s.rgb.mul(w), s.alpha.mul(w)))
      } else if (isDust) {
        // 3D spherical-bulge PBR scene lighting: live sky/ground hemisphere bounce + sun wrap-diffuse + backlit Mie scatter (#684).
        const zBulge = float(1.0).sub(pLenSq).max(0.08).sqrt().toVar()
        const nView = vec3(p.x, p.y, zBulge).mul(inverseSqrt(pLenSq.add(zBulge.mul(zBulge)))).toVar()
        const sunView = dustLight!.sunViewDir
        const upView = dustLight!.upViewDir
        const wrapDiff = smoothstep(-0.38, 0.88, dot(nView, sunView).clamp(-1, 1))
        const hemi = dot(nView, upView).mul(0.5).add(0.5).clamp(0, 1)
        const viewDir = positionView.xyz.mul(inverseSqrt(max(dot(positionView.xyz, positionView.xyz), float(1e-6))))
        const fwd = dot(viewDir, sunView).max(0).toVar()
        const fwdScatter = fwd.mul(fwd).mul(fwd)
        const edgeRim = float(1.12).sub(zBulge.mul(0.52))
        const hemiIrrad = mix(dustLight!.groundRad, dustLight!.skyRad, hemi).mul(0.88)
        const directWeight = wrapDiff.mul(0.58).add(fwdScatter.mul(edgeRim).mul(0.28)).add(0.08)
        const volLight = hemiIrrad.add(dustLight!.sunRad.mul(directWeight)).toVar()
        const coverage = s.alpha.mul(round).mul(vPart.w).mul(soft).toVar()
        out.assign(vec4(s.rgb.mul(volLight), coverage))
      } else {
        // AdditiveBlending: scale RGB color directly by soft factor so depth/near feathering always applies.
        out.assign(vec4(s.rgb.mul(soft), s.alpha.mul(round).mul(vPart.w)))
      }
    })
    return out
  })().toVar()
  if (fire) {
    // Fire comes in fast and dies away slowly, and carries its own cover: the colour is added
    // whole and the alpha hides the background, so both take the same weight.
    applyFireBlend(m)
    m.colorNode = vPart.xyz.mul(looked.xyz)
    m.opacityNode = looked.w
  } else {
    const tinted = vPart.xyz.mul(looked.xyz)
    m.colorNode = isDust ? cutCockpit(tinted, positionWorld) : tinted
    m.opacityNode = looked.w
  }
  return m
}

/**
 * Birth records upload only on emission. Motion, fading and the sprite itself run in the
 * billboard shader: `sprite` generates the look (see sprites.ts), so no image is loaded.
 * Noise detail belongs to the material. Capacity and birth records belong to the batch buffers.
 */
export class ParticleBatch {
  readonly mesh:T.Mesh<T.InstancedBufferGeometry,T.SpriteNodeMaterial>
  readonly beyond:T.Mesh<T.InstancedBufferGeometry,T.SpriteNodeMaterial>
  /** Set once a frame by the effects update; read per object from userData so identical batches share one material. */
  readonly clock=uniform(0)
  /** Multiplies every particle's opacity, for an owner that fades a whole batch (fireworks smoke by daylight). */
  readonly opacity=uniform(1)
  private octaves = 0
  private readonly selectLook: (octaves: number) => void
  private readonly lookKeys: Map<number, string>
  private readonly looks: Map<number, T.SpriteNodeMaterial>
  private readonly batchState: ParticleBatchState
  private readonly detachHalf: () => void
  private next=0
  private maxExpiry = -Infinity
  /** Heights the live particles' centres can reach (the shader splits each particle at its centre). */
  private readonly heights = new HeightEnvelope()
  private lift = 0
  private drag = 0
  private inCoveredWarmup = false
  /** Skip covered minimal warmup on worlds where this batch cannot emit (e.g. lava fire on non-lava worlds). */
  skipCoveredWarmup = false
  private buffers: ReturnType<typeof particleBuffers>
  private disposed = false
  get capacity(): number { return this.buffers.capacity }
  emitted=0
  /**
   * Share of the wind a particle is born with: dust takes most of it, exhaust less, sparks
   * none. The wind is sampled once, at the birth position, and added to the birth velocity,
   * so it costs one call per particle and nothing per frame; a particle keeps the wind it was
   * born into for its second or two of life and does not follow a later gust.
   */
  windShare=0
  /** Wind velocity in m/s at a world position (the weather system's `windDrift`). Set by the owner. */
  drift:((x:number,y:number,z:number,out:{x:number;y:number;z:number})=>unknown)|null=null
  private readonly gust={x:0,y:0,z:0}
  constructor(capacity:number,sprite:Sprite,additive=false,octaves=2,motion:ParticleMotion={}){
    this.buffers = particleBuffers(capacity)
    const {lift=0,drag=0,wander=0,streak=0,aspect=1,fire=false,fog=true}=motion
    this.lift=lift;this.drag=drag
    const meta = (sprite as Sprite & { pooledSprite?: PooledSpriteMeta }).pooledSprite
    this.batchState = {
      clock: this.clock, opacity: this.opacity, spriteParam: meta?.param ?? 0,
      fogScale: fog ? 1 : 0,
      motionA: new T.Vector4(lift, drag, drag > 0 ? 1 / drag : 0, wander),
      motionB: new T.Vector2(streak, aspect),
    }
    const hasStreak = streak > 0
    const baseKey = `${spriteId(sprite)}|${additive ? 1 : 0}|${hasStreak ? 1 : 0}|${fire ? 1 : 0}|${midPassCopyAllowed() ? 1 : 0}`
    // One pooled material per (batch shape, noise octave count), so identical batches (e.g.
    // EffectWorld.dust + ImpactFx.debris, green + red plasma, embers + crustSparks) build one
    // shader and pipeline while each octave level keeps its own compiled pipeline across transitions.
    const looks = new Map<number, T.SpriteNodeMaterial>()
    const lookKeys = new Map<number, string>()
    const makeLook = (count: number): T.SpriteNodeMaterial => {
      const existing = looks.get(count)
      if (existing) return existing
      const key = `${baseKey}|${count}`
      let entry = sharedParticleMaterials.get(key)
      if (!entry) {
        entry = { material: buildPooledParticleMaterial(sprite, additive, count, hasStreak, fire), refs: 0 }
        sharedParticleMaterials.set(key, entry)
      }
      entry.refs++
      looks.set(count, entry.material)
      lookKeys.set(count, key)
      return entry.material
    }
    this.looks = looks
    this.lookKeys = lookKeys
    const baseOrder = additive ? 4 : 3
    this.mesh=new T.Mesh(this.buffers.geometry,makeLook(octaves));this.mesh.frustumCulled=false;this.mesh.renderOrder=baseOrder
    this.beyond=new T.Mesh(this.buffers.geometry,this.mesh.material)
    this.mesh.userData.particleBatchState = this.batchState
    this.beyond.userData.particleBatchState = this.batchState
    this.mesh.onBeforeRender = () => {
      const live = this.emitted > 0 && this.clock.value <= this.maxExpiry
      if (live) {
        this.buffers.geometry.instanceCount = Math.min(this.emitted, this.capacity)
      } else {
        this.buffers.geometry.instanceCount = 1
        // After rendering one warmup frame (or after all live particles expire), hide the
        // batch so Three skips both near and beyond-water draw calls until the next emit().
        if (!this.inCoveredWarmup) this.mesh.visible = false
      }
    }
    this.beyond.onBeforeRender = () => {
      this.buffers.geometry.instanceCount = this.emitted > 0 && this.clock.value <= this.maxExpiry
        ? Math.min(this.emitted, this.capacity)
        : 1
    }
    // The far-side clone is skipped while the camera and every live particle are on one side of the sea (heights).
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, baseOrder, undefined, this.heights.extent(this.clock))
    this.octaves = octaves
    this.selectLook = count => {
      if (this.octaves === count) return
      this.mesh.material = this.beyond.material = makeLook(count)
      this.octaves = count
    }
    batches.set(this.mesh, this)
  }

  static drawCoveredMinimal(scene: T.Scene, draw: () => void): void {
    const changed = new Map<ParticleBatch, number>()
    const meshShown = new Map<ParticleBatch, boolean>()
    const beyondShown = new Map<ParticleBatch, boolean>()
    try {
      scene.traverse(object => {
        const batch = batches.get(object)
        if (!batch || batch.skipCoveredWarmup) return
        batch.inCoveredWarmup = true
        if (batch.octaves !== 1) {
          changed.set(batch, batch.octaves)
          batch.selectLook(1)
        }
        meshShown.set(batch, batch.mesh.visible)
        beyondShown.set(batch, batch.beyond.visible)
        batch.mesh.visible = true
        batch.beyond.visible = true
      })
      draw()
    } finally {
      for (const [batch, visible] of meshShown) {
        batch.inCoveredWarmup = false
        batch.mesh.visible = visible
      }
      for (const [batch, visible] of beyondShown) batch.beyond.visible = visible
      for (const [batch, count] of changed) batch.selectLook(count)
    }
  }
  /** Reset the emission ring for a new budget, keeping the draw object and its shader. */
  resetCapacity(capacity: number, octaves = this.octaves): void {
    this.selectLook(octaves)
    const previous = this.buffers.geometry
    this.buffers = particleBuffers(capacity)
    this.mesh.geometry = this.buffers.geometry
    this.beyond.geometry = this.buffers.geometry
    this.next = 0
    this.emitted = 0
    this.maxExpiry = -Infinity
    this.heights.clear()
    previous.dispose()
  }
  /** `delay`: born that many seconds from now (nothing drawn until then). */
  emit(position:T.Vector3,velocity:T.Vector3,life:number,size:number,grow:number,color:T.Color,delay=0,snow:boolean|'spray'=false){
    if(!Number.isFinite(position.x+position.y+position.z+velocity.x+velocity.y+velocity.z+life+size+grow+color.r+color.g+color.b+delay)||!(life>0)||!(size>=0))return
    const cap=this.capacity
    const i=this.next;const next=i+1;this.next=next>=cap?0:next;this.emitted++
    const expiry = this.clock.value + delay + life
    if (expiry > this.maxExpiry) this.maxExpiry = expiry
    // The centre's height over its life: y0 + vy f(t) + lift t^2 / 2, with f(t) = (1 - e^-kt) / k
    // (t with no drag) rising to f(life); each term bounded on its own, so the span only widens.
    {
      const k = this.drag, f = k > 0 ? (1 - Math.exp(-k * life)) / k : life, vy = velocity.y
      const rise = 0.5 * (snow === 'spray' ? -SNOW_GRAVITY : this.lift) * life * life
      const y0 = position.y
      this.heights.add(y0 + Math.min(0, vy * f) + Math.min(0, rise), y0 + Math.max(0, vy * f) + Math.max(0, rise), expiry, this.clock.value)
    }
    const wantCount = this.emitted < cap ? this.emitted : cap
    if (this.buffers.geometry.instanceCount !== wantCount) this.buffers.geometry.instanceCount = wantCount
    if (!this.mesh.visible) this.mesh.visible = true
    let vx=velocity.x,vz=velocity.z
    if(this.windShare>0&&this.drift){const g=this.gust;g.x=g.y=g.z=0;this.drift(position.x,position.y,position.z,g);if(Number.isFinite(g.x)&&Number.isFinite(g.z)){vx+=g.x*this.windShare;vz+=g.z*this.windShare}}
    const { records } = this.buffers
    const r = i * RECORD, a = records.array as Float32Array
    a[r + ORIGIN] = position.x; a[r + ORIGIN + 1] = position.y; a[r + ORIGIN + 2] = position.z
    a[r + VELOCITY] = vx; a[r + VELOCITY + 1] = velocity.y; a[r + VELOCITY + 2] = vz
    a[r + SETTINGS] = this.clock.value + delay; a[r + SETTINGS + 1] = life; a[r + SETTINGS + 2] = snow ? -size : size; a[r + SETTINGS + 3] = snow === 'spray' ? -grow : grow
    a[r + TINT] = color.r; a[r + TINT + 1] = color.g; a[r + TINT + 2] = color.b
    // Neighbouring births share one range, so a frame's births are one upload (fx/updateRanges.ts).
    markRange(records, r, RECORD); records.needsUpdate = true
  }
  /**
   * Move every stored birth position by (dx, dz), for a world seam: the world is redrawn one
   * tile over around the player, and particles already in the air must come too. The origins
   * are rewritten in place and the whole buffer uploads once; only the origin moves, since
   * velocities and timings do not depend on where the tile is. This was chosen over a single
   * offset uniform because a uniform would cost a vertex add on every frame forever and every
   * later emit would have to subtract the running offset; a shift is a rare event.
   */
  shift(dx:number,dz:number){
    if (!Number.isFinite(dx) || !Number.isFinite(dz) || (dx === 0 && dz === 0)) return
    if (this.emitted === 0 || this.clock.value > this.maxExpiry) return
    const { records } = this.buffers
    const a=records.array as Float32Array
    for(let i=ORIGIN;i<a.length;i+=RECORD){a[i]+=dx;a[i+2]+=dz}
    // One range over the whole buffer. Emits later this frame add their own small ranges, which
    // overlap it harmlessly; replacing it would upload only those and lose the shift.
    records.clearUpdateRanges();records.addUpdateRange(0,a.length);records.needsUpdate=true
  }
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.detachHalf()
    batches.delete(this.mesh)
    this.beyond.dispose()
    this.mesh.removeFromParent()
    this.mesh.dispose()
    this.mesh.geometry.dispose()
    for (const key of this.lookKeys.values()) {
      const entry = sharedParticleMaterials.get(key)
      if (!entry) continue
      entry.refs--
      if (entry.refs <= 0) {
        sharedParticleMaterials.delete(key)
        entry.material.dispose()
      }
    }
    this.looks.clear()
    this.lookKeys.clear()
  }
}
