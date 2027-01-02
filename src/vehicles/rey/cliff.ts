import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { RAPIER, WALKER_WALL_GROUPS } from '../../core/physics'
import type { RayCaster } from '../rayCast'
import { ContactIK } from './contactIK'
import type { ReyRig } from './ReyRig'
import { reyRunSpeed } from './params'

const { clamp } = MathUtils
const up = new Vector3(0, 1, 0)
const fixed = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.ONLY_FIXED
const toeUp = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2)
const fingersUp = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI)
const clearance = (y: number) => Math.max(.48, .43 + .56 * Math.abs(y))

class Contact {
  readonly point = new Vector3()
  readonly normal = new Vector3()
  lift = 0
  supported = false
  planted = false
  constructor(readonly side: number, readonly hand: boolean) {}
}

export class Cliff {
  mode: 'crawl' | 'rappel' | 'sprint' | undefined
  readonly normal = new Vector3()
  // Follow the actual support plane immediately for collision and kicks.
  // The visible frame takes several steps to catch up at a sharp corner.
  readonly support = new Vector3()
  readonly rise = new Vector3()
  readonly right = new Vector3()
  readonly face = new Vector3()
  readonly contacts = [new Contact(-1, false), new Contact(1, false), new Contact(-1, true), new Contact(1, true)]
  private readonly rayDir = new Vector3()
  private readonly origin = new Vector3()
  private readonly motion = new Vector3()
  private readonly centre = new Vector3()
  private readonly previousFace = new Vector3()
  private readonly edge = new Vector3()
  private readonly ik = new ContactIK()
  private readonly frame = new Matrix4()
  private readonly turn = new Quaternion()
  private readonly local = new Quaternion()
  private readonly target = new Vector3()
  private readonly pole = new Vector3()
  private phase = 0
  private burst = 0
  private effort = 0
  gap = 0

  constructor(private readonly world: RAPIER.World, private readonly ray: RayCaster) {}

  private cast(body: RAPIER.RigidBody, from: RAPIER.Vector, dir: Vector3, range: number) {
    return this.ray.cast(this.world, from, dir, range, true, fixed, WALKER_WALL_GROUPS, body)
  }

  headroom(body: RAPIER.RigidBody, p: RAPIER.Vector) {
    return this.cast(body, p, up, 3.5)?.timeOfImpact ?? Infinity
  }

  find(body: RAPIER.RigidBody, p: RAPIER.Vector, forward: Vector3, across: number, rope: boolean,
    along: number, dt: number, overhead = false) {
    const dir = this.rayDir, q = this.origin
    const attached = !!this.mode
    const plane = this.support
    const travel = this.motion.copy(this.rise).multiplyScalar(along).addScaledVector(this.right, across)
    const moving = attached && travel.lengthSq() > .01
    if (!attached) this.previousFace.set(0, 0, 0)
    const wrapping = this.previousFace.lengthSq() > 0
    // Probe in the direction of travel as well as into the rock. An upright
    // capsule meets a roof a whole half-cylinder earlier than a side wall.
    // Once selected, keep probing the new face even if input stops mid-turn.
    q.copy(p)
    let hit = null
    if (moving) travel.normalize().applyQuaternion(this.turn.setFromUnitVectors(this.normal, plane))
    if (moving && !wrapping) {
      // A tangent finds a square corner, a diagonal finds the next facet
      // on a curve before the end of the capsule catches it.
      for (let i = 0; i < 2; i++) {
        dir.copy(travel).addScaledVector(plane, -1.6 * i).normalize()
        const next = this.cast(body, q, dir, 1.55)
        if (next && next.timeOfImpact > .08 && next.normal.y <= .706 &&
          travel.dot(next.normal) < -.05 && plane.dot(next.normal) > -.15 &&
          -dir.dot(next.normal) * next.timeOfImpact < clearance(next.normal.y) + .18) {
          hit = next
          break
        }
      }
    }
    if (!hit) {
      if (attached) {
        dir.copy(plane).negate()
        // Probe from the end cap nearest the stone. A centre ray can
        // still see the previous facet after the head has rounded it.
        q.y -= .56 * clamp(plane.y * 6, -1, 1)
      } else dir.copy(overhead ? up : forward)
      hit = this.cast(body, q, dir, rope ? 1.5 : attached ? 1.32 : 1.09)
    }
    if (hit && wrapping) this.previousFace.set(0, 0, 0)
    if (!hit && attached && !wrapping) {
      // A diagonal approach can plant a palm on one face with the body
      // just beyond its edge. Track that hold along the ridge until the
      // player actually asks to round it.
      const back = this.target.subVectors(this.face, q).projectOnPlane(plane)
      if (back.lengthSq() < .49 && travel.dot(back.normalize()) >= -.55) {
        if (Math.abs(plane.y) < .01 && Math.hypot(back.x, back.z) > .3) back.setY(0).normalize()
        q.addScaledVector(back, .5)
        hit = this.cast(body, q, dir, 1.32)
        if (hit && plane.dot(hit.normal) < .85) hit = null
      }
    }
    if (!hit && attached) {
      // Outside a convex ridge the capsule can see neither face on a
      // perpendicular ray. Keep the selected side until the centre clears
      // the ridge or the player deliberately reverses. Verify real stone
      // every tick, including when input stops halfway around the edge.
      if (wrapping && travel.dot(this.previousFace) < .35) {
        const over = this.target.subVectors(p, this.edge).dot(this.previousFace)
        if (over > 1.18) return false
        q.copy(p).addScaledVector(this.previousFace, -over - .03).addScaledVector(plane, .3)
        dir.copy(plane).negate()
        hit = this.cast(body, q, dir, 1.62)
        if (!hit || plane.dot(hit.normal) < .85) return false
      } else {
        // Cast back across the leading edge from just inside the old
        // plane. Residual velocity can carry us across on the release tick.
        if (wrapping) travel.copy(this.previousFace)
        else if (!moving) travel.copy(body.linvel()).projectOnPlane(plane).normalize()
        const offset = this.target.subVectors(p, this.face).dot(plane)
        if (travel.lengthSq() < .5 || Math.abs(offset) > 1.32) return false
        q.copy(p).addScaledVector(plane, -offset - .03).addScaledVector(travel, .5)
        dir.copy(travel).negate()
        hit = this.cast(body, q, dir, 1.25)
        if (!hit || travel.dot(hit.normal) < .4 || Math.abs(plane.dot(hit.normal)) > .7) return false
        this.previousFace.copy(plane)
        this.edge.copy(this.face)
      }
    }
    if (!hit || hit.timeOfImpact < .08 || hit.normal.y > .706 ||
      (attached && plane.dot(hit.normal) < -.15) ||
      (!attached && dir.dot(hit.normal) > -.63)) return false
    this.face.copy(q).addScaledVector(dir, hit.timeOfImpact)
    plane.copy(hit.normal).normalize()
    this.gap = q.copy(p).sub(this.face).dot(plane)
    this.centre.copy(p)
    if (!attached && !rope) {
      // Leave knee obstacles and a jump to a thin lip to ordinary parkour.
      q.copy(this.face).addScaledVector(plane, .7)
      q.y += .82
      const high = this.cast(body, q, dir.copy(plane).negate(), 1.65)
      if (!high || high.timeOfImpact < .1 || high.normal.y > .71) return false
    }
    if (attached) {
      // Carry the basis by the shortest rotation. Crossing world up with
      // the normal loses both axes at the crown and flips them beyond it.
      const next = q.copy(this.normal).lerp(plane, 1 - Math.exp(-17 * dt)).normalize()
      this.right.applyQuaternion(this.turn.setFromUnitVectors(this.normal, next))
      this.normal.copy(next)
    } else {
      this.normal.copy(plane)
      // A direct grapple onto a level roof has no wall tangent yet.
      // Preserve the rider's heading instead of crossing parallel axes.
      if (overhead) this.right.set(-forward.z, 0, forward.x).projectOnPlane(plane).normalize()
      else this.right.crossVectors(up, plane).normalize()
    }
    this.rise.crossVectors(this.normal, this.right).normalize()
    this.right.crossVectors(this.rise, this.normal).normalize()
    return true
  }

  // A solid top and open headroom must both exist before the over step.
  lip(body: RAPIER.RigidBody, p: RAPIER.Vector) {
    if (this.support.y < -.15 || this.rise.y < .5) return false
    const dir = this.rayDir.copy(this.normal).setY(0).normalize().negate()
    // Sample the crest itself. Looking a full step inland can see a
    // lower deck behind a thin railing and start the mantle too soon.
    const q = this.origin.copy(this.face).addScaledVector(dir, .06)
    q.y = p.y + 1.5
    const top = this.cast(body, q, dir.copy(up).negate(), 1.9)
    if (!top || top.normal.y < .76 || top.timeOfImpact < .99) return false
    q.y -= top.timeOfImpact - .06
    if (this.cast(body, q, up, 2.1) || this.headroom(body, p) <= q.y + 2.1 - p.y) return false
    q.addScaledVector(this.normal, -.58)
    return !this.cast(body, q, up, 2.1)
  }

  drive(body: RAPIER.RigidBody, v: RAPIER.Vector, dt: number, forward: number, across: number,
    rope: boolean, out: Vector3, sprint = false) {
    const n = this.support
    if (!this.mode) {
      this.burst = !rope && Math.hypot(v.x, v.z) > 8 ? .5 : 0
      this.phase = this.effort = 0
      for (const c of this.contacts) c.planted = false
    }
    if (forward < .75 || rope) this.burst = 0
    this.mode = rope ? 'rappel' : forward >= .75 && (sprint || this.burst > 0) ? 'sprint' : 'crawl'
    const fast = this.mode === 'sprint'
    const scale = Math.max(1, Math.hypot(forward, across))
    const dir = this.motion.copy(this.rise).multiplyScalar(forward).addScaledVector(this.right, across).divideScalar(scale)
    dir.applyQuaternion(this.turn.setFromUnitVectors(this.normal, n))
    // Carry a running approach up the first wall. Settle into sustained
    // pulls at a pace both hands can actually follow.
    const rate = reyRunSpeed.value * (rope ? .46 : this.burst > 0 ? .87 : fast ? .36 : .18)
    this.burst = Math.max(0, this.burst - dt)
    out.copy(v).projectOnPlane(n).lerp(dir.multiplyScalar(rate), Math.min(1, dt * (rope ? 10 : 21)))
    const speed = out.length()
    this.effort = Math.min(1, speed / (reyRunSpeed.value * .18))
    const span = rope ? .12 : fast ? .445 : .31
    // A plant covers twice the reach. Fast entries bound between grips
    // instead of spinning the limbs faster than the sustained sprint.
    const cycle = rope ? 1.6 : Math.max(span * 4, speed / 2.65)
    this.phase = (this.phase + dt * speed / cycle) % 1
    const bound = Math.sin(this.phase * Math.PI * 2) ** 2 * this.effort
    const gap = Math.max(clearance(n.y), rope ? .73 + .085 * bound : 0)
    dir.copy(out).normalize()
    out.addScaledVector(n, clamp((gap - this.gap) * 18, -5, 8))
    this.centre.addScaledVector(out, dt)
    const stance = rope ? .5 : 2 * span / cycle
    for (const c of this.contacts) {
      if (c.hand && rope) {
        c.supported = c.planted = false
        continue
      }
      const t = (this.phase + (c.hand === (c.side > 0) ? .5 : 0)) % 1
      const swing = Math.max(0, (t - stance) / (1 - stance))
      const stride = t < stance ? 1 - 2 * t / stance : -Math.cos(Math.PI * swing)
      c.lift = speed < .04 ? 0 : (fast ? .155 : .105) * Math.sin(Math.PI * swing) * this.effort
      // Keep the diagonal pair fixed in world space through the pull.
      // Release stale holds after a turn, a reversal or a world wrap.
      const q = this.origin.copy(this.centre).addScaledVector(this.right, c.side * (c.hand ? .30 : .21))
        .addScaledVector(this.rise, c.hand ? .455 : rope ? -.2 : -.35)
        .addScaledVector(dir, stride * span * this.effort)
      const plant = !rope && (t < stance || speed < .04)
      if (plant && c.planted && c.normal.dot(n) > .9 &&
        this.target.subVectors(q, c.point).projectOnPlane(n).lengthSq() < .08) continue
      c.planted = c.supported = false
      const ray = this.rayDir.copy(n).negate()
      let hit = this.cast(body, q, ray, 1.6)
      if (!hit || hit.timeOfImpact < .08) {
        // A reach through an inside corner may start inside the other
        // wall. Cast from the open capsule toward the intended hold.
        ray.subVectors(q, this.centre).addScaledVector(n, -this.gap).normalize()
        q.copy(this.centre)
        hit = this.cast(body, q, ray, 1.6)
      }
      if (!hit) {
        // At the outside corner reach just past the ridge, keeping the
        // hand or foot's position along the common edge.
        q.copy(this.face).addScaledVector(n, .5)
        this.target.copy(this.rise).multiplyScalar(c.hand ? .455 : -.35).addScaledVector(dir, stride * span * this.effort)
          .projectOnPlane(n)
        if (this.previousFace.lengthSq() > 0) this.target.projectOnPlane(this.previousFace)
        q.add(this.target)
        hit = this.cast(body, q, ray.copy(n).negate(), 1.1)
      }
      if (!hit || hit.timeOfImpact < .08 || this.normal.dot(hit.normal) < -.1) continue
      c.point.copy(q).addScaledVector(ray, hit.timeOfImpact)
      c.normal.copy(hit.normal).normalize()
      c.supported = true
      c.planted = plant
    }
  }

  pose(rig: ReyRig, anchor?: Vector3) {
    const { pelvis, torso, head } = rig
    const rappel = this.mode === 'rappel'
    const sprint = this.mode === 'sprint'
    const frame = this.turn.setFromRotationMatrix(this.frame.makeBasis(this.right, this.rise, this.normal))
    // Offset the skeleton from the upright collider so the limbs can
    // reach the surface even where a lower cap touches an inclined wall.
    const inv = rig.object.getWorldQuaternion(this.local).invert()
    pelvis.quaternion.copy(inv).multiply(frame)
    const angle = this.phase * Math.PI * 2
    const lead = -Math.cos(angle) * this.effort
    const pull = Math.sin(angle) ** 2 * this.effort
    const depth = rappel ? .735 : .36 - (sprint ? .065 : .045) * pull
    const align = Math.max(0, this.normal.dot(this.support))
    const gap = this.target.subVectors(rig.object.getWorldPosition(this.origin), this.face).dot(this.support)
    pelvis.position.copy(this.support).multiplyScalar((depth - gap) * align ** 3)
      .addScaledVector(this.right, rappel ? 0 : -.035 * Math.sin(angle) * this.effort)
      .addScaledVector(this.rise, -.04 + (rappel ? 0 : .028 * pull)).applyQuaternion(inv)
    torso.rotation.set(rappel ? .64 : -.14 - .09 * pull, rappel ? 0 : .12 * lead,
      (rappel ? .06 : sprint ? .22 : .16) * lead)
    head.rotation.set(rappel ? -.32 : .28, 0, 0)
    for (const c of this.contacts) {
      const side = c.side
      if (c.hand && rappel) {
        const arm = side < 0 ? rig.leftArm : rig.rightArm
        if (anchor && side > 0) rig.getGrappleMuzzleWorld(this.target, anchor)
        else {
          arm.shoulder.rotation.set(.37, 0, side * .42)
          arm.elbow.rotation.set(.92, 0, 0)
        }
        continue
      }
      if (!c.supported) continue
      const point = this.target.copy(c.point).addScaledVector(c.normal, (c.hand ? .055 : .116) + c.lift)
      const pole = this.pole.set(side * .95, c.hand ? -.55 : .72, .14)
      const { hip, knee, ankle } = side < 0 ? rig.leftLeg : rig.rightLeg
      const { shoulder, elbow, wrist } = side < 0 ? rig.leftArm : rig.rightArm
      const end = c.hand ? wrist : ankle, hinge = c.hand ? elbow : knee
      this.ik.solve(c.hand ? shoulder : hip, hinge, point, pole, end.position.length())
      const normal = this.local.setFromUnitVectors(this.normal, c.normal).multiply(frame)
      end.quaternion.copy(hinge.getWorldQuaternion(this.turnScratch).invert()).multiply(normal)
        .multiply(c.hand ? fingersUp : toeUp)
    }
  }
  private readonly turnScratch = new Quaternion()
}
