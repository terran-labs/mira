import { MathUtils } from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import { hoverSubMode } from '../../../shared/previewParams'
import * as sub from '../../../shared/hoverSubParams'
import { GROUP_VEHICLE, GROUP_TERRAIN, groups, RAPIER } from '../../core/physics'
import type { InputState } from '../../core/Input'
import type { Vehicle } from '../../vehicles/Vehicle'
import type { Terrain } from '../../world/Terrain'
import type { DriveGoal, PilotPose, PilotStatus } from './types'

const { clamp } = MathUtils
const SWIM_SPEED = 6
const BED_CLEARANCE = 2.5
const MIN_DEPTH = 1.5
const DIVE_WATER_DEPTH = 8
const SHAPE_ROTATION = { x: 0, y: 0, z: 0, w: 1 }
const SWIM_OBSTACLES = groups(GROUP_VEHICLE, GROUP_VEHICLE | GROUP_TERRAIN)

/** An opt-in controller for a bot encounter. Ordinary routes and player Daydream use the normal pilot. */
export function createSharkSwimPilot(vehicle: Vehicle, terrain: Terrain, world?: RAPIER.World) {
  // A low, wide probe keeps lateral clearance without treating every close ceiling as a wall.
  const shape = world ? new RAPIER.Cuboid(1.35, .35, 1.35) : undefined
  const direction = { x: 0, y: 0, z: 0 }
  let finishSwim = false
  let modeWait = 0
  let blockedFor = 0
  let throttle = 0
  let trim = 0

  function waterSurface(x: number, z: number): number {
    if (terrain.liquidKindAt?.(x, z) !== 'water') return -Infinity
    return terrain.liquidHeightAt?.(x, z) ?? -Infinity
  }

  function blocked(p: PilotPose['pos'], x: number, y: number, z: number, distance: number): boolean {
    if (!world || !shape || distance <= 0) return false
    direction.x = x; direction.y = y; direction.z = z
    return !!world.castShape(p, SHAPE_ROTATION, direction, shape, 0, distance, true,
      RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, SWIM_OBSTACLES, undefined, vehicle.body)
  }

  function drive(goal: DriveGoal, input: InputState, latch: boolean, p: PilotPose['pos'],
    v: PilotPose['linvel'], fx: number, fz: number, status: PilotStatus, dt: number): boolean {
    if (!vehicle.botDriven || vehicle.isLocal || vehicle.zorbed) {
      finishSwim = false
      return false
    }
    const target = goal.swim
    if (target?.tethered) {
      finishSwim = true
      input.special = latch
      throttle = trim = blockedFor = 0
      status.stuckFor = 0
      return true
    }
    if (!hoverSubMode.value) {
      finishSwim = false
      return false
    }
    if (!target && !finishSwim) return false
    const submergedMode = vehicle.wingsOpen
    const surface = waterSurface(p.x, p.z)
    const depth = surface - p.y
    if (!target && !submergedMode && depth <= 0) {
      finishSwim = false
      return false
    }
    // A dry approach still needs the ordinary land pilot and its route recovery.
    if (target && !submergedMode && !Number.isFinite(surface)) return false
    finishSwim = true
    input.special = latch
    modeWait = Math.max(0, modeWait - dt)

    const floor = terrain.heightAt(p.x, p.z)
    const wrap = terrain.wrapSize
    const goalDx = wrap ? wrapDelta(p.x, goal.x, wrap) : goal.x - p.x
    const goalDz = wrap ? wrapDelta(p.z, goal.z, wrap) : goal.z - p.z
    const distance = Math.hypot(goalDx, goalDz)
    const valid = Number.isFinite(distance) && Number.isFinite(goal.speed) &&
      (!target || Number.isFinite(target.animalX) && Number.isFinite(target.animalZ) &&
        Number.isFinite(target.clearance) && target.clearance > 0 && Number.isFinite(goal.subDepth ?? MIN_DEPTH))
    let aheadX = valid && distance > .1 ? goalDx / distance : fx
    let aheadZ = valid && distance > .1 ? goalDz / distance : fz
    let speed = valid ? Math.min(SWIM_SPEED, Math.max(0, goal.speed), Math.max(0, distance - (goal.stopWithin ?? 0)) * .9) : 0
    let brake = !valid
    let clearOfAnimal = true
    const horizontalSpeed = Math.hypot(v.x, v.z)

    if (target && valid) {
      const awayX = wrap ? wrapDelta(target.animalX, p.x, wrap) : p.x - target.animalX
      const awayZ = wrap ? wrapDelta(target.animalZ, p.z, wrap) : p.z - target.animalZ
      const gap = Math.hypot(awayX, awayZ)
      clearOfAnimal = gap >= target.clearance
      const nx = gap > .01 ? awayX / gap : -fx
      const nz = gap > .01 ? awayZ / gap : -fz
      const toward = -(aheadX * nx + aheadZ * nz)
      const closing = -(v.x * nx + v.z * nz)
      // An offset on the far side of the shark must not send the pilot through its body.
      const near = clamp(gap * toward, 0, distance)
      const miss = Math.hypot(awayX + aheadX * near, awayZ + aheadZ * near)
      if (!clearOfAnimal || miss < target.clearance) {
        const side = Math.sign(aheadX * nz - aheadZ * nx) || 1
        const outward = clearOfAnimal ? .35 : 1
        const tangent = Math.sqrt(1 - outward * outward)
        aheadX = outward * nx + tangent * side * nz
        aheadZ = outward * nz - tangent * side * nx
      }
      if (!clearOfAnimal) speed = Math.max(speed, 1.5)
      if (closing > 0 && gap - target.clearance < closing * 1.5) brake = true
      if (toward > 0 && gap > target.clearance && miss >= target.clearance) {
        speed = Math.min(speed, Math.max(0, gap - target.clearance) / toward)
      }
    }

    const look = Math.max(3, horizontalSpeed * 1.5, speed)
    const lookX = p.x + aheadX * look, lookZ = p.z + aheadZ * look
    const futureSurface = waterSurface(lookX, lookZ)
    const futureFloor = terrain.heightAt(lookX, lookZ)
    const middleX = (p.x + lookX) * .5, middleZ = (p.z + lookZ) * .5
    const middleFloor = terrain.heightAt(middleX, middleZ)
    const safeDepth = Math.min(surface - floor, futureSurface - futureFloor,
      waterSurface(middleX, middleZ) - middleFloor) - BED_CLEARANCE
    const surfaceRequested = !target || !valid || safeDepth < MIN_DEPTH
    const roof = submergedMode && Number.isFinite(depth) && blocked(p, 0, 1, 0, clamp(depth + 1, 1, 8))
    let wantedTrim = 0
    if (submergedMode && Number.isFinite(depth)) {
      // Under a roof we may move horizontally toward open water, but stop before a rising bed.
      const depthGoal = surfaceRequested ? (roof ? depth : 0) : clamp(goal.subDepth ?? 3, MIN_DEPTH, safeDepth)
      wantedTrim = clamp((depth - depthGoal) * .55 - v.y * .45, -.85, .85)
      if ((wantedTrim > 0 && roof) ||
        (wantedTrim < 0 && (!clearOfAnimal || blocked(p, 0, -1, 0, Math.max(.5, -v.y))))) wantedTrim = 0
      if (surfaceRequested) speed = roof && safeDepth >= MIN_DEPTH ? Math.min(speed, 2) : 0
      if (surfaceRequested && !roof && depth <= .35 && modeWait === 0) {
        input.special = !latch
        modeWait = .8
      }
    } else if (submergedMode && !Number.isFinite(depth) && modeWait === 0) {
      // A shoreline crossing can lose its water before the hull reaches the dry cushion.
      input.special = !latch
      modeWait = .8
      speed = 0
    } else if (target && valid && clearOfAnimal && safeDepth >= MIN_DEPTH && surface - floor >= DIVE_WATER_DEPTH &&
      futureSurface - futureFloor >= DIVE_WATER_DEPTH && modeWait === 0 &&
      'canEnterSub' in vehicle && vehicle.canEnterSub && !blocked(p, 0, -1, 0, 3)) {
      input.special = !latch
      modeWait = .8
    }

    const along = v.x * aheadX + v.z * aheadZ
    const bedAhead = Math.max(futureFloor, middleFloor) > p.y - BED_CLEARANCE
    const forwardBlocked = blocked(p, aheadX, 0, aheadZ, look) ||
      (horizontalSpeed > .5 && blocked(p, v.x / horizontalSpeed, 0, v.z / horizontalSpeed, look))
    if (forwardBlocked || (submergedMode && bedAhead)) {
      speed = 0
      brake = true
    }
    const err = Math.atan2(fx * aheadZ - fz * aheadX, fx * aheadX + fz * aheadZ)
    input.x = valid ? clamp(err / .65, -1, 1) : 0
    input.brakes = brake || along > speed + .75 || (speed === 0 && horizontalSpeed > .35)
    const align = Math.max(0, Math.cos(err))
    const thrust = Math.max(1e-3, Number.isFinite(sub.thrust.value) ? sub.thrust.value : 0)
    const topSpeed = Math.max(1e-3, Number.isFinite(sub.topSpeed.value) ? sub.topSpeed.value : 0)
    const commanded = clamp((speed - along) * 1.8 / thrust + (speed / topSpeed) ** 2, 0, 1)
    throttle = input.brakes ? 0 : MathUtils.damp(throttle, commanded, 3, dt)
    trim = wantedTrim === 0 ? 0 : MathUtils.damp(trim, wantedTrim, 5, dt)
    input.y = speed > 0 ? throttle * align ** 2 : 0
    input.z = submergedMode && input.special === latch ? trim : 0
    blockedFor = brake ? blockedFor + dt : 0
    status.stuckFor = blockedFor
    return true
  }

  return {
    drive,
    reset() {
      // A directive reset may preempt a swim at depth. Keep the pending handoff until surfacing.
      finishSwim = finishSwim && vehicle.wingsOpen
      modeWait = blockedFor = throttle = trim = 0
    },
  }
}
