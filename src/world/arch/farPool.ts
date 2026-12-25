/**
 * World arch (#993): the surface of the picture in the opening, a still pool stood on edge.
 *
 * "I would love to see a shimmering mirror of the next world you can drive into inside of that arch"
 * (the owner, 24 December 2026). The first one could not be seen: a mirror gives next to nothing back
 * head on, and that is how a driver comes to it. So it shows itself as a pool in the sun does, by the
 * light on its swells, and all of it follows from the same three slow, long waves:
 *  - the next world bends as if seen through them, by so many metres of the opening from any distance;
 *  - threads of this world's own sky light run along the crests, bright on the crest and soft behind it,
 *    with a glint where one faces the sun. A crest is an open line that only travels: nothing pops,
 *    closes into a ring or lies over the picture as a veil;
 *  - where it meets the ring the surface climbs the stone, and a thin line of sky lives along it.
 * All of it is strongest toward the ring. The middle, where the place you drive into is, stays quiet,
 * and along the sill nothing bends, so the two decks stay one road.
 *
 * All of it is gone before a vehicle reaches the plane, for what is held over the screen from there is
 * the plain picture (`FarPool.step`). At strength 0 the shader steps round it and the picture is untouched.
 *
 * No texture, no noise, no pass: five sines a pixel, their beats counted here.
 */
import { clamp, cos, dot, exp, float, length, max, min, mix, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import { ARCH_OPENING_HEIGHT, ARCH_RING_CENTRE_Y, ARCH_RING_RADIUS } from './contract'

type N = any // TSL node

/** The way each swell runs across the opening, metres from crest to crest, its share of the whole, and the seconds one takes to pass. */
const WAVES = [
  { way: [0.26, 0.97], long: 9.5, share: 0.46, beat: 7 },
  { way: [-0.95, 0.31], long: 6.7, share: 0.32, beat: 5.6 },
  { way: [0.62, 0.78], long: 4.6, share: 0.22, beat: 4.3 },
] as const
/** How far a crest is bent by the swell before it, radians: no crest runs straight across. */
const WANDER = 1.1
/** Two finer waves that carry light alone and move nothing. Each beats by a sum of the swells' beats (about 5 and 3.7 seconds), and is bent by one of them. */
const FINE = [
  { way: [0.83, -0.55], long: 5.3, beats: [1, -1, 1], by: 1 },
  { way: [-0.42, 0.91], long: 4.1, beats: [-1, 1, 1], by: 0 },
] as const
const CARRY = 1.5
/** How far the picture is moved at strength 1, and the most at any, metres of the opening: past about a metre these waves lay one place over another. */
const SWAY = 0.6, SWAY_MOST = 0.85
/** The steepest the swells get, for how far past the opening's edge a bent sight line looks. */
export const POOL_STEEPEST = 1.2
/** Quiet inside this far from the ring's centre, metres: what is left there of the bending and of the light. And up to nothing at the deck from this high over it, metres. */
const STILL = 4, BENDS_IN_MIDDLE = 0.35, LIT_IN_MIDDLE = 0.22, SILL_HIGH = 4.5
/** A thread's half width, metres; how much of that follows how fast the wave turns there; the share of it that is the sheen behind the crest and how far that reaches; the most of the picture it covers. */
const THREAD_WIDE = 0.22, THREAD_EVEN = 0.12, SHEEN = 0.45, SHEEN_REACH = 0.05, THREAD = 0.36
/** What the threads come to on average: they turn into it where they are finer than the screen can show, between so many metres a pixel. */
const THREAD_MEAN = 0.06, TOO_FINE = [0.12, 0.32] as const
/** How much a swell gathers or spreads the light that comes through it, an even sheen under the threads, and the glint of the sun. */
const GATHERS = 0.08, EVEN_SHEEN = 0.05, GLINT = 1.5
/** How much more of a bright sky than of a dark one a thread hides: over a white sky its light alone could not be seen. */
const SHADES = 1.2
/** The line along the ring: its width, metres, and never under so many pixels, and how much of the picture it covers. */
const LINE_WIDE = 0.2, LINE_PIXELS = 1.3, LINE = 0.75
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
  /** The player asked for less motion: the surface lies still, its light on it, and bends nothing. */
  calm: boolean
}

/** The surface as it is this frame. */
export class FarPool {
  /** How far the waves lean a sight line, as a tangent, and the strength of the light on them. Both 0: no surface at all. */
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
    this.lean = at.calm ? 0 : Math.min(SWAY * much, SWAY_MOST) / Math.max(at.off, 1)
    if (!at.calm) WAVES.forEach(({ beat }, i) => { this.beat[i] = (this.beat[i] + step * (1 + WAKE_QUICKER * this.wake) * 2 * Math.PI / beat) % (2 * Math.PI) })
  }
}

/** What a pixel needs of the surface: how its sight line leans, across and up; how much it gathers the light that comes through; and the light that lies on it, over so much of the picture. */
export interface PoolSurface { lean: N; gather: N; cover: N; light: N }

/** What the surface is drawn from, all of it this frame's: `pool` the lean and the strength; `beat` the swells'; `grain` metres a pixel at the opening; `high`, `low` this world's sky overhead and at its horizon; `sun` the way to it, across and up; `shine` its light. */
export interface PoolLight { pool: N; beat: N; grain: N; high: N; low: N; sun: N; shine: N }

/**
 * The surface at a pixel. `at`: its place in the opening, metres from the middle of the opening's height;
 * `up`, `out`: its sight line in the opening's frame. Call inside an `Fn`.
 */
export function poolSurface(at: N, up: N, out: N, { pool, beat, grain, high, low, sun, shine }: PoolLight): PoolSurface {
  const from: N = at.sub(vec2(0, ARCH_RING_CENTRE_Y)).toVar(), beats = [beat.x, beat.y, beat.z]
  const waves: { sine: N; cosine: N; way: N }[] = []
  // Each swell with the slope of its own phase, the bending by the one before it included.
  let slope: N = vec2(0, 0), swell: N = float(0), tall: N = float(0)
  WAVES.forEach(({ way, long, share }, i) => {
    const size = Math.hypot(way[0], way[1]), k = 2 * Math.PI / long, before = waves[i - 1]
    let turn: N = dot(from, vec2(way[0] / size * k, way[1] / size * k)).add(beats[i]), run: N = vec2(way[0] / size * k, way[1] / size * k)
    if (before) { turn = turn.add(before.sine.mul(WANDER)); run = run.add(before.way.mul(before.cosine.mul(WANDER))) }
    turn = turn.toVar(); run = run.toVar()
    const sine: N = sin(turn).toVar(), cosine: N = cos(turn).toVar(), rise = share / k
    waves.push({ sine, cosine, way: run })
    slope = slope.add(run.mul(cosine.mul(rise))); swell = swell.sub(dot(run, run).mul(sine).mul(rise)); tall = tall.add(sine.mul(share))
  })
  slope = slope.toVar(); tall = tall.toVar()
  // The light along a crest: sharp on it and soft on the side it leaves behind.
  const crest = (sine: N, cosine: N, way: N, k: number): N => {
    const fall: N = float(1).sub(sine).mul(-2 / (THREAD_WIDE * THREAD_WIDE)).div((mix as N)(float(k * k), dot(way, way), THREAD_EVEN)).toVar()
    return exp(fall).mul(1 - SHEEN).add(exp(fall.mul((mix as N)(0.9, SHEEN_REACH, smoothstep(-0.25, 0.35, cosine)))).mul(SHEEN))
  }
  const [long0, long1, short] = waves
  let threads: N = crest(short.sine, short.cosine, short.way, 2 * Math.PI / WAVES[2].long).mul(smoothstep(-0.35, 1, long0.sine)).mul(0.8)
  FINE.forEach(({ way, long, beats: sums, by }, i) => {
    const size = Math.hypot(way[0], way[1]), k = 2 * Math.PI / long, straight = vec2(way[0] / size * k, way[1] / size * k), bend = waves[by]
    const turn: N = dot(from, straight).add(dot(beat, vec3(...sums))).add(bend.sine.mul(CARRY)).add(i * 1.7).toVar()
    threads = threads.add(crest(sin(turn), cos(turn), straight.add(bend.way.mul(bend.cosine.mul(CARRY))), k).mul(smoothstep(-0.35, 1, (i ? short : long1).sine)))
  })
  threads = (mix as N)(threads, THREAD_MEAN, smoothstep(TOO_FINE[0], TOO_FINE[1], grain)).toVar()

  const far: N = length(from).toVar(), rim: N = smoothstep(STILL, ARCH_RING_RADIUS, far).toVar(), over: N = at.y.add(ARCH_OPENING_HEIGHT / 2).toVar(), sill: N = smoothstep(0.2, SILL_HIGH, over).toVar()
  const lit: N = (mix as N)(LIT_IN_MIDDLE, 1, rim).mul(sill).mul(pool.y).toVar()
  const wide: N = max(tall.mul(0.55).add(1).mul(LINE_WIDE), grain.mul(LINE_PIXELS))
  const line: N = exp(max(float(ARCH_RING_RADIUS).sub(far), 0).div(wide).negate()).mul(smoothstep(0, 2.5, over)).mul(min(pool.y, 1)).mul(tall.mul(0.25).add(0.75))
  // Looked along, water gives back more of the light, by the fifth power.
  const edge: N = float(1).sub(out).toVar(), edge2: N = edge.mul(edge).toVar()
  const cover: N = clamp(threads.mul(THREAD).add(tall.mul(0.5).add(0.5).mul(EVEN_SHEEN)).add(edge2.mul(edge2).mul(edge).mul(0.6)).mul(lit).add(line.mul(LINE)), 0, 0.85).toVar()
  // What a swell faces: the horizon, brightest, and the sky over it the more it leans back.
  const sky: N = (mix as N)(vec3(low), vec3(high), smoothstep(-0.1, 0.8, up.sub(slope.y.mul(0.6))))
  const bright: N = clamp(threads, 0, 1).toVar(), faces: N = clamp(dot(slope, sun).mul(1.4).add(0.5), 0, 1).toVar(), glint: N = bright.mul(faces).toVar()
  return {
    lean: slope.mul((mix as N)(BENDS_IN_MIDDLE, 1, rim).mul(sill).mul(pool.x).mul(out)),
    gather: clamp(swell.mul(GATHERS).mul(lit), -0.25, 0.35).add(1),
    cover,
    light: sky.mul(cover).add(vec3(shine).mul(glint.mul(glint).mul(glint).mul(min(lit, 1)).mul(GLINT))),
  }
}

/** The picture's `light`, exposed, as it comes through the surface and with the surface's own light over it. */
export function throughPool(light: N, { gather, cover, light: own }: Omit<PoolSurface, 'lean'>): N {
  const hidden: N = float(1).sub(cover).div(cover.mul(dot(light, vec3(0.2126, 0.7152, 0.0722))).mul(SHADES).add(1))
  return light.mul(gather).mul(hidden).add(own)
}
