/**
 * Glasswings (issue #863): three pterosaur-like gliders over an Obsidian world.
 *
 * Where each one is comes from the shared flight core (`../flight`): a circuit planned once from
 * the world's seed and terrain, sampled on the room clock, the same for every player. They rise
 * in circles on warm air, cross the glass in long shallow glides one behind another, and come
 * down to roost. A Glasswing does not sit on a perch as a bird does: where the glass under it is
 * steep it clings head down by its feet with its wings wrapped round it like a folded cloak, and
 * where the ground is too gentle for that it stands with its wings folded.
 *
 * One thing is this client's own: a flying vehicle that holds a steady course near a soaring
 * Glasswing finds it sliding into formation off its wing for a while, then peeling away back
 * to its circuit. It is company, never pursuit, and it is not played in a room, where every
 * player must see the same animal in the same place.
 *
 * Taken from real animals: large soaring fliers spend most of a flight circling up in rising
 * air and gliding down between thermals with hardly a wingbeat, and pterosaur membranes are
 * thought to have been held taut and cambered by the wing finger and fibres within the skin,
 * which is why these billow a little in a climb and flatten in a fast glide.
 */
import * as THREE from 'three/webgpu'
import type { WorldPerson } from '../../people'
import { MODE_PERCH, planFlight, type FlightPath, type FlightPlan, type FlightSpec, type FlightWorld } from '../flight/plan'
import { flightPose, newFlightPose, type FlightPose } from '../flight/pose'
import type { Coat } from '../worldFauna/sculpt'
import { joint } from '../worldFauna/sculpt'
import { glasswing } from './models/glasswing'
import type { GlasswingModel, GlasswingPose } from './models/types'

/** Obsidian has no trees: the clear air a Glasswing keeps under it in cruise, over glass and lava alike. */
export const GLASSWING_CLEARANCE = 16
/** How far from home they range, metres. */
export const GLASSWING_RANGE = 380
/** Drawn a little larger than the model's 3.2 m span so they read from the ground. */
const SCALE = 1.25
const SOARER: FlightSpec = { style: 'eagle', speed: 12, climb: 1.2, glide: 14, circle: 40 }
/** The leader and two that follow it off each wing, a little lower and a few seconds behind. */
export const GLASSWING_CAST: readonly { name: string; spec: FlightSpec; beat: number }[] = [
  { name: 'Glasswing', spec: SOARER, beat: 1.25 },
  { name: 'Glasswing second', spec: { ...SOARER, follows: { side: 9, below: 2.5, behind: 2.4 } }, beat: 1.32 },
  { name: 'Glasswing third', spec: { ...SOARER, follows: { side: -10, below: 4, behind: 4.3 } }, beat: 1.19 },
]

export function planGlasswings(world: FlightWorld, home: { x: number; z: number }): FlightPlan {
  return planFlight(world, { x: home.x, z: home.z, range: GLASSWING_RANGE }, GLASSWING_CAST.map(kind => kind.spec))
}

/** How a Glasswing holds on where it has come down: the grip point, which way is out from the glass, and how steep. */
export interface Roost {
  x: number; y: number; z: number
  /** Unit horizontal direction down the slope, away from the glass. */
  outX: number; outZ: number
  /** The slope, radians from level. */
  steep: number
  /** 0 it stands .. 1 it hangs head down: only steep glass can be hung from. */
  hang: number
}

const smooth = (x: number, a: number, b: number) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k) }

/**
 * The steepest glass within reach of where the circuit comes down at (x, z). Pure in the
 * ground, so every client hangs its Glasswing from the same spot.
 */
export function roostAt(ground: (x: number, z: number) => number, x: number, z: number, out: Roost): Roost {
  let bestX = x, bestZ = z, bestG = -1, bestDx = 1, bestDz = 0
  // The point itself, then two rings of eight round it.
  for (let i = 0; i < 17; i++) {
    const ring = i === 0 ? 0 : i < 9 ? 1.2 : 2.4, a = (i - 1) * Math.PI / 4
    const px = x + ring * Math.cos(a), pz = z + ring * Math.sin(a)
    const dx = (ground(px + .7, pz) - ground(px - .7, pz)) / 1.4, dz = (ground(px, pz + .7) - ground(px, pz - .7)) / 1.4
    const g = Math.hypot(dx, dz)
    if (Number.isFinite(g) && g > bestG) { bestG = g; bestX = px; bestZ = pz; bestDx = dx; bestDz = dz }
  }
  const g = Math.max(bestG, 1e-6)
  out.x = bestX; out.z = bestZ; out.y = ground(bestX, bestZ)
  out.outX = -bestDx / g; out.outZ = -bestDz / g
  out.steep = Math.atan(g)
  out.hang = smooth(out.steep, .65, 1)
  return out
}

/** How long, in seconds, the bird has been sitting and has yet to sit; both 0 in the air. */
function sitting(path: FlightPath, seconds: number, knot: number, out: { since: number; until: number }) {
  const a = path.knots[knot], b = path.knots[knot + 1]
  out.since = out.until = 0
  if (!a || !b || a.mode !== MODE_PERCH || b.mode !== MODE_PERCH || !a.still || !b.still) return out
  let t = (seconds + path.phase) % path.period
  if (t < 0) t += path.period
  out.since = t - a.t; out.until = b.t - t
  return out
}

export function newGlasswingPose(): GlasswingPose {
  return { spread: 0, flex: 0, flap: 0, dihedral: 0, billow: 0, headYaw: 0, headPitch: 0, tilt: 0, neck: 0, legs: 0, grip: 0, hang: 0, beak: 0, sleep: 0 }
}

/** Turn where a Glasswing is in its circuit into how its model holds itself. `hang` is the roost's. */
export function glasswingPoseFrom(flight: FlightPose, path: FlightPath, seconds: number, beat: number, seed: number, hang: number, out: GlasswingPose): GlasswingPose {
  const sat = sitting(path, seconds, flight.knot, sitScratch)
  const perched = flight.perched
  // Long slow strokes, and only when the circuit asks for them: this is a glider.
  out.flap = Math.sin((seconds + seed) * beat * Math.PI * 2) * flight.flapping
  out.spread = flight.spread
  out.flex = flight.flex
  out.dihedral = .12 * (1 - flight.flapping)
  // The membrane bellies in a climb and pulls flat in a fast glide.
  out.billow = Math.max(0, Math.min(1, flight.spread * (1 - flight.flex) * (.35 + .65 * (1 - flight.flapping)) + .04 * Math.sin(seconds * .9 + seed * 7)))
  out.hang = perched * hang
  out.legs = Math.max(flight.legs, perched)
  out.grip = perched
  out.neck = perched * (1 - out.hang)
  // Standing, it looks about slowly; in the air it looks into its turn.
  out.headYaw = perched * (1 - out.hang) * Math.sin(seconds * .29 + seed * 5) * .8 + (1 - perched) * Math.max(-.5, Math.min(.5, flight.roll * .4))
  out.headPitch = -(1 - perched) * Math.max(-.5, Math.min(.5, flight.pitch * .6))
  out.tilt = perched * (1 - out.hang) * .3 * Math.sin(seconds * .41 + seed * 3) ** 3
  out.beak = 0
  // A roosting Glasswing dozes once it has settled and wakes before it lets go.
  out.sleep = smooth(Math.min(sat.since - 4, sat.until - 3), 0, 3)
  return out
}
const sitScratch = { since: 0, until: 0 }

export interface Glasswing {
  root: THREE.Group
  model: GlasswingModel
  flight: FlightPose
  /** Where it is drawn, which is where it is unless it is keeping a flyer company. */
  x: number; y: number; z: number; yaw: number
  seed: number
  beat: number
  roost: Roost
  roostKnot: number
  /** 0 on its circuit .. 1 in formation beside a flyer. */
  company: number
  /** Asleep at its roost, for the glow. */
  sleep: number
}

export interface GlasswingFlock {
  plan: FlightPlan
  wings: Glasswing[]
  /** Place and pose every Glasswing at room time `shown`. `flyer` is a vehicle worth keeping company, when there is one. */
  update(shown: number, dt: number, frozen: boolean, flyer?: Flyer): void
}

/** A flying vehicle on a steady course, as this client sees it. */
export interface Flyer { x: number; y: number; z: number; vx: number; vy: number; vz: number }

/** Pick the vehicle a soaring Glasswing would fall in beside: airborne, quick, and not turning hard. */
export function flyerAmong(vehicles: readonly WorldPerson[], ground: (x: number, z: number) => number, out: Flyer): Flyer | undefined {
  for (const v of vehicles) {
    const vx = v.vx ?? 0, vy = v.vy ?? 0, vz = v.vz ?? 0, speed = Math.hypot(vx, vz)
    if (!Number.isFinite(v.x + v.y + v.z + speed) || speed < 14 || speed > 75 || Math.abs(vy) > speed * .45) continue
    if (v.y < ground(v.x, v.z) + 14) continue
    out.x = v.x; out.y = v.y; out.z = v.z; out.vx = vx; out.vy = vy; out.vz = vz
    return out
  }
}

const euler = new THREE.Euler(0, 0, 0, 'YZX'), grip = new THREE.Vector3(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion()

export function buildGlasswings(ctx: Coat, top: THREE.Group, world: FlightWorld, home: { x: number; z: number }, seed: number): GlasswingFlock {
  const plan = planGlasswings(world, home)
  const wings: Glasswing[] = GLASSWING_CAST.map((kind, i) => {
    const root = joint(top, kind.name)
    root.scale.setScalar(SCALE)
    const model = glasswing(ctx, root, i)
    return {
      root, model, flight: newFlightPose(), x: 0, y: 0, z: 0, yaw: 0, seed: ((seed ^ (i * 2654435761)) >>> 0) % 997 / 997, beat: kind.beat,
      roost: { x: 0, y: 0, z: 0, outX: 1, outZ: 0, steep: 0, hang: 0 }, roostKnot: -1, company: 0, sleep: 0,
    }
  })
  const pose = newGlasswingPose()
  // Where each keeps station on a flyer: behind and outboard, stepped back like geese.
  const SLOTS = [[-9, 2.5, 8], [-17, 4, -9], [-25, 5.5, 15]] as const

  function update(shown: number, dt: number, frozen: boolean, flyer?: Flyer): void {
    for (let i = 0; i < wings.length; i++) {
      const wing = wings[i], path = plan.paths[i]
      const f = flightPose(path, shown, wing.flight)
      // The roost belongs to the perch the circuit is on, or coming to, or leaving.
      if (f.perched > 0) {
        const a = path.knots[f.knot], at = a.mode === MODE_PERCH ? f.knot : f.knot + 1
        if (at !== wing.roostKnot) { roostAt(world.ground, path.knots[at].x, path.knots[at].z, wing.roost); wing.roostKnot = at }
      }
      const roost = wing.roost, p = f.perched, hang = roost.hang
      pose.sleep = 0
      wing.model.pose(glasswingPoseFrom(f, path, shown, wing.beat, wing.seed, hang, pose), shown)
      wing.sleep = pose.sleep
      // In the air: on the path, heading, climbing and banking with it.
      euler.set(f.roll, f.yaw, f.pitch * f.level)
      qa.setFromEuler(euler)
      // At the roost: back to the glass, facing out and down it, leant back against the slope.
      const out = Math.atan2(-roost.outZ, roost.outX)
      euler.set(0, out, hang * Math.min(.9, Math.PI / 2 - roost.steep))
      qb.setFromEuler(euler)
      wing.root.quaternion.slerpQuaternions(qa, qb, p)
      // The feet, not the body, are what is on the glass: put the model's grip point on the roost.
      grip.copy(wing.model.perch).multiplyScalar(SCALE * p).applyQuaternion(wing.root.quaternion)
      let x = f.x + (roost.x - f.x) * p - grip.x, y = f.y + (roost.y + .06 - f.y) * p - grip.y, z = f.z + (roost.z - f.z) * p - grip.z
      // Company: ease toward a station off the flyer's wing while it is near, and away when it goes.
      let want = 0
      if (flyer && !frozen && p === 0 && f.level > .9) {
        const d = Math.hypot(flyer.x - f.x, flyer.y - f.y, flyer.z - f.z)
        want = 1 - smooth(d, 110, 190)
      }
      if (!frozen) wing.company += (want - wing.company) * (1 - Math.exp(-dt / (want > wing.company ? 2.2 : 3.2)))
      if (wing.company < .002) wing.company = 0
      if (wing.company > 0 && flyer) {
        const speed = Math.hypot(flyer.vx, flyer.vz) || 1, hx = flyer.vx / speed, hz = flyer.vz / speed
        const [back, down, side] = SLOTS[i % SLOTS.length]
        const k = wing.company * wing.company * (3 - 2 * wing.company)
        // A slow weave so it rides the flyer's air instead of being bolted to it.
        const weave = Math.sin(shown * .7 + wing.seed * 9) * 1.2
        x += (flyer.x + hx * back - hz * (side + weave) - x) * k
        y += (flyer.y - down + .6 * Math.sin(shown * .5 + wing.seed * 5) - y) * k
        z += (flyer.z + hz * back + hx * (side + weave) - z) * k
        euler.set(0, Math.atan2(-hz, hx), Math.atan2(flyer.vy, speed))
        wing.root.quaternion.slerp(qb.setFromEuler(euler), k)
      }
      wing.root.position.set(x, y, z)
      wing.x = x; wing.y = y; wing.z = z; wing.yaw = f.yaw + (out - f.yaw) * p
    }
  }
  return { plan, wings, update }
}
