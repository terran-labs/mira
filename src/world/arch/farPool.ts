/**
 * World arch (#993): the surface of the picture in the opening, a still pool stood on edge.
 *
 * "I would love to see a shimmering mirror of the next world you can drive into inside of that arch"
 * (the owner, 24 December 2026). Two things make it one, both from the same three long, slow waves:
 *  - a small lean of the sight line, so the next world sways as if seen through water. It is largest
 *    beside the ring and nothing over the middle and along the sill: there the place you drive into is
 *    exact, and the two decks stay one road;
 *  - a faint reflection of this world's own sky and ground, as a pool gives back: next to nothing seen
 *    head on, more the more it is looked along, and a little more in the skin beside the ring.
 *
 * All of it is gone before a vehicle reaches the plane, for what is held over the screen from there is
 * the plain picture (`FarPool.step`). At strength 0 the shader steps round it and the picture is untouched.
 *
 * No texture, no noise, no pass: three sines a pixel, their beats counted here.
 */
import { clamp, dot, float, length, min, mix, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import { ARCH_OPENING_HEIGHT, ARCH_RING_CENTRE_Y, ARCH_RING_RADIUS } from './contract'

type N = any // TSL node

/** The way each wave runs across the opening, metres from crest to crest, its share of the whole, and the seconds one takes to pass. */
const WAVES = [
  { way: [0.42, 0.91], long: 9.5, share: 0.45, beat: 9 },
  { way: [-0.86, 0.51], long: 6.1, share: 0.33, beat: 6.7 },
  { way: [0.77, -0.64], long: 4.2, share: 0.22, beat: 5.1 },
] as const
/** How far a crest is bent by the wave before it, radians: no crest runs straight across, and none closes into a ring. */
const WANDER = 0.9
/**
 * The most a sight line leans, radians, and the most that may move the picture in the opening's plane, metres:
 * from far off the first alone would fold it. Past the last, whatever the strength, these waves lay one place over another.
 */
const LEAN = 0.016, LEAN_METRES = 0.7, FOLD_METRES = 1.2
/** Still inside this far from the ring's centre, and up to nothing at the deck from this high over it, metres. */
const STILL = 5, SILL_HIGH = 6
/** How steeply the waves tilt the face that reflects, the most of the sky it gives back, and what the skin beside the ring adds. */
const TILT = 0.07, MIRROR_MOST = 0.25, SKIN = 0.035
/** Seconds from the plane at which it begins to calm, at which none is left, and the span before that in which whatever is left goes, however late the crossing was seen coming. */
const CALM_FROM = 1.5, CALM_BY = 0.35, CALM_LATEST = 0.15
/** And for the eye, whatever it rides: metres from the opening at which it begins to calm and at which none is left. */
const EYE_FROM = 7, EYE_BY = 2.5
/** Seconds to calm wholly and to come back. */
const CALMS_IN = 0.3, RISES_IN = 1.5
/** What a passing wakes: the eye's speed, metres a second, and its distance, metres, from none to all of it; how much larger and quicker the waves get; and seconds to wake and to settle. */
const WAKE_SPEED = [4, 16] as const, WAKE_WITHIN = [40, 12] as const, WAKE_LARGER = 0.5, WAKE_QUICKER = 0.8, WAKES_IN = 0.4, SETTLES_IN = 3

const ramp = (from: number, to: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - from) / (to - from))); return t * t * (3 - 2 * t) }
const toward = (was: number, to: number, down: number, up: number): number => (to < was ? Math.max(to, was - down) : Math.min(to, was + up))

export interface PoolSight {
  /** Seconds until the driver is at the plane, null while they are not on their way (WorldArch `crossingIn`). */
  coming: number | null
  /** The picture is held over the screen. */
  held: boolean
  /** The eye's distance from the opening and its speed, metres and metres a second. */
  off: number
  speed: number
  /** How lately another vehicle left through it: 1 just now, 0 long since. */
  left: number
  /** The player asked for less motion: the surface lies still and only reflects. */
  calm: boolean
}

/** The surface as it is this frame. */
export class FarPool {
  /** The strongest lean of a sight line, radians, and the strength of the reflection. Both 0: no surface at all. */
  lean = 0
  mirror = 0
  /** Where each wave is in its beat, radians. */
  readonly beat: [number, number, number] = [0, 2.1, 4.4]
  private level = 1
  private wake = 0

  /** What a crossing leaves of it, 1 to 0: nothing in its last moments, whenever it was seen coming. */
  static left(coming: number | null): number {
    return coming === null ? 1 : Math.min(1, Math.max(0, (coming - CALM_BY) / CALM_LATEST))
  }

  step(dt: number, strength: number, at: PoolSight): void {
    const step = Math.min(Math.max(dt, 0), 0.1), near = ramp(EYE_BY, EYE_FROM, at.off)
    const want = at.held ? 0 : near * (at.coming === null ? 1 : ramp(CALM_BY, CALM_FROM, at.coming))
    this.level = at.held ? 0 : Math.min(FarPool.left(at.coming), toward(this.level, want, step / CALMS_IN, step / RISES_IN))
    const passing = at.calm ? 0 : Math.max(at.left, ramp(WAKE_SPEED[0], WAKE_SPEED[1], at.speed) * ramp(WAKE_WITHIN[0], WAKE_WITHIN[1], at.off))
    this.wake = toward(this.wake, passing, step / SETTLES_IN, step / WAKES_IN)
    const much = strength * this.level * (1 + WAKE_LARGER * this.wake)
    this.mirror = much
    this.lean = at.calm ? 0 : Math.min(much * Math.min(LEAN, LEAN_METRES / Math.max(at.off, 1)), FOLD_METRES / Math.max(at.off, 1))
    if (!at.calm) WAVES.forEach(({ beat }, i) => { this.beat[i] = (this.beat[i] + step * (1 + WAKE_QUICKER * this.wake) * 2 * Math.PI / beat) % (2 * Math.PI) })
  }
}

/** What a pixel needs of the surface: how its sight line leans, across and up, and the light the surface gives back. */
export interface PoolSurface { lean: N; light: N }

/**
 * The surface at a pixel. `at`: its place in the opening, metres from the middle of the opening's height;
 * `across`, `up`, `out`: its sight line in the opening's frame; `pool`: the lean and the mirror's strength
 * now; `beat`: the waves'; `sky`, `ground`: this world's light from above and below. Call inside an `Fn`.
 */
export function poolSurface(at: N, across: N, up: N, out: N, pool: N, beat: N, sky: N, ground: N): PoolSurface {
  const beats = [beat.x, beat.y, beat.z], waves: N[] = []
  let sway: N = vec2(0, 0)
  WAVES.forEach(({ way, long, share }, i) => {
    const size = Math.hypot(way[0], way[1]), x = way[0] / size, y = way[1] / size, k = 2 * Math.PI / long
    let turn: N = dot(at, vec2(x * k, y * k)).add(beats[i])
    if (i > 0) turn = turn.add(waves[i - 1].mul(WANDER))
    const wave: N = sin(turn).toVar()
    waves.push(wave)
    sway = i > 0 ? sway.add(vec2(x * share, y * share).mul(wave)) : vec2(x * share, y * share).mul(wave)
  })
  const lean: N = sway.toVar(), rim: N = smoothstep(STILL, ARCH_RING_RADIUS, length(at.sub(vec2(0, ARCH_RING_CENTRE_Y)))).mul(smoothstep(0, SILL_HIGH, at.y.add(ARCH_OPENING_HEIGHT / 2))).toVar()
  // The face there leans by the same waves. Water gives back a fiftieth of the light head on, and more by the fifth power toward grazing.
  const tilt: N = lean.mul(TILT).toVar(), facing: N = clamp(out.sub(dot(vec2(across, up), tilt)), 0, 1).toVar(), low: N = float(1).sub(facing).toVar(), low2: N = low.mul(low).toVar()
  const share: N = min(low2.mul(low2).mul(low).mul(0.98).add(0.02), MIRROR_MOST).add(rim.mul(SKIN))
  const above: N = smoothstep(-0.25, 0.45, up.add(facing.mul(tilt.y).mul(2)))
  return { lean: lean.mul(rim.mul(pool.x)), light: (mix as N)(vec3(ground), vec3(sky), above).mul(share.mul(pool.y)) }
}
