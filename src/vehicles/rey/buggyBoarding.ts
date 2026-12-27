import * as T from 'three/webgpu'
import type { Terrain } from '../../world/Terrain'
import type { MiraBuggy } from '../MiraBuggy'
import type { PlayerSwapPose } from '../swap'
import type { Rey } from './Rey'
import { EXIT_X, EXIT_YAW, EXIT_Z } from './buggyExit'
import { boardingGround, canTransfer } from './omegaTransfer'
import { REY_REST_HEIGHT } from './params'

type Ground = Pick<Terrain, 'heightAt' | 'liquidHeightAt' | 'supportBelow'>
export type Boarding = NonNullable<ReturnType<typeof planBoarding>>

/** Intersect the line through a boot parallel to the car's up axis. A slab,
 * a missing ledge and the water surface must agree with the walker. */
export function boardingFloor(car: MiraBuggy, terrain: Ground, x: number, z: number) {
  const point = new T.Vector3()
  const up = point.set(0, 1, 0).applyQuaternion(car.object.quaternion).y
  if (!(up > .96)) return NaN
  let y = -car.restHeight()
  for (let i = 0; i < 3; i++) {
    car.object.localToWorld(point.set(x, y, z))
    const ground = boardingGround(terrain, point.x, car.object.position.y, point.z)
    if (!Number.isFinite(ground)) return NaN
    y += (ground - point.y) / up
  }
  return y
}

/** Only a Buggy left by this rider can be boarded. The swapper keeps that
 * identity separate from all the cars it prewarms behind the loading screen. */
export function planBoarding(car: MiraBuggy, rey: Rey, entering: boolean, terrain: Ground,
  pose: PlayerSwapPose, wasHeld: boolean) {
  const current = entering ? rey : car
  const entry = car.getEntryPoints()
  if (!entry || car.kind !== 'buggy' || car.detached || !car.object.visible || !current.wheelsGrounded
      || !canTransfer(pose, current, terrain, wasHeld) || car.wingsOpen
      || (entering && (rey.isHoverboarding || rey.isGliding || rey.isWakeboarding))) return
  // Walking suspension can have a small residual vertical speed even at rest.
  if (!pose.atRest && (!entering || !rey.standHold)) return
  const origin = boardingFloor(car, terrain, 0, 0)
  if (!Number.isFinite(origin) || Math.abs(origin + car.restHeight()) > .18) return
  const x = Math.cos(EXIT_YAW) * .128, z = Math.sin(EXIT_YAW) * .128
  const left = entering ? boardingFloor(car, terrain, -1.11, -.155) : boardingFloor(car, terrain, EXIT_X - x, EXIT_Z + z)
  const right = entering ? boardingFloor(car, terrain, -1.12, .16) : boardingFloor(car, terrain, EXIT_X + x, EXIT_Z - z)
  if (!Number.isFinite(left + right) || Math.abs(left - right) > .09 || Math.abs(right - origin) > .15) return
  const ground = [left, right] as const
  const outlet = car.object.localToWorld(new T.Vector3(EXIT_X, (left + right) / 2, EXIT_Z))
  outlet.y += REY_REST_HEIGHT
  const f = new T.Vector3(-Math.sin(EXIT_YAW), 0, -Math.cos(EXIT_YAW)).applyQuaternion(car.object.quaternion)
  const heading = Math.atan2(-f.x, -f.z)
  const route: T.Vector3[] = []
  if (entering) {
    // The render pose may still be one interpolation behind a teleport.
    const start = car.object.worldToLocal(new T.Vector3().copy(pose.position))
    if (Math.hypot(start.x, start.z) > 3) return
    route.push(start)
    // Approach the driver's side around the nearer end, never through the tub.
    if (start.x > -.9) {
      const end = start.z < 0 ? -2.28 : 2.28
      if (Math.abs(start.z) < 2.1) route.push(new T.Vector3(1.32, 0, end))
      route.push(new T.Vector3(-1.34, 0, end))
    }
    route.push(new T.Vector3(-.997, .866 + (left + right) / 2, .013))
    const point = new T.Vector3()
    let previous = start.y - REY_REST_HEIGHT
    for (let i = 1; i < route.length; i++) {
      const a = route[i - 1], b = route[i]
      const count = Math.max(1, Math.ceil(Math.hypot(a.x - b.x, a.z - b.z) / .25))
      for (let j = 0; j <= count; j++) {
        point.lerpVectors(a, b, j / count)
        const y = boardingFloor(car, terrain, point.x, point.z)
        if (!Number.isFinite(y) || Math.abs(y - previous) > .16) return
        previous = y
      }
      if (i < route.length - 1) b.y = previous + REY_REST_HEIGHT
    }
  }
  const at = entering ? car.object.position.clone() : outlet
  const facing = entering ? car.object.quaternion.clone() : new T.Quaternion().setFromAxisAngle(T.Object3D.DEFAULT_UP, heading)
  return { entering, car, rey, entry, ground, at, facing, route }
}
