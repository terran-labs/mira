import { Quaternion, Vector3 } from 'three/webgpu'
import { GROUP_BASE_GUARD, GROUP_TERRAIN, GROUP_WALKER, groups, RAPIER } from '../../core/physics'
import type { RayCaster } from '../rayCast'
import type { Cliff } from './cliff'

const fixed = RAPIER.QueryFilterFlags.ONLY_FIXED | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
export const gripGroups = groups(GROUP_WALKER, GROUP_TERRAIN | GROUP_BASE_GUARD)
const up = new Vector3(0, 1, 0)
const down = new Vector3(0, -1, 0)
const reach = 1.55
const capHeight = .56

/** The capsule stays upright while the grip frame rotates beneath it. */
export class Underside {
  active = false
  private readonly probe = new Vector3()
  private readonly radial = new Vector3()
  private readonly turn = new Quaternion()

  constructor(private readonly world: RAPIER.World, private readonly ray: RayCaster) {}

  catch(body: RAPIER.RigidBody, p: RAPIER.Vector, anchor: Vector3, heading: Vector3, cliff: Cliff) {
    if (anchor.y <= p.y || anchor.distanceToSquared(p) > reach ** 2) return false
    const hit = this.ray.cast(this.world, p, up, reach, true, fixed, gripGroups, body)
    if (!hit || hit.normal.y > -.5 || Math.abs(p.y + hit.timeOfImpact - anchor.y) > .2) return false
    cliff.normal.copy(hit.normal).normalize()
    cliff.rise.copy(heading).projectOnPlane(cliff.normal).normalize()
    cliff.right.crossVectors(cliff.rise, cliff.normal)
    this.active = this.follow(body, p, cliff)
    return this.active
  }

  follow(body: RAPIER.RigidBody, p: RAPIER.Vector, cliff: Cliff) {
    // At a convex lip a ray along the old normal misses. The closest
    // point to the upper cap traces an arc continuously onto the bevel.
    // Once above the rim, use the straight part of the capsule instead.
    const q = this.probe.copy(p)
    q.y += capHeight
    const closest = this.world.projectPoint(q, false, fixed, gripGroups, undefined, body)
    if (!closest) return false
    q.y = Math.max(p.y, Math.min(q.y, closest.point.y))
    const n = this.radial.subVectors(q, closest.point)
    const gap = n.length()
    // Retain the full catch range as the winch hands off to the grip.
    if (gap < .08 || gap > reach - capHeight) return false
    n.divideScalar(gap)
    if (n.y > .45 || n.dot(cliff.normal) < .35) return false
    // Transport the input axes through vertical. World up crossed with
    // the ceiling normal would erase both directions of movement.
    cliff.right.applyQuaternion(this.turn.setFromUnitVectors(cliff.normal, n))
    cliff.normal.copy(n)
    cliff.rise.crossVectors(n, cliff.right).normalize()
    cliff.gap = gap + (p.y - q.y) * n.y
    cliff.face.copy(p).addScaledVector(n, -cliff.gap)
    return true
  }

  canCross(body: RAPIER.RigidBody, p: RAPIER.Vector, cliff: Cliff, inward: Vector3) {
    // Test just inside the outside face. Probing further in sees the
    // lower deck and starts the over step while the rail is still ahead.
    if (Math.abs(cliff.normal.y) > .15) return false
    const q = this.probe.copy(p).addScaledVector(inward, cliff.gap + .12)
    q.y += .65
    const crown = this.ray.cast(this.world, q, down, .9, true, fixed, gripGroups, body)
    if (!crown || crown.normal.y < .76 || crown.timeOfImpact < .53) return false
    return !this.ray.cast(this.world, q, up, 2, true, fixed, gripGroups, body) &&
      !this.ray.cast(this.world, p, up, 2.6, true, fixed, gripGroups, body)
  }
}
