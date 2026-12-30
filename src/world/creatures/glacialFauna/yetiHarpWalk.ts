/**
 * The ice harp near the camp (#1437): where it stands, and the walks of the two who play it.
 *
 * The camp, its seats and every errand are planned first and never move for it. The harp is then
 * fitted between them: on level ground, which the Yetis sweep clear down to the ice, off the roads, the
 * plants and every trodden path, clear of the arrival fan and the parked car. In the evening an old or a
 * grown one goes there from the seat beside the opening, the only one that can be left without passing a
 * neighbour. By day the family has no room in its round for the trip, and the harp answers whoever drives
 * past (yetiCamp/life/harpAnswer.ts). Where nothing fits there is no harp, and that world keeps its plan
 * as it was. Everything here follows from the camp's own plan, so a camp that moves takes its harp along.
 */
import { glacialFissure } from '../../flora/glacialFissure'
import { hearthHarp } from '../../yetiCamp/life/hearthHarp'
import { glacialFieldPhases } from '../../terrain/glacialFields'
import { legOn, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreaturePath } from '../plan'
import { pathSeat } from '../pose'
import { coatRadius } from './yetiCrowd'
import { misses, track, type Meadow } from './yetiForage'
import type { YetiGathering } from './yetiLife'
import { YETI_MAX_SLOPE } from './yetiSpecies'

type Point = { x: number; z: number }
type Free = (x: number, z: number, radius: number) => boolean

/** The middle of the frost, metres before the harp, and half the side of the plate under it. */
export const FROST_AHEAD = .78, FROST_HALF = .8
/** Where the player stands in the harp's frame: a little to the low side, a step behind the blades. */
export const PLAYER_ACROSS = -.4, PLAYER_BEHIND = 1.05
/** Walkers and side trips keep this far from the cradle's middle, and from the middle of the frost. */
export const CRADLE = 1.75
const FROST = 1.14

export interface HarpSite {
  /** Under the middle of the cradle. */
  x: number; y: number; z: number
  /** The way the player faces over the blades. Harp -Z. */
  hx: number; hz: number
  /** Who plays it in the evening. */
  player: HarpPlayer
  /** Where a visitor's vehicle stands beside the line that rolls past the blades, if there is room for one. */
  visit?: { x: number; z: number; side: 1 | -1 }
}

export interface HarpPlayer {
  index: number
  /** Where it stands to play, and the way it faces there. */
  x: number; z: number; hx: number; hz: number
  out: CreatureLeg
  back: CreatureLeg
  /** Seconds from leaving to standing at the harp, and from leaving that to being home again. */
  going: number; coming: number
  /** The turn into its own seat. */
  face?: CreatureLeg
}

/** On the left of the opening the old Yeti plays in the evening, on the right the adult by the car. */
const EVENING = { [-1]: 9, [1]: 8 } as const

/** Places for a visitor in the harp's frame, the wanted one first: 9 to 11 m off, and past the end of the swept ice. */
const VISITS = [[7.6, -5.2], [-7.6, -5.2], [8.6, -4.8], [-8.6, -4.8], [9.8, -5], [-9.8, -5], [7.6, -7], [-7.6, -7]] as const

/** Outlying sites in metres when the opening beside the fire is blocked. */
export const HARP_RADII = [17, 19, 21.5, 24, 27, 30, 34, 38, 42, 45] as const
const FARTHEST = 45

export const harpPoint = (h: Pick<HarpSite, 'x' | 'z' | 'hx' | 'hz'>, x: number, z: number) =>
  ({ x: h.x - x * h.hz - z * h.hx, z: h.z + x * h.hx - z * h.hz })

const span = (leg?: CreatureLeg) => leg ? leg.pre + leg.move + leg.post : 0
const turning = (leg?: CreatureLeg) => leg ? span(leg) + .1 : 0
const end = (path: CreaturePath) => pathSeat(path, true, { x: 0, z: 0, hx: 1, hz: 0 })

interface Ground {
  ground: (x: number, z: number) => number; free: Free; seed: number; size: number
  /** Told why each place that was tried is refused. */
  refused?: (why: 'taken' | 'uneven' | 'path' | 'plant' | 'walk') => void
}

/**
 * Level clear ground under the harp, its player and the whole of the frost: no more than 10 cm between its
 * highest and lowest point under the cradle and the player, and nowhere steeper than five degrees under the frost.
 * Whether snow or bare ice lies there does not matter. The Yetis have swept it.
 */
export function harpGround(at: Pick<HarpSite, 'x' | 'z' | 'hx' | 'hz'>, { ground, free, refused }: Pick<Ground, 'ground' | 'free' | 'refused'>): number | undefined {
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
      if (!Number.isFinite(h)) return
      // Lying ice, as far as an eye can tell.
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
}

/** The nearest place that fits and that its player can reach. Pieces, for the loader. */
export function* harpSteps(work: HarpWork): Generator<undefined, HarpSite | undefined> {
  const { group, site, meadow, ground, seed, size, reverse, paths, refused } = work
  if (!group.grid || group.members.length < 10) return
  const { hearth: h, approach: a } = site
  const phases = glacialFieldPhases(seed)
  const at = (side: number, angle: number, r: number) => {
    const u = side * r * Math.sin(angle), v = r * Math.cos(angle)
    return { x: h.x + u * a.z + v * a.x, z: h.z + v * a.z - u * a.x }
  }
  const plants = meadow.plants.filter(p => Math.hypot(p.x - h.x, p.z - h.z) < FARTHEST + 14 + p.reach)
  const { n, cell, corner, clearance, clearPath } = group.grid

  /** Everybody else sits at the fire while this one is on its way. */
  const walkable = (path: CreaturePath, index: number) => {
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
    return [-1, 1].every(s => misses(path, at(s, Math.atan2(4.98, 5.94), Math.hypot(4.98, 5.94)), coat + .34)) &&
      site.seats.every((seat, j) => j === index || misses(path, seat, coat + coatRadius(j)))
  }

  /** Round the camp at `radius` to the angle of the harp, then straight out to the mark, facing `o` there. */
  const round = (from: Point[], start: number, side: number, angle: number, radius: number, mark: Point, o: Point) => {
    const chain = from.slice()
    const count = Math.max(1, Math.ceil(Math.abs(angle - start) / .42))
    for (let j = 1; j < count; j++) chain.push(at(side, start + (angle - start) * j / count, radius))
    chain.push({ x: mark.x - 2.4 * o.x, z: mark.z - 2.4 * o.z }, mark)
    return chain
  }

  const player = (index: number, path: CreaturePath, home: { x: number; z: number; hx: number; hz: number }): HarpPlayer => {
    const { spec } = group.members[index], { scale, species } = spec
    const speed = Math.min(.84, species.walk.speed * scale), to = group.stops.length - 1
    const out = legOn(path, species.walk, scale, speed, to), back = legOn(reverse(path), species.walk, scale, speed, to)
    const mark = end(path)
    out.turn = turnOnSpot(spec, home.x, home.z, home.hx, home.hz, path.hx[0], path.hz[0], to)
    back.turn = turnOnSpot(spec, mark.x, mark.z, mark.hx, mark.hz, back.path.hx[0], back.path.hz[0], to)
    const last = end(back.path)
    const face = turnOnSpot(spec, home.x, home.z, last.hx, last.hz, home.hx, home.hz, to)
    return { index, x: mark.x, z: mark.z, hx: mark.hx, hz: mark.hz, out, back, face,
      going: turning(out.turn) + span(out), coming: turning(back.turn) + span(back) + turning(face) }
  }

  const near = hearthHarp(work, PLAYER_ACROSS, PLAYER_BEHIND, walkable)
  if (near) return { ...near.place, player: player(near.index, near.path, site.seats[near.index]) }

  for (const r of HARP_RADII) for (const side of [-1, 1]) for (const angle of [1.31, 1.13, 1.49, 1.67, .97, 1.85, 2.03, 2.25, 2.5]) {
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
    const index = EVENING[side as -1 | 1], { spec } = group.members[index]
    for (const radius of [12.9, 14.2]) {
      const path = track(round(work.approach(index), .49, side, angle, Math.min(radius, r - PLAYER_BEHIND - 2.4), mark, o),
        () => false, () => true, h, spec.species.turnRadius * spec.scale)
      if (!path || !walkable(path, index)) continue
      const visit = VISITS.map(([x, z]) => ({ ...harpPoint(place, x, z), side: x > 0 ? 1 as const : -1 as const })).find(p => work.free(p.x, p.z, 3.4) &&
        Math.abs(ground(p.x, p.z) - y) < 1.2 && paths.every(({ i, path }) => misses(path, p, 3.3 + coatRadius(i))))
      return { ...place, y, player: player(index, path, site.seats[index]), visit }
    }
    refused?.('walk')
  }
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

export interface HarpStay { player: HarpPlayer; from: number; to: number }

/**
 * Whether somebody is at the harp by the timetable at room time `t`, and from when to when, in room seconds
 * that come out the same on every client however late it joined.
 */
export function harpStayAt(group: CreatureGroup, { player }: HarpSite, t: number): HarpStay | undefined {
  const { cycle, phase, members } = group, { legs } = members[player.index]
  const round = Math.floor((t + phase) / cycle), clock = t + phase - round * cycle
  for (let i = 0; i < legs.length; i++) {
    if (legs[i].path !== player.out.path) continue
    const next = legs[(i + 1) % legs.length]
    const from = legs[i].start + span(legs[i])
    let to = next.turn ? next.turn.start : next.start
    if (to < from) to += cycle
    for (const turn of [0, -cycle]) {
      if (clock >= from + turn && clock < to + turn) {
        const zero = round * cycle - phase + turn
        return { player, from: zero + from, to: zero + to }
      }
    }
  }
}
