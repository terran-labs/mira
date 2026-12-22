/**
 * Plasma Thunder's fireworks (the owner, 18 November 2026: "burst into beautiful fireworks
 * displays when they finally detonate ... use them like flares where everyone can see where
 * you're at"). A detonation on the ground sends a star shell up thunder.flareHeight metres, and
 * the burst is there; one in the air or on a vehicle bursts where it is.
 *
 * Shapes, chosen from the shot so every client draws the same one (thunderRules.fireworkShape):
 *   peony          a sphere of stars;
 *   chrysanthemum  a sphere of stars with long trails;
 *   ring           a tilted ring, with a few stars of the second colour inside;
 *   willow         slow, drooping, long golden trails;
 *   palm           a few big comets thrown up and out;
 *   crossette      stars that split into four, part way out.
 * Then for all: a crackle of white twinkles, and slow embers falling and fading.
 *
 * Colours from the shooter's two vehicle colours, lifted so a dark paint still shows. Fog off,
 * so a burst is seen from across the world. At night the ground under it lights up (the light
 * glow of GroundGlow, lying on the terrain, no real light).
 *
 * Every star is a spark in one SparkBatch, written once when the burst is made, including the
 * later stages (born later, at positions worked out here from the same formula the shader uses).
 * At most MAX_BURSTS are alive at once: the batch holds exactly that many bursts' worth, and a
 * new burst reuses the oldest one's slots. Five hundred stars per burst at High at most.
 */
import { warmGear } from '../warm'
import * as T from 'three/webgpu'
import type { Game } from '../../core/Game'
import { graphicsLevel } from '../../core/quality'
import { GroundGlow } from './GroundGlow'
import { SparkBatch, type SparkSpec } from '../impact/SparkBatch'
import { fireworkCrowd, fireworkHighDetail, fireworkSize, fireworkSmoke, fireworkWidth } from '../impact/params'
import { flashSprite } from '../impact/flashSprite'
import { ParticleBatch } from '../../vehicles/effects/ParticleBatch'
import { dustSprite } from '../../vehicles/effects/sprites'
import { vehicleNightAmount } from '../../vehicles/skins/nightReadability'
import { fireworkShape, type FireworkShape } from '../thunderRules'
import { fireworkHalo, thunderPlasmaLook } from '../thunderParams'
import { nearLens } from '../impact/nearLens'

export const MAX_BURSTS = 6
/** Stars of the main burst, by graphics level (0 Minimal, 1 Low and Medium, 2 High and up). */
const STARS = [60, 90, 220] as const
/** Room in the batch for one burst: the main stars, splits or comet trails, crackle, embers, the shell. */
const PER_BURST = [180, 260, 520] as const
/** Seconds the star shell takes to climb (Lasers delays the map ping and sound by as much). */
export const CLIMB_SECONDS = 1.4
/** Smoke puffs for one burst, by graphics level: the cloud, the shell's trail and a share of the stars' trails. */
const SMOKE = [20, 60, 200] as const
/** Every how many stars leaves a smoke trail, by graphics level, and puffs to a trail. */
const SMOKE_EVERY = [10, 6, 4] as const, SMOKE_PUFFS = [1, 2, 4] as const
/** Stars are this much wider than their old widths: thick enough to hold their colour. */
const WIDTH = 4
/**
 * Stars slow this many times faster than their old drag, and leave that much faster, so a burst
 * reaches its full size in about half a second (as a real shell does) instead of fading on the
 * way out. The size, speed over drag, is unchanged by it.
 */
const SNAP = 1.8
/** Smoke puffs' strength before fx.fireworks.smoke: the dust sprite is made faint for tyre dust. */
const SMOKE_ALPHA = 4.5
/** Night glitter: sparks shed along the stars' paths, hanging a second or more (night only). */
const GLITTER = [60, 140, 330] as const, GLITTER_EVERY = [5, 3, 2] as const
const GLITTER_TIMES = [0.2, 0.45, 0.75] as const
/**
 * A phone (narrow or touch screen): Low's star and smoke counts and smaller puffs at any graphics level,
 * since a sky full of large soft puffs and opaque daytime stars is what costs a phone's GPU most.
 */
function narrowScreen(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    && (window.matchMedia('(pointer: coarse)').matches || window.innerWidth < 700)
}
const GRAVITY = 9.8
/**
 * One of the per-level counts above for a burst at `level`. At High it runs from Low's count to
 * High's by fx.fireworks.highDetail; the batches are always sized for High's, so lowering it needs
 * no rebuild.
 */
function count(table: readonly [number, number, number], level: number): number {
  if (level < 2) return table[level]
  return Math.round(table[1] + (table[2] - table[1]) * Math.max(0, Math.min(1, fireworkHighDetail.value)))
}

export interface BurstSpec {
  /** Where it detonated. */
  at: T.Vector3
  /** Metres the shell climbs before the burst; 0 to burst at `at`. */
  climb: number
  /** Height of the ground under it, for the light it throws; -Infinity for none. */
  ground: number
  /** The shooter's two colours. */
  colors: readonly [T.Color, T.Color]
  /** The terrain's height, for the glow it throws on the ground; flat at `ground` without it. */
  heightAt?: (x: number, z: number) => number
  seed: number
}

/** A spark's position `t` seconds after birth, as the shader works it out (SparkBatch). */
function travel(o: T.Vector3, v: T.Vector3, drag: number, gravity: number, t: number, out: T.Vector3): T.Vector3 {
  const k = Math.max(0.01, drag), keep = (1 - Math.exp(-k * t)) / k
  return out.set(o.x + v.x * keep, o.y + v.y * keep - 0.5 * GRAVITY * gravity * t * t, o.z + v.z * keep)
}

export class Fireworks {
  private stars!: SparkBatch
  private readonly glow: GroundGlow
  /** The pop at the moment of the burst: a small sun by day, a bloom at night. */
  private flash!: ParticleBatch
  /**
   * By day, every star again, blended normally in its colour at full saturation: additive light
   * adds nothing to a white cloud and little to a noon sky, so this is what shows the shape (as
   * a daytime display reads by coloured smoke). Faded out, then hidden, at night.
   */
  private dayStars!: SparkBatch
  /** Daytime smoke, blended normally so it darkens a bright sky: what shows a burst at noon. */
  private smoke!: ParticleBatch
  private level = -1
  private narrow = false
  /** The graphics level smoke follows: Low's at most on a phone. */
  private get smokeLevel(): number { return this.starLevel }
  /** The graphics level star counts follow: on a phone, Low's at most, so six bursts stay cheap there. */
  private get starLevel(): number { return this.narrow ? Math.min(1, this.level) : this.level }
  private clock = 0
  private anyEnd = -Infinity
  private dayStarsEnd = -Infinity
  private smokeEnd = -Infinity
  private rand = 0
  private readonly ends: number[] = []
  private readonly spec: SparkSpec = { life: 2, width: 0.1, drag: 1.2, gravity: 0.35, streak: 0.06, normal: { x: 0, y: 1, z: 0 }, bounce: -1 }
  private readonly o = new T.Vector3()
  private readonly v = new T.Vector3()
  private readonly v2 = new T.Vector3()
  private readonly dayColor = new T.Color()
  private readonly c2 = new T.Color()
  private readonly g = new T.Vector3()
  private readonly trailData: number[] = []
  private readonly p = new T.Vector3()
  private readonly c = new T.Color()
  private readonly c3 = new T.Color()
  private readonly c3pos = new T.Vector3()
  private readonly grey = new T.Color()
  private readonly glitterSpec: SparkSpec = { life: 1.4, width: 0.25 * WIDTH, drag: 3, gravity: 0.15, streak: 0.02, normal: { x: 0, y: 1, z: 0 }, bounce: -1 }
  private readonly nearSpec: SparkSpec = { life: 1, width: 0, drag: 0, gravity: 0, streak: 0, normal: { x: 0, y: 1, z: 0 }, bounce: -1 }
  private readonly nearGlitter: SparkSpec = { life: 1, width: 0, drag: 0, gravity: 0, streak: 0, normal: { x: 0, y: 1, z: 0 }, bounce: -1 }
  private readonly ringQuat = new T.Quaternion()
  private readonly ringEuler = new T.Euler()
  private readonly shapeV = new T.Vector3()
  private readonly crossAt = new T.Vector3()
  private readonly crossSide = new T.Vector3()
  private readonly crossUp = new T.Vector3()
  private readonly palette = [new T.Color(), new T.Color(), new T.Color()]
  readonly stats = { bursts: 0, stars: 0, last: '' as FireworkShape | '' }

  constructor(private readonly game: Game) {
    this.glow = new GroundGlow(game)
    this.rebuild()
    // Prepared again for each new graphics level, by hand or automatic, not only at entry: a
    // first burst after a climb from Minimal built its batches in play (warm.ts).
    this.unwarm = warmGear(game, [], undefined, () => this.precompileMeshes())
  }
  private readonly unwarm: () => void

  /** Bursts alive now (at most MAX_BURSTS). */
  get alive(): number {
    let n = 0
    for (let i = 0; i < this.ends.length; i++) if (this.ends[i] > this.clock) n++
    return n
  }

  private rebuild(): void {
    this.level = Math.max(0, Math.min(2, Number(graphicsLevel.value)))
    this.narrow = narrowScreen()
    const octaves = this.level === 0 ? 1 : 2
    if (this.stars) {
      this.stars.resetCapacity(MAX_BURSTS * (PER_BURST[this.starLevel] + GLITTER[this.starLevel]))
      this.dayStars.resetCapacity(MAX_BURSTS * PER_BURST[this.starLevel])
      this.flash.resetCapacity(MAX_BURSTS * 2, octaves)
      this.smoke.resetCapacity(MAX_BURSTS * SMOKE[this.smokeLevel], octaves)
      this.anyEnd = this.dayStarsEnd = this.smokeEnd = -Infinity
      this.glow.build(this.level)
      return
    }
    this.stars = new SparkBatch(MAX_BURSTS * (PER_BURST[this.starLevel] + GLITTER[this.starLevel]), 'thunder fireworks', false, true)
    this.stars.clock.value = this.clock
    // Long streaks for fast stars, and their own colour rather than an impact spark's white-hot.
    this.stars.maxLength.value = 14; this.stars.heat.value = 0.15
    this.game.scene.add(this.stars.mesh)
    this.dayStars = new SparkBatch(MAX_BURSTS * PER_BURST[this.starLevel], 'thunder fireworks by day', true, true)
    this.dayStars.maxLength.value = 14; this.dayStars.clock.value = this.clock
    this.game.scene.add(this.dayStars.mesh)
    // Fog off, as for the stars: a burst high and far would otherwise fade into the sky colour.
    this.flash = new ParticleBatch(MAX_BURSTS * 2, flashSprite, true, octaves, { fog: false })
    this.smoke = new ParticleBatch(MAX_BURSTS * SMOKE[this.smokeLevel], dustSprite, false, octaves, { fog: false })
    this.flash.clock.value = this.smoke.clock.value = this.clock
    this.game.scene.add(this.flash.mesh, this.smoke.mesh)
    this.glow.build(this.level)
  }

  /** A seeded sequence for one burst, so its shape and scatter come from the shot. */
  private next(): number {
    this.rand = (Math.imul(this.rand ^ (this.rand >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0
    return this.rand / 4294967296
  }

  burst(spec: BurstSpec): void {
    this.dayStars.clock.value = this.stars.clock.value = this.flash.clock.value = this.smoke.clock.value = this.clock
    this.rand = spec.seed >>> 0
    // A crowded sky (fx.fireworks.crowd bursts already alive, two by default): Low's counts for
    // this one, as on a phone. Bots launch these too, and six full bursts in view cost too much.
    const crowded = this.alive >= Math.round(fireworkCrowd.value)
    const level = crowded ? Math.min(1, this.starLevel) : this.starLevel, sl = crowded ? Math.min(1, this.smokeLevel) : this.smokeLevel
    const shape = fireworkShape(spec.seed), budget = count(PER_BURST, level), puffScale = this.narrow ? 0.6 : 1
    let used = 0, glitter = 0
    const glitterCap = count(GLITTER, level), smokeCap = count(SMOKE, sl)
    // How dark it is as it bursts (0 by day, 1 at night): the night display lives longer, trails
    // and glitters more and glows brighter. Nothing here changes it by day.
    const night = vehicleNightAmount(this.game.scene)
    const glitterSpec = this.glitterSpec
    glitterSpec.life = 1.4; glitterSpec.width = 0.25 * WIDTH; glitterSpec.drag = 3; glitterSpec.gravity = 0.15; glitterSpec.streak = 0.02
    // While `trailing`, every SMOKE_EVERY-th star also leaves smoke along its path (made below).
    let trailing = false, trailSize = 0
    // Close to the camera (a burst on your own car), its light is drawn down (nearLens). Measured
    // to where it bursts: a shell from the ground climbs spec.climb before it does.
    const near = nearLens(this.game.camera.position.distanceTo(this.c3pos.copy(spec.at).setY(spec.at.y + Math.max(0, spec.climb))))
    // And narrower, with shorter streaks: launched from a few metres in front of the lens, a star
    // drawn at its full width and as long as its speed made a pale curtain across the whole view
    // for the first tenth of a second (v26.11.2120 staging, night).
    const narrow = (s: SparkSpec, into = this.nearSpec): SparkSpec => {
      if (!(near < 1)) return s
      into.life = s.life; into.width = s.width * near; into.drag = s.drag
      into.gravity = s.gravity; into.streak = s.streak * near
      into.normal = s.normal; into.bounce = s.bounce
      return into
    }
    const emit = (at: T.Vector3, v: T.Vector3, s0: SparkSpec, color: T.Color, delay: number) => {
      if (used >= budget) return
      const s = narrow(s0)
      this.stars.emit(at, v, s, near < 1 ? this.c3.copy(color).multiplyScalar(near) : color, delay); used++
      // Its daytime twin: the same path, in the colour brought down to a plain, saturated paint.
      const top = Math.max(color.r, color.g, color.b, 1e-3)
      const invTop = 0.8 / top
      this.dayStars.emit(at, v, s, this.dayColor.setRGB(color.r * invTop, color.g * invTop, color.b * invTop), delay)
      const starEnd = this.clock + delay + s.life
      if (starEnd > this.dayStarsEnd) this.dayStarsEnd = starEnd
      if (starEnd > this.anyEnd) this.anyEnd = starEnd
      if (!trailing) return
      // At night every GLITTER_EVERY-th star sheds glitter that hangs where it passed.
      if (night > 0.3 && used % GLITTER_EVERY[level] === 0) {
        for (let gi = 0; gi < GLITTER_TIMES.length; gi++) {
          const t = GLITTER_TIMES[gi]
          if (glitter >= glitterCap || t > s.life * 0.7) break
          glitterSpec.life = 1.2 + this.next() * 0.6
          this.stars.emit(travel(at, v, s.drag, s.gravity, t, this.g), this.v2.set(0, -1.5, 0), narrow(glitterSpec, this.nearGlitter), this.c2.copy(color).multiplyScalar(0.6 * near), delay + t); glitter++
          const glitterEnd = this.clock + delay + t + glitterSpec.life
          if (glitterEnd > this.anyEnd) this.anyEnd = glitterEnd
        }
      }
      if (used % SMOKE_EVERY[sl] !== 0) return
      for (let k = 1; k <= SMOKE_PUFFS[sl]; k++) {
        const t = k * 0.28
        if (t < s.life * 0.8) {
          travel(at, v, s.drag, s.gravity, t, this.g)
          this.trailData.push(this.g.x, this.g.y, this.g.z, trailSize, delay + t)
        }
      }
    }
    // Colours: the shooter's two paints, lifted so a dark paint still shows, and white-gold.
    const [a, b, gold] = this.palette
    for (const [out, from] of [[a, spec.colors[0]], [b, spec.colors[1]]] as const) {
      // Full strength in its own hue (a dark paint keeps its hue, not lifted toward white); a
      // grey paint, which has no hue to keep, is lifted to a bright silver.
      out.copy(from)
      const top = Math.max(out.r, out.g, out.b), low = Math.min(out.r, out.g, out.b)
      if (top < 0.02 || (top - low) / top < 0.15) out.setRGB(0.85, 0.88, 1)
      else out.multiplyScalar(1 / top)
      out.multiplyScalar(4.2)
    }
    gold.setRGB(4.4, 2.6, 0.7)
    // Smoke: grey, faintly the shooter's first colour.
    const grey = this.grey.setRGB(0.72, 0.72, 0.74).lerp(this.c2.setRGB(a.r / 4.2, a.g / 4.2, a.b / 4.2), 0.18)
    let puffs = 0
    const puff = (at: T.Vector3, life: number, size: number, grow: number, delay: number) => {
      if (puffs >= smokeCap) return
      this.smoke.emit(at, this.v2.set((this.next() - 0.5) * 0.6, -0.4, (this.next() - 0.5) * 0.6), life, size * puffScale, grow * puffScale, grey, delay); puffs++
      const puffEnd = this.clock + delay + life
      if (puffEnd > this.smokeEnd) this.smokeEnd = puffEnd
      if (puffEnd > this.anyEnd) this.anyEnd = puffEnd
    }

    const s = this.spec
    let delay = 0
    const top = this.o.copy(spec.at)
    if (spec.climb > 0) {
      // The star shell: up from the detonation, slowing to a stop at the top as the burst comes.
      const g = 2 * spec.climb / (CLIMB_SECONDS * CLIMB_SECONDS)
      // Five short segments, each born fresh where the last one was, so the head stays bright all
      // the way up (a spark fades over its life) and is gone, under the pop, at the top.
      s.width = 1.6; s.drag = 0.01; s.gravity = g / GRAVITY; s.streak = 0.1
      for (let k = 0; k < 5; k++) {
        const t = k / 5 * CLIMB_SECONDS, from = this.p.copy(spec.at).setY(spec.at.y + g * CLIMB_SECONDS * t - 0.5 * g * t * t)
        s.life = CLIMB_SECONDS / 5 * 1.25
        emit(from, this.v.set(0, g * (CLIMB_SECONDS - t), 0), s, this.c.copy(gold).multiplyScalar(1.5 + 2 * night), t)
      }
      // Its trail: sparks shed on the way up, hanging and fading behind it, and by day smoke.
      // At night more of them, each leaving with a little of the shell's own upward speed, so it
      // draws as a short streak along the climb and the trail is one line rather than dots.
      const shed = night > 0.3 ? 40 : 12
      s.life = 1.1 + 0.5 * night; s.width = 0.9; s.drag = 2 + 2 * night; s.gravity = 0.3; s.streak = 0.05 + 0.08 * night
      for (let k = 1; k <= shed; k++) {
        const t = k / (shed + 1) * CLIMB_SECONDS, at = this.p.copy(spec.at).setY(spec.at.y + g * CLIMB_SECONDS * t - 0.5 * g * t * t)
        emit(at, this.v.set((this.next() - 0.5) * 3, night > 0.3 ? g * (CLIMB_SECONDS - t) * 0.15 : -2, (this.next() - 0.5) * 3), s, this.c.copy(gold).multiplyScalar(0.6 + 0.6 * night), t)
        if (k % (shed / 4) === 0) puff(at, 3.5, 2.5, 1.2, t)
      }
      top.y += spec.climb; delay = CLIMB_SECONDS
    }
    const stars = count(STARS, level), speed = (20 + this.next() * 6) * fireworkSize.value * SNAP
    const colour = (i: number) => (i % 3 === 2 ? b : a)
    trailing = true; trailSize = speed / (1.25 * SNAP) * 0.07
    // A unit direction from the Fibonacci sphere, turned by the burst's own angle.
    const turn = this.next() * Math.PI * 2
    const sphere = (i: number, n: number) => {
      const y = 1 - 2 * (i + 0.5) / n, r = Math.sqrt(1 - y * y), phi = i * 2.399963229728653 + turn
      return this.v.set(Math.cos(phi) * r, y, Math.sin(phi) * r)
    }
    const base = (life: number, width: number, drag: number, gravity: number, streak: number) => { s.life = life * (1 + 0.6 * night); s.width = width * WIDTH; s.drag = drag * SNAP; s.gravity = gravity; s.streak = streak * (1 + 0.8 * night) }

    if (shape === 'peony' || shape === 'chrysanthemum') {
      base(shape === 'peony' ? 2.1 : 2.6, 0.12, 1.25, 0.35, shape === 'peony' ? 0.05 : 0.16)
      for (let i = 0; i < stars; i++) emit(top, sphere(i, stars).multiplyScalar(speed * (0.9 + this.next() * 0.2)), s, colour(i), delay)
    } else if (shape === 'ring') {
      const tilt = this.ringQuat.setFromEuler(this.ringEuler.set(this.next() * 1.2 - 0.6, this.next() * Math.PI, this.next() * 1.2 - 0.6))
      base(2.2, 0.13, 1.2, 0.3, 0.06)
      const ring = Math.round(stars * 0.75)
      for (let i = 0; i < ring; i++) { const a2 = i / ring * Math.PI * 2; emit(top, this.v.set(Math.cos(a2), 0, Math.sin(a2)).applyQuaternion(tilt).multiplyScalar(speed), s, a, delay) }
      for (let i = 0; i < stars - ring; i++) emit(top, sphere(i, stars - ring).multiplyScalar(speed * 0.45), s, b, delay)
    } else if (shape === 'willow') {
      base(3.8, 0.1, 0.7, 0.85, 0.22)
      for (let i = 0; i < stars; i++) emit(top, sphere(i, stars).multiplyScalar(speed * 0.75), s, i % 4 === 0 ? a : gold, delay)
    } else if (shape === 'palm') {
      // A few big comets up and out, each shedding a trail of small stars as it goes.
      const comets = 9
      for (let i = 0; i < comets; i++) {
        const a2 = i / comets * Math.PI * 2 + turn, up = 0.55 + this.next() * 0.3
        const v = this.shapeV.set(Math.cos(a2) * (1 - up), up, Math.sin(a2) * (1 - up)).normalize().multiplyScalar(speed * 1.15)
        base(2.8, 0.34, 0.9, 0.5, 0.18)
        emit(top, v, s, i % 2 ? b : a, delay)
        base(1.2, 0.07, 2, 0.4, 0.03)
        for (let k = 1; k <= 14; k++) {
          const at = k * 0.14
          travel(top, v, 0.9 * SNAP, 0.5, at, this.p)
          // Shed, it drifts down a little and scatters: a trail hanging behind the comet.
          emit(this.p, this.v.set((this.next() - 0.5) * 2, -1, (this.next() - 0.5) * 2), s, gold, delay + at)
        }
      }
    } else {
      // Crossette: stars that split into four part way out.
      const parents = Math.round(stars / 5), split = 0.75
      const splitSpeed = 12 * fireworkSize.value * SNAP
      for (let i = 0; i < parents; i++) {
        const v = this.shapeV.copy(sphere(i, parents)).multiplyScalar(speed * 0.8)
        base(split, 0.16, 1.1, 0.3, 0.05)
        emit(top, v, s, a, delay)
        travel(top, v, 1.1 * SNAP, 0.3, split, this.crossAt)
        const side = this.crossSide.set(-v.z, 0, v.x).normalize()
        const upV = this.crossUp.crossVectors(v, side).normalize()
        base(1.4, 0.11, 1.4, 0.4, 0.07)
        emit(this.crossAt, this.v.copy(side).multiplyScalar(splitSpeed), s, b, delay + split)
        emit(this.crossAt, this.v.copy(side).multiplyScalar(-splitSpeed), s, b, delay + split)
        emit(this.crossAt, this.v.copy(upV).multiplyScalar(splitSpeed), s, b, delay + split)
        emit(this.crossAt, this.v.copy(upV).multiplyScalar(-splitSpeed), s, b, delay + split)
      }
    }
    trailing = false
    const radius = speed / (1.25 * SNAP)
    // The pop: a small sun at the moment of the burst, then a softer bloom the size of the burst.
    // Near the camera the pop is smaller and dimmer too: at full size it was a white disc wider
    // than the view.
    this.flash.emit(top, this.v2.set(0, 0, 0), 0.35, radius * 0.45 * near, radius * 0.6 * near, this.c.setRGB(8, 7.5, 6.8).multiplyScalar(near), delay)
    this.flash.emit(top, this.v2.set(0, 0, 0), 0.6, radius * 0.6 * near, radius * 0.9 * near, this.c.copy(a).multiplyScalar(0.5 * near), delay)
    const flashEnd = this.clock + delay + 0.6
    if (flashEnd > this.anyEnd) this.anyEnd = flashEnd
    // Smoke: a soft cloud where it burst, and trails where some of the stars went.
    const cloud = level === 0 ? 8 : 14
    for (let i = 0; i < cloud; i++) puff(this.p.copy(top).add(sphere(i, cloud).multiplyScalar(radius * (0.15 + this.next() * 0.25))), 6 + this.next() * 2, radius * 0.35, radius * 0.05, delay + 0.05)
    for (let ti = 0; ti < this.trailData.length; ti += 5) {
      const tSize = this.trailData[ti + 3]
      puff(this.p.set(this.trailData[ti], this.trailData[ti + 1], this.trailData[ti + 2]), 4.5 + this.next() * 1.5, tSize, tSize * 0.25, this.trailData[ti + 4])
    }
    this.trailData.length = 0
    // Crackle: white twinkles scattered through the burst a second in.
    base(0.08, 0.14, 4, 0, 0)
    const crackle = count([14, 24, 48], level)
    for (let i = 0; i < crackle; i++) {
      const d = sphere(i, crackle).multiplyScalar(radius * (0.4 + this.next() * 0.6))
      emit(this.p.copy(top).add(d), this.v.set(0, 0, 0), s, this.c.setRGB(5, 5, 4.6), delay + 1 + this.next() * 0.9)
    }
    // Embers: slow, dim, falling and fading for a few seconds.
    base(4, 0.09, 2.5, 0.25, 0.02)
    const embers = Math.round((level === 0 ? 10 : 24) * (1 + 0.7 * night))
    for (let i = 0; i < embers; i++) emit(top, sphere(i, embers).multiplyScalar(speed * 0.5), s, this.c.copy(a).multiplyScalar(0.35 + 0.6 * night), delay + 0.3)

    // The light it throws on the ground, as the burst comes.
    if (Number.isFinite(spec.ground)) this.glow.emit(top.x, top.z, spec.ground, Math.max(12, (top.y - spec.ground) * 0.9), this.c.copy(a).multiplyScalar(0.12 + 0.25 * night), 1.6 + 0.8 * night, delay, spec.heightAt)
    this.ends.push(this.clock + delay + 4.5); if (this.ends.length > MAX_BURSTS) this.ends.shift()
    this.stats.bursts++; this.stats.stars += used; this.stats.last = shape
  }

  update(dt: number): void {
    if (this.level !== Math.max(0, Math.min(2, Number(graphicsLevel.value)))) this.rebuild()
    const safeDt = Number.isFinite(dt) && dt > 0 ? Math.min(0.1, dt) : 0
    this.clock += safeDt
    this.glow.update(safeDt)
    if (this.clock > this.anyEnd) {
      // Sleep idle daytime batches instead of re-enabling them every frame when no burst is alive.
      if (this.dayStars.mesh.visible) this.dayStars.mesh.visible = false
      if (this.smoke.mesh.visible) this.smoke.mesh.visible = false
      return
    }
    // Stars written this frame go up together (SparkBatch.flush).
    this.stars.flush(); this.dayStars.flush()
    // By day the stars draw about 2.5 times as wide and fully opaque: the share of sky a burst
    // covers is what makes it seen from across the map against a bright sky.
    // On a phone 1.8 times: the screen is small and the fill is what costs.
    this.dayStars.minWidth.value = fireworkWidth.value * (this.narrow ? 1.8 : 2.5)
    const night = vehicleNightAmount(this.game.scene), day = 1 - night
    // At night the stars glow brighter (the scene's exposure dims hot colours there) and draw a
    // little wider, so they bloom.
    this.stars.glow.value = 1 + 1.4 * night
    // The plasma look (thunder.plasmaLook): each star's quad is its halo, fx.fireworks.halo times
    // the width of the bright core inside it; a phone draws a tighter halo, where fill is what costs.
    const look = thunderPlasmaLook.value ? 1 : 0
    this.stars.look.value = this.dayStars.look.value = look
    this.stars.minWidth.value = fireworkWidth.value * (1 + 0.5 * night) * (look ? Math.max(1, fireworkHalo.value * (this.narrow ? 0.75 : 1)) : 1)
    this.dayStars.opacity.value = 1.8 * day; this.dayStars.mesh.visible = day > 0.02 && this.clock <= this.dayStarsEnd
    this.dayStars.clock.value = this.stars.clock.value = this.flash.clock.value = this.smoke.clock.value = this.clock
    // Smoke shows by day and fades out at night, when the stars carry the burst alone.
    this.smoke.opacity.value = SMOKE_ALPHA * fireworkSmoke.value * day; this.smoke.mesh.visible = day > 0.02 && this.clock <= this.smokeEnd
  }

  shift(dx: number, dz: number): void { this.stars.shift(dx, dz); this.dayStars.shift(dx, dz); this.flash.shift(dx, dz); this.smoke.shift(dx, dz); this.glow.shift(dx, dz) }
  reset(): void {
    this.clock = Math.max(this.clock + 20, this.anyEnd + 1, this.dayStarsEnd + 1, this.smokeEnd + 1)
    this.anyEnd = -Infinity
    this.dayStarsEnd = -Infinity
    this.smokeEnd = -Infinity
    this.ends.length = 0
    this.trailData.length = 0
    this.stars.clear()
    this.dayStars.clear()
    this.stars.clock.value = this.clock
    this.dayStars.clock.value = this.clock
    this.flash.clock.value = this.clock
    this.smoke.clock.value = this.clock
    this.flash.mesh.visible = false
    this.flash.beyond.visible = false
    this.smoke.mesh.visible = false
    this.smoke.beyond.visible = false
    this.glow.reset()
  }

  /**
   * Everything a burst draws, for the world entry's covered draw (Game.precompile), so the first
   * firework builds nothing in play: the ground glow's slots are hidden until a burst, and the
   * daytime stars and smoke while it is night (tests/weapons/fireworks-pipelines.mjs).
   */
  *precompileMeshes(): Iterable<T.Mesh> {
    yield this.stars.mesh; yield this.dayStars.mesh; yield this.flash.mesh; yield this.smoke.mesh
    yield* this.glow.precompileMeshes()
  }
  dispose(): void { this.unwarm(); this.stars.dispose(); this.dayStars.dispose(); this.flash.dispose(); this.smoke.dispose(); this.glow.dispose() }
}
