import { MathUtils, Vector3 } from 'three/webgpu'
import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import type { GrottoPlant, GrottoSite } from '../../terrain/Grottos'
import { buildGrottoShroom, GROTTO_BUILD, GROTTO_HEIGHT } from '../../terrain/grottoShapes'
import { grottoSpeciesFor } from '../../terrain/grottoSpecies'
import { creatureStep } from '../makeWay'
import { legDistance, legOn, type CreatureGroup, type GaitSpec } from '../plan'
import { seatOnPath } from '../pose'
import { asideTarget } from '../visit'
import { workingCap } from './cap'
import { HEM_RADIUS, REST_HEIGHT, WORK_HEIGHT } from './rig'

const { sin, cos, hypot, atan2 } = Math
const { smoothstep, euclideanModulo, lerp } = MathUtils
const drift: GaitSpec = { phases: [], duty: 0, stride: 1, speed: .61, lift: 0, bob: 0, bobRate: 0, rock: 0, ramp: 2.3 }
const species = { walk: drift, fast: drift, legs: [], radius: .9, turnRadius: 0, hurryOver: Infinity }
const linger = 18
type Height = (x: number, z: number) => number

/** Choose a pair with open air between them, favouring low caps a driver
 * can look across. This never alters the layout or the deal of species. */
function choose(sites: readonly GrottoSite[], look: number) {
  let best = Infinity
  let pair: { site: GrottoSite; plants: GrottoPlant[] } | undefined
  for (const site of sites) {
    const kind = grottoSpeciesFor(site.species, look)
    for (const [i, a] of site.plants.entries()) for (const b of site.plants.slice(i + 1)) {
      const dx = b.x - a.x, dz = b.z - a.z, d = hypot(dx, dz)
      if (d < 2.5 || d > 13) continue
      const height = (p: GrottoPlant) => p.y + GROTTO_HEIGHT * p.scale * kind.tall
      const high = Math.max(height(a), height(b))
      let score = (a.scale + b.scale) * 3 + Math.abs(height(a) - height(b)) + Math.abs(d - 5) * .45
      for (const p of site.plants) {
        if (p === a || p === b) continue
        const u = MathUtils.clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / (d * d), 0, 1)
        const away = hypot(p.x - a.x - u * dx, p.z - a.z - u * dz)
        const radius = GROTTO_BUILD[site.style].cap * p.scale * kind.girth * 1.22
        if (away < radius + 2 && height(p) > high - .5) score += 10 + radius - away
      }
      if (score < best) { best = score; pair = { site, plants: [a, b] } }
    }
  }
  return pair
}

/** Read the summit of the generated dome, including its lean and the
 * species' proportions. The same target is used at every draw distance. */
function capAt(seed: number, look: number, site: GrottoSite, p: GrottoPlant) {
  const shape = buildGrottoShroom(site.style, p.variant, seed, 2)
  const kind = grottoSpeciesFor(site.species, look)
  const cap = workingCap(shape, p.scale * kind.girth, p.scale * kind.tall, p.yaw)
  cap.summit.add(p)
  return cap
}

export function planGarden(seed: number, look: number, sites: readonly GrottoSite[], ground: Height, water: Height) {
  const pair = choose(sites, look)
  if (!pair) return
  const { site, plants } = pair
  const domes = plants.map(p => capAt(seed, look, site, p))
  const caps = domes.map(d => d.summit)
  const [a, b] = caps
  const length = hypot(b.x - a.x, b.z - a.z)
  const hx = (a.z - b.z) / length, hz = (b.x - a.x) / length
  const two = (x: number, y = x) => new Float64Array([x, y])
  const legs = caps.map((p, i) => {
    const q = caps[1 - i]
    return legOn({ n: 2, length, ds: length, x: two(p.x, q.x), z: two(p.z, q.z),
      hx: two(hx), hz: two(hz), u: two(0) }, drift, 1, drift.speed, 1 - i)
  })
  const interval = linger + legs[0].move
  legs.forEach((leg, i) => { leg.start = i * interval + linger; leg.pre = leg.post = 0 })
  const group: CreatureGroup = {
    id: seed, stops: caps.map(({ x, z }) => ({ x, z, activity: 'look' })),
    members: [{ x: a.x, z: a.z, hx, hz, legs, seed, spec: { species, scale: 1, lag: 0, side: 0 } }],
    cycle: interval * 2, phase: ((Math.imul(seed, 1103515245) >>> 0) / 4294967296) * interval * 2,
  }
  const seat = { x: a.x, z: a.z, hx, hz }
  // Limit the usual step to an arc around the work so the hands can stay on it.
  const far = asideTarget(group, 0, seat, a.x - hz, a.z + hx)!
  const arc = Math.min(1.72, .56 * hypot(far[0] - a.x, far[1] - a.z))
  const pairPose = domes.map(dome => ({
    position: new Vector3(), cap: new Vector3(), dome: dome.grid, yaw: 0, tending: 0,
    look: 0, turn: 0, descent: 0, dripAge: 0, dripSide: 0, approach: 0, turnLag: 0, greeting: 0,
  }))
  const kind = grottoSpeciesFor(site.species, look)
  const neighbours = site.plants.filter(p => !plants.includes(p)).map(p => ({
    p, top: p.y + p.scale * kind.tall * GROTTO_HEIGHT,
    radius: GROTTO_BUILD[site.style].cap * p.scale * kind.girth * 1.22,
  }))

  // Slow to a shared pause, then pass hem to hem. Sample the same
  // turn half a second earlier for the drag on the trailing edge.
  function progress(distance: number) {
    const offset = distance / length - .5
    return .5 + offset * smoothstep(Math.abs(offset), .035, .24)
  }
  const approach = (u: number) => 1 - smoothstep(Math.abs(u - .5), .1, .5)

  function sample(index: number, seconds: number, visitors: readonly WorldPerson[], size: number) {
    const result = pairPose[index], { position, cap } = result
    const t = seconds + index * interval
    const clock = euclideanModulo(t + group.phase, group.cycle)
    const stop = clock < interval ? 0 : 1, elapsed = clock - interval * stop
    const step = creatureStep(group, 0, undefined, t, seat)
    let u = 0, prior = 0
    if (step) {
      u = progress(legDistance(step.leg, step.into))
      prior = progress(legDistance(step.leg, step.into - .5))
      seatOnPath(step.leg.path, length * u, seat)
    }
    const tending = smoothstep(elapsed, 0, 4) * (1 - smoothstep(elapsed, linger - 4, linger))
    const summit = lerp(caps[stop].y, caps[1 - stop].y, u)
    const sign = stop ? -1 : 1
    const cross = approach(u)
    const greeting = 1 - smoothstep(Math.abs(u - .5), 0, .14)
    let back = .72 + .28 * sin(Math.PI * u)
    const x = seat.x - back * hx, z = seat.z - back * hz
    let aside = 0, withdraw = 0, total = 0, attention = 0
    for (const v of visitors) {
      const dx = wrapDelta(x, v.x, size), dz = wrapDelta(z, v.z, size)
      const distance = hypot(dx, dz), gap = distance - (v.hull ?? v.radius ?? 1.5)
      if (gap >= 5 || Math.abs(v.y - summit) >= 6) continue
      const weight = (1 - smoothstep(gap, .1, 5)) * (1 - smoothstep(Math.abs(v.y - summit), 4, 6))
      // Turning towards a side puts the body on the other side of the
      // mushroom. Bias a direct overlap gently so crossing the centre
      // never flips the whole pose. A driver beyond the cap needs space
      // straight back, within reach of the fingers.
      const front = Math.max(0, dx * hx + dz * hz)
      const lateral = dx * hz - dz * hx
      const side = lateral + 1.2 * (1 - smoothstep(hypot(lateral, front), 0, 2.8))
      aside += weight * MathUtils.clamp(1.6 * atan2(side, .8 + front), -arc, arc)
      withdraw += weight * smoothstep(front, 0, 2)
      attention += weight * MathUtils.clamp(lateral / Math.max(1, distance), -1, 1)
      total += weight
    }
    const shift = aside / Math.max(1, total)
    const heading = atan2(hx, hz)
    // Turn side by side first. Their eyes meet before the petals do
    // and stay turned as the two bells drift apart.
    const yaw = heading + shift * (1 - cross) + cross * Math.PI / 2
    withdraw /= Math.max(1, total)
    back += .14 * withdraw
    // While passing, let the pair give way together. The separation
    // follows the rolled edge at the widest point of the petal.
    const lane = sign * HEM_RADIUS * cross
    const px = seat.x - back * sin(heading + shift) - lane * hx
    const pz = seat.z - back * cos(heading + shift) - lane * hz
    const wet = water(px, pz)
    let floor = Math.max(ground(px, pz), Number.isFinite(wet) ? wet : -Infinity) + REST_HEIGHT
    for (const { p, top, radius } of neighbours) {
      const clear = hypot(p.x - px, p.z - pz) - radius
      if (clear < 3) floor = Math.max(floor, top + REST_HEIGHT - 12 * smoothstep(clear, 1, 3))
    }
    const height = lerp(REST_HEIGHT, WORK_HEIGHT - .1 * withdraw, tending)
    position.set(px, Math.max(floor, summit + height + .038 * sin(t * .84 + group.phase)), pz)
    cap.set(0, summit - position.y, back)
    result.dome = domes[stop].grid
    result.yaw = yaw
    result.tending = tending
    result.descent = elapsed
    result.dripAge = elapsed - (linger - 4)
    result.dripSide = sign * (1 - cross)
    result.approach = cross
    result.turnLag = cross - approach(prior)
    result.greeting = greeting
    result.turn = 1.3
    result.look = -sign * .54 * cross + .36 * attention / Math.max(total, 1)
  }

  function pairAt(t: number, visitors: readonly WorldPerson[], size: number) {
    sample(0, t, visitors, size)
    sample(1, t, visitors, size)
    const [first, second] = pairPose
    // A sloping floor may lift one gardener. Match the higher rim.
    const high = Math.max(first.position.y, second.position.y)
    for (const pose of pairPose) {
      const lift = (high - pose.position.y) * pose.greeting
      pose.position.y += lift
      pose.cap.y -= lift
    }
    return pairPose
  }

  function at(t: number, visitors: readonly WorldPerson[], size: number) {
    return pairAt(t, visitors, size)[0]
  }
  return { site, plants, caps, group, at, pairAt, meeting: linger + legs[0].move / 2 }
}
