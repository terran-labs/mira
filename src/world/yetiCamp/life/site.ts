import { nearestImage, wrapDelta } from '../../../../shared/wrap'
import type { ResidentHome } from '../../creatures/glacialFauna/habitat'
import { DRIVE_SLOPE } from '../../creatures/glacialFauna/yetiVista'
import type { YetiGathering, YetiSeat } from '../../creatures/glacialFauna/yetiLife'
import { YETI_HOME_RADIUS } from '../../creatures/glacialFauna/yetiSpecies'
import type { CreatureWorld } from '../../creatures/plan'
import { plantClearance, type WorldPlant } from '../../creatures/plantClearance'
import type { CavernPlacement } from '../../terrain/caves/cavernShape'
import { SEA_LEVEL, type TerrainData } from '../../terrain/generate'
import { glacialFieldPhases, sampleGlacialField } from '../../terrain/glacialFields'
import { hash2, smoothstep } from '../../terrain/noise'
import { distanceToPolylineCapped } from '../../terrain/raster'

const FOOTPRINT = 9.5 // shelter and sleds outside the seated family
const BUFFER = 5
const RISE = .1227845609029046 // tan(7 degrees)
const RING = 3.8
// Reserve the same disc as the family walk. The stock buggy hull extends 2.165 m
// fore and aft and 1.37 m sideways. Keep space beyond its corners while it turns.
const PARK = 12, BUGGY = 3.3

type Waters = Pick<TerrainData, 'size' | 'lava'> & Partial<Pick<TerrainData, 'caverns'>>

/** The circle includes the shelter and 1.5 m beyond. The driver's lane
 * includes both stopping distances and room for the parked buggy. */
export function campClearing(size: number, plants: readonly WorldPlant[], trunks = plantClearance(size, plants, 'trunkRadius')) {
  const clear = plantClearance(size, plants, 'reach')
  return ({ hearth: { x, z }, approach: a }: YetiGathering) =>
    clear.circle(x, z, FOOTPRINT + 1.5) && trunks.circle(x, z, FOOTPRINT + BUFFER) &&
    clear.leg(x + 8*a.x, z + 8*a.z, x + 24*a.x, z + 24*a.z, 4)
}

/** The summit tarn, spring pools and rivers are separate from the resident survey's lakes. */
export function dry(data: Waters, x: number, z: number, radius: number): boolean {
  const { size, lava } = data
  const overlaps = (p: { x: number; z: number; radius: number }) =>
    wrapDelta(x, p.x, size) ** 2 + wrapDelta(z, p.z, size) ** 2 <= (radius + p.radius) ** 2
  if ((lava.lake && overlaps(lava.lake)) || lava.pools.some(overlaps)) return false
  for (const river of lava.rivers) {
    if ((river.source && overlaps(river.source)) || overlaps(river.pool)) return false
    const r = radius + river.width / 2, b = river.bounds
    const px = nearestImage(x, (b.minX + b.maxX) / 2, size), pz = nearestImage(z, (b.minZ + b.maxZ) / 2, size)
    if (distanceToPolylineCapped(river.points, false, px, pz, r) < r) return false
  }
  return true
}

/** Sample both axes together. A diagonal hillside can pass each axis separately. */
function gentle(world: CreatureWorld, x: number, z: number, limit = RISE, h = world.ground(x, z)): boolean {
  if (!Number.isFinite(h) || h <= world.water) return false
  const dx = 2 * Math.max(Math.abs(world.ground(x + .5, z) - h), Math.abs(world.ground(x - .5, z) - h))
  if (dx >= limit) return false
  const dz = 2 * Math.max(Math.abs(world.ground(x, z + .5) - h), Math.abs(world.ground(x, z - .5) - h))
  return dx * dx + dz * dz < limit * limit
}

function apron(world: CreatureWorld, x: number, z: number): boolean {
  // The resident survey includes every pad, road, cave and lake, plus the cast's rock query.
  if (!gentle(world, x, z) || !world.clear?.(x, z, FOOTPRINT + BUFFER)) return false
  // Try the four ends first. A ledge at any one rules out the entire disc.
  if (!gentle(world, x - 9, z) || !gentle(world, x + 9, z)
    || !gentle(world, x, z - 9) || !gentle(world, x, z + 9)) return false
  for (let i = -9; i <= 9; i++) for (let j = -9; j <= 9; j++) {
    const d2 = i * i + j * j
    if (d2 === 0 || d2 === 9 * 9) continue
    if (d2 <= FOOTPRINT * FOOTPRINT && !gentle(world, x + i, z + j)) return false
  }
  // A single cliff leaves a way around the opposite side (including at the
  // public camp). Two separate cliffs can split that way into dead ends.
  // Mark the impassable sectors of the five metres reserved for driving.
  const edge = FOOTPRINT + BUFFER
  let blocked = 0
  for (let i = -14; i <= 14; i++) for (let j = -14; j <= 14; j++) {
    const d2 = i * i + j * j
    if (d2 > FOOTPRINT * FOOTPRINT && d2 <= edge * edge && !gentle(world, x + i, z + j, DRIVE_SLOPE)) {
      blocked |= 1 << (Math.round(Math.atan2(j, i) * 16 / Math.PI) & 31)
    }
  }
  if (!blocked) return true
  // A single sector is about 2.35 m wide, too narrow to be a second road.
  const next = (mask: number) => (mask << 1) | (mask >>> 31)
  const open = ~(blocked | next(blocked))
  const starts = open & ~next(open)
  return starts !== 0 && (starts & (starts - 1)) === 0
}

/** The driver can stop 8 to 12 m out and look back from another 10 m behind the vehicle.
 * Overlap discs along that whole line, keeping the full buffer between consecutive samples. */
function openApproach(world: CreatureWorld, x: number, z: number, ax: number, az: number): boolean {
  const radius = Math.sqrt(BUFFER * BUFFER + 1)
  for (let d = 8; d <= 22; d += 2) {
    const px = x + d * ax, pz = z + d * az
    const parked = d === PARK || d === 10
    if (!world.clear?.(px, pz, parked ? BUGGY + BUFFER : radius)) return false
    for (let side = -2; side <= 2; side++) {
      const sx = px + side * az, sz = pz - side * ax
      if (!gentle(world, sx, sz) || !gentle(world, sx - ax, sz - az)) return false
    }
  }
  return true
}

/** Closest point of the whole step to a disc, including either planted end. */
function touches(x: number, z: number, dx: number, dz: number, r: number): boolean {
  const length2 = dx * dx + dz * dz
  const t = length2 ? Math.max(0, Math.min(1, -(x * dx + z * dz) / length2)) : 0
  return (x + t * dx) ** 2 + (z + t * dz) ** 2 <= r * r
}

/** The same walk is checked against many hearths and bearings. A block includes
 * the preceding endpoint so even a long step across its boundary is tested.
 * The parked car is the furthest protected disc from the hearth. */
function roundBounds(home: ResidentHome) {
  return home.group.members.map(member => {
    const body = member.spec.species.radius * member.spec.scale
    const reach = PARK + BUGGY + body + .01
    const blocks = []
    for (const { path } of member.legs) {
      for (let start = 0; start < path.n; start += 32) {
        const end = Math.min(start + 32, path.n)
        let left = Infinity, right = -Infinity, low = Infinity, high = -Infinity
        for (let i = Math.max(0, start - 1); i < end; i++) {
          left = Math.min(left, path.x[i])
          right = Math.max(right, path.x[i])
          low = Math.min(low, path.z[i])
          high = Math.max(high, path.z[i])
        }
        blocks.push({ path, start, end, left: left - reach, right: right + reach, low: low - reach, high: high + reach })
      }
    }
    return { member, body, blocks }
  })
}

/** Keep every body clear of the fire, objects and parked vehicle, even between
 * samples. Protect both the parking mark and the earlier 10 m approach point. */
export function offRound(home: ResidentHome, x: number, z: number, ax: number, az: number): boolean {
  return missesRound(roundBounds(home), x, z, ax, az)
}

function missesRound(round: ReturnType<typeof roundBounds>, x: number, z: number, ax: number, az: number): boolean {
  for (const { member, body, blocks } of round) {
    const inside = (u: number, v: number) => u * u + v * v < (5.6 - body) ** 2
    const gap = (u: number, v: number) => u * ax + v * az > 0 && Math.abs(u * az - v * ax) < 4 - body
    const blocked = (px: number, pz: number, dx: number, dz: number) => {
      if (touches(px, pz, dx, dz, 1.6 + body)
        || touches(px - PARK * ax, pz - PARK * az, dx, dz, BUGGY + body)
        || touches(px - 10 * ax, pz - 10 * az, dx, dz, BUGGY + body)) return true
      // Only the front gap and inner circle are open through the band of objects.
      return touches(px, pz, dx, dz, FOOTPRINT + body)
        && !(inside(px, pz) && inside(px + dx, pz + dz))
        && !(gap(px, pz) && gap(px + dx, pz + dz))
    }
    if (!member.legs.length && blocked(member.x - x, member.z - z, 0, 0)) return false
    for (const { path, start, end, left, right, low, high } of blocks) {
      if (x < left || x > right || z < low || z > high) continue
      for (let i = start; i < end; i++) {
        const j = Math.max(0, i - 1)
        if (blocked(path.x[j] - x, path.z[j] - z, path.x[i] - path.x[j], path.z[i] - path.z[j])) return false
      }
    }
  }
  return true
}

// The teacher sits across the fire from the opening. The first child can see the
// teacher's right hand. Unit offsets in the camp frame keep planning free of trig.
const PLACES = [
  [.259, -.966], [.707, -.707], [-.707, -.707], [-.259, -.966],
  [.966, -.259], [-.966, -.259], [.966, .259], [-.966, .259], [.707, .707], [-.707, .707],
]

function circle(home: ResidentHome, world: CreatureWorld, x: number, z: number, ax: number, az: number): YetiSeat[] | undefined {
  const seats: YetiSeat[] = []
  const scales = home.group.members.map(member => member.spec.scale)
  const smallest = Math.min(...scales), range = Math.max(...scales) - smallest
  for (let i = 0; i < home.group.members.length; i++) {
    const [side, forward] = PLACES[i], length = Math.sqrt(side * side + forward * forward)
    const hx = -(side * az + forward * ax) / length, hz = (side * ax - forward * az) / length
    const sx = x - RING * hx, sz = z - RING * hz
    const y = world.ground(sx, sz)
    if (!gentle(world, sx, sz, RISE, y)) return
    const size = range > 0 ? (scales[i] - smallest) / range : 1
    seats.push({ x: sx, y, z: sz, hx, hz, size })
  }
  return seats
}

/** Match the glacier finish on open land, including its first metre above sea level.
 * The existing clearance checks exclude roads and pads before a site is accepted. */
function snowSurvey(seed: number, size: number, world: CreatureWorld) {
  const phases = glacialFieldPhases(seed)
  const snowy = (x: number, z: number, height?: number) => {
    const field = sampleGlacialField(x, z, size, phases)
    return field >= .9 && field * smoothstep(0, 1, (height ?? world.ground(x, z)) - SEA_LEVEL) >= .9
  }
  function covered(x: number, z: number, radius: number) {
    for (let i = -Math.floor(radius); i <= radius; i++) for (let j = -Math.floor(radius); j <= radius; j++) {
      if (i * i + j * j <= radius * radius && !snowy(x + i, z + j)) return false
    }
    return true
  }
  return { snowy, covered }
}

/** Keep the climb outside the driver's 30 degree arrival fan. A clear
 * sill alone can still leave a crossing right at the foot of the bank. */
function facesClimb(cave: CavernPlacement | undefined, x: number, z: number, size: number, ax: number, az: number) {
  if (!cave) return false
  const dx = nearestImage(cave.x, x, size) - x, dz = nearestImage(cave.z, z, size) - z
  const ahead = dx * ax + dz * az
  if (ahead <= 0) return false
  if (ahead >= Math.sqrt(.75 * (dx * dx + dz * dz))) return true
  const bank = cave.yetiSanctuary?.snowApproach
  if (!bank) return false
  const fx = dx + bank.startS * cave.dirX - bank.startT * cave.dirZ
  const fz = dz + bank.startS * cave.dirZ + bank.startT * cave.dirX
  const footAhead = fx * ax + fz * az
  if (footAhead <= 0) return false
  // Project the foot onto the inward normal of the nearer boundary ray.
  const side = Math.sign(dx * az - dz * ax)
  const clearance = side * (fx * az - fz * ax) * Math.sqrt(.75) - footAhead * .5
  return clearance < bank.halfWidth + BUGGY
}

function byMouth(cave: { x: number; z: number }, x: number, z: number, size: number) {
  const distance = Math.hypot(x - nearestImage(cave.x, x, size), z - nearestImage(cave.z, z, size))
  return distance >= 40 - 1e-8 && distance <= 60 + 1e-8
}

/** Give the original site first refusal so returning drivers keep their camp.
 * Only search for a snowy alternative if the walk to that site failed. */
export function* gatheringSites(...args: Parameters<typeof gatheringSiteSteps>): Generator<YetiGathering, undefined> {
  for (const site of gatheringSiteSteps(...args)) if (site) yield site
}

/** An empty yield lets the loader pause without offering a site to the family. */
export function* gatheringSiteSteps(seed: number, home: ResidentHome | undefined, survey: CreatureWorld, data: Waters,
  accept?: (site: YetiGathering) => boolean): Generator<YetiGathering | undefined, undefined> {
  const clear = survey.clear
  if (!home || !clear || !home.group.members.length || home.group.members.length > PLACES.length) return
  const world: CreatureWorld = { ...survey, clear: (x, z, r) => clear(x, z, r) && dry(data, x, z, r) }
  const { stops } = home.group
  const limit = Math.min(YETI_HOME_RADIUS, home.spec.home.radius) - FOOTPRINT
  if (limit <= 0) return
  const round = roundBounds(home)
  const phase = 60 * hash2(1087, 1, seed) / 4294967296
  const { snowy, covered } = snowSurvey(seed, data.size, world)
  let original: YetiGathering | undefined
  // When anchored to the grand Glacial Yeti home cave (#1272), try the curated outdoor welcome
  // terrace right outside the cave mouth first so visitors see outdoor hearth + huts + glowing
  // cave entrance + ridge convection chimney smoke in one frame.
  const cave = data.caverns?.find(c => c.yetiSanctuary)
  const sanctuary = cave?.yetiSanctuary
  if (cave && sanctuary) {
    const tx = nearestImage(sanctuary.terraceX, home.x, data.size)
    const tz = nearestImage(sanctuary.terraceZ, home.z, data.size)
    if (Math.hypot(tx - home.x, tz - home.z) <= limit + 24) {
      const ox = sanctuary.outX, oz = sanctuary.outZ
      const offsets: readonly [number, number][] = [
        [0, 0], [3, 0], [-3, 0], [0, 3], [0, -3], [5, 3], [-5, 3], [5, -3], [-5, -3],
        [8, 0], [-8, 0], [0, 8], [0, -8], [10, 6], [-10, 6], [10, -6], [-10, -6],
      ]
      for (const [u, v] of offsets) {
        yield
        const x = tx + u * oz + v * ox, z = tz - u * ox + v * oz
        if (!byMouth(cave, x, z, data.size)) continue
        if ((x - home.x) ** 2 + (z - home.z) ** 2 > limit * limit) continue
        if (!apron(world, x, z)) continue
        for (const side of [0, .12, -.12, .25, -.25]) {
          yield
          const front = Math.sqrt(1 - side * side)
          const fx = front * ox + side * oz, fz = front * oz - side * ox
          const parking = { x: x + PARK * fx, z: z + PARK * fz }
          if (facesClimb(cave, x, z, data.size, fx, fz) || !openApproach(world, x, z, fx, fz) || !missesRound(round, x, z, fx, fz)) continue
          const seats = circle(home, world, x, z, fx, fz)
          if (!seats) continue
          const stopOrder = stops.map((st, si) => {
            const dx = st.x - x, dz = st.z - z
            const d = Math.hypot(dx, dz)
            // Prefer stops >= 16 m away on the open approach side (matching the regular loop's clean entry geometry).
            const frontBias = (dx * fx + dz * fz) >= 0 ? 0 : 20
            const tooClose = d < 16 ? (16 - d) * 4 : 0
            return { si, sc: d + frontBias + tooClose }
          }).sort((a, b) => a.sc - b.sc)
          let yielded = false
          for (const { si: stop } of stopOrder) {
            const site: YetiGathering = {
              seed, phase, stop, hearth: { x, y: world.ground(x, z), z },
              approach: { x: fx, z: fz }, parking, seats,
            }
            if (accept && !accept(site)) continue
            yield site
            yielded = true
          }
          if (yielded && u === 0 && v === 0 && side === 0) break
        }
      }
    }
  }
  // A square perimeter gives 32 different bearings with identical results on all clients.
  const first = hash2(1087, 2, seed) % 32
  for (let d = 16; d <= 48; d += 2) for (let stop = 0; stop < stops.length; stop++) {
    for (let k = 0; k < 32; k++) {
      if (k % 8 === 0) yield
      const i = (first + 13 * k) % 32, edge = i % 8 - 4
      const u = i < 8 ? edge : i < 16 ? 4 : i < 24 ? -edge : -4
      const v = i < 8 ? 4 : i < 16 ? -edge : i < 24 ? -4 : edge
      const length = Math.sqrt(u * u + v * v), ax = u / length, az = v / length
      const x = stops[stop].x - d * ax, z = stops[stop].z - d * az
      if ((x - home.x) ** 2 + (z - home.z) ** 2 > limit * limit) continue
      if (cave && !byMouth(cave, x, z, data.size)) continue
      if (stops.some(s => (s.x - x) ** 2 + (s.z - z) ** 2 < d * d - .001)) continue
      if (original && !snowy(x, z)) continue
      if (!apron(world, x, z)) continue
      // Try facing the stop first, then turn the opening to either side of the file.
      for (const side of [0, .6, -.6]) {
        yield
        const front = side === 0 ? 1 : .8
        const fx = front * ax + side * az, fz = front * az - side * ax
        if (facesClimb(cave, x, z, data.size, fx, fz) || !openApproach(world, x, z, fx, fz) || !missesRound(round, x, z, fx, fz)) continue
        const seats = circle(home, world, x, z, fx, fz)
        if (!seats) continue
        const parking = { x: x + PARK * fx, z: z + PARK * fz }
        const site = { seed, phase, stop, hearth: { x, y: world.ground(x, z), z }, approach: { x: fx, z: fz }, parking, seats }
        if (accept && !accept(site)) continue
        if (!original) {
          original = site
          yield site
        }
        if (!snowy(x, z) || !covered(x, z, FOOTPRINT)) break
        if (seats.every(s => snowy(s.x, s.z, s.y)) && covered(parking.x, parking.z, BUGGY)) {
          if (site !== original) yield site
          return
        }
      }
    }
  }
}

export function gatheringAt(seed: number, home: ResidentHome | undefined, survey: CreatureWorld, data: Waters): YetiGathering | undefined {
  return gatheringSites(seed, home, survey, data).next().value
}

/** Only after the old search and both walks fail. The nearest stop need
 * not face a clearing, and the clearing can lie between the old bearings.
 * Work outwards in the home, keeping the same slope and parking tests. */
export function* nearbySites(...args: Parameters<typeof nearbySiteSteps>) {
  for (const candidate of nearbySiteSteps(...args)) if (candidate) yield candidate
}

export function* nearbySiteSteps(seed: number, home: ResidentHome, survey: CreatureWorld, data: Waters,
  band: 'home' | 'outer' = 'home') {
  const clear = survey.clear
  if (!clear || !home.group.stops.length) return
  const world: CreatureWorld = { ...survey, clear: (x, z, r) => clear(x, z, r) && dry(data, x, z, r) }
  const inner = Math.min(YETI_HOME_RADIUS, home.spec.home.radius) - FOOTPRINT
  // Beyond the walking grid only a local family can settle. Search one
  // more home radius at a coarser spacing, only after the first pass fails.
  const outer = band === 'outer'
  const cave = data.caverns?.find(c => c.yetiSanctuary)
  const step = outer ? 4 : 2
  const limit = outer ? inner + YETI_HOME_RADIUS : inner
  const round = roundBounds(home)
  const phase = 60 * hash2(1087, 1, seed) / 4294967296
  // A local family stays at the hearth. Its unused walking circuit may cross
  // the graded arrival, so try the terrace without that constraint before
  // aiming parking at the nearest stop on the circuit.
  const terrace = cave?.yetiSanctuary
  if (!outer && cave && terrace) {
    const x = nearestImage(terrace.terraceX, home.x, data.size)
    const z = nearestImage(terrace.terraceZ, home.z, data.size)
    if (Math.hypot(x - home.x, z - home.z) <= limit && byMouth(cave, x, z, data.size) && apron(world, x, z)) {
      for (const side of [0, .12, -.12, .25, -.25]) {
        yield
        const front = Math.sqrt(1 - side * side)
        const fx = front * terrace.outX + side * terrace.outZ, fz = front * terrace.outZ - side * terrace.outX
        if (facesClimb(cave, x, z, data.size, fx, fz) || !openApproach(world, x, z, fx, fz)) continue
        const seats = circle(home, world, x, z, fx, fz)
        if (!seats) continue
        const site: YetiGathering = { seed, phase, stop: 0, seats, approach: { x: fx, z: fz },
          hearth: { x, y: world.ground(x, z), z }, parking: { x: x + PARK * fx, z: z + PARK * fz } }
        yield { site, clearRound: false }
      }
    }
  }
  const diagonal = Math.SQRT1_2
  const turns = [[1, 0], [diagonal, diagonal], [diagonal, -diagonal], [0, 1], [0, -1],
    [-diagonal, diagonal], [-diagonal, -diagonal], [-1, 0]]
  for (let r = 0; r <= limit; r += step) for (let u = -r; u <= r; u += step) {
    for (let v = -r; v <= r; v += Math.abs(u) === r ? step : 2 * r) {
      yield
      const d2 = u*u + v*v
      if (d2 > limit*limit || (outer && d2 <= inner*inner)) continue
      const x = home.x + u, z = home.z + v
      if (cave && !outer && !byMouth(cave, x, z, data.size)) continue
      if (!apron(world, x, z)) continue
      let distance = Infinity, stop = 0, ax = 0, az = 1
      for (const [i, p] of home.group.stops.entries()) {
        const dx = p.x - x, dz = p.z - z, d = Math.hypot(dx, dz)
        if (d >= distance) continue
        distance = d
        stop = i
        ax = d ? dx / d : 0
        az = d ? dz / d : 1
      }
      for (const [front, side] of turns) {
        yield
        const fx = front * ax + side * az, fz = front * az - side * ax
        if (facesClimb(cave, x, z, data.size, fx, fz) || !openApproach(world, x, z, fx, fz)) continue
        const seats = circle(home, world, x, z, fx, fz)
        if (!seats) continue
        const site: YetiGathering = { seed, phase, stop, seats, approach: { x: fx, z: fz },
          hearth: { x, y: world.ground(x, z), z }, parking: { x: x + PARK * fx, z: z + PARK * fz } }
        yield { site, clearRound: !outer && missesRound(round, x, z, fx, fz) }
      }
    }
  }
}
