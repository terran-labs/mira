/**
 * World arch (#993): the other players of the far world, while the far view covers the screen.
 *
 * A driver let go behind the picture is in the new room already, and the picture has nobody in it. So a
 * remote vehicle that arrives meanwhile is parked, neither drawn nor solid (net/arrivals.ts), until the
 * world is shown. It then comes into sight with the world as the picture dissolves. It has been
 * there all along, so there is no arrival cloud. It may also be where the driver is: until it is clear of
 * them it passes through every vehicle, and only then is it as solid as any other.
 */
import { GROUP_PASSING, GROUP_TERRAIN, groups, type RAPIER } from '../../core/physics'

/** A vehicle nobody can touch: it still stands on the ground, but it is no vehicle to another, nor to a wheel that feels for one. */
const PASSING = groups(GROUP_PASSING, GROUP_TERRAIN)
/** Seconds after the world is shown in which a vehicle simply comes into sight with it. Later ones arrive as in any room. */
const WITH_THE_WORLD = 0.6

export interface PassingVehicle {
  readonly body: Pick<RAPIER.RigidBody, 'translation' | 'numColliders' | 'collider' | 'isValid' | 'isEnabled'>
  readonly zorb: { readonly active: boolean; readonly radius: number }
  hullPlanRadius(): number
}

export class UnseenCars {
  /** Keep the picture's promise after it lifts. Some vehicles still await their own bodies. */
  private until: Promise<void> | null = null
  private lift: (() => void) | null = null
  private shownAt = -Infinity
  /** Those shown and not clear of the driver yet, with what each of their colliders touched before. */
  private readonly passing = new Map<PassingVehicle, Map<RAPIER.Collider, number>>()

  /** `driver`: the player's own vehicle. `now`: seconds. */
  constructor(private readonly driver: () => PassingVehicle | undefined, private readonly now: () => number = () => performance.now() / 1000) {}

  /** The picture covers the screen and hides who is there (true), or the world is shown (false). */
  cover(on: boolean): void {
    if (on === (this.lift !== null)) return
    if (on) {
      this.until = new Promise<void>(resolve => { this.lift = resolve })
    } else {
      this.lift!()
      this.lift = null
      this.shownAt = this.now()
    }
  }

  /** A remote vehicle has come: what it waits for before it is shown, or null when nothing hides it. */
  wait(): Promise<void> | null {
    return this.lift ? this.until : null
  }

  /**
   * A remote vehicle is shown now. One that waited passes through the others until it is clear of the driver.
   * The queue keeps the original promise through a change of vehicle and drops it when the player leaves.
   * True when the vehicle comes into sight with the world, without an arrival of its own.
   */
  shown(vehicle: PassingVehicle, turn: Promise<void> | null): boolean {
    if (!turn || turn !== this.until) return false
    this.passing.set(vehicle, new Map())
    this.pass(vehicle)
    return this.now() - this.shownAt < WITH_THE_WORLD
  }

  /** Before each physics step. */
  fixedUpdate(): void {
    const driver = this.passing.size > 0 ? this.driver() : undefined
    for (const [vehicle, was] of this.passing) {
      if (!vehicle.body.isValid()) this.passing.delete(vehicle)
      // One that has left the room meanwhile may be kept, parked, for the next to use.
      else if (vehicle.body.isEnabled() && driver && !clear(vehicle, driver)) this.pass(vehicle)
      else {
        for (const [collider, touches] of was) if (collider.isValid()) collider.setCollisionGroups(touches)
        this.passing.delete(vehicle)
      }
    }
  }

  /** Every collider it has, those made since the last step included: a Zorb may have opened round it. */
  private pass(vehicle: PassingVehicle): void {
    const was = this.passing.get(vehicle)!
    for (let i = 0; i < vehicle.body.numColliders(); i++) {
      const collider = vehicle.body.collider(i)
      if (was.has(collider)) continue
      was.set(collider, collider.collisionGroups())
      collider.setCollisionGroups(PASSING)
    }
  }
}

/** True when neither can be touching the other, however they are turned. */
function clear(a: PassingVehicle, b: PassingVehicle): boolean {
  const p = a.body.translation(), q = b.body.translation()
  return Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z) > reach(a) + reach(b) + 1
}

/** A hull is longer than the circle of its size. */
const reach = (v: PassingVehicle): number => Math.max(v.hullPlanRadius() * 1.6, v.zorb.active ? v.zorb.radius : 0)
