/**
 * World arch (#993): far land in dim light, from the last of its day to the first of the next.
 *
 * The game draws the paint of everything outdoors toward its ground's as the light goes (#1156,
 * `sky/dimLight.ts`), and lets nothing outdoors go black at night (#715, #1035): ground and rock show
 * a least light of their own (`alpineCliffs/surface.ts` `outdoorMinimum`), and what stands on them takes
 * it as light on its paint (`sky/dimLightNodes.ts` `dimMinimumLight`). Without the same here Alpine's pale
 * leaves at sunset showed twice as bright through the opening as among them, and rock turned from the starlight was black.
 *
 * Those shader pieces read numbers set for the world round the player, in the camera's own frame. The far
 * world has its own hour and its own ground, so the same sums stand here over its own numbers, with the
 * game's limits. `tests/world/arch-far-view.test.ts` works these nodes out and holds them to the game's
 * plain functions, so a change to the rule there that is not made here fails it.
 *
 * By day all of it is one test of a number that is the same for every pixel. As in the game, it is not on
 * water, lava, glass, lamps, the sky or the haze.
 */
import { Vector2, Vector3, Vector4 } from 'three/webgpu'
import { If, clamp, dot, max, min, mix, pow, smoothstep, uniform, vec3 } from 'three/tsl'
import { DIM_GAIN_MAX, DIM_GAIN_MIN, DIM_GROUND_PART, DIM_LEAST } from '../sky/dimLight'
import { NIGHT_SKY_DIR_Y } from '../sky/starlightNight'
import { openGroundMinimumShape } from '../terrain/caves/skyAccessNodes'
import {
  CAVE_MIN_EDGE, NIGHT_RELIEF_FACE_MAX, NIGHT_RELIEF_FROM, NIGHT_RELIEF_LEAST, NIGHT_RELIEF_TO, NIGHT_RELIEF_UP_FROM, NIGHT_RELIEF_UP_TO,
} from '../terrain/caves/skyAccessParams'
import type { FarHourNumbers } from './farHour'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

const WEIGHTS = vec3(0.2126, 0.7152, 0.0722)

export class FarDim {
  /** The rule's strength, and the reflectance it holds still: that world's ground's. */
  private readonly rule: N = uniform(new Vector2(0, 0.1))
  /** The night's light as luminance over pi: half of what comes from above and below together, half of the difference, the starlight key, and all of it on level ground. */
  private readonly night: N = uniform(new Vector4())
  /** The share of the starlight key that foliage is credited with (`moonlitLeafShare`). */
  private readonly leafKey: N = uniform(1)
  /** The least open ground shows, as radiance seen face on. */
  private readonly least: N = uniform(new Vector3())

  /** `key`: toward the direct light, a uniform. */
  constructor(private readonly key: N) {}

  show(at: Pick<FarHourNumbers, 'dim' | 'night' | 'least'>): void {
    const [sky, bounce, key, leaf] = at.night
    this.leafKey.value = leaf
    this.rule.value.fromArray(at.dim)
    this.night.value.set((sky + bounce) / 2, (sky - bounce) / 2, key, sky + key * NIGHT_SKY_DIR_Y)
    this.least.value.fromArray(at.least)
  }

  /**
   * What far ground, rock or low cover shows. `lit`: what it gives back of the light there; `albedo` its
   * colour, `n` the way it faces, `sight` from the eye to it, `hill` the shares of the direct and of the
   * sky's light its hills leave it. `where`: 0 on a pixel that is something else. `least`: a variable that is
   * given the night's least light apart, for a surface that adds more before it. Call inside an `Fn`.
   */
  ground(lit: N, albedo: N, n: N, sight: N, hill: N, where: N = null, least: N = null): N { return this.once(lit, where, () => this.groundSum(lit, albedo, n, sight, hill, least)) }

  /** The same for what stands on the ground. `leaf`: 1 for foliage, whose light is counted as level ground's, or a crown would lose its form. `matt`: the share of its colour that is paint, and not metal. */
  standing(lit: N, albedo: N, n: N, hill: N, leaf: N = null, where: N = null, matt = 1): N { return this.once(lit, where, () => this.standingSum(lit, albedo, n, hill, leaf, matt)) }

  private once(lit: N, where: N, sum: () => N): N {
    const out: N = vec3(lit).toVar(), on: N = this.rule.x.add(this.least.y)
    If((where === null ? on : on.mul(where)).greaterThan(0), () => { out.assign(sum()) })
    return out
  }

  /** `ground` as plain arithmetic, for the test to work out. */
  groundSum(lit: N, albedo: N, n: N, sight: N, hill: N, least: N = null): N {
    const paint: N = dot(albedo, WEIGHTS).toVar(), gain: N = this.gain(paint, DIM_GROUND_PART).toVar(), shows: N = paint.mul(gain).toVar()
    const open: N = this.onFace(n, null).toVar(), most: N = max(dot(this.least, WEIGHTS), 1e-9).toVar(), form: N = most.mul(clamp(dot(n, sight).negate(), 0, 1).mul(1 - CAVE_MIN_EDGE).add(CAVE_MIN_EDGE)).toVar()
    // Paler ground a little brighter, and that only as the night's light falls on the face (`openGroundMinimumRise`).
    const face: N = min(open.add(NIGHT_RELIEF_LEAST).div(this.night.w.add(NIGHT_RELIEF_LEAST)), NIGHT_RELIEF_FACE_MAX).mul(smoothstep(NIGHT_RELIEF_UP_FROM, NIGHT_RELIEF_UP_TO, n.y))
    const rise: N = openGroundMinimumShape.y.mul(smoothstep(NIGHT_RELIEF_FROM, NIGHT_RELIEF_TO, paint)).mul(face).add(1).toVar()
    // Half in its own colour, half in the night's, both as bright.
    const hue: N = mix(this.least.div(most), min(albedo.div(max(paint, 1e-4)), 3), openGroundMinimumShape.x.mul(smoothstep(0.002, 0.012, paint)))
    const floor: N = hue.mul(form).mul(max(rise.sub(shows.mul(open).div(form)), 0))
    // It is worked out as if in the open, so what a hill's shade took of the light it counts on is given back.
    const need: N = most.mul(CAVE_MIN_EDGE).mul(rise).div(max(shows, DIM_LEAST)).toVar()
    const back: N = min(open, need).sub(min(this.onFace(n, hill), need))
    const shown: N = lit.add(albedo.mul(back)).mul(gain)
    if (least === null) return shown.add(floor)
    least.assign(floor)
    return shown
  }

  /** `standing` as plain arithmetic, for the test to work out. */
  standingSum(lit: N, albedo: N, n: N, hill: N, leaf: N = null, matt = 1): N {
    const paint: N = dot(albedo, WEIGHTS).toVar(), gain: N = this.gain(paint, 1).toVar(), solid: N = this.onFace(n, hill)
    const star: N = this.night.z.mul(NIGHT_SKY_DIR_Y)
    const here: N = leaf === null ? solid : mix(solid, this.night.w.sub(star).mul(hill.y).add(star.mul(hill.x).mul(this.leafKey)), leaf)
    const more: N = max(this.least.mul(CAVE_MIN_EDGE).div(max(paint.mul(gain), this.rule.y)).sub(here), 0)
    return lit.add(albedo.mul(more).mul(matt)).mul(gain)
  }

  /** What the light on this paint is multiplied by (`dimGain`). */
  private gain(paint: N, part: number): N { return clamp(pow(this.rule.y.div(max(paint, DIM_LEAST)), this.rule.x.mul(part)), DIM_GAIN_MIN, DIM_GAIN_MAX) }

  /** The night's light on a face (`nightLightOnFace`), less what its hills take of the direct and of the sky's. */
  private onFace(n: N, hill: N): N {
    const above: N = max(n.y.mul(this.night.y).add(this.night.x), 0)
    const key: N = max(dot(n, this.key), 0).mul(this.night.z)
    return hill === null ? above.add(key) : above.mul(hill.y).add(key.mul(hill.x))
  }
}
