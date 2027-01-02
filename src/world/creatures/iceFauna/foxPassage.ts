import { nearestImage } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { routeAt, straightRoute, type FoxRound, type IceWorld, type PenguinFile } from './plan'
import { FOX_SIDE, LEAP, WIDE, foxAt, newBody, newFoxPose, plays, type IceBody } from './pose'
import type { FoxPose } from './models/types'

type Point = [number, number]
interface Park { x: number; z: number; radius: number }

// The walking pair follows one line, offset to either side. Include the
// corners of the vehicle, then leave room for the longest nose or brush.
const ROOM = .61
const width = (v: WorldPerson) => Math.max(v.radius ?? 0, v.hull ?? 0,
  Math.hypot(v.beam ?? 0, Math.max(v.long ?? 0, v.nose ?? 0, v.tail ?? 0))) || 2.5

export function standing(v: WorldPerson) {
  return Math.hypot(v.vx ?? 0, v.vz ?? 0, v.vy ?? 0) < .5
}

const distance = (a: Point, p: Park) => Math.hypot(a[0] - p.x, a[1] - p.z)
const at = { x: 0, y: 0, z: 0, hx: 1, hz: 0 }

function cuts(a: Point, b: Point, p: Park): boolean {
  const dx = b[0] - a[0], dz = b[1] - a[1]
  const u = Math.max(0, Math.min(1, ((p.x-a[0])*dx + (p.z-a[1])*dz) / (dx*dx + dz*dz || 1)))
  return Math.hypot(a[0] + dx*u - p.x, a[1] + dz*u - p.z) < p.radius - 1e-6
}

/** If a playground is covered, move the whole game. A dive needs the
 * first straight tangent to be at least as long as the leap. */
function seat(a: Point, cars: Park[], turn = false, dive = false): Point {
  for (const car of cars) {
    const d = distance(a, car)
    const r = turn ? car.radius + WIDE - FOX_SIDE : dive ? Math.hypot(car.radius, LEAP + .05) : car.radius
    if (d >= r) continue
    const angle = d < .05 ? 0 : Math.atan2(a[1]-car.z, a[0]-car.x)
    a = [car.x + r * Math.cos(angle), car.z + r * Math.sin(angle)]
  }
  return a
}

/** Tangents and the shorter arc between them. Sample in metres so
 * routeAt, the step counter and the snout all follow the very same line. */
function around(points: Point[], b: Point, cars: Park[]) {
  const a = points[points.length - 1]
  const car = cars.find(p => cuts(a, b, p))
  if (car) {
    const {x,z,radius} = car
    const start = Math.atan2(a[1]-z, a[0]-x), end = Math.atan2(b[1]-z, b[0]-x)
    const delta = Math.atan2(Math.sin(end-start), Math.cos(end-start))
    // A centre hit has two equal arcs. Always pass it on the same side.
    const side = delta < 0 && delta > -Math.PI + 1e-6 ? -1 : 1
    const alpha = Math.acos(Math.min(1, radius / distance(a,car)))
    const beta = Math.acos(Math.min(1, radius / distance(b,car)))
    const arc = Math.abs(delta) - alpha - beta
    const steps = Math.max(1, Math.ceil(arc * radius / .18))
    for (let k=0; k<=steps; k++) {
      const q = start + side * (alpha + arc * k / steps)
      const p: Point = [x + radius*Math.cos(q), z + radius*Math.sin(q)]
      if (Math.hypot(p[0]-a[0], p[1]-a[1]) > 1e-6 && Math.hypot(p[0]-b[0], p[1]-b[1]) > 1e-6) points.push(p)
    }
  }
  points.push(b)
}

/** A parked vehicle changes distances, never the room's stop times. Both
 * sides of each stop use its new position, including the lookout shared
 * by the last trot and the return walk behind the penguins. */
function bypass(round: FoxRound, file: PenguinFile, world: IceWorld, cars: Park[]): FoxRound | undefined {
  if (!cars.length) return round
  let moved = false, trailEndMoved = false
  const seats = [...round.stops, round.route.length].map((s,i) => {
    routeAt(round.route, s, at)
    const game = i > 0 && i < round.stops.length
    const here: Point = [at.x,at.z]
    const safe = seat(here, cars, game && plays(i-1), game && !plays(i-1))
    moved ||= safe !== here
    trailEndMoved ||= !game && safe !== here
    return safe
  })
  for (let i=1; i<round.stops.length; i++) {
    if (!plays(i-1)) continue
    if (cars.some(p => distance(seats[i],p) < p.radius + WIDE - FOX_SIDE - .01) ||
        world.clear?.(...seats[i],WIDE+.55) === false) return
  }
  const stops: number[] = [], way = [seats[0]]
  let length = 0
  for (let i=1; i<seats.length; i++) {
    stops.push(length)
    const start = way.length
    around(way, seats[i], cars)
    for (let k=start; k<way.length; k++) {
      const dx = way[k][0] - way[k-1][0], dz = way[k][1] - way[k-1][1]
      const d = Math.sqrt(dx*dx + dz*dz)
      // No room to land and walk on.
      if (k === start && i > 1 && !plays(i-2) && d <= LEAP) return
      if (!(d > 0)) return
      length += d
    }
  }
  const route = moved || way.length !== seats.length ? straightRoute(world, way) : round.route
  const clear = (path: typeof route) => {
    for (let k=0; k<path.pts.length; k+=3) {
      const x = path.pts[k], z = path.pts[k+2]
      if (path.pts[k+1] < world.ice - .05 || world.clear?.(x,z,FOX_SIDE+.45) === false ||
          cars.some(p => Math.hypot(x-p.x,z-p.z) < p.radius-.04)) return false
    }
    return true
  }
  if (route !== round.route && !clear(route)) return
  // The return walk takes two straight stretches around the file's bend.
  let trail
  if (file.back) {
    const a = seats[seats.length-1], b = seats[0]
    const { pts, distances } = file.back
    let blocked = trailEndMoved
    let prev = a
    for (let i=0; i<distances.length && distances[i]<file.back.length-round.keep; i++) {
      const p: Point = [pts[3*i], pts[3*i+2]]
      blocked ||= cars.some(c => cuts(prev,p,c))
      prev = p
    }
    if (blocked || cars.some(c => cuts(prev,b,c))) {
      const path = [a]
      routeAt(file.back,(file.back.length-round.keep)/2,at)
      const bend = seat([at.x,at.z],cars)
      around(path, bend, cars)
      around(path, b, cars)
      trail = straightRoute(world,path)
      if (!clear(trail)) return
    }
  }
  if (!trail && route === round.route) return round
  return { ...round, route, stops: route === round.route ? round.stops : stops, trail }
}

function walker() {
  return { body: newBody(), pose: newFoxPose(), last: NaN, road: undefined as FoxRound | undefined }
}

/** No gap through the cars. Pick a clear pair of prints on their own
 * trail, independent of when a spectator first saw the blockage. */
function waitAt(round: FoxRound, cars: Park[]) {
  const { pts } = round.route
  let best = Infinity, x = pts[0], z = pts[2], yaw = 0
  for (let i=0; i<pts.length; i+=3) {
    let gap = Infinity, face = 0
    for (const p of cars) {
      const dx = p.x-pts[i], dz = p.z-pts[i+2]
      const d = Math.hypot(dx,dz) - p.radius
      if (d < gap) { gap = d; face = Math.atan2(-dz,dx) }
    }
    if (gap >= 0 && gap < best) {
      best = gap; x = pts[i]; z = pts[i+2]; yaw = face
    }
  }
  if (!Number.isFinite(best)) [x,z] = seat([x,z],cars)
  return { x, z, yaw }
}

function wait(body: IceBody, pose: FoxPose) {
  body.act = 'wait'
  body.pitch = 0
  pose.ears = .85
  pose.stride = pose.gait = pose.pounce = pose.snow = pose.crouch = pose.curl = pose.playBow = 0
  pose.tailLift = 0
  pose.headPitch = pose.headRoll = pose.headYaw = 0
}

/** A driver who stops or leaves in the middle of a leg changes its path.
 * Walk onto the new line instead of stepping sideways across the gap. */
function join(from: ReturnType<typeof walker>, body: IceBody, pose: FoxPose, dt: number, cars: Park[], world: IceWorld) {
  const a: Point = [from.body.x, from.body.z], b: Point = [body.x,body.z]
  const step = Math.min(.35, 3.1 * dt)
  const walk: Point[] = [a]
  const obstacles = cars.map(p => ({...p, radius:p.radius-FOX_SIDE}))
  around(walk,b,obstacles)
  const [x,z] = walk[1], d = Math.hypot(x-a[0], z-a[1])
  const atGoal = walk.length === 2 && d <= step
  const look = d > .001 ? Math.atan2(a[1]-z,x-a[0]) : body.yaw
  const turn = look - from.body.yaw
  const by = Math.atan2(Math.sin(turn),Math.cos(turn))
  if (atGoal && Math.abs(by) < .3 && Math.cos(body.yaw-from.body.yaw) > .95 &&
      !pose.pounce && !pose.snow) return
  wait(body,pose)
  body.yaw = from.body.yaw + Math.max(-5*dt,Math.min(5*dt,by))
  const go = Math.abs(by) < .3 ? Math.min(step,d) : 0
  const next: Point = [a[0]+go*Math.cos(look),a[1]-go*Math.sin(look)]
  if (world.ground(...next) < world.ice-.05 || world.clear?.(...next,.38) === false ||
      obstacles.some(p => distance(next,p) < p.radius-.04 && distance(next,p) < distance(a,p))) {
    next[0] = a[0]; next[1] = a[1]
  }
  body.x = next[0]; body.z = next[1]; body.y = world.ground(...next)
  const length = Math.hypot(body.x-a[0],body.z-a[1])
  if (length) {
    body.act = 'rejoin'
    pose.gait = .5
    pose.stride = from.pose.stride + length / .55
  }
}

/** One route for the pair, sampled on the same clock as the unblocked round.
 * Only the short handover when a driver stops or leaves needs the last step. */
export class FoxPassage {
  private readonly walkers = [walker(),walker()]
  private readonly parked: Park[] = []
  private readonly next: Park[] = []
  private plan?: FoxRound
  private path?: FoxRound
  private stop?: ReturnType<typeof waitAt>

  update(round: FoxRound, file: PenguinFile, world: IceWorld, vehicles: readonly WorldPerson[], frozen = false) {
    if (frozen && this.plan === round) return
    const {pts,length} = round.route
    const list = this.next
    let count = 0
    for (const v of vehicles) {
      // Rey has no parked chassis. Rerouting around him here would put the
      // pair off their agreed starting line the instant they answer a wave.
      if (v.vehicle === 'rey' || !standing(v) || !Number.isFinite(v.x+v.y+v.z)) continue
      const x = nearestImage(v.x,pts[0],world.size), z = nearestImage(v.z,pts[2],world.size)
      const radius = width(v) + ROOM + FOX_SIDE
      if (Math.hypot(x-pts[0],z-pts[2]) > length + radius + WIDE ||
          Math.abs(v.y-world.ground(x,z)) > radius - FOX_SIDE) continue
      // Ignore suspension jitter. A wheel can move 4 cm within a cell.
      const p = list[count++] ??= {x:0,z:0,radius}
      p.x = Math.round(x*20)/20; p.z = Math.round(z*20)/20; p.radius = radius
    }
    list.length = count
    if (count > 1) list.sort((a,b) => a.x-b.x || a.z-b.z || a.radius-b.radius)
    const cars = this.parked
    if (this.plan === round && cars.length === count &&
        list.every((p,i) => p.x === cars[i].x && p.z === cars[i].z && p.radius === cars[i].radius)) return
    if (this.plan !== round) for (const f of this.walkers) f.last = NaN
    cars.length = 0
    for (const car of list) cars.push({...car})
    this.plan = round
    this.path = bypass(round,file,world,cars)
    this.stop = this.path ? undefined : waitAt(round,cars)
  }

  sample(file: PenguinFile, which: 0|1, world: IceWorld, t: number, body: IceBody, pose: FoxPose, draw = true) {
    const f = this.walkers[which], dt = t-f.last
    const continuous = draw && dt > 0 && dt < .6
    let road = this.path
    // A driver cannot change a leap after take-off. Finish it on the
    // original patch of snow, including the push up out of the snow.
    if (continuous && f.road && road !== f.road && (f.body.act === 'leap' || f.body.act === 'dig' || f.pose.snow)) {
      foxAt(f.road,file,which,world,t,body,pose)
      if (body.act === 'leap' || body.act === 'dig' || pose.snow) road = f.road
    }
    foxAt(road ?? this.plan!,file,which,world,t,body,pose)
    if (!road && this.stop) {
      const side = which ? FOX_SIDE : -FOX_SIDE
      body.x = this.stop.x - file.down[1]*side
      body.z = this.stop.z + file.down[0]*side
      body.yaw = this.stop.yaw
      body.y = world.ground(body.x,body.z)
      wait(body,pose)
    }
    if (draw) this.step(which, world, t, body, pose, road)
  }

  /** The companion walk starts and ends on the ordinary round. If a truck
   * diverts that round, walk across the gap just as when a truck parks. */
  follow(which: 0|1, world: IceWorld, t: number, body: IceBody, pose: FoxPose) {
    this.step(which, world, t, body, pose, this.plan)
  }

  private step(which: 0|1, world: IceWorld, t: number, body: IceBody, pose: FoxPose, road?: FoxRound) {
    const f = this.walkers[which], dt = t-f.last
    if (dt === 0) {
      Object.assign(body, f.body)
      Object.assign(pose, f.pose)
      return
    }
    if (dt > 0 && dt < .6 && (road !== f.road || f.body.act === 'rejoin' || f.body.act === 'wait')) {
      join(f,body,pose,dt,this.parked,world)
    }
    f.last = t; f.road = road
    Object.assign(f.body,body)
    Object.assign(f.pose,pose)
  }
}
