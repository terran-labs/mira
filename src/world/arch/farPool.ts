/**
 * World arch (#993): the surface of the picture in the opening, a still pool stood on edge.
 *
 * "I would love to see a shimmering mirror of the next world you can drive into inside of that arch"
 * (the owner, 24 December 2026). A mirror gives next to nothing back head on, and that is how a driver
 * comes to it. So it shows itself as still water does, by the few long swells that cross it:
 *  - each carries a broad, soft band of this world's own sky, the horizon on its crest and the deeper sky
 *    down its back, with a narrow core of sunlight only where the crest faces the sun;
 *  - the next world bends as a band passes over it, by so many metres of the opening from any distance;
 *  - where it meets the ring the surface climbs the stone, and a thin line of sky lives along it.
 * A band runs from one side of the opening to the other. None starts, ends or crosses another inside it:
 * the two longer waves that curve the crests are too weak to turn one back (`LONG`).
 * All of it is strongest toward the ring. The middle, where the place you drive into is, stays quiet,
 * and along the sill nothing bends, so the two decks stay one road.
 *
 * All of it is gone before a vehicle reaches the plane, for what is held over the screen from there is
 * the plain picture (`FarPool.step`). At strength 0 the shader steps round it and the picture is untouched.
 *
 * No texture, no noise, no pass: three waves a pixel, their beats counted here.
 */
import { clamp, cos, dot, exp, float, length, max, min, mix, sin, smoothstep, vec2, vec3 } from 'three/tsl'
import { ARCH_OPENING_HEIGHT, ARCH_RING_CENTRE_Y, ARCH_RING_RADIUS } from './contract'

type N = any // TSL node

/** The swell that carries the bands: the way it runs across the opening, metres from crest to crest, the seconds one takes to pass, and how steep it stands. */
const LONG = { way: [0.38, 0.92], long: 8.8, beat: 7, steep: 0.62 } as const
/** Two longer waves that curve its crests, by so many radians. The sum of `by / long` must stay under the swell's `1 / long`: past that a crest closes on itself or breaks off. */
const CURVES = [
  { way: [-0.93, 0.36], long: 21, beat: 11, by: 0.95 },
  { way: [0.85, 0.53], long: 14, beat: 8.5, by: 0.42 },
] as const
const CURVES_STEEP = 0.35
/** How far the picture is moved at strength 1, and the most at any, metres of the opening for a slope of 1: from about 1.2 these waves lay one place over another. */
const SWAY = 0.62, SWAY_MOST = 0.95
/** The steepest the swells get, for how far past the opening's edge a bent sight line looks. */
export const POOL_STEEPEST = 1.4
/** Quiet inside this far from the ring's centre, metres: what is left there of the bending and of the light. And up to nothing at the deck from this high over it, metres. */
const STILL = 3, BENDS_IN_MIDDLE = 0.4, LIT_IN_MIDDLE = 0.32, SILL_HIGH = 4.5
/** A band's half width, metres, in the middle and at the ring; how much wider it is before the crest than behind it; and the most of the picture it covers. */
const BAND_WIDE = [0.95, 1.9] as const, BAND_LEANS = 0.3, BAND = 0.45
/** The sun on a crest: the core's half width, metres, and never under so many pixels; how squarely the crest must face the sun, from none to all of it; and how bright. */
const CORE_WIDE = 0.42, CORE_PIXELS = 1.5, FACES = [0.55, 1.15] as const, GLINT = 0.45
/** How much a swell brightens and darkens the light that comes through it, over its whole width, and an even sheen under the bands. */
const GATHERS = 0.12, EVEN_SHEEN = 0.04
/** How much more of a bright sky than of a dark one a band hides, all across it: over a white sky its light alone could not be seen. */
const SHADES = 1.2
/** What is left of the surface's own light over a black sky, and the exposed light behind it at which half of the rest is back: the stars stay the brightest small things in the picture. */
export const POOL_OVER_DARK = 0.34
const HALF_LIT = 0.15
/** The line along the ring: its width, metres, and never under so many pixels, and how much of the picture it covers. */
const LINE_WIDE = 0.2, LINE_PIXELS = 1.3, LINE = 0.6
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
  /** Where each wave is in its beat, radians: the swell, then the two that curve it. */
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
    if (!at.calm) [LONG, ...CURVES].forEach(({ beat }, i) => { this.beat[i] = (this.beat[i] + step * (1 + WAKE_QUICKER * this.wake) * 2 * Math.PI / beat) % (2 * Math.PI) })
  }
}

/** What a pixel needs of the surface: how its sight line leans, across and up; how much it gathers the light that comes through; and the light that lies on it, over so much of the picture. */
export interface PoolSurface { lean: N; gather: N; line: N; cover: N; light: N }

/** What the surface is drawn from, all of it this frame's: `pool` the lean and the strength; `beat` the waves'; `grain` metres a pixel at the opening; `high`, `low` this world's sky overhead and at its horizon; `sun` the way to it, across and up; `shine` its light. */
export interface PoolLight { pool: N; beat: N; grain: N; high: N; low: N; sun: N; shine: N }

/**
 * The surface at a pixel. `at`: its place in the opening, metres from the middle of the opening's height;
 * `up`, `out`: its sight line in the opening's frame. Call inside an `Fn`.
 */
export function poolSurface(at: N, up: N, out: N, { pool, beat, grain, high, low, sun, shine }: PoolLight): PoolSurface {
  const from: N = at.sub(vec2(0, ARCH_RING_CENTRE_Y)).toVar()
  const wave = ({ way, long }: { way: readonly [number, number]; long: number }, beat: N): { turn: N; run: N; k: number } => {
    const size = Math.hypot(way[0], way[1]), k = 2 * Math.PI / long, run = vec2(way[0] / size * k, way[1] / size * k)
    return { turn: dot(from, run).add(beat), run, k }
  }
  // The swell's phase and that phase's slope, both with what the two longer waves add to them.
  const swell = wave(LONG, beat.x)
  let turn: N = swell.turn, run: N = swell.run, slope: N = vec2(0, 0), along: N = float(0)
  CURVES.forEach((curve, i) => {
    const { turn: own, run: way, k } = wave(curve, i ? beat.z : beat.y), phase: N = own.toVar(), sine: N = sin(phase).toVar(), sloped: N = way.mul(cos(phase)).toVar()
    turn = turn.add(sine.mul(curve.by)); run = run.add(sloped.mul(curve.by)); slope = slope.add(sloped.mul(CURVES_STEEP / k)); along = along.add(sine.mul(i ? 0.4 : 0.6))
  })
  turn = turn.toVar(); run = run.toVar(); along = along.toVar()
  const sine: N = sin(turn).toVar(), cosine: N = cos(turn).toVar()
  slope = slope.add(run.mul(cosine.mul(LONG.steep / swell.k))).toVar()

  const far: N = length(from).toVar(), rim: N = smoothstep(STILL, ARCH_RING_RADIUS, far).toVar(), over: N = at.y.add(ARCH_OPENING_HEIGHT / 2).toVar(), sill: N = smoothstep(0.2, SILL_HIGH, over).toVar()
  const lit: N = (mix as N)(LIT_IN_MIDDLE, 1, rim).mul(sill).mul(pool.y).toVar()
  // Metres from the crest, squared, near it: the phase left to it over how fast the phase turns here, so a band keeps its width where crests draw together.
  const off: N = float(1).sub(sine).mul(-2).div(dot(run, run)).toVar()
  const wide: N = (mix as N)(BAND_WIDE[0], BAND_WIDE[1], rim).mul(cosine.mul(BAND_LEANS).add(1)).toVar(), core: N = max(grain.mul(CORE_PIXELS), CORE_WIDE).toVar()
  const band: N = exp(off.div(wide.mul(wide))).mul(along.mul(0.2).add(0.8))
  const faces: N = smoothstep(FACES[0], FACES[1], dot(slope, sun).mul(0.9).add(along.mul(0.45)).add(0.5))
  const glint: N = exp(off.div(core.mul(core))).mul(faces).mul(min(lit, 1)).mul(GLINT)
  const edgeWide: N = max(sine.mul(0.5).add(1).mul(LINE_WIDE), grain.mul(LINE_PIXELS))
  const line: N = exp(max(float(ARCH_RING_RADIUS).sub(far), 0).div(edgeWide).negate()).mul(smoothstep(0, 2.5, over)).toVar()
  // Looked along, water gives back more of the light, by the fifth power.
  const edge: N = float(1).sub(out).toVar(), edge2: N = edge.mul(edge).toVar()
  const cover: N = clamp(band.mul(BAND).add(sine.mul(0.5).add(0.5).mul(EVEN_SHEEN)).add(edge2.mul(edge2).mul(edge).mul(0.6)).mul(lit).add(line.mul(min(pool.y, 1)).mul(LINE)), 0, 0.8).toVar()
  // The face of the swell turns the sky over in it: the horizon, brightest, on the crest and the sky above it down its back.
  const sky: N = (mix as N)(vec3(low), vec3(high), smoothstep(-0.15, 0.85, up.add(cosine.mul(0.75)).add(0.25)))
  return {
    lean: slope.mul((mix as N)(BENDS_IN_MIDDLE, 1, rim).mul(sill).mul(pool.x).mul(out)),
    gather: sine.mul(0.8).add(0.2).mul(GATHERS).mul(lit).add(1),
    line, cover,
    light: sky.mul(cover).add(vec3(shine).mul(glint)),
  }
}

/** The picture's `light`, exposed, as it comes through the surface and with the surface's own light over it. */
export function throughPool(light: N, { gather, line, cover, light: own }: Omit<PoolSurface, 'lean'>, land: N): N {
  const measure = vec3(0.2126, 0.7152, 0.0722), behind: N = dot(light, measure).toVar()
  // Keep the reflection's brightness. Over land it takes the land's hue, fading back to the sky at the ridge and rim.
  // A little white keeps the last few steps of the eight bit picture from colouring near black ground.
  const d = 0.002, tinted = light.add(d).mul(dot(own, measure).div(behind.add(d)))
  const reflected: N = (mix as N)(own, tinted, land.mul(float(1).sub(line)))
  const hidden: N = float(1).sub(cover).div(cover.mul(behind).mul(SHADES).add(1))
  return light.mul(gather).mul(hidden).add(reflected.mul((mix as N)(POOL_OVER_DARK, 1, behind.div(behind.add(HALF_LIT)))))
}
