import { MathUtils, Matrix4, Quaternion, Vector3 } from 'three/webgpu'
import { RAPIER, WALKER_WALL_GROUPS } from '../../core/physics'
import type { RayCaster } from '../rayCast'
import { ContactIK } from './contactIK'
import type { ReyRig } from './ReyRig'
import { reyRunSpeed } from './params'

const { clamp } = MathUtils
const up = new Vector3(0, 1, 0)
export const clingReach = 1.09
const fixed = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.ONLY_FIXED
const toeUp = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI / 2)
const fingersUp = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), Math.PI)

class Contact {
  readonly point = new Vector3()
  readonly normal = new Vector3()
  lift = 0
  supported = false
  constructor(readonly side: number, readonly hand: boolean) {}
}

export class Cliff {
  mode: 'crawl' | 'rappel' | 'sprint' | undefined
  readonly normal = new Vector3()
  readonly rise = new Vector3()
  readonly right = new Vector3()
  readonly face = new Vector3()
  readonly contacts = [new Contact(-1, false), new Contact(1, false), new Contact(-1, true), new Contact(1, true)]
  private readonly rayDir = new Vector3()
  private readonly origin = new Vector3()
  private readonly motion = new Vector3()
  private readonly ik = new ContactIK()
  private readonly frame = new Matrix4()
  private readonly turn = new Quaternion()
  private readonly local = new Quaternion()
  private readonly target = new Vector3()
  private readonly pole = new Vector3()
  private phase = 0
  private weightShift = 0
  private brace = 0
  private lean = 0
  private sprint = 0
  gap = 0

  constructor(private readonly world: RAPIER.World, private readonly ray: RayCaster) {}

  private cast(body: RAPIER.RigidBody, from: RAPIER.Vector, dir: Vector3, range: number) {
    return this.ray.cast(this.world, from, dir, range, true, fixed, WALKER_WALL_GROUPS, body)
  }

  // The capsule stays upright. Measure perpendicular clearance, including
  // the lower hemisphere on a sloping face, instead of steering into rock.
  find(body: RAPIER.RigidBody, p: RAPIER.Vector, forward: Vector3, across: number, rope: boolean, anchorNormal?: Vector3) {
    const dir = this.rayDir, q = this.origin
    const attached = !!this.mode
    if (anchorNormal) dir.copy(anchorNormal).negate()
    else if (attached) dir.copy(this.normal).negate()
    else dir.copy(forward)
    const reach = rope ? 1.5 : clingReach
    let hit = this.cast(body, p, dir, reach)
    if (attached && !anchorNormal && Math.abs(across) > .1 && this.normal.y >= -.15) {
      // Look ahead for an inside corner. At a convex edge reach from
      // beyond the shoulder so the ray can meet the adjoining face.
      const sign = Math.sign(across)
      const inside = this.cast(body, p, this.motion.copy(this.right).multiplyScalar(sign), .58)
      if (inside && Math.abs(inside.normal.y) < .68) dir.copy(this.motion)
      else if (!hit) {
        q.copy(p).addScaledVector(this.right, sign * .42)
        dir.addScaledVector(this.right, -sign * .42).normalize()
        hit = this.cast(body, q, dir, 1.55)
        if (!hit || hit.timeOfImpact < .1 || Math.abs(hit.normal.y) > .7) return false
        this.face.copy(q).addScaledVector(dir, hit.timeOfImpact)
        this.normal.lerp(hit.normal, .36).normalize()
        this.gap = q.copy(p).sub(this.face).dot(this.normal)
        this.right.crossVectors(up, this.normal).normalize()
        this.rise.crossVectors(this.normal, this.right)
        return true
      }
      hit = this.cast(body, p, dir, reach)
    }
    if (!hit || hit.timeOfImpact < .08 || hit.normal.y > .706 ||
      (hit.normal.y < -.15 && !anchorNormal && !(attached && this.normal.y < -.15)) ||
      (!attached && dir.dot(hit.normal) > -.63)) return false
    this.face.copy(p).addScaledVector(dir, hit.timeOfImpact)
    const raw = this.motion.copy(hit.normal).normalize()
    this.gap = q.copy(p).sub(this.face).dot(raw)
    if (!attached && !rope) {
      // Leave knee obstacles and a jump to a thin lip to ordinary parkour.
      q.copy(this.face).addScaledVector(raw, .7)
      q.y += .82
      const high = this.cast(body, q, dir.copy(raw).negate(), 1.65)
      if (!high || high.timeOfImpact < .1 || high.normal.y > .71) return false
    }
    if (attached && !anchorNormal && raw.dot(this.normal) > -.1) this.normal.lerp(raw, .42).normalize()
    else this.normal.copy(raw)
    // At a ceiling world up cannot define a tangent. Keep the heading
    // from the catch for as long as the underside supports the climber.
    if (this.normal.y < -.999) {
      if (!attached || anchorNormal) this.right.crossVectors(forward, up)
      this.right.projectOnPlane(this.normal).normalize()
    } else this.right.crossVectors(up, this.normal).normalize()
    this.rise.crossVectors(this.normal, this.right)
    return true
  }

  // A solid top and open headroom must both exist before the over step.
  lip(body: RAPIER.RigidBody, p: RAPIER.Vector) {
    if (this.normal.y < -.15) return false
    const dir = this.rayDir.copy(this.normal).setY(0).normalize().negate()
    const q = this.origin.copy(this.face).addScaledVector(dir, .64)
    q.y = p.y + 1.5
    const top = this.cast(body, q, dir.copy(up).negate(), 1.9)
    if (!top || top.normal.y < .76 || top.timeOfImpact < .99) return false
    q.y -= top.timeOfImpact - .06
    return !this.cast(body, q, up, 2.1) && !this.cast(body, p, up, 1.85)
  }

  drive(body: RAPIER.RigidBody, v: RAPIER.Vector, dt: number, forward: number, across: number,
    rope: boolean, out: Vector3, approach = 0) {
    const n = this.normal, speed = Math.hypot(v.x, v.z)
    if (!this.mode) {
      this.sprint = !rope && speed > 8 ? 1 : 0
      this.phase = 0
    }
    if (forward < .75) this.sprint = 0
    else if (!rope) this.sprint = Math.min(1, this.sprint + dt * .67)
    this.mode = rope ? 'rappel' : this.sprint >= 1 ? 'sprint' : 'crawl'
    const scale = Math.max(1, Math.hypot(forward, across))
    const dir = this.motion.copy(this.rise).multiplyScalar(forward).addScaledVector(this.right, across).divideScalar(scale)
    // Close the gap before the hands land, leaving a little speed to
    // finish the last step instead of stopping just shy of the trigger.
    const lean = this.lean = rope ? 1 - approach : 0
    const rate = reyRunSpeed.value * (rope ? .18 + .28 * lean : this.mode === 'sprint' ? .87 : .18)
    out.copy(v).projectOnPlane(n).lerp(dir.multiplyScalar(rate), Math.min(1, dt * (rope ? 10 : 21)))
    const lateral = rope ? Math.abs(out.dot(this.right)) / Math.max(rate, out.length()) : 0
    const span = rope ? .12 + .16 * lateral : .17
    const effort = Math.min(1, (rope ? out : dir).length() / rate)
    const cycle = rope ? .96 + .64 * lateral : this.mode === 'sprint' ? 2 : .68
    this.phase = (this.phase + dt * rate * effort / cycle) % 1
    const bound = Math.sin(this.phase * Math.PI * 2) ** 2 * effort
    this.weightShift = -.065 * Math.sin(this.phase * Math.PI * 2) * lateral
    this.brace = lateral
    const clearance = Math.max(.43 + .56 * Math.abs(n.y), .48 + (.25 + .085 * bound) * lean)
    if (rope) dir.copy(out).normalize().multiplyScalar(effort * rate)
    out.addScaledVector(n, clamp((clearance - this.gap) * 18, -5, 8))
    // Sample each sole and palm independently. The planted half cycle
    // travels backwards at gait speed. Opposite hand and boot recover together.
    for (const c of this.contacts) {
      c.supported = false
      if (c.hand && this.mode !== 'crawl') continue
      const t = (this.phase + (c.hand === (c.side > 0) ? .5 : 0)) % 1
      // During a lateral plant, travel back exactly as far as the body
      // travels forward. Both feet recover during the airborne part.
      const stance = rope ? 2 * span / cycle : .5
      const swing = Math.max(0, (t - stance) / (1 - stance))
      const stride = t < stance ? 1 - 2 * t / stance : -Math.cos(Math.PI * swing)
      c.lift = .085 * Math.sin(Math.PI * swing) * effort
      const q = this.origin.copy(this.face).addScaledVector(this.right, c.side * (c.hand ? .34 : .21 + .045 * lateral))
        .addScaledVector(this.rise, c.hand ? .62 : -.49 + .29 * lean)
        .addScaledVector(dir, stride * span / rate).addScaledVector(n, .84)
      const hit = this.cast(body, q, this.rayDir.copy(n).negate(), 1.3)
      if (!hit || hit.timeOfImpact < .1 || n.dot(hit.normal) < .45) continue
      c.point.copy(q).addScaledVector(n, -hit.timeOfImpact)
      c.normal.copy(hit.normal).normalize()
      c.supported = true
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
    // Leave enough leg length for the wide step. The shoulders lean out
    // independently of the hips so the boot soles can stay on the rock.
    const hips = sprint ? .47 : .39 + (.39 - .115 * this.brace) * this.lean
    pelvis.position.copy(this.normal).multiplyScalar(hips - this.gap)
      .addScaledVector(this.rise, -.04).addScaledVector(this.right, this.weightShift).applyQuaternion(inv)
    torso.rotation.set(sprint ? -.22 : -.1 + 1.06 * this.lean, 0, -.06 * Math.sin(this.phase * Math.PI * 2))
    head.rotation.set(.28 - .85 * this.lean, 0, 0)
    for (const c of this.contacts) {
      const side = c.side
      if (c.hand && (rappel || sprint)) {
        const arm = side < 0 ? rig.leftArm : rig.rightArm
        if (rappel && anchor && side > 0) rig.getGrappleMuzzleWorld(this.target, anchor)
        else {
          arm.shoulder.rotation.set(rappel ? -.55 : side * Math.sin(this.phase * Math.PI * 2), 0, side * .42)
          arm.elbow.rotation.set(rappel ? .62 : 1.35, 0, 0)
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
