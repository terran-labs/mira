import { MathUtils, Vector3 } from 'three/webgpu'
import type { CreatureEvent } from '../../../../shared/creatureEvents'
import { wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import type { WorldPerson } from '../../people'
import type { GrottoPlant, GrottoSite } from '../../terrain/Grottos'
import { buildGrottoShroom } from '../../terrain/grottoShapes'
import { grottoSpeciesFor } from '../../terrain/grottoSpecies'
import { creatureStep } from '../makeWay'
import { legDistance, legOn, type CreatureGroup, type GaitSpec } from '../plan'
import { seatOnPath } from '../pose'
import { asideTarget } from '../visit'
import { domeHeight, workingCap } from './cap'
import { chooseGardenSteps, type Approach, type Clear, type GardenSpot } from './site'
import { createWelcome } from './welcome'
import { breathRate, gardenerPhase, HEM_RADIUS, RELEASE, REST_HEIGHT, STROKE_RATE, WORK_HEIGHT } from './rig'

const { sin, cos, hypot, atan2 } = Math
const { smoothstep, euclideanModulo, lerp } = MathUtils
const drift: GaitSpec = { phases: [], duty: 0, stride: 1, speed: .61, lift: 0, bob: 0, bobRate: 0, rock: 0, ramp: 2.3 }
const species = { walk: drift, fast: drift, legs: [], radius: .9, turnRadius: 0, hurryOver: Infinity }
const linger = 18
export const COMPANION = 0x71ad
const releaseAngle = Math.acos(-RELEASE)
type Height = (x: number, z: number) => number

// Look one second ahead, up to three metres. Smoothstep's steepest slope
// is 1.5. Shorten the sway if a full step would outrun the usual drift.
const warning = 3
function yieldWeight(gap: number, near: number, far: number, speed: number, travel: number) {
  const width = far - near + Math.min(speed, warning)
  const needed = 1.5 * speed * travel / drift.speed
  return (1 - smoothstep(gap, near, near + width)) * width / hypot(width, needed)
}

function toward(previous: number, target: number, step: number) {
  return MathUtils.clamp(target, previous - step, previous + step)
}

/** Read the summit of the generated dome, including its lean and the
 * species' proportions. The same target is used at every draw distance. */
export function capAt(seed: number, look: number, site: GrottoSite, p: GrottoPlant) {
  const shape = buildGrottoShroom(site.style, p.variant, seed, 2)
  const kind = grottoSpeciesFor(site.species, look)
  const cap = workingCap(shape, p.scale * kind.girth, p.scale * kind.tall, p.yaw)
  cap.summit.add(p)
  return cap
}

export function planGarden(...args: Parameters<typeof planGardenSteps>) {
  return drain(planGardenSteps(...args))
}

/** `planGarden`, one stand and then one cap at a time (#866). It writes nothing outside itself. */
export function* planGardenSteps(seed: number, look: number, sites: readonly GrottoSite[], ground: Height, water: Height,
  clear?: Clear, world?: Approach) {
  const spot = yield* chooseGardenSteps(seed, look, sites, ground, water, clear, world)
  return spot && (yield* gardenRouteSteps(seed, look, spot, ground, water))
}

export function gardenRoute(...args: Parameters<typeof gardenRouteSteps>) {
  return drain(gardenRouteSteps(...args))
}

/** `gardenRoute`, one cap at a time (#866). */
export function* gardenRouteSteps(seed: number, look: number, { site, plants, eye, entry, neighbours }: GardenSpot, ground: Height, water: Height) {
  const domes: ReturnType<typeof capAt>[] = []
  for (const p of plants) { domes.push(capAt(seed, look, site, p)); yield undefined as SliceStep }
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
  const phases = [gardenerPhase(seed), gardenerPhase(seed ^ COMPANION)]
  const heading = atan2(hx, hz)
  // A leaning summit can put the back of the bell near the next stem.
  // Choose the smallest turn round each cap that leaves room to bow.
  const margin = HEM_RADIUS + .06
  const workTurn = caps.map(cap => {
    let best = -Infinity, turn = 0
    for (const angle of [0, .18, -.18, .36, -.36, .54, -.54, .72, -.72]) {
      const x = cap.x - .8 * sin(heading + angle), z = cap.z - .8 * cos(heading + angle)
      let room = Infinity
      for (const { p, radius } of neighbours) room = Math.min(room, hypot(x - p.x, z - p.z) - radius)
      if (room > best) { best = room; turn = angle }
      if (room > margin + .4) break
    }
    return turn
  })
  legs.forEach((leg, i) => { leg.start = i * interval + linger; leg.pre = leg.post = 0 })
  const group: CreatureGroup = {
    id: seed, stops: caps.map(({ x, z }) => ({ x, z, activity: 'look' })),
    members: [{ x: a.x, z: a.z, hx, hz, legs, seed, spec: { species, scale: 1, lag: 0, side: 0 } }],
    cycle: interval * 2, phase: ((Math.imul(seed, 1103515245) >>> 0) / 4294967296) * interval * 2,
  }
  const seat = { x: a.x, z: a.z, hx, hz }
  const welcome = createWelcome(caps, group.phase, interval, linger)
  // Limit the usual step to an arc around the work so the hands can stay on it.
  const far = asideTarget(group, 0, seat, a.x - hz, a.z + hx)!
  const arc = Math.min(1.72, .56 * hypot(far[0] - a.x, far[1] - a.z))
  const pairPose = domes.map(dome => ({
    position: new Vector3(), cap: new Vector3(), dome: dome.grid, yaw: 0, tending: 0,
    patch: new Vector3(), warmth: 0, waiting: 0, wave: 0,
    look: 0, turn: 0, descent: 0, dripAge: 0, dripSide: 0, approach: 0, turnLag: 0, greeting: 0,
  }))

  // Slow to a shared pause, then pass side by side. Sample the same
  // turn half a second earlier for the drag on the trailing edge.
  function progress(distance: number) {
    const offset = distance / length - .5
    return .5 + offset * smoothstep(Math.abs(offset), .035, .24)
  }
  const approach = (u: number) => 1 - smoothstep(Math.abs(u - .5), .1, .5)

  // Reconstruct the last brush on this cap, including on first arrival
  // in a room. Before the first stroke the previous gardener left it.
  // Neither the frame rate nor a local vehicle writes history into it.
  function trace(index: number, seconds: number, elapsed: number, stop: number, away: number) {
    const pose = pairPose[index]
    let age = Math.max(away, elapsed - (linger - 4)), angle = 0
    for (let pass = 0; pass < 2; pass++) {
      const phase = phases[index ^ pass], rate = breathRate(phase)
      angle = euclideanModulo(((seconds - age) * rate + phase) * STROKE_RATE + Math.PI, 2 * Math.PI) - Math.PI
      if (Math.abs(angle) > releaseAngle) {
        age += euclideanModulo(angle - releaseAngle, 2 * Math.PI) / (rate * STROKE_RATE)
        angle = releaseAngle
      }
      if (pass || elapsed - age >= 4) break
      age = elapsed + interval - (linger - 4)
    }
    const dx = .195 + .105 * sin(angle), dz = .064 + .016 * cos(angle)
    const yaw = lerp(heading + workTurn[stop], pose.yaw, (1 - smoothstep(age, 0, 1)) * pose.tending)
    pose.patch.set(dx * cos(yaw) + dz * sin(yaw), domeHeight(pose.dome, dx, dz, yaw),
      dz * cos(yaw) - dx * sin(yaw)).add(caps[stop])
    // The bright touch dies away first. The much fainter trace takes
    // three minutes to disappear if the cap is left alone.
    pose.warmth = .16 * (1 - smoothstep(age, 0, 180)) + .38 * Math.exp(-age / 2.4)
  }

  // A car can stop in a single physics tick. Only the live pose carries
  // the response from one frame to the next. Search and link samples must
  // never advance it or leave a gardener leaning towards a previous query.
  const sway = caps.map(() => ({ angle: 0, withdraw: 0, attention: 0, lift: 0, waiting: 0, yielding: false }))
  function sample(index: number, seconds: number, visitors: readonly WorldPerson[], size: number,
    visit?: CreatureEvent, travel?: number) {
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
    // Raise the hem before drifting across the cap. The hand opens
    // last and folds back in before the return to the same mushroom.
    const age = visit ? seconds - visit.start : -1
    const left = visit ? visit.end - seconds : -1
    const rise = smoothstep(age, 0, 1.6) * smoothstep(left, 0, 1.6)
    const driftOut = smoothstep(age, 1.6, 3.5) * smoothstep(left, 1.6, 3.5)
    const watch = smoothstep(age, 0, 1) * smoothstep(left, .5, 2.1)
    result.wave = smoothstep(age, 2.7, 4) * smoothstep(left, 2.7, 3.6)
    const tending = smoothstep(elapsed, 0, 4) * (1 - smoothstep(elapsed, linger - 4, linger)) * (1 - rise)
    const summit = lerp(caps[stop].y, caps[1 - stop].y, u)
    const sign = stop ? -1 : 1
    const cross = approach(u)
    const greeting = 1 - smoothstep(Math.abs(u - .5), 0, .14)
    let back = .72 + .28 * sin(Math.PI * u) - .065 * tending
    const x = seat.x - back * hx, z = seat.z - back * hz
    let aside = 0, withdraw = 0, total = 0, attention = 0
    for (const v of visitors) {
      const dx = wrapDelta(x, v.x, size), dz = wrapDelta(z, v.z, size)
      const distance = hypot(dx, dz), gap = distance - (v.hull ?? v.radius ?? 1.5)
      if (gap >= 5 + warning || Math.abs(v.y - summit) >= 6) continue
      const vx = v.vx ?? 0, vz = v.vz ?? 0
      const weight = yieldWeight(gap, .1, 5, hypot(vx, vz), arc * HEM_RADIUS)
        * (1 - smoothstep(Math.abs(v.y - summit), 4, 6))
      if (!weight) continue
      // Turn round the cap away from the line the car travels. Chasing
      // its centre would reverse the turn as the car passed underneath.
      // The drift term brings the aim back to the car as it parks.
      const along = (dx * vx + dz * vz) / (vx * vx + vz * vz + drift.speed * drift.speed)
      const xNear = dx - along * vx, zNear = dz - along * vz
      const front = Math.max(0, xNear * hx + zNear * hz)
      const lateral = xNear * hz - zNear * hx
      const side = lateral + 1.2 * (1 - smoothstep(hypot(lateral, front), 0, 2.8))
      aside += weight * MathUtils.clamp(1.6 * atan2(side, .8 + front), -arc, arc)
      withdraw += weight * smoothstep(front, 0, 2)
      attention += weight * (dx * hz - dz * hx) / Math.max(1, distance)
      total += weight
    }
    const weight = Math.max(1, total)
    aside /= weight
    withdraw /= weight
    attention /= weight
    const last = sway[index]
    if (travel != null) {
      const turn = travel / HEM_RADIUS
      aside = last.angle = toward(last.angle, aside, turn)
      withdraw = last.withdraw = toward(last.withdraw, withdraw, turn)
      attention = last.attention = toward(last.attention, attention, turn)
    }
    // At the caps they can step around the work. Keep the passing
    // lanes intact in between, where there is room to rise instead.
    const freedom = smoothstep(elapsed, 0, 2) * (1 - smoothstep(elapsed, linger - 2, linger))
    const shift = freedom * (workTurn[stop] + aside)
    // Their eyes meet before the pause and stay turned as they part.
    let yaw = heading + shift * (1 - cross) + cross * Math.PI / 2
    withdraw *= freedom
    back += .14 * withdraw
    // Each yields a little beyond the rim, leaving a hand's breadth
    // between the petals even as they trail through the turn.
    const lane = sign * (HEM_RADIUS + .12) * cross
    let px = seat.x - back * sin(heading + shift) - lane * hx
    let pz = seat.z - back * cos(heading + shift) - lane * hz
    let glance = 0
    if (visit && watch) {
      const dx = wrapDelta(px, visit.x / 4, size), dz = wrapDelta(pz, visit.z / 4, size)
      const d = hypot(dx, dz)
      const forward = dx * sin(yaw) + dz * cos(yaw)
      const side = dx * cos(yaw) - dz * sin(yaw)
      const turn = atan2(side, Math.max(.8, forward))
      // Keep the working shoulder over the dome until the hand clears.
      yaw += turn * .8 * driftOut
      glance = turn * (watch - .8 * driftOut)
      const reach = driftOut * smoothstep(d, 3.2, 5.5) / Math.max(1, d)
      px += dx * reach
      pz += dz * reach
    }
    const wet = water(px, pz)
    const floor = Math.max(ground(px, pz), Number.isFinite(wet) ? wet : -Infinity) + REST_HEIGHT
    const height = lerp(REST_HEIGHT, WORK_HEIGHT - .1 * withdraw, tending)
    const hover = Math.max(floor, summit + height + .038 * sin(t * .84 + group.phase))
    let base = hover
    for (const { p, top, radius } of neighbours) {
      const clear = hypot(p.x - px, p.z - pz) - radius
      // A tall cap beside a worker used to lift the hand metres off
      // its work. Only rise if the rim itself is passing over the cap.
      const start = margin + .25 + .95 * cross
      if (clear < start) base = Math.max(base, lerp(top + REST_HEIGHT, hover, smoothstep(clear, margin, start)))
    }
    position.set(px, base, pz)
    result.waiting = 0
    for (const v of visitors) {
      const radius = Math.max(v.hull ?? 0, v.radius ?? 1.5)
      // Measure a pass from the undisturbed path. Measuring from the
      // swaying rim itself makes the rise chase the turn. A parked car
      // still needs clearance under the actual rim.
      const speed = hypot(v.vx ?? 0, v.vz ?? 0)
      const moving = smoothstep(speed, 0, drift.speed)
      const gap = hypot(wrapDelta(lerp(px, x, moving), v.x, size), wrapDelta(lerp(pz, z, moving), v.z, size)) - radius
      if (gap > 3.5 + warning || v.y - radius > base + 2) continue
      const lift = v.y + radius + REST_HEIGHT - base
      if (lift <= 0) continue
      const weight = yieldWeight(gap, 1.1, 3.5, speed, REST_HEIGHT + lift)
      result.waiting = Math.max(result.waiting, weight * smoothstep(lift, 0, .55))
      position.y = Math.max(position.y, base + weight * lift)
    }
    if (travel != null) {
      // A turn can carry the hem towards a taller mushroom. Count that
      // rise too, but leave the undisturbed crossing on the room clock.
      const lift = position.y - hover
      const yielding = aside !== 0 || withdraw !== 0 || result.waiting > 0
      last.lift = yielding || last.yielding ? toward(last.lift, lift, travel) : lift
      last.yielding = yielding || last.lift !== lift
      position.y = hover + last.lift
      result.waiting = last.waiting = toward(last.waiting, result.waiting, travel / HEM_RADIUS)
    }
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
    result.look = -sign * .54 * cross + .36 * attention + glance
    trace(index, seconds, elapsed, stop, rise ? age : 0)
  }

  function pairAt(t: number, visitors: readonly WorldPerson[], size: number, visit?: CreatureEvent, travel?: number) {
    sample(0, t, visitors, size, visit, travel)
    sample(1, t, visitors, size, undefined, travel)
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

  let lastFrame = -Infinity
  function follow(t: number, visitors: readonly WorldPerson[], size: number, visit?: CreatureEvent) {
    const dt = t - lastFrame
    lastFrame = t
    // Start at the target after a cut. Hold the sway across a small
    // backward correction of the room clock or a paused frame.
    const travel = Math.abs(dt) > .5 ? Infinity : Math.max(0, dt) * drift.speed
    return pairAt(t, visitors, size, visit, travel)
  }

  function at(t: number, visitors: readonly WorldPerson[], size: number) {
    return pairAt(t, visitors, size)[0]
  }
  return { site, plants, caps, eye, entry, group, at, pairAt, follow, welcome, radius: species.radius, meeting: linger + legs[0].move / 2 }
}
