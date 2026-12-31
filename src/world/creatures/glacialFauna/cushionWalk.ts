import * as T from 'three/webgpu'
import { camps, deliveries, type HearthDelivery } from '../../npcContact'
import { keepsake } from '../keepsakes'
import { padTurn } from '../rig'
import type { Resident } from './residents'
import { solsticeCushion } from './solsticeCushion'
import { Greeting } from './yetiGreeting'
import { hold } from './yetiHands'
import { atFire, type YetiGathering } from './yetiLife'
import type { YetiSkeleton } from './yetiSkeleton'

const { smoothstep, lerp } = T.MathUtils
const at = new T.Vector3(), pole = new T.Vector3(), normal = new T.Vector3()
const turn = new T.Quaternion()
const helpers = [8, 9, 7]

/** Borrow a free aisle walker. The existing foot planner also takes it
 * home after the guest has been given room to step onto the cushion. */
export class CushionWalk {
  private readonly wool = keepsake('solstice cushion', solsticeCushion)
  readonly mesh = this.wool.mesh
  private request?: HearthDelivery
  private walk?: Greeting
  private started = 0
  private lower = 0
  private grip = 0
  private readonly seat = new T.Vector3()

  constructor(private readonly scene: T.Object3D, group: T.Group, private readonly site: YetiGathering,
    private readonly family: Resident[], private readonly harp?: number) {
    this.mesh.visible = false
    group.add(this.mesh)
    camps.add(scene)
  }

  update(time: number, dx: number, dz: number) {
    const request = deliveries.get(this.scene)
    if (this.request !== request || (request?.stage === 'requested' && this.walk)) {
      if (this.walk) this.walk.leaving = time
      this.walk = undefined
      this.request = request
      this.started = time
      this.mesh.visible = false
      this.lower = this.grip = 0
    }
    if (!request) return
    if (request.stage === 'unavailable') {
      if (this.walk && this.walk.leaving === Infinity) this.walk.leaving = time
      this.mesh.visible = false
      this.grip = 0
      return
    }
    this.seat.copy(request.seat)
    this.seat.x -= dx
    this.seat.z -= dz
    if (request.stage === 'requested') {
      for (const i of helpers) {
        const one = this.family[i]
        if (!one || i === this.harp || one.trip || one.pending || one.yielding) continue
        const g = one.greeting
        if (g ? g.delivering || g.stage === 'return' || g.stage === 'sit' :
          !atFire(this.site, i, one.pose.x, one.pose.z) || one.pose.rest < .95) continue
        // Joining the fire ends the greeting. With a musician away, the lead
        // can be the only adult in the front row. Let them carry and free
        // the other greeting mark, which can overlap the lowering stance.
        for (const other of this.family) {
          const friend = other.greeting
          if (friend && friend !== g && !friend.delivering) friend.leaving = Math.min(friend.leaving, time)
        }
        const a = this.site.approach
        const side = (one.pose.x - this.seat.x) * a.z - (one.pose.z - this.seat.z) * a.x > 0 ? 1 : -1
        this.walk = one.greeting = g ?? new Greeting(one, side, time, this.site)
        this.walk.deliver(this.seat.x, this.seat.z, side, time)
        request.stage = 'carry'
        break
      }
      if (!this.walk && time - this.started > 2) request.stage = 'unavailable'
    }
    const walk = this.walk
    if (!walk) return
    if (request.stage === 'clear') {
      this.mesh.position.copy(request.seat)
      return
    }
    if (walk.one.greeting !== walk || time - this.started > 22 || time < this.started) {
      walk.leaving = time
      request.stage = 'unavailable'
      this.grip = 0
      this.mesh.visible = false
      return
    }
    const age = time - this.started
    const landed = walk.stage === 'welcome'
    const end = landed ? time - walk.since : 0
    this.lower = smoothstep(end, .12, 1.38)
    this.grip = smoothstep(age, 0, .69) * (1 - smoothstep(end, 1.4, 2.04))
    this.mesh.visible = true
    if (landed) {
      request.stage = end < 1.38 ? 'lower' : 'placed'
      if (end > 2.08) {
        walk.leaving = time
        request.stage = 'clear'
      }
    }
    const p = walk.one.pose
    const ground = walk.one.ground(p.x, p.z)
    const scale = walk.one.member.spec.scale
    const carry = lerp(.18, 1.14, smoothstep(age, .22, 1.54))
    // Leave room for the sash behind the .71 m rim, even at full stride.
    this.mesh.position.set(p.x + dx + p.hx * 1.23, ground + scale * (carry + .032 * Math.sin(2 * Math.PI * p.stride)),
      p.z + dz + p.hz * 1.23).lerp(request.seat, this.lower)
  }

  bend(one: Resident, b: YetiSkeleton) {
    if (!this.grip || one !== this.walk?.one) return
    const crouch = this.lower * this.grip
    b.pelvis.position.y -= .64 * crouch
    b.lumbar.rotation.z -= .45 * crouch
    b.skull.rotation.z -= .24 * crouch
  }

  hands(one: Resident, b: YetiSkeleton, dx: number, dz: number) {
    if (!this.grip || one !== this.walk?.one) return
    for (let i = 0; i < 2; i++) {
      const arm = b.arms[i], s = arm.s
      at.copy(this.mesh.position)
      at.x -= dx
      at.z -= dz
      b.root.worldToLocal(at)
      // Cup the rear quarters during the walk and slide around the sides
      // as the weight transfers to the snow.
      at.x -= .2 * (1 - this.lower) / b.root.scale.x
      at.z += s * (.62 + .02 * this.lower) / b.root.scale.x
      at.y += .075 / b.root.scale.x
      padTurn(pole.set(-1, 0, 0), normal.set(0, .74, -s), turn)
      hold(b, arm, at, turn, pole.set(-.34, -.65, s), this.grip, -s * Math.PI / 2)
      arm.fingers.rotation.z = lerp(arm.fingers.rotation.z, .44, this.grip)
    }
  }

  dispose() {
    camps.delete(this.scene)
    this.mesh.removeFromParent()
    this.wool.dispose()
  }
}
