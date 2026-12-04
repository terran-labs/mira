import { nearestImage } from '../../../shared/wrap'
import type { Vehicle } from '../../vehicles/Vehicle'
import { type ArchitecturePlacement, RAMP_ROAD_END_BLEND, worldArchitecture } from '../../world/terrain/architectureLayout'
import { isSafeGround, type BotBrain, type BotTerrain, type BrainDirective } from '../BotBrain'
import { createGroundPilot } from '../pilot/ground'
import * as tuning from '../params'
import { canStageMarkedRamp, markedRampPace } from './rampApproach'

type Point = { x: number; z: number }
type Site = Point & { radius: number; dirX: number; dirZ: number; scale: number }
type PlaySite = { site: Site; ramp: false } | { site: ArchitecturePlacement; ramp: true }
type Tell = (bot: BotBrain, words: string) => void
type Control = Extract<BrainDirective, { kind: 'control' }>

/** Closest horizontal distance between the braking path and the driver's projected path. */
function pathsWithin(stop: Point, from: Point, to: Point, clearance: number): boolean {
  const cross = (a: Point, b: Point) => a.x * b.z - a.z * b.x
  const drive = { x: to.x - from.x, z: to.z - from.z }
  const divisor = cross(stop, drive)
  if (divisor) {
    const botAt = cross(from, drive) / divisor
    const driverAt = cross(from, stop) / divisor
    if (botAt >= 0 && botAt <= 1 && driverAt >= 0 && driverAt <= 1) return true
  }
  const distanceToPath = (p: Point, a: Point, step: Point) => {
    const x = p.x - a.x, z = p.z - a.z
    const square = step.x * step.x + step.z * step.z
    const t = square ? Math.max(0, Math.min(1, (x * step.x + z * step.z) / square)) : 0
    return Math.hypot(x - t * step.x, z - t * step.z)
  }
  const origin = { x: 0, z: 0 }
  return distanceToPath(from, origin, stop) <= clearance || distanceToPath(to, origin, stop) <= clearance ||
    distanceToPath(origin, from, drive) <= clearance || distanceToPath(stop, from, drive) <= clearance
}

/** A nearby structure borrows only free ground bots. A rescue or a player's request can take
 * the controls back. Each session ends even if a lane is blocked or a partner never arrives. */
export class StructurePlay {
  private people: Vehicle[] = []
  private readonly controls = new Map<BotBrain, Control>()
  private next = 0
  private preferRamp = false
  clear(): void {
    for (const [brain, control] of this.controls) if (brain.directive === control) brain.directive = null
    this.controls.clear()
    this.next = 0
  }

  update(now: number, terrain: BotTerrain, brains: readonly BotBrain[], people: Vehicle[], explore: boolean, say: Tell): void {
    this.people = people
    if (!explore || !tuning.structureRange.value || brains.some(b => b.raceGoal)) { this.clear(); return }
    const hadVisit = this.controls.size > 0
    for (const [brain, control] of this.controls) {
      if (!brains.includes(brain) || brain.directive !== control) this.controls.delete(brain)
    }
    if (hadVisit && !this.controls.size) this.next = now + tuning.structureRest.value
    if (this.controls.size || now < this.next) return
    this.next = now + 2
    const free = brains.filter(b => !b.directive && !b.holdRecovery && !b.vehicle.isLocal &&
      b.vehicle.kind.startsWith('buggy') && b.vehicle.body.isValid() && !b.vehicle.zorb.active && b.vehicle.wheelsGrounded > 0)
    if (!free.length) return
    const data = terrain.data
    const sites: (PlaySite & { bots: BotBrain[]; distance: number })[] = []
    const size = terrain.wrapSize
    const near = (v: number, ref: number) => size ? nearestImage(v, ref, size) : v
    const distance = (a: Point, b: Point) => Math.hypot(near(a.x, b.x) - b.x, near(a.z, b.z) - b.z)
    const consider = (candidate: PlaySite) => {
      const { site } = candidate
      const bots = free.filter(b => distance(b.vehicle.body.translation(), site) < tuning.structureRange.value)
        .sort((a, b) => distance(a.vehicle.body.translation(), site) - distance(b.vehicle.body.translation(), site))
      if (bots.length) sites.push({ ...candidate, bots, distance: distance(bots[0].vehicle.body.translation(), site) })
    }
    if (data?.monument) consider({ site: data.monument, ramp: false })
    if (worldArchitecture.value) for (const ramp of data?.architectures ?? []) if (ramp.kind === 'launch-ramp') consider({ site: ramp, ramp: true })
    sites.sort((a, b) => Number(b.ramp === this.preferRamp) - Number(a.ramp === this.preferRamp) || a.distance - b.distance)
    const visit = sites[0]
    if (!visit) return
    const { site, ramp } = visit
    const radius = site.radius + 5
    const lanePoint = (along: number, side: number): Point => ({
      x: site.x + site.dirX * along + site.dirZ * side,
      z: site.z + site.dirZ * along - site.dirX * side,
    })
    this.preferRamp = !ramp
    let run = tuning.rampRunUp.value
    let approachEnd = Infinity
    if (ramp) {
      const entry = lanePoint(-12, 0)
      const road = terrain.roadPaths?.().find(r => r.kind === 'ramp' && r.points.length && distance(r.points[0], entry) < 5)
      if (road) {
        approachEnd = distance(site, road.points[road.points.length - 1])
        run = Math.min(run, approachEnd)
      }
      for (let d = 18; d <= run; d += 4) {
        const p = lanePoint(-d, 0)
        if (!isSafeGround(terrain, p.x, p.z)) { run = d - 4; break }
      }
      if (run < 32) return
    }
    const markedPace = ramp ? markedRampPace(terrain, site) : undefined
    // Stage inside the grading. At the outer endpoint the road is paint over natural terrain.
    const stagingRun = markedPace === undefined ? run : Math.min(run, approachEnd - RAMP_ROAD_END_BLEND)
    const stageCentre = lanePoint(-stagingRun, 0)
    const eligible = markedPace === undefined ? visit.bots :
      visit.bots.filter(brain => canStageMarkedRamp(terrain, brain.vehicle, stageCentre))
    const pack = eligible.slice(0, ramp ? 2 : 1)
    const ready = new Set<BotBrain>()
    let go = false
    pack.forEach((brain, i) => {
      const vehicle = brain.vehicle
      const pilot = createGroundPilot(vehicle)
      const side = pack.length === 1 ? 0 : (i ? 2.8 : -2.8) * site.scale
      let elapsed = 0, arc = 0, watching = 0
      let previous: number | undefined
      let airborneOverRamp = false
      const yielding = new Map<Vehicle, { stop: Point; reach: number; margin: number; reversing: boolean }>()
      const reverseStarts = new Map<Vehicle, { position: Point; facing: Point }>()
      const control: Control = { kind: 'control', step: (dt, input) => {
        elapsed += dt
        if (brain.remote || vehicle.isLocal || vehicle.zorb.active || brain.raceGoal || elapsed > 55 || !tuning.structureRange.value) return false
        const pos = vehicle.body.translation()
        const x = near(pos.x, site.x) - site.x, z = near(pos.z, site.z) - site.z
        let target: Point, speed = tuning.monumentPace.value
        if (ramp) {
          const along = x * site.dirX + z * site.dirZ
          const stage = lanePoint(-stagingRun, side)
          if (distance(pos, stage) < 4) ready.add(brain)
          if (ready.size === pack.length) go = true
          target = go ? lanePoint(along + 14, side) : stage
          if (go) {
            speed = markedPace ?? tuning.rampPace.value
            if (along > 8 && vehicle.wheelsGrounded === 0) airborneOverRamp = true
            if (airborneOverRamp && vehicle.wheelsGrounded > 0 && along > 16 * site.scale) {
              say(brain, i ? 'I think my wheels missed me.' : 'Four wheels. Briefly optional.')
              return false
            }
            if (!airborneOverRamp && along > run) return false
          }
        } else {
          const angle = Math.atan2(z, x)
          if (previous !== undefined) arc += Math.atan2(Math.sin(angle - previous), Math.cos(angle - previous))
          previous = angle
          const admire = arc > Math.PI
          if (admire && !watching) say(brain, 'Hmmmm. A stone can stand still all afternoon. I have tried.')
          if (admire) watching += dt
          if (watching > tuning.monumentPause.value + 2) return false
          const look = angle + (admire ? 0 : 0.48)
          const r = admire ? site.radius - 1 : radius
          target = { x: site.x + Math.cos(look) * r, z: site.z + Math.sin(look) * r }
          if (admire) speed = watching < 2 ? 3 : 0
        }
        const tx = near(target.x, pos.x), tz = near(target.z, pos.z)
        const dx = tx - pos.x, dz = tz - pos.z, len = Math.hypot(dx, dz)
        if (!Number.isFinite(len)) return false
        // Brake if a person enters the path, including the space needed to slow down.
        const vel = vehicle.body.linvel()
        const travel = Math.hypot(vel.x, vel.z)
        const clearance = tuning.structureClearance.value
        const reactionTime = 0.5
        const deceleration = 6
        const reactionDistance = deceleration * reactionTime * reactionTime / 2
        const timeToStop = reactionTime + travel / deceleration
        const stoppingDistance = travel * reactionTime + travel * travel / (2 * deceleration)
        const stoppingTime = travel ? stoppingDistance / travel : 0
        const stop = { x: stoppingTime * vel.x, z: stoppingTime * vel.z }
        // Allow one control step before the bot reaches its braking boundary.
        const margin = travel * dt
        let blocked = false
        for (const human of this.people) {
          if (!human.body.isValid()) { yielding.delete(human); reverseStarts.delete(human); continue }
          const h = human.body.translation()
          const hx = near(h.x, pos.x) - pos.x, hz = near(h.z, pos.z) - pos.z
          const t = len ? Math.max(0, Math.min(len, (hx * dx + hz * dz) / len)) / len : 0
          const course = travel ? Math.max(0, Math.min(stoppingTime, (hx * vel.x + hz * vel.z) / (travel * travel))) : 0
          // A driver crossing the runway can still be outside the lane when braking must begin.
          const other = human.body.linvel()
          const held = yielding.get(human)
          const otherSpeed = Math.hypot(other.x, other.z)
          const rotation = human.body.rotation()
          const frontX = -2 * (rotation.x * rotation.z + rotation.w * rotation.y)
          const frontZ = 2 * (rotation.x * rotation.x + rotation.y * rotation.y) - 1
          const frontLength = Math.hypot(frontX, frontZ) || 1
          const movingBackwards = other.x * frontX + other.z * frontZ < 0
          const witness = reverseStarts.get(human)
          let reverseDistance = 0
          if (witness) {
            const { position, facing } = witness
            reverseDistance = (position.x - near(h.x, position.x)) * facing.x +
              (position.z - near(h.z, position.z)) * facing.z
            if (reverseDistance < 0 || facing.x * frontX + facing.z * frontZ <= 0) {
              reverseStarts.delete(human)
              reverseDistance = 0
            }
          }
          // Replica velocity can briefly point backwards when a driver parks. Observe
          // displacement before a reverse projection can claim the distant corridor.
          if (movingBackwards && otherSpeed > deceleration * dt && !reverseStarts.has(human)) {
            reverseStarts.set(human, { position: { x: h.x, z: h.z },
              facing: { x: frontX / frontLength, z: frontZ / frontLength } })
          }
          const trustedMotion = !movingBackwards || held?.reversing || reverseDistance >= reactionDistance
          const moving = trustedMotion && otherSpeed > deceleration * dt
          // Project a new crossing from measured motion. Only a held crossing can use
          // the driver's heading when braking or paused, with no reliable motion direction.
          const followsVelocity = moving && (!held || otherSpeed > deceleration * reactionTime)
          const reversing = followsVelocity ? movingBackwards : (held?.reversing ?? false)
          const forward = reversing ? -1 : 1
          const approachX = followsVelocity ? other.x / otherSpeed : forward * frontX / frontLength
          const approachZ = followsVelocity ? other.z / otherSpeed : forward * frontZ / frontLength
          const reach = Math.max(clearance + otherSpeed * timeToStop, held?.reach ?? 0)
          const from = { x: hx, z: hz }
          const to = { x: hx + approachX * reach, z: hz + approachZ * reach }
          // Keep the original braking envelope through a pause. Let the driver's current
          // direction and position clear it even if the driver turns away without crossing.
          const heldStop = held && { x: near(held.stop.x, pos.x) - pos.x, z: near(held.stop.z, pos.z) - pos.z }
          if (held && heldStop && pathsWithin(heldStop, from, to, clearance + held.margin)) {
            blocked = true
          } else if ((moving || held) && pathsWithin(stop, from, to, clearance + margin)) {
            yielding.set(human, { stop: { x: pos.x + stop.x, z: pos.z + stop.z }, reach, margin, reversing })
            blocked = true
          } else {
            yielding.delete(human)
          }
          const relativeX = vel.x - other.x, relativeZ = vel.z - other.z
          const relativeSpeedSq = relativeX * relativeX + relativeZ * relativeZ
          const closest = relativeSpeedSq > 0
            ? Math.max(0, Math.min(timeToStop, (hx * relativeX + hz * relativeZ) / relativeSpeedSq))
            : 0
          if (Math.hypot(hx - closest * relativeX, hz - closest * relativeZ) < clearance ||
              Math.hypot(hx - t * dx, hz - t * dz) < clearance || Math.hypot(hx - course * vel.x, hz - course * vel.z) < clearance) {
            blocked = true
          }
        }
        if (blocked) { input.brakes = true; return true }
        if ((ramp && !go && ready.has(brain)) || speed === 0) { input.brakes = true; return true }
        const status = pilot.drive({ x: tx, z: tz, speed, noReverse: true, stopWithin: ramp && !go ? 3 : undefined }, input, dt)
        return !status.flipped && status.stuckFor < tuning.recoveryTime.value
      } }
      this.controls.set(brain, control)
      brain.directive = control
    })
  }
}
