import * as T from 'three/webgpu'

/** One clock per local rider. A resident lends its shoulder only while drawn. */
const residents = new WeakMap<T.Object3D, Set<ContactPartner>>()
const approaches = new WeakMap<T.Object3D, T.Object3D>()
const riders = new WeakMap<T.Object3D, NpcContact>()
export interface ContactPartner {
  root: T.Object3D
  shoulder: T.Object3D
  reach: number
  contact?: NpcContact
  welcome?: 'walking' | 'ready'
  seated?: boolean
}

export function registerPartner(scene: T.Object3D, partner: ContactPartner) {
  let all = residents.get(scene)
  if (!all) residents.set(scene, all = new Set())
  all.add(partner)
  return () => {
    approaches.delete(partner.root)
    partner.contact?.end()
    all.delete(partner)
  }
}

/** The aisle walker keeps the invitation even when a child comes closer. */
export function greeter(scene: T.Object3D | null, x: number, z: number) {
  const all = scene && residents.get(scene)
  if (all) for (const p of all) {
    if (p.welcome && p.root.visible && p.root.parent?.visible &&
      (x - p.root.position.x) ** 2 + (z - p.root.position.z) ** 2 < 15 ** 2) return p
  }
}

export function partnerAt(scene: T.Object3D | null, at: T.Vector3) {
  const all = scene && residents.get(scene)
  if (!all) return
  let nearest: ContactPartner | undefined, d2 = .4 ** 2
  for (const partner of all) {
    const root = partner.root
    if (!root.visible || !root.parent?.visible) continue
    const d = (root.position.x - at.x) ** 2 + (root.position.z - at.z) ** 2
    if (d < d2) { d2 = d; nearest = partner }
  }
  return nearest
}

/** Only the invited pedestrian may approach inside the broad vehicle shield.
 * The coat and the rider's capsule must still clear each other. */
export function greetingClearance(resident: T.Object3D, rig: T.Object3D, speedSq: number, distanceSq: number, coat: number) {
  return !!rig && approaches.get(resident) === rig && speedSq < 2.2 ** 2 && distanceSq > (coat + .36) ** 2
}

export function riderContact(rig: T.Object3D) { return riders.get(rig) }

export const CUSHION_TOP = .355
export interface HearthDelivery {
  readonly seat: T.Vector3
  stage: 'requested' | 'carry' | 'lower' | 'placed' | 'clear' | 'unavailable'
}
export const camps = new WeakSet<T.Object3D>()
export const deliveries = new WeakMap<T.Object3D, HearthDelivery>()

export const STRIKE = .46
const RECOIL = 1.15
const HUG_START = .62
export const REUNION_END = 3.85
const smooth = T.MathUtils.smoothstep
export class NpcContact {
  readonly meetPoint = new T.Vector3()
  readonly meetNormal = new T.Vector3()
  readonly rider = new T.Vector3()
  private readonly shoulder = new T.Vector3()
  private readonly other = new T.Vector3()
  private readonly axis = new T.Vector3()
  private visitorAt?: T.Object3D
  private rig?: T.Object3D
  partner?: ContactPartner
  elapsed = 0
  clapped = false
  skipHighFive = false
  get contactSeconds() { return this.elapsed - (this.skipHighFive ? HUG_START : 0) }
  get embraces() { return (this.skipHighFive || this.clapped) && this.partner && !this.partner.seated && this.partner.reach >= .95 }
  get duration() { return this.embraces ? REUNION_END : RECOIL }
  get phase() { return this.elapsed / this.duration }
  get weight() { return this.skipHighFive ? 0 : smooth(this.elapsed, 0, .27) * (1 - smooth(this.elapsed, .62, RECOIL)) }
  get hug() {
    return this.embraces ? smooth(this.elapsed, HUG_START, 1.31) * (1 - smooth(this.elapsed, 3.16, REUNION_END)) : 0
  }
  get lift() {
    return this.embraces ? .42 * smooth(this.elapsed, 1.31, 1.66) * (1 - smooth(this.elapsed, 2.86, 3.16)) : 0
  }
  // Close the last part of the gap in the render pose. Keep the pedestrian
  // capsule grounded so input can interrupt the gesture at any time.
  readonly embrace = new T.Vector3()
  get hop() { return this.skipHighFive ? 0 : .14 * smooth(this.elapsed, .32, STRIKE) * (1 - smooth(this.elapsed, .5, .73)) }
  get nod() { return .19 * Math.sin(Math.PI * smooth(this.elapsed, .63, 1.06)) }
  get pullback() {
    const strike = T.MathUtils.clamp((this.elapsed - .32) / .14, 0, 1)
    return .26 * (1 - strike ** 3) + .06 * Math.sin(Math.PI * smooth(this.elapsed, .52, .68))
      + .18 * smooth(this.elapsed, .6, .94)
  }

  approach(rig?: T.Object3D, partner?: ContactPartner) {
    if (this.visitorAt === partner?.root) return
    if (this.visitorAt) approaches.delete(this.visitorAt)
    this.visitorAt = rig && partner?.root
    if (rig && this.visitorAt) approaches.set(this.visitorAt, rig)
  }

  begin(rig: T.Object3D, partner: ContactPartner, skipHighFive = false) {
    this.end()
    this.approach(rig, partner)
    this.rig = rig
    riders.set(rig, this)
    this.partner = partner
    partner.contact = this
    this.skipHighFive = skipHighFive
    this.elapsed = skipHighFive ? HUG_START : 0
    this.clapped = false
  }

  end() {
    this.approach()
    if (this.rig) riders.delete(this.rig)
    if (this.partner) this.partner.contact = undefined
    this.partner = this.rig = undefined
  }

  /** Project a point in front of the rider's raised shoulder into both
   * arms' reach. Averaging the two right shoulders draws the larger hand
   * across the rider's face. Offsets run from wrist to upright palm pad. */
  step(dt: number, shoulder: T.Object3D) {
    const p = this.partner
    if (!p || !this.rig) return
    this.elapsed = Math.min(this.duration, this.elapsed + dt)
    this.rig.getWorldPosition(this.rider)
    p.root.getWorldPosition(this.other)
    const n = this.meetNormal.subVectors(this.other, this.rider)
    n.y = 0
    if (!p.root.visible || this.elapsed >= this.duration || n.lengthSq() > 2.1 ** 2 || n.lengthSq() < .01) {
      this.end()
      return
    }
    const gap = n.length()
    n.normalize()
    this.embrace.copy(n).multiplyScalar(this.hug * Math.max(0, gap - .90))
    // Put Rey's cheek beside the muzzle, leaving the scarf and chin free.
    this.embrace.x -= n.z * .155 * this.hug
    this.embrace.z += n.x * .155 * this.hug
    this.embrace.y = this.lift
    if (this.skipHighFive || this.elapsed >= RECOIL) return
    const a = shoulder.getWorldPosition(this.shoulder).addScaledVector(n, .029)
    const b = p.shoulder.getWorldPosition(this.other).addScaledVector(n, -.101 * p.reach / 1.19)
    a.y += .027
    b.y += .126 * p.reach / 1.19
    const m = this.meetPoint.copy(a).addScaledVector(n, .4)
    m.y = Math.min(a.y + .27, b.y + .12)
    // Alternating projections leave flex in the elbow through recoil.
    for (let i = 0; i < 5; i++) {
      this.axis.subVectors(m, b).clampLength(0, p.reach * .97)
      m.copy(b).add(this.axis)
      this.axis.subVectors(m, a).clampLength(0, .47)
      m.copy(a).add(this.axis)
    }
  }
}
