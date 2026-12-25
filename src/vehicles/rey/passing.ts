import { Vector3, type Object3D } from 'three/webgpu'
import { wrapDelta } from '../../../shared/wrap'
import { reyPassPause, reyPassRange } from './params'

type Rider = { readonly id: string; readonly object: Object3D }
type Visit = { tick: number; ahead: number; spent: boolean }

export const PASS_HEAD_LIMIT = 107 * Math.PI / 180
export const PASS_CHEST_LIMIT = 21 * Math.PI / 180
const rearLimit = Math.tan(PASS_HEAD_LIMIT - Math.PI / 2)
const samplesPerSecond = 8

/** One crossing per visit. Sample the drawn riders on room time, including
 * replicas whose physics bodies can be sleeping. Nobody sends a gaze packet. */
export class ReyPassing {
  private visits = new WeakMap<Rider, Visit>()
  private tick = -Infinity
  private started = -Infinity
  private following?: Rider
  private readonly forward = new Vector3()
  private readonly right = new Vector3()
  private readonly glance = { direction: new Vector3(), age: 0 }

  reset(): void {
    this.tick = this.started = -Infinity
    this.following = undefined
    this.visits = new WeakMap()
  }

  noticed(rider: Rider, now: number): boolean {
    const visit = this.visits.get(rider)
    return !!visit?.spent && now * samplesPerSecond - visit.tick < 3
  }

  /** A scheduled glance at the same rider already counted as this visit. */
  notice(rider: Rider): void {
    const visit = this.visits.get(rider)
    if (visit) visit.spent = true
  }

  update(owner: Rider, riders: Iterable<Rider>, wrap: number, now: number) {
    const tick = Math.floor(now * samplesPerSecond)
    if (tick < this.tick) this.reset()
    if (tick !== this.tick) {
      this.tick = tick
      const { position, quaternion, parent } = owner.object
      const front = this.forward.set(0, 0, -1).applyQuaternion(quaternion)
      const right = this.right.set(1, 0, 0).applyQuaternion(quaternion)
      const range2 = reyPassRange.value ** 2
      let nearest = Infinity
      let chosen: Rider | undefined
      for (const rider of riders) {
        if (rider === owner || !rider.object.visible || rider.object.parent !== parent) continue
        const q = rider.object.position
        const x = wrap > 0 ? wrapDelta(position.x, q.x, wrap) : q.x - position.x
        const z = wrap > 0 ? wrapDelta(position.z, q.z, wrap) : q.z - position.z
        const y = q.y - position.y
        const d = x * x + y * y + z * z
        if (!(d > 0 && d < range2)) continue
        const ahead = front.x * x + front.z * z
        const visit = this.visits.get(rider)
        if (!visit || tick - visit.tick > 2) {
          this.visits.set(rider, { tick, ahead, spent: false })
          continue
        }
        const crossing = !visit.spent && visit.ahead > 0 && ahead <= 0
        visit.tick = tick
        visit.ahead = ahead
        const side = x * right.x + z * right.z
        if (rider === this.following && now - this.started < 1) {
          const direction = this.glance.direction
          if (direction.x * side > 0 && ahead <= 0) {
            direction.set(side, y, Math.min(-ahead, Math.abs(side) * rearLimit))
          } else this.following = undefined
        }
        if (!crossing) continue
        visit.spent = true
        if (now - this.started < reyPassPause.value || d > nearest || (d === nearest && chosen && rider.id >= chosen.id)) continue
        if (Math.abs(side) < .01) continue
        nearest = d
        chosen = rider
        // Remember the last reachable bearing on this shoulder. Following
        // atan2 all the way around the back would turn his head through his nose.
        this.glance.direction.set(side, y, Math.min(-ahead, Math.abs(side) * rearLimit))
      }
      if (chosen) {
        this.started = tick / samplesPerSecond
        this.following = chosen
      } else if (now - this.started > 1) this.following = undefined
    }
    this.glance.age = now - this.started
    return this.glance.age < reyPassPause.value ? this.glance : undefined
  }
}
