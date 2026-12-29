/**
 * Headlight beams added up exactly along each pixel's line of sight (#860, post.beamSum).
 *
 * The froxel volume (froxelFog.ts) finds a beam by sampling its cells. Near a lamp a cell is wider than the
 * beam, so from the side the beam all but vanishes, and the floor that kept it visible far out greys the
 * hill behind an oncoming car. Here nothing is sampled across the beam. Seen from the lamp, points along a
 * line of sight sweep out an angle, and the light falling on them (inverse square, soft to the cone's edge)
 * has a closed form in that angle: one sum a lamp, to the exact depth of the surface behind it.
 *
 * No angle function is called. The ends of the sweep are kept as directions seen from the lamp, so half the sweep has its
 * sine and cosine from products, and the angle itself is that sine and a short series (SWEEP). The light is added up from
 * the middle of the sweep outward, which takes no small difference of large numbers, so a narrow sweep keeps its digits on
 * the graphics card. Lamps that cannot light the line are left out before that.
 *
 * What has no closed form is read at two points of the swept angle: the end of the lamp's reach, the ease
 * away from the lens and the mist's change along the beam. The mist itself is worked out on the CPU, at the
 * lamp and BEAM_MIST_AT metres along it, by the painted cones' own rule (vehicles/effects/cones.ts), so a
 * beam answers to the same air at every graphics level.
 */
import { Vector3, Vector4 } from 'three/webgpu'
import { Break, Fn, If, Loop, clamp, dot, float, inverseSqrt, max, mix, smoothstep, sqrt, uniform, uniformArray, vec2, vec3 } from 'three/tsl'
import { fogValleyFalloff, lightTwilightReadability } from '../../../shared/previewParams'
import { curveOffset } from '../../world/curve'
import { hazeNow } from '../../world/weather/fog'
import { activeFogBanks } from '../../world/weather/fogBanks'
import { sampleFogMap } from '../../world/weather/weatherSample'
import { FROXEL_LAMPS, FROXEL_LAMP_EYE_FADE_FAR, FROXEL_LAMP_EYE_FADE_NEAR, type FroxelLamp, froxelLampEyeFade } from './froxelGrid'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Metres along a beam where its second mist reading is taken. */
export const BEAM_MIST_AT = 12
/** The painted cones' gain, mist scale and dust in clear dusk air (cones.ts): the same air, the same glow. */
export const BEAM_GAIN = 19.6, BEAM_DENSITY_SCALE = 120, BEAM_DUST = 0.00075
/** What makes a buggy's beam as bright as its painted cone 2 m ahead of the lamp, seen from 20 m to the side in thin haze, at a strength of 1. */
export const BEAM_MATCH = 1.75
/** Metres of width a lamp has, so a line of sight through it stays finite, and its growth with distance (about a pixel). */
const SOFT = 0.2, SOFT_FAR = 0.001
/** How much of a beam is taken off looking straight along it, from ahead or behind (#673). */
export const BEAM_HEAD_ON = 0.75
/** Two point Gauss places either side of the middle, as a share of half the sweep. */
const GAUSS = 0.57735
/**
 * An angle less its sine, over the cube of the tangent of half of it, as a series in that tangent squared. Fitted for angles up to
 * 80 degrees (lamps.ts MAX_SPREAD) to 3 parts in ten million.
 */
const SWEEP = [1.33333295, -1.59993195, 1.71222493, -1.75330368, 1.66966287, -1.32412972, 0.720035295, -0.188558707]

/** A lamp as the sum needs it: its place from the eye and its aim as drawn, its reach, the cosine of its half angle, its softness squared and its glow near and far. */
export interface BeamLamp { x: number; y: number; z: number; reach: number; ax: number; ay: number; az: number; edge: number; near: number; far: number; soft: number }

/** The glow of a beam in mist of this density per metre: 0 in none, levelling off in thick fog. */
export function beamGlow(density: number): number {
  return density > 0 && Number.isFinite(density) ? 1 - Math.exp(-density * BEAM_DENSITY_SCALE) : 0
}

/** The light of one beam along the unit ray (rx, ry, rz) from the eye out to `stop` metres. The shader's sum, for checks. */
export function beamAlong(l: BeamLamp, rx: number, ry: number, rz: number, stop: number): number {
  const s0 = l.x * rx + l.y * ry + l.z * rz
  const cx = rx * s0 - l.x, cy = ry * s0 - l.y, cz = rz * s0 - l.z
  const q = cx * cx + cy * cy + cz * cz
  const p = (l.ax * cx + l.ay * cy + l.az * cz) / Math.sqrt(q + 1e-4), along = l.ax * rx + l.ay * ry + l.az * rz
  const r2 = p * p + along * along
  if (!(r2 > l.edge * l.edge) || !(q < l.reach * l.reach)) return 0
  // The two ends of the line as directions from the lamp: x toward the line's nearest point, y along the line. The aim is (p, along).
  const h = Math.sqrt(q + l.soft), near = Math.hypot(h, s0), far = Math.hypot(h, stop - s0)
  let ax = h / near, ay = -s0 / near, bx = h / far, by = (stop - s0) / far
  const inA = ax * p + ay * along > l.edge, inB = bx * p + by * along > l.edge
  if (!inA && !inB && !(p * ay < along * ax && p * by > along * bx)) return 0
  const on = l.edge / r2, off = Math.sqrt(r2 - l.edge * l.edge) / r2
  if (!inA) { ax = p * on + along * off; ay = along * on - p * off }
  if (!inB) { bx = p * on - along * off; by = along * on + p * off }
  // The middle of the sweep, and the sine, the tangent of the half and the width of what lies on either side of it.
  const both = Math.hypot(ax + bx, ay + by), mx = (ax + bx) / both, my = (ay + by) / both
  const sine = Math.max(0, ax * by - ay * bx) / both, u = sine / (1 + both / 2)
  const lean = u ** 3 * SWEEP.reduceRight((sum, k) => sum * u * u + k, 0), w = sine + lean, bow = lean + u * sine * sine
  const level = p * mx + along * my, tilt = p * my - along * mx
  const sum = 2 * w * (level - l.edge) ** 2 + (tilt * tilt - level * level) * bow + 4 * l.edge * level * lean
  let fade = 0
  for (const place of [-w * GAUSS, w * GAUSS]) {
    const c = Math.cos(place), d = Math.sin(place), away = h / Math.max(1e-3, mx * c - my * d)
    const end = Math.max(0, 1 - away / l.reach)
    fade += 0.5 * end * end * froxelLampEyeFade(s0 + away * (my * c + mx * d)) * (l.near + (l.far - l.near) * Math.min(1, away / BEAM_MIST_AT))
  }
  return Math.max(0, (sum / ((1 - l.edge) * (1 - l.edge) * h)) * (1 - BEAM_HEAD_ON * along * along) * fade)
}

const _haze = { density: 0, height: 70, sea: 0 }
const _bank = { coast: 0, valley: 0, top: 0 }
const _a = { x: 0, y: 0, z: 0 }, _b = { x: 0, y: 0, z: 0 }

/** The mist per metre at a place, from the haze read into `_haze`: height haze and fog banks, as the volume and the scene's fog have them. */
function mistAt(x: number, y: number, z: number): number {
  const above = Math.max(0, y - _haze.sea)
  let mist = _haze.density * Math.exp(-above / Math.max(1, _haze.height))
  const banks = activeFogBanks(), map = banks?.map
  if (banks && map && banks.input.detail.value > 0.5) {
    const weights = banks.input.weights.value as { x: number; y: number }
    if (weights.x + weights.y > 0) {
      sampleFogMap(map, x, z, _bank)
      mist += weights.x * _bank.coast * Math.exp(-above / Math.max(1, banks.input.height.value))
      mist += weights.y * _bank.valley * Math.exp(-Math.max(0, above - _bank.top) / Math.max(1, fogValleyFalloff.value))
    }
  }
  return Number.isFinite(mist) && mist > 0 ? mist : 0
}

/** The frame's beams as uniforms, and the node that adds them up. It owns no texture and draws nothing itself. */
export class BeamSum {
  /** Beams with any light this frame. */
  readonly count = uniform(0)
  /** Four rows a lamp: place and reach; aim and edge; light at full width and one over the reach; near glow, far glow and softness. One array, so one binding. */
  private readonly rows = Array.from({ length: FROXEL_LAMPS * 4 }, () => new Vector4())
  private readonly rowsU: N = uniformArray(this.rows, 'vec4')

  /**
   * Take the frame's lamps (froxelLamps.ts) for an eye at `eye`, in air of this share, at `strength` of the painted cone.
   *
   * A lamp's water ceiling is left out on purpose. Its light here already fades to nothing over the first 0.35 m it
   * goes under (cones.ts froxelLampDryShare) while its painted cone takes over, so a wading vehicle's beam crosses
   * from one to the other. The cells cut it at the surface instead, and the beam in the air goes out at once.
   */
  update(eye: Vector3, lamps: readonly FroxelLamp[], count: number, air: number, strength: number): void {
    let n = 0
    if (air > 0 && strength > 0 && count > 0) {
      hazeNow(_haze)
      const dust = BEAM_DUST * Math.min(1, air) * Math.max(0, lightTwilightReadability.value)
      const here = mistAt(eye.x, eye.y, eye.z)
      for (let i = 0; i < count && i < FROXEL_LAMPS; i++) {
        const l = lamps[i], tx = l.x + l.dx * BEAM_MIST_AT, ty = l.y + l.dy * BEAM_MIST_AT, tz = l.z + l.dz * BEAM_MIST_AT
        const mist = mistAt(l.x, l.y, l.z)
        const near = beamGlow(Math.max(mist, dust)), far = beamGlow(Math.max(mistAt(tx, ty, tz), dust))
        // The land and the vehicles are drawn bent round the planet, so the beam is too.
        curveOffset(l.x, l.y, l.z, _a); curveOffset(tx, ty, tz, _b)
        const x = l.x + _a.x - eye.x, y = l.y + _a.y - eye.y, z = l.z + _a.z - eye.z
        let ax = tx + _b.x - l.x - _a.x, ay = ty + _b.y - l.y - _a.y, az = tz + _b.z - l.z - _a.z
        const long = Math.hypot(ax, ay, az), distance = Math.hypot(x, y, z)
        // The mist between the eye and the lamp dims it.
        const gain = strength * BEAM_MATCH * BEAM_GAIN * Math.exp(-0.5 * (here + mist) * distance)
        if (!(near + far > 0) || !(long > 0) || !(gain > 1e-6) || !Number.isFinite(distance + long)) continue
        ax /= long; ay /= long; az /= long
        // What the sum needs of a lamp alone is worked out here, once: half its light, spread over the square of the cone's edge.
        const soft = SOFT + SOFT_FAR * distance, row = n * 4, edge = 1 / Math.sqrt(1 + l.slope * l.slope), light = 0.5 * gain / (1 - edge) ** 2
        this.rows[row].set(x, y, z, l.reach)
        this.rows[row + 1].set(ax, ay, az, edge)
        this.rows[row + 2].set(l.r * light, l.g * light, l.b * light, 1 / l.reach)
        this.rows[row + 3].set(near, far, soft * soft, 0)
        n++
      }
    }
    this.count.value = n
  }

  /** The beams' light between the eye and `stop` metres along the unit `ray`, both in the space the scene is drawn in. */
  light(ray: N, stop: N): N {
    return Fn(() => {
      const out = vec3(0).toVar()
      Loop(FROXEL_LAMPS, ({ i }: { i: N }) => {
        If(float(i).greaterThanEqual(this.count), () => { Break() })
        const row = i.mul(4).toVar()
        const place = this.rowsU.element(row).toVar(), aim = this.rowsU.element(row.add(1)).toVar()
        const s0 = dot(place.xyz, ray).toVar(), across = ray.mul(s0).sub(place.xyz).toVar(), q = dot(across, across).toVar()
        // The aim in the plane of the lamp and the line: x toward the line's nearest point, y along the line.
        const axis = vec2(dot(aim.xyz, across).mul(inverseSqrt(q.add(1e-4))), dot(aim.xyz, ray)).toVar()
        const r2 = dot(axis, axis).toVar(), edge = aim.w, edge2 = edge.mul(edge).toVar()
        // Many pixels stop here: their line of sight never enters this lamp's cone, or passes it out of reach.
        If(r2.greaterThan(edge2).and(q.lessThan(place.w.mul(place.w))), () => {
          const light = this.rowsU.element(row.add(2)).toVar(), air = this.rowsU.element(row.add(3)).toVar()
          // The two ends of the line as directions from the lamp: a at the eye, b at the stop.
          const h2 = q.add(air.z).toVar(), invH = inverseSqrt(h2).toVar(), h = h2.mul(invH).toVar(), run = stop.sub(s0).toVar()
          const a = vec2(h, s0.negate()).mul(inverseSqrt(s0.mul(s0).add(h2))).toVar(), b = vec2(h, run).mul(inverseSqrt(run.mul(run).add(h2))).toVar()
          const lit = dot(a, axis).greaterThan(edge).toVar(), stops = dot(b, axis).greaterThan(edge).toVar()
          // The line is in the cone at one end, or goes in and comes out between them. An end outside moves to the cone's rim.
          If(lit.or(stops).or(axis.x.mul(a.y).lessThan(axis.y.mul(a.x)).and(axis.x.mul(b.y).greaterThan(axis.y.mul(b.x)))), () => {
            const inv = float(1).div(r2).toVar(), on = axis.mul(edge.mul(inv)).toVar(), off = vec2(axis.y, axis.x.negate()).mul(sqrt(r2.sub(edge2)).mul(inv)).toVar()
            If(lit.not(), () => { a.assign(on.add(off)) })
            If(stops.not(), () => { b.assign(on.sub(off)) })
            // The middle of the sweep, and the sine, the tangent of the half (u) and the width (w) of what lies on either side of it.
            const both = a.add(b).toVar(), long2 = dot(both, both).toVar(), invLong = inverseSqrt(max(long2, 1e-12)).toVar(), mid = both.mul(invLong).toVar()
            const sine = max(a.x.mul(b.y).sub(a.y.mul(b.x)), 0).mul(invLong).toVar(), u = sine.div(long2.mul(invLong).mul(0.5).add(1)).toVar(), u2 = u.mul(u).toVar()
            const lean = SWEEP.slice(0, -1).reduceRight((sum: N, k) => sum.mul(u2).add(k), float(SWEEP[SWEEP.length - 1])).mul(u2).mul(u).toVar()
            const w = sine.add(lean).toVar(), bow = lean.add(u.mul(sine).mul(sine))
            const level = dot(axis, mid).toVar(), tilt = axis.x.mul(mid.y).sub(axis.y.mul(mid.x)).toVar(), over = level.sub(edge).toVar()
            const sum = w.mul(2).mul(over.mul(over)).add(tilt.mul(tilt).sub(level.mul(level)).mul(bow)).add(edge.mul(level).mul(lean).mul(4))
            // Both reading places at once, x the nearer and y the farther: the sine and cosine of their angle from the middle, as series.
            const step = w.mul(GAUSS).toVar(), step2 = step.mul(step).toVar()
            const apart = vec2(-1, 1).mul(step.mul(float(1).sub(step2.mul(float(1 / 6).sub(step2.mul(float(1 / 120).sub(step2.mul(1 / 5040)))))))).toVar()
            const along = float(1).sub(step2.mul(float(0.5).sub(step2.mul(float(1 / 24).sub(step2.mul(1 / 720)))))).toVar()
            const away = h.div(max(mid.x.mul(along).sub(mid.y.mul(apart)), 1e-3)).toVar()
            const end = max(float(1).sub(away.mul(light.w)), 0).toVar()
            const lens = smoothstep(float(FROXEL_LAMP_EYE_FADE_NEAR), float(FROXEL_LAMP_EYE_FADE_FAR), s0.add(away.mul(mid.y.mul(along).add(mid.x.mul(apart)))))
            const mist = mix(vec2(air.x), vec2(air.y), clamp(away.mul(1 / BEAM_MIST_AT), 0, 1))
            const amount = sum.mul(invH).mul(axis.y.mul(axis.y).mul(BEAM_HEAD_ON).oneMinus()).mul(dot(end.mul(end).mul(lens), mist))
            out.addAssign(light.xyz.mul(max(amount, 0)))
          })
        })
      })
      return out
    })()
  }
}
