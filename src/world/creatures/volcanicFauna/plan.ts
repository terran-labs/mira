import { worldLavaAltitude } from '../../../../shared/params'
import { wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import type { TerrainData } from '../../terrain/generate'
import { lavaSurfaceAt } from '../../terrain/lava'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import { hash2 } from '../../terrain/noise'
import { legOn, type CreaturePlan, type GaitSpec, type MemberSpec } from '../plan'
import type { CreatureGround } from '../pose'
import { plantClearance, type WorldPlant } from '../plantClearance'
import { SHORT_DRIVE, type Arrival } from '../arrival'
import type { HomeRecipe } from '../home'
import { tortoiseLegs } from './models/basaltTortoise'

interface Point { x: number; z: number }
const square = (x: number) => x * x
const distance2 = (a: Point, b: Point) => square(a.x - b.x) + square(a.z - b.z)
const diagonal = Math.sqrt(.5)
const compass = [[1,0],[diagonal,diagonal],[0,1],[-diagonal,diagonal],
  [-1,0],[-diagonal,-diagonal],[0,-1],[diagonal,-diagonal]]
const walk: GaitSpec = {
  phases: [0, .5, .75, .25], duty: .76, stride: .34, speed: .31, lift: .06, bob: .009, bobRate: 2, rock: 0,
}
const species = { legs: tortoiseLegs, radius: 1.47, walk, fast: walk, turnRadius: 1, hurryOver: Infinity }

/** The largest of them from its beak to its tail, metres. */
export const TORTOISE_SIZE = 1.7
/** Half the way from one end of a bank to the other, when it is not a vent that sets it. */
const HALF_BANK = 6.5
/** How far all that is built stays from the middle of a bank in a base's own ground, metres. */
const YARD_ROOM = 20
/** What is kept free of plants round an older home's walk, metres. The homes in the first picture need less (NEAR_ROOM). */
export const BANK_ROOM = 5
/** The furthest the side of a shell gets from the line of the bank, at any moment of the round, metres: the two that walk abreast, in the bend. */
const ABREAST = 3.55
/**
 * Beside the vehicle in the first picture (#863), half the way from one end of a bank to the other, the longest first, and what is kept
 * free round it: their shells at the widest of the round. Their moths fly over whatever is near.
 */
const NEAR_BANKS = [HALF_BANK, 4, 2.5], NEAR_ROOM = 3.6
/** The furthest from the start such a bank may be, metres, and how long one of them has to look in that picture, points. */
export const NEAR_FAR = 38
const NEAR_POINTS = 20
/** Where the three of them walk, from the middle of the herd: ahead, to the side, and how large each is. */
export const HERD = [[1.95, 0, 1], [-1.1, -2.16, .91], [-.86, 2.22, .83]] as const

/**
 * They come about in a bend at the pace they walk, and go back on a line this far beside the one they came by (#2165), metres. All three
 * bend the same way, so the herd moves over as one and nobody comes nearer to another. At this width it takes them about eight seconds.
 */
const BEND = 1.6
/** The ones that walk abreast keep in by this much of their place in the herd, so that the bend fits in ABREAST. */
const KEEP_IN = .93

/** The bend from (0, 0), heading along x, to (0, BEND), heading back: how far along it, where, and which way. */
interface Bend { s: number; x: number; z: number; hx: number; hz: number }
const bend: Bend[] = []
for (let i = 0; i <= 96; i++) {
  // A curve of the fifth order that leaves and rejoins a straight line with no sudden turn of the body. Its tightest is a radius of 78 cm.
  const t = i / 96, q = 1 - t
  const x = 1.2 * t * q * (q * q * q + t * t * t) + 12.5 * t * t * q * q, z = BEND * t * t * t * (10 - 15 * t + 6 * t * t)
  const dx = 1.2 * (q * q * q * q - 4 * t * q * q * q + 4 * t * t * t * q - t * t * t * t) + 25 * t * q * (q - t), dz = 30 * BEND * t * t * q * q
  const long = Math.sqrt(dx * dx + dz * dz), last = bend[i - 1]
  bend.push({ s: last ? last.s + Math.sqrt(distance2(last, { x, z })) : 0, x, z, hx: dx / long, hz: dz / long })
}
/** How far the bend reaches past the end of the straight. */
const REACH = Math.max(...bend.map(p => p.x))

// Two ends of a warm bank. Leave room for the ring, fully stretched necks, and
// the whole flight envelope, including the turn at each end of the walk.
function* warmBank(data: TerrainData, land: CreatureGround, sea: number,
  clear?: (x: number, z: number, radius: number) => boolean, arrival?: Arrival, plants: readonly WorldPlant[] = []): Generator<SliceStep, [Point, Point] | undefined> {
  const { resolution, cell, seed, size, vents } = data
  const half = size * .5, margin = BANK_ROOM, growing = plantClearance(size, plants, 'reach')
  /** `inView` is for a home in a base's own yard. Anywhere, `Arrival` keeps it off all that is built and the way a vehicle first drives. */
  const allowed = (p: Point, offRoad = 12 + margin, inView = false, room = margin) => {
    if (Math.max(Math.abs(p.x), Math.abs(p.z)) > half - room - cell) return false
    // Asked although a road or a plant may decide: whoever notes what this plan read hears of the places it passed over (#542).
    land(p.x, p.z)
    const road = data.roadDist[Math.floor((p.z + half) / cell + .5) * resolution + Math.floor((p.x + half) / cell + .5)]
    if (road < offRoad + cell * diagonal) return false
    for (const pad of data.layout.spawns) if (distance2(p, pad) < square(26 + room)) return false
    if (arrival && !arrival.open(p.x, p.z, room)) return false
    if (!inView) for (const base of data.spaceBases ?? []) {
      if (distance2(p, base) < square(margin + Math.max(base.footprintRadius, base.plinthRadius, base.gradeRadius ?? 0))) return false
    }
    return !clear || clear(p.x, p.z, room)
  }
  // The same for the first picture. Of a world's 1500 plants only these can touch a walk there, and a leg asks each one it is given.
  const nearby = arrival && plantClearance(size, plants.filter(p => square(wrapDelta(arrival.x, p.x, size)) + square(wrapDelta(arrival.z, p.z, size))
    < square(NEAR_FAR + HALF_BANK + NEAR_ROOM + 1 + p.reach)), 'reach')
  const dry = (x: number, z: number, y: number) => y > lavaSurfaceAt(data.lava, x, z, sea) + .75
  const safe = (a: Point, b: Point, offRoad?: number, inView = false, room = margin) => {
    const length = Math.sqrt(distance2(a, b)), hx = (b.x - a.x) / length, hz = (b.z - a.z) / length
    land(a.x, a.z); land(b.x, b.z)
    // So much free round every point of the walk is room enough past its ends. The older homes keep as much again there, and stay where they are.
    const close = room < margin, at = (on: number) => allowed({ x: a.x + hx * on, z: a.z + hz * on }, offRoad, inView, room)
    if (close && !(at(0) && at(length))) return false
    if (!(close ? nearby! : growing).leg(a.x, a.z, b.x, b.z, room)) return false
    // Every metre along the bank, and as near as makes no difference across it.
    const rows = Math.ceil(2 * room), apart = 2 * room / rows, previous = new Float64Array(rows + 1)
    for (let i = -room; i <= length + room; i++) {
      const x = a.x + hx * i, z = a.z + hz * i
      if (!(close && (i <= 0 || i >= length)) && !at(i)) return false
      let last = 0
      for (let row = 0; row <= rows; row++) {
        const j = row * apart - room, px = x - hz * j, pz = z + hx * j, y = land(px, pz)
        if ((row && Math.abs(last - y) > .31 * apart) ||
            (i > -room && Math.abs(previous[row] - y) > .31) || !dry(px, pz, y)) return false
        previous[row] = last = y
      }
    }
    return true
  }
  // In the first view when level ground lies there (#863), by a vent or not, and as near a road as their shells keep off it.
  const offRoad = ROAD_FLAT_HALF + ABREAST
  const bankAt = (place: Point, turn: number, inView: boolean): [Point, Point] | undefined => {
    for (let j = 0; j < 4; j++) {
      const [dx, dz] = compass[(turn + j) & 7]
      const a = { x: place.x - dx * HALF_BANK, z: place.z - dz * HALF_BANK }, b = { x: place.x + dx * HALF_BANK, z: place.z + dz * HALF_BANK }
      if (safe(a, b, offRoad, inView)) return [a, b]
    }
  }
  // One of them at least is seen from the start at both ends of the walk, where they rest longest, and somewhere between.
  const seen = (a: Point, b: Point, k: number, inSight: boolean) => {
    const long = Math.sqrt(distance2(a, b)), hx = (b.x - a.x) / long, hz = (b.z - a.z) / long
    return HERD.some(([along, side, scale]) => {
      const x = a.x + hx * (long * k / 4 + along) - hz * side, z = a.z + hz * (long * k / 4 + along) + hx * side
      return arrival!.framed(x, z, TORTOISE_SIZE * scale) >= NEAR_POINTS && (!inSight || arrival!.points(x, z, TORTOISE_SIZE * scale, .6 * scale) > 0)
    })
  }
  if (arrival) for (const half of NEAR_BANKS) {
    const near = yield* arrival.besideSteps('basalt tortoises', { far: NEAR_FAR, room: half + 3, pace: 1.5 }, (x, z) => {
      for (const [dx, dz] of compass.slice(0, 4)) {
        const a = { x: x - dx * half, z: z - dz * half }, b = { x: x + dx * half, z: z + dz * half }
        // The cheap question first: large enough in the picture at both ends, whatever may stand in front.
        if (!seen(a, b, 0, false) || !seen(a, b, 4, false) || !safe(a, b, offRoad, true, NEAR_ROOM)) continue
        if (seen(a, b, 0, true) && seen(a, b, 4, true) && [2, 1, 3].some(k => seen(a, b, k, true))) return [a, b] as [Point, Point]
      }
    })
    if (near) return near
  }
  const first = arrival && (yield* arrival.settleSteps('basalt tortoises', { size: TORTOISE_SIZE, room: HALF_BANK + 3, drawn: 85, onward: 75, tries: 400 },
    place => bankAt(place, hash2(1, 4, seed), true)))
  if (first) return first
  // Fire's base fills the first view. Then the nearest level ground beyond all that was graded for it, a short drive off.
  // Now and then that is a whole district. Then a wide open part of it, with nothing built anywhere near.
  if (arrival) for (const inYard of [false, true]) for (let radius = 45; radius <= SHORT_DRIVE - 2 * HALF_BANK; radius += 15) for (let i = 0; i < 24; i++) {
    if (i % 4 === 0) yield
    const a = hash2(radius, i, seed) / 2147483648 - 1, b = hash2(i, radius, seed) / 2147483648 - 1, long = Math.sqrt(a * a + b * b)
    if (long < .1) continue
    const place = { x: arrival.x + radius * a / long, z: arrival.z + radius * b / long }
    if (inYard && !arrival.open(place.x, place.z, YARD_ROOM)) continue
    const near = bankAt(place, hash2(i, 5, seed), inYard)
    if (near) return near
  }
  const start = arrival ?? data.layout.spawns[0]
  const sources = vents.slice()
  if (start) sources.sort((a, b) => distance2(a, start) - distance2(b, start))
  // Prefer neighbouring vents. A solitary pool can warm both ends of its own bank.
  for (const paired of [true, false]) {
    for (let i = 0; i < sources.length; i++) {
      yield
      const vent = sources[i]
      const neighbour = paired && sources.find(v => distance2(v, vent) >= 100 && distance2(v, vent) <= 900)
      if (paired && !neighbour) continue
      const first = hash2(i, 1, seed)
      for (const radius of [6, 11, 17, 24, 32, 43, 58]) for (let j = 0; j < 8; j++) {
        const [dx, dz] = compass[(first + j) & 7]
        const a = { x: vent.x + radius * dx, z: vent.z + radius * dz }
        if (!dry(a.x, a.z, land(a.x, a.z)) || !allowed(a)) continue
        const b = neighbour ? { x: neighbour.x + radius * dx, z: neighbour.z + radius * dz }
          : { x: a.x - dz * 13, z: a.z + dx * 13 }
        if (allowed(b) && dry(b.x, b.z, land(b.x, b.z)) && safe(a, b)) return [a, b]
      }
    }
  }
}

/** Straight on from `a` the way (hx, hz) for `straight` metres, and round the bend to `b`, facing back. */
function traverse(spec: MemberSpec, a: Point, b: Point, hx: number, hz: number, straight: number, to: number) {
  const length = straight + bend[bend.length - 1].s, n = Math.ceil(length * 8) + 1, ds = length / (n - 1)
  const path = { n, ds, length, x: new Float64Array(n), z: new Float64Array(n), hx: new Float64Array(n), hz: new Float64Array(n), u: new Float64Array(n) }
  for (let i = 0, k = 0; i < n; i++) {
    const on = i * ds - straight
    let along = Math.min(on, 0), aside = 0, fore = 1, side = 0
    if (on > 0) {
      while (k < bend.length - 2 && bend[k + 1].s < on) k++
      const p = bend[k], q = bend[k + 1], t = Math.min(1, (on - p.s) / (q.s - p.s))
      along = p.x + (q.x - p.x) * t; aside = p.z + (q.z - p.z) * t
      fore = p.hx + (q.hx - p.hx) * t; side = p.hz + (q.hz - p.hz) * t
      const long = Math.sqrt(fore * fore + side * side)
      fore /= long; side /= long
    }
    along += straight
    path.x[i] = a.x + hx * along - hz * aside; path.z[i] = a.z + hz * along + hx * aside
    path.hx[i] = hx * fore - hz * side; path.hz[i] = hz * fore + hx * side
  }
  // The next leg sets off from this very spot, to the last bit.
  path.x[n - 1] = b.x; path.z[n - 1] = b.z; path.hx[n - 1] = -hx; path.hz[n - 1] = -hz
  const leg = legOn(path, walk, spec.scale, walk.speed, to)
  leg.start = spec.lag
  return leg
}

export function planVolcanic(data: TerrainData, land: CreatureGround, sea: number,
  clear?: (x: number, z: number, radius: number) => boolean, arrival?: Arrival, plants?: readonly WorldPlant[]): CreaturePlan | undefined {
  return drain(planVolcanicSteps(data, land, sea, clear, arrival, plants))
}

/** `planVolcanic`, a place at a time (#866). */
export function* planVolcanicSteps(data: TerrainData, land: CreatureGround, sea: number,
  clear?: (x: number, z: number, radius: number) => boolean, arrival?: Arrival, plants?: readonly WorldPlant[]): Generator<SliceStep, CreaturePlan | undefined> {
  const bank = yield* warmBank(data, land, sea, clear, arrival, plants)
  if (!bank) return
  const [a, b] = bank, length = Math.sqrt(distance2(a, b))
  const hx = (b.x - a.x) / length, hz = (b.z - a.z) / length
  const members = HERD.map(([along, side, scale], i) => {
    const spec = { species, scale, side, lag: i * .76 }
    // Out on one side of its line and back on the other, and no further at either end than the bend reaches.
    const spot = (p: Point, on: number, aside: number) => ({ x: p.x + hx * on - hz * aside, z: p.z + hz * on + hx * aside })
    const keep = side * KEEP_IN, start = spot(a, along + REACH, keep - BEND / 2), end = spot(b, along - REACH, keep + BEND / 2)
    const straight = length - 2 * REACH
    const legs = [traverse(spec, start, end, hx, hz, straight, 1), traverse(spec, end, start, -hx, -hz, straight, 0)]
    return { spec, legs, ...start, hx, hz, seed: hash2(i, 2, data.seed) }
  })
  const half = Math.max(...members.map(({ legs: [l] }) => l.start + l.pre + l.move + l.post)) + 27
  for (const { legs: [, back] } of members) back.start += half
  const stops = bank.map(p => ({ ...p, activity: 'rest' as const }))
  return { groups: [{ id: 0, stops, members, cycle: 2 * half, phase: hash2(0, 3, data.seed) / 0x100000000 * half }] }
}

/** Where they live, in a world somebody may have shaped (home.ts). */
export const TORTOISES: HomeRecipe<CreaturePlan> = {
  family: 'basalt tortoises',
  plan: ({ data, sampler, clear, arrival, plants }) => planVolcanicSteps(data, (x, z) => sampler.heightAt(x, z), worldLavaAltitude.value, clear, arrival, plants),
  stands({ groups: [{ stops: [a, b] }] }, untouched) {
    const steps = Math.ceil(Math.sqrt(distance2(a, b)) / 4)
    for (let i = 0; i <= steps; i++) if (!untouched(a.x + (b.x - a.x) * i / steps, a.z + (b.z - a.z) * i / steps, 7.5)) return false
    return true
  },
}
