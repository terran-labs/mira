/**
 * The ice harp near the camp (#1437): where it stands, and the walks of the two who play it.
 *
 * The camp, its seats and every errand are planned first and never move for it. The harp is then
 * fitted between them: on level glacier ice, off the roads, the plants and every trodden path, clear
 * of the arrival fan and the parked car. One adult goes there on an errand by day. In the evening an
 * old or a grown one goes, from the seat beside the opening, the only one that can be left without
 * passing a neighbour. Where nothing fits there is no harp, and that world keeps its plan as it was.
 */
import { glacialFissure } from '../../flora/glacialFissure'
import { glacialFieldPhases, sampleGlacialField } from '../../terrain/glacialFields'
import { legOn, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreaturePath } from '../plan'
import { pathSeat } from '../pose'
import { coatRadius } from './yetiCrowd'
import { misses, track, type Meadow } from './yetiForage'
import type { YetiGathering } from './yetiLife'
import { YETI_MAX_SLOPE } from './yetiSpecies'

type Point = { x: number; z: number }
type Free = (x: number, z: number, radius: number) => boolean

/** The middle of the frost, metres before the harp, and half the side of the plate under it. */
export const FROST_AHEAD = 2.95, FROST_HALF = 2.4
/** Where the player stands in the harp's frame: a little to the low side, a step behind the blades. */
export const PLAYER_ACROSS = -.4, PLAYER_BEHIND = 1.05
/** Walkers and side trips keep this far from the cradle's middle, and from the middle of the frost. */
const CRADLE = 1.75, FROST = 2.9

export interface HarpSite {
  /** Under the middle of the cradle. */
  x: number; y: number; z: number
  /** The way the player faces, over the blades and the frost and away from the fire. Harp -Z. */
  hx: number; hz: number
  day?: HarpPlayer
  evening?: HarpPlayer
}

export interface HarpPlayer {
  index: number
  /** Where it stands to play, and the way it faces there. */
  x: number; z: number; hx: number; hz: number
  out: CreatureLeg
  back: CreatureLeg
  /** Seconds from leaving to standing at the harp, and from leaving that to being home again. */
  going: number; coming: number
  /** The turn into its own seat, for the one who comes from the fire. */
  face?: CreatureLeg
}

export const DAY_PLAYER = 1
/** On the left of the opening the old Yeti plays in the evening, on the right the adult by the car. */
const EVENING = { [-1]: 9, [1]: 8 } as const

export const harpPoint = (h: Pick<HarpSite, 'x' | 'z' | 'hx' | 'hz'>, x: number, z: number) =>
  ({ x: h.x - x * h.hz - z * h.hx, z: h.z + x * h.hx - z * h.hz })

const span = (leg?: CreatureLeg) => leg ? leg.pre + leg.move + leg.post : 0
const turning = (leg?: CreatureLeg) => leg ? span(leg) + .1 : 0
const end = (path: CreaturePath) => pathSeat(path, true, { x: 0, z: 0, hx: 1, hz: 0 })

interface Ground {
  ground: (x: number, z: number) => number; free: Free; seed: number; size: number
  /** Told why each place that was tried is refused. */
  refused?: (why: 'taken' | 'uneven' | 'snow' | 'path' | 'plant' | 'walk') => void
}

/** Level clear ice under the harp, its player and the whole of the frost. */
export function harpGround(at: Pick<HarpSite, 'x' | 'z' | 'hx' | 'hz'>, { ground, free, seed, size, refused }: Ground): number | undefined {
  const phases = glacialFieldPhases(seed)
  const middle = harpPoint(at, 0, -1.4)
  if (!free(middle.x, middle.z, 4.4)) return void refused?.('taken')
  let low = Infinity, high = -Infinity, sum = 0, n = 0
  for (const x of [-1.4, -.7, 0, .7, 1.4]) for (const z of [-.35, 0, .35, PLAYER_BEHIND]) {
    const p = harpPoint(at, x, z), h = ground(p.x, p.z)
    if (!Number.isFinite(h)) return
    low = Math.min(low, h); high = Math.max(high, h); sum += h; n++
  }
  if (high - low > .1) return void refused?.('uneven')
  const step = .8, side = 2 * FROST_HALF / step
  let before: number[] = []
  for (let i = 0; i <= side; i++) {
    const row: number[] = []
    for (let j = 0; j <= side; j++) {
      const p = harpPoint(at, -FROST_HALF + i * step, -FROST_AHEAD - FROST_HALF + j * step), h = ground(p.x, p.z)
      if (!(sampleGlacialField(p.x, p.z, size, phases) >= .9)) return void refused?.('snow')
      // Lying ice, as far as an eye can tell: under five degrees, and no step in it.
      if ((j && Math.abs(h - row[j - 1]) > .085 * step) || (i && Math.abs(h - before[j]) > .085 * step)) return void refused?.('uneven')
      row.push(h)
    }
    before = row
  }
  return sum / n
}

export interface HarpWork extends Ground {
  group: CreatureGroup
  site: YetiGathering
  meadow: Meadow
  reverse: (path: CreaturePath) => CreaturePath
  /** The way out of the opening from a seat. */
  approach: (index: number) => Point[]
  /** Every path the family already walks, the way to the cave among them. */
  paths: { i: number; path: CreaturePath }[]
  /** Where the first adult waits outside the camp by day, if it goes out at all. */
  wait?: { x: number; z: number; hx: number; hz: number }
}

/** Both walks if there is such a place, else the best place with one of them. Pieces, for the loader. */
export function* harpSteps(work: HarpWork): Generator<undefined, HarpSite | undefined> {
  const { group, site, meadow, ground, free, seed, size, reverse, paths, wait, refused } = work
  if (!group.grid || group.members.length < 10) return
  const { hearth: h, approach: a } = site
  const phases = glacialFieldPhases(seed)
  const at = (side: number, angle: number, r: number) => {
    const u = side * r * Math.sin(angle), v = r * Math.cos(angle)
    return { x: h.x + u * a.z + v * a.x, z: h.z + v * a.z - u * a.x }
  }
  const plants = meadow.plants.filter(p => Math.hypot(p.x - h.x, p.z - h.z) < 40 + p.reach)
  const { n, cell, corner, clearance, clearPath } = group.grid

  const walkable = (path: CreaturePath, index: number, evening: boolean) => {
    const { spec } = group.members[index], body = spec.species.radius * spec.scale, coat = coatRadius(index)
    let last = 0
    for (let k = 0; k < path.n; k++) {
      const x = path.x[k], z = path.z[k], y = ground(x, z)
      if (!Number.isFinite(y) || (k && Math.abs(y - last) > YETI_MAX_SLOPE * path.ds)) return false
      last = y
      if (Math.hypot(x - h.x, z - h.z) < 9.6) continue
      if (k % 8 === 0 || k === path.n - 1) {
        const cx = Math.floor((x - corner[0]) / cell), cz = Math.floor((z - corner[1]) / cell)
        if (cx < 0 || cz < 0 || cx >= n || cz >= n || clearance[cz * n + cx] < body) return false
        if (meadow.clear && !meadow.clear(x, z, coat + 4 * path.ds)) return false
      }
      if (glacialFissure(x, z, size, phases)) return false
    }
    if (clearPath && !clearPath(path, body)) return false
    if (!misses(path, site.parking, 3.3 + body) || !misses(path, h, 1.99 + coat)) return false
    if (plants.some(p => !misses(path, p, p.reach + coat))) return false
    // Everybody else is at the fire in the evening. By day the others are about on their own paths.
    if (evening) return [-1, 1].every(s => misses(path, at(s, Math.atan2(4.98, 5.94), Math.hypot(4.98, 5.94)), coat + .34)) &&
      site.seats.every((seat, j) => j === index || misses(path, seat, coat + coatRadius(j)))
    return paths.every(({ i, path: other }) => i === index || apart(path, other, coat + coatRadius(i)))
  }

  /** Round the camp at `radius` to the angle of the harp, then straight out to the player's mark. */
  const round = (from: Point[], start: number, side: number, angle: number, radius: number, mark: Point, o: Point) => {
    const chain = from.slice()
    const count = Math.max(1, Math.ceil(Math.abs(angle - start) / .42))
    for (let j = 1; j < count; j++) chain.push(at(side, start + (angle - start) * j / count, radius))
    chain.push({ x: mark.x - 2.4 * o.x, z: mark.z - 2.4 * o.z }, mark)
    return chain
  }

  const player = (index: number, path: CreaturePath, home?: { x: number; z: number; hx: number; hz: number }): HarpPlayer => {
    const { spec } = group.members[index], { scale, species } = spec
    const speed = Math.min(.84, species.walk.speed * scale), to = group.stops.length - 1
    const out = legOn(path, species.walk, scale, speed, to), back = legOn(reverse(path), species.walk, scale, speed, to)
    const mark = end(path)
    out.turn = home && turnOnSpot(spec, home.x, home.z, home.hx, home.hz, path.hx[0], path.hz[0], to)
    back.turn = turnOnSpot(spec, mark.x, mark.z, mark.hx, mark.hz, back.path.hx[0], back.path.hz[0], to)
    const last = end(back.path)
    const face = home && turnOnSpot(spec, home.x, home.z, last.hx, last.hz, home.hx, home.hz, to)
    return { index, x: mark.x, z: mark.z, hx: mark.hx, hz: mark.hz, out, back, face,
      going: turning(out.turn) + span(out), coming: turning(back.turn) + span(back) + turning(face) }
  }

  let best: HarpSite | undefined
  const waitSide = wait && (Math.sign((wait.x - h.x) * a.z - (wait.z - h.z) * a.x) || 1)
  // The first adult leaves on the left. Look there for a place both can reach, then on the other side.
  for (const side of [-1, 1]) for (const r of [17, 19, 21.5, 24]) for (const angle of [1.31, 1.13, 1.49, 1.67, .97, 1.85, 2.03, 2.25, 2.5]) {
    yield
    const c = at(side, angle, r), o = { x: (c.x - h.x) / r, z: (c.z - h.z) / r }
    const place = { ...c, hx: o.x, hz: o.z }
    const y = harpGround(place, work)
    if (y === undefined) continue
    const frost = harpPoint(place, 0, -FROST_AHEAD)
    // Nobody already on the way somewhere treads on the figure or walks into the blades.
    if (paths.some(({ i, path }) => !misses(path, c, CRADLE + coatRadius(i)) || !misses(path, frost, FROST + .4))) { refused?.('path'); continue }
    if (plants.some(p => Math.hypot(p.x - c.x, p.z - c.z) < p.reach + CRADLE || Math.hypot(p.x - frost.x, p.z - frost.z) < p.reach + FROST + .5)) { refused?.('plant'); continue }
    const mark = harpPoint(place, PLAYER_ACROSS, PLAYER_BEHIND)
    const found: HarpSite = { ...place, y }
    const try1 = (index: number, start: Point[], startAngle: number, evening: boolean) => {
      const turn = group.members[index].spec.species.turnRadius * group.members[index].spec.scale
      for (const radius of [12.9, 14.2]) {
        const path = track(round(start, startAngle, side, angle, Math.min(radius, r - PLAYER_BEHIND - 2.4), mark, o), () => false, () => true, h, turn)
        if (path && walkable(path, index, evening)) return path
      }
    }
    const evening = EVENING[side as -1 | 1]
    const night = try1(evening, work.approach(evening), .49, true)
    yield
    if (night) found.evening = player(evening, night, site.seats[evening])
    if (wait && waitSide === side) {
      const u = (wait.x - h.x) * a.z - (wait.z - h.z) * a.x, v = (wait.x - h.x) * a.x + (wait.z - h.z) * a.z
      const day = try1(DAY_PLAYER, [wait], Math.atan2(side * u, v), false)
      if (day) found.day = player(DAY_PLAYER, day)
    }
    if (!found.evening && !found.day) refused?.('walk')
    if (found.evening && found.day) return found
    const worth = (s?: HarpSite) => s ? (s.evening ? 2 : 0) + (s.day ? 1 : 0) : 0
    if (worth(found) > worth(best)) best = found
    if (worth(best) === 2 && side === 1) break
  }
  return best
}

/** Two paths keep `gap` between them all the way. Samples of one against the whole of the other. */
function apart(a: CreaturePath, b: CreaturePath, gap: number): boolean {
  const pad = gap + 4 * a.ds
  for (let k = 0; k < a.n; k += 8) if (!misses(b, { x: a.x[k], z: a.z[k] }, pad)) return false
  return misses(b, end(a), gap)
}

/** Side trips off the timetable go round the harp and the frost too. */
export function reserveHarp(group: CreatureGroup, harp: HarpSite): void {
  const grid = group.grid
  if (!grid) return
  const { n, cell, corner: [x0, z0], clearance } = grid
  const discs = [{ x: harp.x, z: harp.z, r: CRADLE }, { ...harpPoint(harp, 0, -FROST_AHEAD), r: FROST }]
  for (let k = 0; k < clearance.length; k++) {
    const x = x0 + (k % n + .5) * cell, z = z0 + (Math.floor(k / n) + .5) * cell
    for (const d of discs) clearance[k] = Math.max(0, Math.min(clearance[k], Math.hypot(x - d.x, z - d.z) - d.r))
  }
}

/** Seconds of evening from the start of one piece to the start of the next. */
export const HARP_EVERY = 270
/** Time at the harp in the evening: at most one verse until the family rests, one verse to play, and both hands' work. */
export const harpStay = (verse: number) => 2 * verse + 12

const shifted = (leg: CreatureLeg, start: number): CreatureLeg =>
  ({ ...leg, start, turn: leg.turn && { ...leg.turn, start: start - turning(leg.turn) } })

/** Add the evening's walks after everything else on the player's own timetable. */
export function installEvening(group: CreatureGroup, player: HarpPlayer, dusk: number, dawn: number, verse: number): void {
  const stay = harpStay(verse), whole = player.going + stay + player.coming
  const from = dusk + 25, until = dawn - 12
  if (!(until - from > whole)) return
  const count = Math.max(1, Math.floor((until - from) / Math.max(HARP_EVERY, whole + 30))), every = (until - from) / count
  const tick = (time: number) => Math.ceil(time * 60) / 60
  const legs = group.members[player.index].legs.slice()
  for (let j = 0; j < count; j++) {
    const leave = from + j * every
    const out = shifted(player.out, tick(leave + turning(player.out.turn)))
    const there = out.start + span(out)
    const back = shifted(player.back, tick(there + stay + turning(player.back.turn)))
    legs.push(out, back)
    if (player.face) legs.push({ ...player.face, start: back.start + span(back) + .1 })
  }
  group.members[player.index].legs = legs
}

export interface HarpStay { player: HarpPlayer; evening: boolean; from: number; to: number }

/**
 * Who is at the harp by the timetable at room time `t`, and from when to when, in room seconds that
 * come out the same on every client however late it joined.
 */
export function harpStayAt(group: CreatureGroup, harp: HarpSite, t: number): HarpStay | undefined {
  const { cycle, phase, members } = group
  const round = Math.floor((t + phase) / cycle), clock = t + phase - round * cycle
  for (const [player, evening] of [[harp.evening, true], [harp.day, false]] as const) {
    if (!player) continue
    const { legs } = members[player.index]
    for (let i = 0; i < legs.length; i++) {
      if (legs[i].path !== player.out.path) continue
      const next = legs[(i + 1) % legs.length]
      const from = legs[i].start + span(legs[i])
      let to = next.turn ? next.turn.start : next.start
      if (to < from) to += cycle
      for (const turn of [0, -cycle]) {
        if (clock >= from + turn && clock < to + turn) {
          const zero = round * cycle - phase + turn
          return { player, evening, from: zero + from, to: zero + to }
        }
      }
    }
  }
}
