/**
 * Physical headlamps (#304). The owner, 5 December 2026: "The actual physical headlights on all
 * of our vehicles are incredibly boring right now. They should look like reflective,
 * scintillating chrome, potentially even with cool little shiny lenses when they are off, and
 * they should have full glowing bloom effects when they are on."
 *
 * One lamp unit, generated here and shared by every vehicle (bots and remote players too):
 *
 *   - a chrome bezel standing round a recessed, domed lens (real geometry, smooth normals);
 *   - behind the lens, a fluted chrome reflector bowl and a small projector lens at its centre.
 *     These are not geometry: the lens's shader refracts the view ray into the lamp, finds where
 *     it meets the bowl and hands the bowl's fluted normal to the ordinary metal shading, so the
 *     sun, the sky and every light in the scene glint in the flutes and move as the camera or the
 *     vehicle does. The glass dome over it is the material's clear coat: one crisp highlight and
 *     a Fresnel rim. A lens raked back along the body keeps its reflector facing down the road
 *     (lampAim), as a real raked headlamp does;
 *   - lit, the projector and the bowl emit well above the bloom's threshold, so the existing
 *     bloom pass makes the glow (no pass is added), and a soft additive glare with a faint streak
 *     sits at the lens, brightest from straight ahead and gone from behind.
 *
 * Draws: the lamps of all vehicles are one instanced opaque draw; the glare is one more, and a
 * third for its half beyond the water while a water surface is live (sideOfSurface.ts
 * attachWaterHalf: the water then refracts and tints a submerged lamp's glare as it does the bed
 * the lamp lights). The Jet draws its own ribbon housing in the wing. Nothing is loaded.
 *
 * Brightness is the lamp's own (light.headlampGlow): the player's ground beam setting
 * (light.headlightBrightness) dims the road, not the lens. Under water it rises with the beam
 * (lamps.ts underwaterBeam).
 */
import * as T from 'three/webgpu'
import {
  Fn, If, abs, atan, attribute, cameraFar, cameraNear, cameraPosition, cameraViewMatrix, cross, dot, exp, float, inverseSqrt, max, mix,
  normalGeometry, normalView, normalViewGeometry, normalize, perspectiveDepthToViewZ, positionGeometry, positionLocal, positionView, positionWorld,
  refract, sin, uniform, vec2, vec3, vec4, wgslFn,
} from 'three/tsl'
import { enableF16, useShaderF16 } from '../../core/shaderF16'
import { headlampGlare, headlampGlow, headlampOptics, headlampScintillation } from '../../../shared/previewParams'
import { GatedViewportDepthTexture, midPassCopyNode } from '../../core/midPassCopy'
import { addCurvePivots, applyCurve, writeCurvePivot } from '../../world/curve'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'
import { fadeGlowWithWater } from '../../world/water/glowSight'
import { hotExposureNode } from '../skins/hotExposure'
import { NACELLE } from '../buggygen/nacelle'
import { JET_POD_POSE, type LampPose } from './lamps'
import { headlightFadeIn, headlightFadeOut } from './headlights'
import { uploadChanged } from '../../fx/updateRanges'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { resolvedQualityProfile } from '../../core/quality'
import { useAdaptiveRoughEnvironment } from '../../world/terrain/vegBlend'

export { headlampGlare, headlampGlow, headlampOptics, headlampScintillation }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

const hermite = (x: N, e0: number, invSpan: number): T.Node<'float'> => {
  const t = (e0 === 0 ? x.mul(invSpan) : x.sub(e0).mul(invSpan)).clamp(0, 1).toVar()
  return t.mul(t).mul(float(3).sub(t.mul(2)))
}
const invHermite = (x: N, e1: number, invSpan: number): T.Node<'float'> =>
  float(1).sub(hermite(x, e1, invSpan))

/** Most lamps drawn (two per vehicle), as the beams in mist (cones.ts MAX_CONES). */
export const MAX_HEADLAMPS = 128
/** Turns of the unit's outline. Smooth shaded: at a 10 cm lens this is a round rim, not a polygon. */
const SEGMENTS = 24

/**
 * The unit, in lens radii: the lens's edge is radius 1 and it faces -Z. Each pair is
 * [radius, height toward the viewer].
 *   BEZEL  from its buried skirt, up the outside, over the lip and down the inner wall to the
 *          lens's edge: the lens sits below the lip, recessed.
 *   LENS   the dome, from its edge to a crown still under the lip.
 *   POD    a streamlined fairing behind the bezel for a lamp that stands off its hull (the jet).
 */
const BEZEL: readonly (readonly [number, number])[] = [[1.02, -.95], [1.16, -.5], [1.24, -.1], [1.22, .06], [1.14, .11], [1.06, .07], [1, -.07]]
const LENS: readonly (readonly [number, number])[] = [[1, -.07], [.9, -.035], [.72, .01], [.48, .042], [.22, .058]]
const LENS_CROWN = .062
const POD: readonly (readonly [number, number])[] = [[1.16, -.5], [1.14, -1.1], [1.02, -1.9], [.78, -2.8], [.46, -3.6], [.16, -4.15]]
const POD_TIP = -4.3

/** Behind the lens, in lens radii: how deep the bowl's rim plane lies, and the radii of the projector, its shroud and the bowl. */
const DEPTH = .3, CORE = .3, SHROUD = .4, BOWL = 1.02
/** Flutes round the bowl. */
const FLUTES = 40

/** The lamp's light: a cool white, as the buggy's lens faces were (MiraBuggySkin HEAD_LAMP). */
export const HEADLAMP_TINT = new T.Color(.82, .94, 1)
/**
 * A lit lamp's base emission before the shader's shape (the projector's centre is about nine
 * times this): far over the bloom's threshold (FastBloomNode, 0.8) so the lamp blooms at night
 * exposure and under water.
 */
export const HEADLAMP_EMISSION = 3
/** Metres from the camera beyond which a lamp's bezel and lens are not drawn: under a pixel. */
export const HEADLAMP_DETAIL_FAR = 160
/** The glare: its radius in metres at the lens, and the least it may subtend (radians) so a distant lamp still shows. */
export const GLARE_RADIUS = .55, GLARE_MIN_ANGLE = .012
/** Render order of the glare on the camera's side of the water (above the beams in mist, cones.ts CONE_ORDER). */
export const GLARE_ORDER = 6
/** Metres over which the glare fades where it meets the scene behind it. */
const GLARE_SOFT_DEPTH = .5

/** How a kind's lamp is seated at its beam origin (lamps.ts LAMP_POSES), for the right-hand lamp; the left mirrors x. */
export interface HeadlampFit {
  /** The lens's half sizes, metres: across and up. */
  readonly rx: number; readonly ry: number
  /** The unit's depth scale, metres per lens radius. */
  readonly depth: number
  /** The way the lens faces in the vehicle's frame: the body's own surface there. */
  readonly face: readonly [number, number, number]
  /** Metres the unit stands out from the beam origin along `face`, so it covers the lamp face under it. */
  readonly proud: number
  /** Whether the lamp carries its own fairing (it stands off the hull). */
  readonly pod: boolean
}

/**
 * Seats, measured on each generated body at its beam origin:
 *   - buggy: the chrome lip sits below the painted return in the body cage;
 *   - hovercraft: the Lowwing's visor band at its beam origins (hover/lowwing.ts): the band is
 *     about 5 cm tall there, so the unit is a slim capsule lying along it;
 *   - jet: the former nose pods used by the Forge comparison. The fitted ribbon owns its housing.
 */
export const HEADLAMP_FITS: Readonly<Record<'buggy' | 'hovercraft' | 'jet', HeadlampFit>> = {
  buggy: { ...NACELLE, proud: 0, pod: false },
  hovercraft: { rx: .13, ry: .036, depth: .05, face: [.4, .37, -.84], proud: .012, pod: false },
  jet: { rx: .074, ry: .074, depth: .074, face: [.1, -.04, -1], proud: 0, pod: true },
}

export function headlampFitFor(kind: string): HeadlampFit | null {
  if (kind.startsWith('buggy')) return HEADLAMP_FITS.buggy
  return kind === 'hovercraft' || kind === 'jet' ? HEADLAMP_FITS[kind] : null
}

/** One lamp on a vehicle: where its unit sits in the vehicle's frame. */
export interface HeadlampMount {
  /** The unit's frame in the vehicle's: position, rotation and the lens's size. */
  readonly local: T.Matrix4
  /** The unit's rotation in the vehicle's frame. */
  readonly quat: T.Quaternion
  /** Conjugate of `quat`, precomputed so per-frame aim transforms allocate nothing. */
  readonly quatConj: T.Quaternion
  /** The centre of the lens in the vehicle's frame, metres. */
  readonly at: T.Vector3
  readonly pod: boolean
  readonly glareOnly?: boolean
  readonly silvered: boolean
}

const UP = new T.Vector3(0, 1, 0)
/**
 * The two lamps of a vehicle of `kind` drawn at `size`, seated at `pose` (the beam's origin):
 * left, then right. Null for a kind with no fitted lamp.
 */
export function headlampMounts(kind: string, pose: LampPose, size = 1): HeadlampMount[] | null {
  const fit = headlampFitFor(kind)
  if (!fit) return null
  const glareOnly = kind === 'jet' && pose !== JET_POD_POSE
  return [-1, 1].map(side => {
    const face = new T.Vector3(fit.face[0] * side, fit.face[1], fit.face[2]).normalize()
    // The unit faces -Z: its +Z is the way into the body.
    const z = face.clone().negate(), x = new T.Vector3().crossVectors(UP, z).normalize(), y = new T.Vector3().crossVectors(z, x)
    const quat = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(x, y, z))
    const quatConj = quat.clone().conjugate()
    const at = new T.Vector3(pose.x * side, pose.y, pose.z).multiplyScalar(size).addScaledVector(face, fit.proud * size)
    const local = new T.Matrix4().compose(at, quat, new T.Vector3(fit.rx * size, fit.ry * size, fit.depth * size))
    return { local, quat, quatConj, at, silvered: fit === HEADLAMP_FITS.buggy, pod: fit.pod && !glareOnly, glareOnly }
  })
}

/** A surface of revolution about Z from a profile of [radius, height toward the viewer], facing -Z; `tip` closes it at that height. */
function revolve(profile: readonly (readonly [number, number])[], part: number, tip: number | null, outward: boolean): { position: number[]; normal: number[]; part: number[]; index: number[] } {
  const position: number[] = [], index: number[] = []
  const cosS = new Float64Array(SEGMENTS), sinS = new Float64Array(SEGMENTS)
  const stepA = (Math.PI * 2) / SEGMENTS
  for (let s = 0; s < SEGMENTS; s++) { const a = s * stepA; cosS[s] = Math.cos(a); sinS[s] = Math.sin(a) }
  for (const [r, h] of profile) for (let s = 0; s < SEGMENTS; s++) {
    position.push(cosS[s] * r, sinS[s] * r, -h)
  }
  const quad = (a: number, b: number, c: number, d: number) => outward ? index.push(a, b, c, b, d, c) : index.push(a, c, b, b, c, d)
  for (let k = 0; k + 1 < profile.length; k++) for (let s = 0; s < SEGMENTS; s++) {
    const n = (s + 1) % SEGMENTS
    quad(k * SEGMENTS + s, k * SEGMENTS + n, (k + 1) * SEGMENTS + s, (k + 1) * SEGMENTS + n)
  }
  if (tip !== null) {
    const centre = position.length / 3, last = (profile.length - 1) * SEGMENTS
    position.push(0, 0, -tip)
    for (let s = 0; s < SEGMENTS; s++) { const n = (s + 1) % SEGMENTS; if (outward) index.push(last + s, last + n, centre); else index.push(last + n, last + s, centre) }
  }
  // Welded round the turn (the last column joins the first), so the normals are smooth all the way.
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(position, 3)); g.setIndex(index); g.computeVertexNormals()
  const normal = Array.from(g.attributes.normal.array as Float32Array)
  g.dispose()
  return { position, normal, part: new Array(position.length / 3).fill(part), index }
}

function assemble(pieces: readonly ReturnType<typeof revolve>[]): T.BufferGeometry {
  const position: number[] = [], normal: number[] = [], part: number[] = [], index: number[] = []
  for (const p of pieces) {
    const base = position.length / 3
    position.push(...p.position); normal.push(...p.normal); part.push(...p.part)
    for (const i of p.index) index.push(base + i)
  }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(position, 3))
  g.setAttribute('normal', new T.Float32BufferAttribute(normal, 3))
  // 0 on the chrome (bezel, pod), 1 on the lens. The two meet at separate vertices: a crisp edge.
  g.setAttribute('lampPart', new T.Float32BufferAttribute(part, 1))
  addCurvePivots(g, MAX_HEADLAMPS)
  g.setIndex(index)
  g.setAttribute('lampQuat', new T.InstancedBufferAttribute(new Float32Array(MAX_HEADLAMPS * 4), 4).setUsage(T.StreamDrawUsage))
  g.setAttribute('lampAim', new T.InstancedBufferAttribute(new Float32Array(MAX_HEADLAMPS * 4), 4).setUsage(T.StreamDrawUsage))
  g.setAttribute('lampLight', new T.InstancedBufferAttribute(new Float32Array(MAX_HEADLAMPS * 4), 4).setUsage(T.StreamDrawUsage))
  return g
}

/**
 * Which way a profile's faces wind depends on which way it runs; these are checked by the
 * geometry test (every normal of the unit points away from its axis or toward the viewer).
 */
export function headlampGeometry(): T.BufferGeometry {
  return assemble([revolve(BEZEL, 0, null, false), revolve(LENS, 1, LENS_CROWN, false)])
}
export function headlampPodGeometry(): T.BufferGeometry {
  return assemble([revolve(POD, 0, POD_TIP, true)])
}

/** `v` turned by the quaternion node `q` (shared Fn so normalized vector args evaluate once). */
const turn = Fn(([v, q]: [N, N]) => v.add(cross(q.xyz, cross(q.xyz, v).add(v.mul(q.w))).mul(2))) as (v: N, q: N) => N

const headlampSurfaceF16 = wgslFn(`
fn headlampSurfaceF16(lensIn : f32, rIn : f32) -> vec4<f32> {
  if (lensIn <= 0.5) {
    return vec4<f32>(0.84, 0.86, 0.89, 0.16);
  }
  let r = f16(min(rIn, 60000.0));
  var bowlOuter : f16 = 0.0h;
  if (r > ${(BOWL - 0.03).toFixed(4)}h) {
    if (r < ${(BOWL + 0.03).toFixed(4)}h) {
      let t = clamp((r - ${(BOWL - 0.03).toFixed(4)}h) * ${(1 / 0.06).toFixed(4)}h, 0.0h, 1.0h);
      bowlOuter = t * t * (3.0h - t * 2.0h);
    } else {
      bowlOuter = 1.0h;
    }
  }
  var inB : f16 = 0.0h;
  if (r > ${(SHROUD - 0.02).toFixed(4)}h && r < ${(BOWL + 0.03).toFixed(4)}h) {
    inB = 1.0h;
    if (r < ${(SHROUD + 0.02).toFixed(4)}h) {
      let t = clamp((r - ${(SHROUD - 0.02).toFixed(4)}h) * 25.0h, 0.0h, 1.0h);
      inB = t * t * (3.0h - t * 2.0h);
    } else if (r > ${(BOWL - 0.03).toFixed(4)}h) {
      inB = 1.0h - bowlOuter;
    }
  }
  var inC : f16 = 0.0h;
  if (r < ${(CORE + 0.03).toFixed(4)}h) {
    if (r > ${(CORE - 0.03).toFixed(4)}h) {
      let t = clamp((r - ${(CORE - 0.03).toFixed(4)}h) * ${(1 / 0.06).toFixed(4)}h, 0.0h, 1.0h);
      inC = 1.0h - t * t * (3.0h - t * 2.0h);
    } else {
      inC = 1.0h;
    }
  }
  var interior = vec3<f16>(0.015h) + vec3<f16>(0.16h, 0.2h, 0.26h) * inC + vec3<f16>(0.2h, 0.21h, 0.22h) * bowlOuter;
  if (inB > 0.001h) {
    var rGrad : f16 = 1.0h;
    if (r < ${BOWL.toFixed(4)}h) {
      if (r > ${SHROUD.toFixed(4)}h) {
        let t = clamp((r - ${SHROUD.toFixed(4)}h) * ${(1 / (BOWL - SHROUD)).toFixed(4)}h, 0.0h, 1.0h);
        rGrad = t * t * (3.0h - t * 2.0h);
      } else {
        rGrad = 0.0h;
      }
    }
    interior = interior + vec3<f16>(0.93h, 0.95h, 0.97h) * mix(0.5h, 1.0h, rGrad) * inB;
  }
  let rough = mix(0.35h, 0.07h, min(inB + inC, 1.0h));
  return vec4<f32>(vec3<f32>(interior), f32(rough));
}
`)

const headlampGlareF16 = wgslFn(`
fn headlampGlareF16(pIn : vec2<f32>, r2In : f32, glareCol : vec3<f32>, softIn : f32) -> vec3<f32> {
  let p = vec2<f16>(pIn);
  let r2 = f16(r2In);
  var core : f16 = 0.0h;
  var edge : f16 = 1.0h;
  if (r2 < 0.25h) {
    core = exp(r2 * -60.0h);
  } else {
    let t = clamp((sqrt(r2) - 0.5h) * 2.0h, 0.0h, 1.0h);
    edge = 1.0h - t * t * (3.0h - t * 2.0h);
  }
  let halo = exp(r2 * -7.0h) * 0.16h;
  var streak : f16 = 0.0h;
  let py2 = p.y * p.y;
  if (py2 < 0.01h) {
    streak = streak + exp(py2 * -1400.0h - abs(p.x) * 4.5h) * 0.3h;
  }
  let px2 = p.x * p.x;
  if (px2 < 0.01h) {
    streak = streak + exp(px2 * -1400.0h - abs(p.y) * 7.0h) * 0.1h;
  }
  let gain = (core + halo + streak) * edge * f16(softIn);
  return vec3<f32>(max(vec3<f16>(min(glareCol, vec3<f32>(60000.0))) * gain, vec3<f16>(0.0h)));
}
`)

/** The bezel, lens and pod's one material. `sparkle` is light.headlampScintillation. */
export function headlampMaterial(sparkle: N, fading: N): T.MeshStandardNodeMaterial {
  const isMobile = resolvedQualityProfile() === 'mobile'
  const m = isMobile ? new T.MeshStandardNodeMaterial() : new T.MeshPhysicalNodeMaterial()
  m.name = 'headlamp-optics'
  const lens = attribute('lampPart', 'float') as N
  const q = attribute('lampQuat', 'vec4') as N
  // lampAim is per-instance constant: hoist aim and its orthonormal basis (u, v) to vertex varyings
  // so both lensRay and lensShade skip normalize(cross(up, aim)) and cross(aim, u) per fragment.
  // The fourth aim component marks silvered Buggy reflectors in the shared draw.
  const lampAim = attribute('lampAim', 'vec4') as N
  const silvered = lampAim.w
  const aimRaw = normalize(lampAim.xyz).toVar() as N
  const uRaw = normalize(vec3(aimRaw.z, 0, aimRaw.x.negate())).toVar() as N
  const vRaw = cross(aimRaw, uRaw) as N
  // The desktop pipeline uses all 16 varying slots. Carry the flag with the direction.
  const aimAndFinish = vec4(aimRaw, silvered).toVarying('vLampAim') as N
  const aim = aimAndFinish.xyz as N
  const uBasis = uRaw.toVarying('vLampU') as N
  const vBasis = vRaw.toVarying('vLampV') as N
  const light = attribute('lampLight', 'vec4') as N
  // Pack hot-exposed emissive colour and lit flag into one vec4 varying so unlit headlamps
  // skip duplicate view transforms, bowl speculars, core exp(), and bezel rim math.
  // The recessed projector also emits when the light switch has no fade.
  const vHotLight = vec4(light.xyz.mul(hotExposureNode()).mul(max(fading, silvered)), light.w).toVarying('vHeadlampLight')
  const P = positionGeometry as N
  // Compute lens-local view vector once inside lens > 0.5 so lensRay and lit bowl specular
  // share one normalize + quaternion rotation instead of evaluating both twice.
  const lensView = Fn(() => {
    const v = vec3(0, 0, 1).toVar() as N
    If(lens.greaterThan(0.5), () => {
      // turn(unitVec, unitQuat) preserves unit length: skip redundant outer normalize().
      v.assign(turn(normalize(cameraPosition.sub(positionWorld)), vec4(q.xyz.negate(), q.w)))
    })
    return v
  })().toVar() as N
  // Guard all interior lens optics (refract, atan, 3x sin, exp, normalize) behind lens > 0.5
  // so chrome bezels and jet pods (~65% of surface area) pay zero optical shader cost.
  const lensRay = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar() as N
    If(lens.greaterThan(0.5), () => {
      const glass = normalize(normalGeometry) as N
      const inward = refract(lensView.negate(), glass, float(1 / 1.45)).toVar() as N
      const back = aim.negate().toVar() as N
      const hit = P.add(inward.mul(float(DEPTH).sub(dot(P, back)).div(max(dot(inward, back), float(.3))))).toVar() as N
      const qx = dot(hit, uBasis).toVar() as N, qy = dot(hit, vBasis).toVar() as N
      const rSq = qx.mul(qx).add(qy.mul(qy)).toVar() as N
      const invR = inverseSqrt(max(rSq, float(1e-8))).toVar() as N
      out.assign(vec4(qx, qy, rSq.mul(invR), invR))
    })
    return out
  })().toVar() as N
  const r = lensRay.z as N
  const lensShade = Fn(() => {
    // normalView resolves this material's own normalNode. Starting from it makes this
    // function recursive: Three then reads a fresh zero W for emission outside NORMAL.
    const out = vec4(normalViewGeometry, float(0)).toVar() as N
    const isLit = vHotLight.w.greaterThan(0.001)
    If(lens.greaterThan(0.5), () => {
      const qx = lensRay.x as N, qy = lensRay.y as N
      const radial = uBasis.mul(qx).add(vBasis.mul(qy)).mul(lensRay.w).toVar() as N
      // Compute lens-only core/bowl masks inside lens > 0.5 so chrome bezels & jet pods skip 3 smoothsteps.
      // Rise [0.38, 0.42] and fall [0.99, 1.05] never overlap: skip both Hermites across bowl interior [0.42, 0.99].
      const inB = float(0).toVar() as N
      If(r.greaterThan(SHROUD - .02).and(r.lessThan(BOWL + .03)), () => {
        inB.assign(1)
        If(r.lessThan(SHROUD + .02), () => { inB.assign(hermite(r, SHROUD - .02, 25)) })
          .ElseIf(r.greaterThan(BOWL - .03), () => { inB.assign(invHermite(r, BOWL - .03, 1 / .06)) })
      })
      const inC = float(0).toVar() as N
      If(r.lessThan(CORE + .03), () => {
        If(r.greaterThan(CORE - .03), () => { inC.assign(invHermite(r, CORE - .03, 1 / .06)) })
          .Else(() => { inC.assign(1) })
      })
      const rest = max(float(1).sub(inB).sub(inC), float(0)) as N
      const innerSum = aim.mul(rest).toVar() as N
      const bowlLit = float(0).toVar() as N
      // Skip flute atan()/sin(), bowl normalize, and specular spark outside the reflector bowl (~40% of lens pixels).
      If(inB.greaterThan(0.001), () => {
        const tangent = cross(aim, radial) as N
        const flute = sin(atan(qy, qx).mul(FLUTES)) as N
        const bowlNormal = normalize(aim.sub(radial.mul(r.mul(.85)))
          .add(tangent.mul(flute.mul(.55).mul(sparkle)))
          .add(radial.mul(sin(r.mul(52)).mul(.1).mul(sparkle)))).toVar() as N
        innerSum.addAssign(bowlNormal.mul(inB))
        // Reuse lensView when lit instead of recomputing normalize + quaternion rotation.
        If(isLit, () => {
          const s1 = abs(dot(bowlNormal, lensView)).toVar() as N
          const s2 = s1.mul(s1).toVar() as N
          const s4 = s2.mul(s2).toVar() as N
          const spark = s4.mul(s4) as N
          bowlLit.assign(inB.mul(float(.25).add(spark.mul(1.6))))
        })
      })
      // Skip core sin(r*90) and normalize outside the inner projector core (~90% of lens pixels).
      If(inC.greaterThan(0.001), () => {
        const coreNormal = normalize(aim.add(radial.mul(r.mul(1 / CORE * .9))).add(radial.mul(sin(r.mul(90)).mul(.1)))) as N
        innerSum.addAssign(coreNormal.mul(inC))
      })
      const inner = normalize(innerSum) as N
      // turn(inner, q) is unit-length and cameraViewMatrix is orthonormal: skip redundant normalize().
      const innerView = cameraViewMatrix.mul(vec4(turn(inner, q), 0)).xyz as N
      const lit = float(0).toVar() as N
      // Skip onAxis dot and core exp() when headlamps are off or outside r <= 0.9 (exp(-(0.9/0.24)^2) < 1e-6).
      If(isLit, () => {
        const axisCos = max(dot(lensView, aim), float(0)).toVar() as N
        const onAxis = axisCos.mul(axisCos) as N
        const core = float(0).toVar() as N
        If(r.lessThan(0.9), () => {
          const rCore = r.mul(1 / .24).toVar() as N
          core.assign(exp(rCore.mul(rCore).negate()).mul(9))
        })
        lit.assign(core.add(bowlLit).mul(mix(float(.3), float(1), onAxis)))
      })
      out.assign(vec4(innerView, lit))
    }).Else(() => {
      If(isLit, () => {
        const bLen2 = dot(P.xy, P.xy).toVar() as N
        If(bLen2.lessThan(1.14 * 1.14), () => {
          If(bLen2.greaterThan(1.0), () => { out.w.assign(invHermite(bLen2.sqrt(), 1, 1 / .14).mul(.12)) })
            .Else(() => { out.w.assign(.12) })
        })
      })
    })
    return out
  })().toVar() as N
  m.normalNode = lensShade.xyz
  if (!isMobile) {
    // The glass dome over it all (desktop physical clearcoat; mobile uses lean Standard + adaptive PMREM).
    const phys = m as T.MeshPhysicalNodeMaterial
    phys.clearcoatRoughnessNode = float(.03)
    phys.clearcoatNormalNode = normalView
  }
  // Guard lens interior albedo + roughness smoothsteps behind lens > 0.5 so chrome bezels and jet pods skip them.
  const surfaceCR = (Fn((_: unknown[], builder: N) => {
    if (useShaderF16(builder)) {
      enableF16(builder)
      return headlampSurfaceF16({ lensIn: lens, rIn: r })
    }
    const out = vec4(.84, .86, .89, .16).toVar() as N
    If(lens.greaterThan(0.5), () => {
      const bowlOuter = float(0).toVar() as N
      If(r.greaterThan(BOWL - .03), () => {
        If(r.lessThan(BOWL + .03), () => { bowlOuter.assign(hermite(r, BOWL - .03, 1 / .06)) }).Else(() => { bowlOuter.assign(1) })
      })
      const inB = float(0).toVar() as N
      If(r.greaterThan(SHROUD - .02).and(r.lessThan(BOWL + .03)), () => {
        inB.assign(1)
        If(r.lessThan(SHROUD + .02), () => { inB.assign(hermite(r, SHROUD - .02, 25)) })
          .ElseIf(r.greaterThan(BOWL - .03), () => { inB.assign(float(1).sub(bowlOuter)) })
      })
      const inC = float(0).toVar() as N
      If(r.lessThan(CORE + .03), () => {
        If(r.greaterThan(CORE - .03), () => { inC.assign(invHermite(r, CORE - .03, 1 / .06)) }).Else(() => { inC.assign(1) })
      })
      const interior = vec3(.015).add(vec3(.16, .2, .26).mul(inC)).add(vec3(.2, .21, .22).mul(bowlOuter)).toVar() as N
      If(inB.greaterThan(0.001), () => {
        const rGrad = float(1).toVar() as N
        If(r.lessThan(BOWL), () => {
          If(r.greaterThan(SHROUD), () => { rGrad.assign(hermite(r, SHROUD, 1 / (BOWL - SHROUD))) }).Else(() => { rGrad.assign(0) })
        })
        interior.addAssign(vec3(.93, .95, .97).mul(mix(float(.5), float(1), rGrad)).mul(inB))
      })
      const rough = mix(float(.35), float(.07), inB.add(inC).min(1)) as N
      out.assign(vec4(interior, rough))
    })
    return out
  })() as N).toVar() as N
  // PostChain's normals pre-pass writes the normal alone: there the lens interior's colour and
  // roughness, the lit glow and the dome's coat give way to constants; every other pass is unchanged.
  m.colorNode = skipInNormalsPrePass(surfaceCR.xyz, vec3(.5))
  m.metalnessNode = float(1)
  m.roughnessNode = skipInNormalsPrePass(surfaceCR.w, float(1))
  // Even with no sky to reflect, retain a faint silver return through the glass.
  // Scale by the reflector albedo so the shroud and flutes remain distinct.
  const silver = surfaceCR.xyz.mul(aimAndFinish.w.mul(lens).mul(.42))
  m.emissiveNode = skipInNormalsPrePass(vHotLight.xyz.mul(lensShade.w).add(silver), vec3(0))
  if (!isMobile) {
    (m as T.MeshPhysicalNodeMaterial).clearcoatNode = skipInNormalsPrePass(lens, float(0))
  } else {
    useAdaptiveRoughEnvironment(m, 0.35)
  }
  m.userData.leanFog = 'fx'
  applyCurve(m, 'vehicle')
  return m
}

/**
 * The glare at a lit lens: a soft core, a wide faint halo and a thin streak, all gone by the quad's edge.
 * One material for both water halves: which half a draw is comes from its mesh (waterHalfWeight 'auto').
 */
export function headlampGlareMaterial(fading: N): T.MeshBasicNodeMaterial {
  const m = new T.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: T.AdditiveBlending, fog: false })
  m.name = 'headlamp-glare'
  const depthTex = new GatedViewportDepthTexture()
  // glareAt and glareLight are per-instance constants: evaluate waterHalfWeight (10 wave sines) and
  // hotExposure once per vertex, skip hotExposure on the inactive water half, and collapse inactive quads.
  const sideVert = waterHalfWeight(attribute('glareAt', 'vec3'), 'auto').toVar() as N
  const light = attribute('glareLight', 'vec4') as N
  const glareVisible = sideVert.greaterThan(0.001).toVar()
  const vGlare = Fn(() => {
    const out = vec4(0, 0, 0, 0).toVar() as N
    If(glareVisible, () => {
      // W is zero on the hidden water half, one plus the cold-air gain otherwise.
      out.assign(vec4(light.xyz.mul(hotExposureNode()).mul(sideVert), light.w.add(1)))
    })
    return out
  })().toVarying('vGlare') as N
  // Three applies the lamp's instance matrix before positionNode. Retain that transform
  // on the active water half. The zero-duration profile keeps the shipped vertex path.
  const placed = fading.greaterThan(0).select(positionLocal, positionGeometry)
  m.positionNode = glareVisible.select(placed, vec3(0))
  m.colorNode = Fn((_: unknown[], builder: N) => {
    const useF16 = useShaderF16(builder)
    if (useF16) enableF16(builder)
    const out = vec3(0).toVar()
    const p = positionGeometry.xy as N
    const r2 = dot(p, p).toVar() as N
    // Skip all 6 exp(), sqrt(), and depth buffer fetch outside the glare disc or on the inactive water half.
    If(r2.lessThan(1).and(vGlare.w.greaterThan(0.001)), () => {
      // Where it meets the world behind it (cones.ts): soft where the depth copy is allowed.
      const soft = float(1).toVar()
      If(midPassCopyNode.greaterThan(0.5), () => {
        const sceneZ = perspectiveDepthToViewZ(depthTex.x, cameraNear, cameraFar) as N
        const dz = positionView.z.sub(sceneZ).toVar() as N
        If(dz.lessThan(GLARE_SOFT_DEPTH), () => {
          If(dz.greaterThan(0), () => { soft.assign(hermite(dz, 0, 1 / GLARE_SOFT_DEPTH)) })
            .Else(() => { soft.assign(0) })
        })
      })
      if (useF16) {
        out.assign(headlampGlareF16({ pIn: p, r2In: r2, glareCol: vGlare.xyz, softIn: soft }))
      } else {
        // exp(-60 * 0.25) = exp(-15) < 3.1e-7: skip core exp() on the outer 75% of the glare disc,
        // and skip edge sqrt()+smoothstep() on the inner 25% where r <= 0.5 gives edge == 1.
        const core = float(0).toVar() as N
        const edge = float(1).toVar() as N
        If(r2.lessThan(0.25), () => {
          core.assign(exp(r2.mul(-60)))
        }).Else(() => {
          edge.assign(invHermite(r2.sqrt(), .5, 2))
        })
        const halo = exp(r2.mul(-7)).mul(.16) as N
        // Combine streak exp products into single exp() calls and guard to hairline bands (exp(-14) < 1e-6).
        const streak = float(0).toVar() as N
        const py2 = p.y.mul(p.y).toVar() as N
        If(py2.lessThan(0.01), () => {
          streak.addAssign(exp(py2.mul(-1400).sub(abs(p.x).mul(4.5))).mul(.3))
        })
        const px2 = p.x.mul(p.x).toVar() as N
        If(px2.lessThan(0.01), () => {
          streak.addAssign(exp(px2.mul(-1400).sub(abs(p.y).mul(7))).mul(.1))
        })
        out.assign(max(vGlare.xyz.mul(core.add(halo).add(streak)).mul(edge).mul(soft), vec3(0)))
      }
      // Reuse the lens disc and its depth fade. Leave both the streak and the road beam alone.
      If(vGlare.w.greaterThan(1), () => {
        const d = r2.sqrt().toVar() as N
        const scatter = vGlare.w.sub(1).mul(.042).div(d.add(.12)).mul(invHermite(d, .25, 1 / .75))
        out.addAssign(vGlare.xyz.mul(scatter).mul(soft))
      })
    })
    return out
  })()
  applyCurve(m, 'vehicle')
  // Unfogged (additive): dims with the water as the lamp's housing does (issue 501).
  return fadeGlowWithWater(m, 'additive')
}

/** How much of a lamp's glare shows from `facing`, the cosine between its beam and the way to the eye: none from the side or behind. */
export function glareFacing(facing: number): number {
  const t = Math.min(1, Math.max(0, (facing - .05) / .8))
  return t * t * (3 - 2 * t)
}

const hidden = new T.Matrix4().makeScale(0, 0, 0)
const world = new T.Matrix4(), worldQuat = new T.Quaternion(), lampQuat = new T.Quaternion()
const at = new T.Vector3(), toEye = new T.Vector3(), aimLocal = new T.Vector3(), aimWorld = new T.Vector3(), scale = new T.Vector3(), glareAt = new T.Vector3()

/** Upload the first `n` slots of a batch, each attribute only if it changed (fx/updateRanges.ts uploadChanged). */
function uploadBatch(mesh: T.InstancedMesh, attrs: readonly T.InstancedBufferAttribute[], n: number): void {
  uploadChanged(mesh.instanceMatrix, n)
  for (let i = 0; i < attrs.length; i++) uploadChanged(attrs[i], n)
}

/** Every vehicle's lamps: the instanced draws and what is written to them each frame. */
export class HeadlampBatch {
  readonly fading = uniform(0)
  readonly sparkle = uniform(Number(headlampScintillation.value))
  readonly housing: T.InstancedMesh
  readonly pods: T.InstancedMesh
  readonly glare: T.InstancedMesh
  readonly glareBeyond: T.InstancedMesh
  private readonly housingQuat: T.InstancedBufferAttribute
  private readonly housingAim: T.InstancedBufferAttribute
  private readonly housingLight: T.InstancedBufferAttribute
  private readonly podQuat: T.InstancedBufferAttribute
  private readonly podAim: T.InstancedBufferAttribute
  private readonly podLight: T.InstancedBufferAttribute
  private readonly glareLightAttr: T.InstancedBufferAttribute
  private readonly glareAtAttr: T.InstancedBufferAttribute
  private readonly housingAttrs: readonly T.InstancedBufferAttribute[]
  private readonly podAttrs: readonly T.InstancedBufferAttribute[]
  private readonly glareAttrs: readonly T.InstancedBufferAttribute[]
  private readonly detach: () => void
  private readonly eye = new T.Vector3()
  private eyeRx = 1; private eyeRy = 0; private eyeRz = 0
  private eyeUx = 0; private eyeUy = 1; private eyeUz = 0
  private eyeFx = 0; private eyeFy = 0; private eyeFz = 1
  private lamp = 0
  private pod = 0
  private flare = 0
  /** Lamps, pods and glares written this frame, for the readouts and the tests. */
  readonly drawn = { lamps: 0, pods: 0, glares: 0 }
  /**
   * The most slots ever written to each draw. Every frame collapses and sends up to here, not
   * only what the last frame used: a frame's pending range is replaced by the next frame's, so a
   * shorter one could leave a lamp from an earlier frame in the GPU's copy (seen on WebGL 2, the
   * frame after the preview went off).
   */
  private readonly peak = { lamps: 1, pods: 1, glares: 1 }

  constructor() {
    const material = headlampMaterial(this.sparkle, this.fading)
    this.housing = new T.InstancedMesh(headlampGeometry(), material, MAX_HEADLAMPS)
    this.housing.name = 'headlamps'
    this.pods = new T.InstancedMesh(headlampPodGeometry(), material, MAX_HEADLAMPS)
    this.pods.name = 'headlamp-pods'
    const quad = new T.PlaneGeometry(2, 2)
    addCurvePivots(quad, MAX_HEADLAMPS)
    quad.setAttribute('glareLight', new T.InstancedBufferAttribute(new Float32Array(MAX_HEADLAMPS * 4), 4).setUsage(T.StreamDrawUsage))
    quad.setAttribute('glareAt', new T.InstancedBufferAttribute(new Float32Array(MAX_HEADLAMPS * 3), 3).setUsage(T.StreamDrawUsage))
    this.glare = new T.InstancedMesh(quad, headlampGlareMaterial(this.fading), MAX_HEADLAMPS)
    this.glare.name = 'headlamp-glare'
    this.glare.renderOrder = GLARE_ORDER
    this.glareBeyond = new T.InstancedMesh(quad, this.glare.material, MAX_HEADLAMPS)
    // One set of instances for both halves: written once, drawn twice.
    this.glareBeyond.instanceMatrix = this.glare.instanceMatrix
    for (const mesh of [this.housing, this.pods, this.glare, this.glareBeyond]) {
      mesh.frustumCulled = false; mesh.count = 0; mesh.castShadow = false
      // A new instanced mesh holds identity matrices: collapse every slot until a lamp is written to it.
      ;(mesh.instanceMatrix.array as Float32Array).fill(0)
      mesh.instanceMatrix.setUsage(T.StreamDrawUsage)
    }
    this.housing.receiveShadow = this.pods.receiveShadow = true
    // Each glare picks its half by its lamp (glareAt), so the far half draws only while a lamp
    // glaring in the last frame drawn is past the sea from the camera's side.
    this.detach = attachWaterHalf(this.glare, this.glareBeyond, GLARE_ORDER, undefined, { read: out => this.glareHeights(out) })
    this.glareBeyond.count = 0
    this.housingQuat = this.housing.geometry.getAttribute('lampQuat') as T.InstancedBufferAttribute
    this.housingAim = this.housing.geometry.getAttribute('lampAim') as T.InstancedBufferAttribute
    this.housingLight = this.housing.geometry.getAttribute('lampLight') as T.InstancedBufferAttribute
    this.podQuat = this.pods.geometry.getAttribute('lampQuat') as T.InstancedBufferAttribute
    this.podAim = this.pods.geometry.getAttribute('lampAim') as T.InstancedBufferAttribute
    this.podLight = this.pods.geometry.getAttribute('lampLight') as T.InstancedBufferAttribute
    this.glareLightAttr = this.glare.geometry.getAttribute('glareLight') as T.InstancedBufferAttribute
    this.glareAtAttr = this.glare.geometry.getAttribute('glareAt') as T.InstancedBufferAttribute
    this.housingAttrs = [this.housingQuat, this.housingAim, this.housingLight]
    this.podAttrs = [this.podQuat, this.podAim, this.podLight]
    this.glareAttrs = [this.glareLightAttr, this.glareAtAttr]
  }

  /** The heights of the lamps that glared in the last frame drawn. */
  private glareHeights(out: { min: number; max: number; empty: boolean }): boolean {
    const at = this.glareAtAttr.array as Float32Array, n = this.drawn.glares
    let lo = Infinity, hi = -Infinity
    for (let i = 0; i < n; i++) {
      const y = at[i * 3 + 1]
      if (!Number.isFinite(y)) return false
      if (y < lo) lo = y
      if (y > hi) hi = y
    }
    out.empty = !(lo <= hi)
    out.min = lo; out.max = hi
    return true
  }

  /** The draws to put in the scene; the glare's far half hangs from its near half. */
  get meshes(): T.InstancedMesh[] { return [this.housing, this.pods, this.glare] }

  /** Room for `lamps` lamps: both glare halves and the bezels draw this many slots. */
  setCount(lamps: number): void {
    const n = Math.min(MAX_HEADLAMPS, lamps)
    this.housing.count = this.pods.count = this.glare.count = this.glareBeyond.count = n
  }

  /** Start a frame's lamps as `camera` sees them. */
  begin(camera: T.Camera): void {
    this.lamp = this.pod = this.flare = 0
    const ce = camera.matrixWorld.elements
    this.eye.set(ce[12], ce[13], ce[14])
    // Extract orthonormal camera basis once per frame instead of Matrix4.decompose() + per-lamp compose().
    const rl = Math.sqrt(ce[0] * ce[0] + ce[1] * ce[1] + ce[2] * ce[2]) || 1
    const ul = Math.sqrt(ce[4] * ce[4] + ce[5] * ce[5] + ce[6] * ce[6]) || 1
    const fl = Math.sqrt(ce[8] * ce[8] + ce[9] * ce[9] + ce[10] * ce[10]) || 1
    const invRl = 1 / rl, invUl = 1 / ul, invFl = 1 / fl
    this.eyeRx = ce[0] * invRl; this.eyeRy = ce[1] * invRl; this.eyeRz = ce[2] * invRl
    this.eyeUx = ce[4] * invUl; this.eyeUy = ce[5] * invUl; this.eyeUz = ce[6] * invUl
    this.eyeFx = ce[8] * invFl; this.eyeFy = ce[9] * invFl; this.eyeFz = ce[10] * invFl
    this.fading.value = Number(headlightFadeIn.value > 0 || headlightFadeOut.value > 0)
    this.sparkle.value = Number(headlampScintillation.value)
  }

  /**
   * One vehicle's lamps. `vehicle` is its world matrix, `axis` its beam's direction in its own
   * frame (lamps.ts lampAxis), `size` the scale it is drawn at, and `lit` how brightly its lamps
   * burn: 0 off, 1 on in air, more under water.
   */
  write(vehicle: T.Matrix4, mounts: readonly HeadlampMount[], axis: T.Vector3, lit: number, size = 1, coldAir = 0): void {
    const glow = lit * Number(headlampGlow.value), glareGain = lit * Number(headlampGlare.value)
    // Skip Matrix4.decompose() and per-mount projections for distant unlit vehicles (e.g., daytime bots).
    if (glareGain <= 0) {
      const ve = vehicle.elements
      const cdx = ve[12] - this.eye.x, cdy = ve[13] - this.eye.y, cdz = ve[14] - this.eye.z
      const coarseFar = HEADLAMP_DETAIL_FAR + 16 * Math.max(1, size)
      if (cdx * cdx + cdy * cdy + cdz * cdz > coarseFar * coarseFar) return
    }
    vehicle.decompose(at, worldQuat, scale)
    aimWorld.copy(axis).applyQuaternion(worldQuat)
    const detailFarSq = HEADLAMP_DETAIL_FAR * HEADLAMP_DETAIL_FAR
    for (let m = 0; m < mounts.length; m++) {
      const mount = mounts[m]
      at.copy(mount.at).applyMatrix4(vehicle)
      toEye.copy(this.eye).sub(at)
      const distSq = toEye.lengthSq()
      if (!mount.glareOnly && distSq < detailFarSq && this.lamp < this.housing.count) {
        const i = this.lamp++
        world.multiplyMatrices(vehicle, mount.local)
        this.housing.setMatrixAt(i, world)
        writeCurvePivot(this.housing.geometry, i, vehicle)
        lampQuat.multiplyQuaternions(worldQuat, mount.quat)
        aimLocal.copy(axis).applyQuaternion(mount.quatConj)
        this.housingQuat.setXYZW(i, lampQuat.x, lampQuat.y, lampQuat.z, lampQuat.w)
        this.housingAim.setXYZW(i, aimLocal.x, aimLocal.y, aimLocal.z, mount.silvered ? 1 : 0)
        const e = HEADLAMP_EMISSION * glow
        this.housingLight.setXYZW(i, HEADLAMP_TINT.r * e, HEADLAMP_TINT.g * e, HEADLAMP_TINT.b * e, lit)
        if (mount.pod && this.pod < this.pods.count) {
          const k = this.pod++
          this.pods.setMatrixAt(k, world)
          writeCurvePivot(this.pods.geometry, k, vehicle)
          this.podQuat.setXYZW(k, lampQuat.x, lampQuat.y, lampQuat.z, lampQuat.w)
          this.podAim.setXYZW(k, aimLocal.x, aimLocal.y, aimLocal.z, 0)
          this.podLight.setXYZW(k, 0, 0, 0, 0)
        }
      }
      if (glareGain <= 0 || distSq <= 1e-6 || this.flare >= this.glare.count) continue
      const distance = Math.sqrt(distSq), invDist = 1 / distance
      const seen = glareFacing(toEye.dot(aimWorld) * invDist)
      if (seen > 0) {
        const i = this.flare++
        // Wide enough to show from far off, and dimmer by as much as it was widened.
        const natural = GLARE_RADIUS * size, radius = Math.max(natural, distance * GLARE_MIN_ANGLE)
        // Stood off toward the eye, clear of the lamp's own nose, and never past the eye.
        glareAt.copy(at).addScaledVector(toEye, Math.min(.3 * size, distance * .5) * invDist)
        const we = world.elements
        we[0] = this.eyeRx * radius; we[1] = this.eyeRy * radius; we[2] = this.eyeRz * radius; we[3] = 0
        we[4] = this.eyeUx * radius; we[5] = this.eyeUy * radius; we[6] = this.eyeUz * radius; we[7] = 0
        we[8] = this.eyeFx; we[9] = this.eyeFy; we[10] = this.eyeFz; we[11] = 0
        we[12] = glareAt.x; we[13] = glareAt.y; we[14] = glareAt.z; we[15] = 1
        this.glare.setMatrixAt(i, world)
        writeCurvePivot(this.glare.geometry, i, vehicle)
        const e = seen * glareGain * natural / radius
        const mist = coldAir * T.MathUtils.smoothstep(distance, .4, 1.2) * (1 - T.MathUtils.smoothstep(distance, 20, 40))
        this.glareLightAttr.setXYZW(i, HEADLAMP_TINT.r * e, HEADLAMP_TINT.g * e, HEADLAMP_TINT.b * e, mist)
        this.glareAtAttr.setXYZ(i, at.x, at.y, at.z)
      }
    }
  }

  /** Finish the frame: collapse the slots nothing wrote and send what changed. */
  end(): void {
    const { housing, pods, glare } = this
    const peak = this.peak
    const prevLamps = this.drawn.lamps, prevPods = this.drawn.pods, prevGlares = this.drawn.glares
    peak.lamps = Math.max(peak.lamps, this.lamp); peak.pods = Math.max(peak.pods, this.pod); peak.glares = Math.max(peak.glares, this.flare)
    if (this.lamp > 0 || prevLamps > 0) {
      for (let i = this.lamp; i < peak.lamps; i++) housing.setMatrixAt(i, hidden)
      uploadBatch(housing, this.housingAttrs, peak.lamps)
    }
    if (this.pod > 0 || prevPods > 0) {
      for (let i = this.pod; i < peak.pods; i++) pods.setMatrixAt(i, hidden)
      uploadBatch(pods, this.podAttrs, peak.pods)
    }
    if (this.flare > 0 || prevGlares > 0) {
      for (let i = this.flare; i < peak.glares; i++) glare.setMatrixAt(i, hidden)
      uploadBatch(glare, this.glareAttrs, peak.glares)
    }
    this.drawn.lamps = this.lamp; this.drawn.pods = this.pod; this.drawn.glares = this.flare
  }

  dispose(): void {
    this.detach()
    for (const mesh of [this.housing, this.pods, this.glare, this.glareBeyond]) { mesh.removeFromParent(); mesh.dispose() }
    this.housing.geometry.dispose(); this.pods.geometry.dispose(); this.glare.geometry.dispose()
    ;(this.housing.material as T.Material).dispose()
    ;(this.glare.material as T.Material).dispose(); (this.glareBeyond.material as T.Material).dispose()
  }
}
