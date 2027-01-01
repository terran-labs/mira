/**
 * One gentle animal just ahead of a start (#863).
 *
 * On 78 of 84 starts a player's first look at a world held no animal one could make out (24 December 2026): they lived
 * behind the vehicle, over the edge of the pad's level ground, or half the world away. So a world gives one of its
 * families a home ahead of the vehicle, with nothing built in front of it and inside the picture even of a phone held
 * upright. Past the pad's own ground a small animal is still only a few pixels tall: it is met by driving on, not at
 * first glance. No animal is added. A family that lives here anyway is put on ground it can really use, and goes on
 * with its own life there. It is there before the cover lifts, for every player and every late joiner alike.
 *
 * `Arrival` knows the first view and nothing about animals: where the eye is, what it can see over the ground, and what
 * must stay free (the pad, roads, anything built, and the strip a vehicle drives off along). Each family knows its own
 * needs and nothing about the view. `createCast` asks the largest animal first, and the first family that finds a home
 * takes the place. A world whose families all decline keeps its start as it is.
 *
 * A pure function of the generated world. Planning uses integer hashing and + - * / sqrt only, and no graphics setting is
 * read, so every client finds the same place.
 *
 * "The start" is always the same one: the place and bearing the world gives a first visitor (`materializationPointOf`). It is
 * read from the world and not from any player, so friends who arrive on another pad, by a link or halfway through find the
 * animals where the first of them did.
 */
import { wrapDelta } from '../../../shared/wrap'
import { CHASE_STAND } from '../../core/chaseStand'
import { drain, type SliceStep } from '../../core/sliced'
import { spaceBaseDiscs, spaceBaseSolids } from '../architecture/baseFootprint'
import { curveParam, planetRadius } from '../curve'
import type { TerrainData } from '../terrain/generate'
import { SPAWN_FLAT_RADIUS } from '../terrain/generate'
import { madeWorld } from '../terrain/madeGround'
import { hash2, subSeed } from '../terrain/noise'
import { glassWave } from '../terrain/obsidianBlades/direction'
import { SceneryOccupancy, structuralOccupancy } from '../terrain/sceneryOccupancy'
import type { HeightSampler } from '../terrain/sampler'
import { materializationPointOf } from '../terrain/spawn'
import type { CreatureGroup } from './plan'
import type { WorldPlant } from './plantClearance'

export interface ArrivalAsk {
  /** The longer of the height and the length of the family's largest animal, metres. */
  size: number
  /** How far from the middle of the home anybody strays, metres. */
  room: number
  /** How far off a phone still draws it, metres from the camera. */
  drawn: number
  /** How far from the pad's middle the home's nearest edge stays, metres, when that is more than the pad's own ground. */
  clear?: number
  /**
   * Where no place near enough suits it, the family looks on along the same view as far as this, metres from the start.
   * It is a speck there, or not drawn yet on a phone, but it lives where the player is about to drive and not behind them.
   */
  onward?: number
  /** How many places are tried in earnest before the family gives up, in each stretch of the view. Each may cost a whole plan. */
  tries: number
}

/** A stretch of the view: metres from the start. */
interface Stretch { near: number; far: number }

export interface ArrivalPlace {
  x: number
  z: number
  /** From the start to here: metres, and a unit vector. */
  away: number
  dx: number
  dz: number
}

/** The driver's eye over the ground, metres: a buggy at rest (MiraBuggy's ride height and seat). */
const EYE = 1.6
/** About how far behind it the chase camera stands, metres, for the homes chosen by the driver's eye. `points` asks the camera itself (`CHASE_STAND`). */
const BEHIND = 10
/** How much further than it stands on arrival a first animal is still drawn, metres: a turn on the pad, or a larger vehicle's camera. */
const FIRST_SIGHT_MARGIN = 5
/**
 * Half the width of the picture on a phone held upright, against the distance ahead of the camera: 390 by 844 points at the
 * chase camera's 80 degrees. A desktop shows the same strip between its tool list and its panel.
 */
const UPRIGHT = .387
/** How much of a home, about its middle, lies inside that picture with nothing built in front: half its room. Its animals keep mostly to that. */
const SHOWN = .5
/** An animal a metre large at a metre is this many times the 25 lines, of 1080, under which it is only a speck. */
const MADE_OUT = 30
/** The furthest a home is ever put, and how much further than its nearest a small animal's may be, metres. */
const FURTHEST = 80, SMALL_SPAN = 14
/** Where the first view has no room, a family that can lives no further from the start than this, metres: a short drive. */
export const SHORT_DRIVE = 300
/** Half the width of the strip ahead of the vehicle that stays empty, and how far ahead it runs, metres. */
const PATH = 4, PATH_LONG = 110
/** Metres between two looks at the ground along a line of sight. */
const LOOK = 2
/** The bearings tried, as the tangent of half the angle off straight ahead: up to 27 degrees to either side. */
const BEARINGS = 12, BEARING_STEP = .02

/** How many points long a metre is at a metre from the camera on a phone 844 points high. */
const POINTS = 503
/**
 * What the vehicle itself covers of that picture, read off a phone's own on 25 December 2026: within so far of the middle nothing
 * is seen that lies so far under the camera's level, both against the distance ahead. The canopy, the body, the wheels.
 */
const COVERED = [[.06, .05], [.11, .085], [.19, .12]] as const

/** A family that asks for a home beside the vehicle in the first picture (`beside`). */
export interface BesideAsk {
  /** The furthest its middle may be from the start, metres. */
  far: number
  /** How far from the middle anybody strays, metres. */
  room: number
  /** Metres between two places tried. */
  pace: number
}

type Clear = (x: number, z: number, radius: number) => boolean

export class Arrival {
  /** Who took it and where, once somebody has. */
  taken?: ArrivalPlace & { family: string; room: number }
  readonly x: number
  readonly z: number
  /** Unit vector the vehicle faces along. */
  readonly hx: number
  readonly hz: number
  private readonly eye: number
  private readonly fall: number
  /** The chase camera at rest behind the vehicle: where, and how high in the world. */
  private readonly lens: { x: number; z: number; y: number }
  private readonly built: SceneryOccupancy
  /** Everything built that stands in a line of sight. */
  private readonly walls: SceneryOccupancy
  /** The plants near enough to stand in the first picture, by half their width: one can look past the tips of the leaves. */
  private readonly screens: SceneryOccupancy

  constructor(private readonly data: TerrainData, private readonly sampler: HeightSampler, private readonly clear: Clear = () => true,
    plants: readonly WorldPlant[] = []) {
    // The view the world was made with: a hill somebody raises later turns no family out of its home (#542, home.ts).
    const start = materializationPointOf(madeWorld(sampler))
    this.x = start.x
    this.z = start.z
    // The heading is an angle, and engines differ in its last bit. A plan may not, so it is rounded.
    const heading = start.heading
    const hx = Math.floor(.5 - glassWave(heading) * 1024), hz = Math.floor(.5 - glassWave(Math.PI / 2 - heading) * 1024)
    const long = Math.sqrt(hx * hx + hz * hz)
    this.hx = hx / long
    this.hz = hz / long
    this.eye = sampler.heightAt(start.x, start.z) + EYE
    // The planet is drawn round (curve.ts), so ground 50 m off lies about 1.6 m lower to the eye.
    this.fall = curveParam.def.default / (2 * planetRadius(data.size))
    // It stands a little higher for standing further round the planet. Measured in the game on 25 December 2026: 2.34 m over the ground.
    const { behind, up } = CHASE_STAND
    this.lens = { x: this.x - this.hx * behind, z: this.z - this.hz * behind, y: this.eye - EYE + up + behind * behind * this.fall }
    // A visit starts in front of the world's base (#1119), so its yard is the first view. Plants keep off all the ground
    // that was graded for a base. An animal keeps off what stands on it, its roads, and the places where others arrive.
    this.built = structuralOccupancy({ ...data, spaceBases: [] }, [], SPAWN_FLAT_RADIUS)
    this.walls = new SceneryOccupancy(data.size)
    for (const base of data.spaceBases ?? []) {
      for (const { x, z, r } of spaceBaseDiscs(base)) this.built.register({ x, z, radius: r, clearance: 2, category: 'spaceBase' })
      for (const { x, z, r } of spaceBaseSolids(base)) this.walls.register({ x, z, radius: r, clearance: 0, category: 'spaceBase' })
      for (const { x, z } of base.featured?.spots ?? []) this.built.register({ x, z, radius: 5, clearance: 0, category: 'pad' })
    }
    this.screens = new SceneryOccupancy(data.size)
    for (const { x, z, reach } of plants) {
      if (wrapDelta(this.x, x, data.size) ** 2 + wrapDelta(this.z, z, data.size) ** 2 < PATH_LONG ** 2) this.screens.register({ x, z, radius: reach * .5, clearance: 0, category: 'plant' })
    }
    if (data.monument) this.walls.register({ x: data.monument.x, z: data.monument.z, radius: data.monument.radius, clearance: 0, category: 'monument' })
    for (const { x, z, radius, scale } of data.architectures ?? []) this.walls.register({ x, z, radius: radius * scale, clearance: 0, category: 'architecture' })
    for (const cave of data.caves ?? []) this.built.register({ x: cave.x, z: cave.z, radius: cave.clearRadius, clearance: 4, category: 'cave' })
  }

  /**
   * How far from the camera `family` must be drawn, metres, so that the first view shows it at every graphics level: 0 for a
   * family that does not live there. A phone's draw distance at Medium is 36 to 51 m, and such a home lies up to 80 m off.
   */
  firstSight(family: string): number {
    const { taken } = this
    return taken?.family === family ? BEHIND + taken.away + taken.room + FIRST_SIGHT_MARGIN : 0
  }

  /** How far ahead of the start a point lies, and how far to its right. */
  private from(x: number, z: number): { ahead: number; side: number } {
    const dx = wrapDelta(this.x, x, this.data.size), dz = wrapDelta(this.z, z, this.data.size)
    return { ahead: dx * this.hx + dz * this.hz, side: dz * this.hx - dx * this.hz }
  }

  /** Whether a disc keeps off the pad, every road, everything built and the way a vehicle first drives. */
  open(x: number, z: number, radius: number): boolean {
    this.sampler.note(x, z)
    const { ahead, side } = this.from(x, z)
    const off = side < 0 ? -side : side
    if (ahead > -radius && ahead < PATH_LONG && off < PATH + radius) return false
    if (ahead * ahead + side * side < (SPAWN_FLAT_RADIUS + radius) ** 2) return false
    return !this.built.overlaps(x, z, radius)
  }

  /** Whether something `up` metres over the ground at a point shows over the ground between. */
  sees(x: number, z: number, up: number): boolean {
    const { data, sampler, eye, fall } = this
    const dx = wrapDelta(this.x, x, data.size), dz = wrapDelta(this.z, z, data.size), far2 = dx * dx + dz * dz, far = Math.sqrt(far2)
    const top = sampler.heightAt(x, z) + up - far2 * fall - eye
    for (let s = LOOK; s < far - 1; s += LOOK) {
      const u = s / far
      if (sampler.heightAt(this.x + dx * u, this.z + dz * u) - s * s * fall - eye > top * u) return false
    }
    return true
  }

  /** How many metres of trunks and rocks stand in the line from the start to a point. */
  private hidden(x: number, z: number, room: number): number {
    const dx = wrapDelta(this.x, x, this.data.size), dz = wrapDelta(this.z, z, this.data.size), far = Math.sqrt(dx * dx + dz * dz)
    let solid = 0
    for (let s = PATH; s < far - room; s += LOOK) {
      const px = this.x + dx * s / far, pz = this.z + dz * s / far
      if (!this.clear(px, pz, .6)) solid += LOOK
    }
    return solid
  }

  /** Whether anything built stands between the chase camera and a disc round a home's middle. */
  private walled(x: number, z: number, radius: number): boolean {
    const ex = this.x - this.hx * BEHIND, ez = this.z - this.hz * BEHIND
    const dx = wrapDelta(ex, x, this.data.size), dz = wrapDelta(ez, z, this.data.size), far = Math.sqrt(dx * dx + dz * dz)
    for (let s = BEHIND; s < far; s += LOOK) if (this.walls.overlaps(ex + dx * s / far, ez + dz * s / far, radius * s / far)) return true
    return false
  }

  /** The place at a point, when a home there would be in the first view and out of the way; `strict` wants nothing at all in front. */
  private place(x: number, z: number, ask: ArrivalAsk, { near, far }: Stretch, strict: boolean): ArrivalPlace | undefined {
    const { ahead, side } = this.from(x, z), away = Math.sqrt(ahead * ahead + side * side)
    if (away < near || away > far || !(ahead > 0)) return
    // In front of the vehicle, no nearer its first path than the home is wide, and its middle inside an upright phone's picture.
    const off = side < 0 ? -side : side
    if (off < PATH + ask.room || off + ask.room * SHOWN > UPRIGHT * (ahead + BEHIND) || !this.open(x, z, 1) || this.walled(x, z, ask.room * SHOWN)) return
    const up = ask.size * .5
    if (!this.sees(x, z, up)) return
    let shown = 0
    for (const [a, b] of AROUND) if (this.sees(x + a * ask.room * .8, z + b * ask.room * .8, up)) shown++
    if (shown < (strict ? AROUND.length : AROUND.length - 2) || this.hidden(x, z, ask.room) > (strict ? 0 : 2 * LOOK)) return
    return { x, z, away, dx: (this.hx * ahead - this.hz * side) / away, dz: (this.hz * ahead + this.hx * side) / away }
  }

  /** The nearest and the furthest a home may be: clear of the pad, and near enough for the animal to be made out and drawn. */
  private span({ size, room, drawn, clear = SPAWN_FLAT_RADIUS }: ArrivalAsk): Stretch {
    const near = (clear > SPAWN_FLAT_RADIUS ? clear : SPAWN_FLAT_RADIUS) + room + .5
    return { near, far: Math.max(near + SMALL_SPAN, Math.min(FURTHEST, MADE_OUT * size, drawn - BEHIND)) }
  }

  /** How many points long something of `long` metres would be there in the first picture if nothing hid it, or 0 outside the picture. Costs next to nothing: ask it before `points`. */
  framed(x: number, z: number, long: number): number {
    const { data, lens, hx, hz } = this
    const dx = wrapDelta(lens.x, x, data.size), dz = wrapDelta(lens.z, z, data.size), ahead = dx * hx + dz * hz, side = dz * hx - dx * hz
    return ahead < CHASE_STAND.behind || (side < 0 ? -side : side) > UPRIGHT * ahead ? 0 : POINTS * long / ahead
  }

  /**
   * How many points long something of `long` metres is in the first picture of a phone held upright, `up` metres over the ground at a
   * point, or 0 where the edge of the picture, the vehicle, anything built or grown, or the ground hides it.
   */
  points(x: number, z: number, long: number, up: number): number {
    const { data, sampler, fall, hx, hz } = this, { x: ex, z: ez, y: eye } = this.lens, { behind } = CHASE_STAND
    const dx = wrapDelta(ex, x, data.size), dz = wrapDelta(ez, z, data.size), ahead = dx * hx + dz * hz, side = dz * hx - dx * hz
    const off = side < 0 ? -side : side
    if (ahead < behind || off > UPRIGHT * ahead) return 0
    const far2 = dx * dx + dz * dz, far = Math.sqrt(far2), top = sampler.heightAt(x, z) + up - far2 * fall - eye
    for (const [wide, under] of COVERED) if (off < wide * ahead && top < -under * ahead) return 0
    for (let s = behind; s < far - 1; s++) {
      const px = ex + dx * s / far, pz = ez + dz * s / far
      if (sampler.heightAt(px, pz) - s * s * fall - eye > top * s / far) return 0
      if (this.walls.overlaps(px, pz, .2) || this.screens.overlaps(px, pz, .2) || !this.clear(px, pz, .2)) return 0
    }
    return POINTS * long / ahead
  }

  /**
   * Every `pace` metres along the line on which the chase camera sees something `up` metres over the ground at a point: where that
   * is, and how many metres over the ground there the line runs. It goes under the ground where the ground hides it.
   */
  sightline(x: number, z: number, up: number, pace: number, each: (x: number, z: number, over: number) => void): void {
    const { data, sampler, fall } = this, { x: ex, z: ez, y: eye } = this.lens
    const dx = wrapDelta(ex, x, data.size), dz = wrapDelta(ez, z, data.size), far2 = dx * dx + dz * dz, n = Math.ceil(Math.sqrt(far2) / pace)
    const top = sampler.heightAt(x, z) + up - far2 * fall - eye
    for (let i = 0; i <= n; i++) {
      const u = i / n, px = ex + dx * u, pz = ez + dz * u
      each(px, pz, eye + top * u + far2 * u * u * fall - sampler.heightAt(px, pz))
    }
  }

  /**
   * A home in the first picture, to the left or the right of the vehicle and off the way it drives away along (#863). Every place is
   * offered to `plan` nearest first; it returns what it plans there, or nothing where the ground does not suit it or its animals would
   * not be seen (`points`). A family that finds none is left to its other rules. The one that has the place may ask again.
   */
  beside<T>(family: string, ask: BesideAsk, plan: (x: number, z: number) => T | undefined): T | undefined {
    return drain(this.besideSteps(family, ask, plan))
  }

  /** `beside`, a place at a time (#866). */
  *besideSteps<T>(family: string, { far, room, pace }: BesideAsk, plan: (x: number, z: number) => T | undefined): Generator<SliceStep, T | undefined> {
    if (this.taken && this.taken.family !== family) return
    const seed = subSeed(this.data.seed, 0x0863), spots: { x: number; z: number; ahead: number; side: number; cost: number }[] = []
    for (let i = 0, ahead = pace * Math.ceil(PATH / pace); ahead <= far; ahead = pace * (++i + Math.ceil(PATH / pace))) {
      for (let k = Math.ceil((PATH + 1) / pace); k * pace <= UPRIGHT * (ahead + BEHIND); k++) for (const way of [-1, 1]) {
        const side = way * k * pace, away = Math.sqrt(ahead * ahead + side * side)
        if (away > far || away < SPAWN_FLAT_RADIUS) continue
        // Which side is the seed's to say, as in `spots`.
        spots.push({ x: this.x + ahead * this.hx - side * this.hz, z: this.z + ahead * this.hz + side * this.hx, ahead, side,
          cost: away + pace * hash2(i, way * k, seed) / 4294967296 })
      }
    }
    spots.sort((a, b) => a.cost - b.cost || a.ahead - b.ahead || a.side - b.side)
    for (const { x, z, ahead, side } of spots) {
      yield
      const made = plan(x, z)
      if (made === undefined) continue
      const away = Math.sqrt(ahead * ahead + side * side)
      this.taken = { x, z, away, dx: (this.hx * ahead - this.hz * side) / away, dz: (this.hz * ahead + this.hx * side) / away, family, room }
      return made
    }
  }

  /** Every place worth trying for a home that may be anywhere, nearest and straightest ahead first. */
  private spots(ask: ArrivalAsk, { near, far }: Stretch): { x: number; z: number; cost: number }[] {
    const seed = subSeed(this.data.seed, 0x0863), out: { x: number; z: number; cost: number }[] = []
    for (let i = 0, away = near; away <= far; away = near + 3 * ++i) for (let k = -BEARINGS; k <= BEARINGS; k++) {
      const t = k * BEARING_STEP, c = (1 - t * t) / (1 + t * t), s = 2 * t / (1 + t * t)
      const off = away * (s < 0 ? -s : s)
      if (off < PATH + ask.room || off + ask.room * SHOWN > UPRIGHT * (away * c + BEHIND)) continue
      // Which side is the seed's to say: a few metres' worth of luck, the same for everybody.
      out.push({
        x: this.x + away * (c * this.hx - s * this.hz), z: this.z + away * (c * this.hz + s * this.hx),
        cost: away + 30 * (s < 0 ? -s : s) + 6 * hash2(i, k, seed) / 4294967296,
      })
    }
    return out.sort((a, b) => a.cost - b.cost || a.x - b.x || a.z - b.z)
  }

  /**
   * Give the place to `family` if it can live there: `plan` returns what it plans at a place, or nothing where the ground does not
   * suit it. `spots` are the places it could live, best first, for a family that needs a tree or a bank; without
   * them anywhere will do. Returns the plan, or nothing when the place is gone or nowhere suits.
   */
  settle<T>(family: string, ask: ArrivalAsk, plan: (place: ArrivalPlace) => T | undefined, spots?: readonly { x: number; z: number }[]): T | undefined {
    return drain(this.settleSteps(family, ask, plan, spots))
  }

  /** `settle`, a place at a time (#866). */
  *settleSteps<T>(family: string, ask: ArrivalAsk, plan: (place: ArrivalPlace) => T | undefined, spots?: readonly { x: number; z: number }[]): Generator<SliceStep, T | undefined> {
    if (this.taken) return
    const close = this.span(ask), home = yield* this.search(family, ask, close, plan, spots)
    if (home !== undefined || !((ask.onward ?? 0) > close.far)) return home
    return yield* this.search(family, ask, { near: close.far, far: ask.onward! }, plan, spots)
  }

  private *search<T>(family: string, ask: ArrivalAsk, stretch: Stretch, plan: (place: ArrivalPlace) => T | undefined,
    spots: readonly { x: number; z: number }[] = this.spots(ask, stretch)): Generator<SliceStep, T | undefined> {
    let tries = ask.tries
    for (const strict of [true, false]) {
      const failed: { x: number; z: number }[] = []
      for (const spot of spots) {
        // Ground that would not do does not do a few steps along either.
        const apart = ask.tries > 12 ? 0 : (ask.room * .6) ** 2
        if (failed.some(f => (f.x - spot.x) ** 2 + (f.z - spot.z) ** 2 < apart)) continue
        const place = this.place(spot.x, spot.z, ask, stretch, strict)
        if (!place) continue
        if (tries-- <= 0) return
        yield
        const made = plan(place)
        if (made !== undefined) { this.taken = { ...place, family, room: ask.room }; return made }
        failed.push(spot)
      }
    }
  }

  /** Whether a group's whole round is in sight: every stop of its leader, and nearly all of the way between them. */
  watches(group: CreatureGroup, up: number): boolean {
    for (const stop of group.stops) if (!this.sees(stop.x, stop.z, up)) return false
    let seen = 0, asked = 0
    for (const { path } of group.members[0].legs) for (let i = 0; i < path.n; i += Math.max(1, Math.round(3 / path.ds))) {
      asked++
      if (this.sees(path.x[i], path.z[i], up)) seen++
    }
    return seen >= asked * .85
  }
}

/** Six ways round a point. */
const AROUND = [[1, 0], [.5, .866], [-.5, .866], [-1, 0], [-.5, -.866], [.5, -.866]] as const
