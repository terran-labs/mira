import * as T from 'three/webgpu'
import { exhaleBubbles } from '../../world/water/bubbles'
import { mergeStatic } from '../skins/mergeStatic'
import { setRole } from '../skins/showroom'
import { reyFaceDepth } from './params'
import type { ReyPoseInput, ReyRig } from './ReyRig'

const dock = new T.Vector3(-.177, .048, -.079)
const clipped = new T.Quaternion().setFromEuler(new T.Euler(0, .94, Math.PI / 2))
const { smoothstep } = T.MathUtils

/** Two short ceramic cartridges, a dark bite valve and a brass spring clip.
 * The bite valve faces +Z. The unit travels as a single opaque draw. */
export class Rebreather {
  readonly object = new T.Group()
  readonly light = setRole(new T.MeshStandardMaterial({ color: 0x49e6ff, emissive: 0x49e6ff, emissiveIntensity: 1.7 }), 'glow')
  private readonly mouth = new T.Vector3()
  private readonly orientation = new T.Quaternion()
  private readonly outlet = new T.Vector3()
  private travel = 0
  get mouthBlend(): number { return smoothstep(this.travel, .19, .82) }
  private puff = 0
  get seated(): boolean { return this.travel >= .82 }

  constructor(pelvis: T.Group) {
    const body = this.object
    body.name = 'rey-rebreather'
    body.userData.hideInRide = true
    const ceramic = setRole(new T.MeshStandardMaterial({ color: 0xf2e5cf, roughness: .3 }), 'trim')
    const brass = setRole(new T.MeshStandardMaterial({ color: 0xd79c4d, metalness: .76, roughness: .28 }), 'trim')
    const rubber = setRole(new T.MeshStandardMaterial({ color: 0x152233 }), 'frame')
    const part = (g: T.BufferGeometry, mat: T.Material, x: number, y: number, z: number) => {
      const mesh = new T.Mesh(g, mat)
      mesh.position.set(x, y, z)
      body.add(mesh)
      return mesh
    }
    for (const side of [-1, 1]) {
      const barrel = (x: number, length: number, r0: number, r1: number, mat: T.Material) =>
        part(new T.CylinderGeometry(r1, r0, length, 10), mat, x * side, 0, 0).rotation.z = -side * Math.PI / 2
      barrel(.043, .042, .023, .03, rubber)
      barrel(.069, .04, .031, .029, ceramic)
      barrel(.048, .008, .032, .032, brass)
      barrel(.09, .009, .029, .022, brass)
      barrel(.096, .005, .021, .016, rubber)
    }
    part(new T.SphereGeometry(1, 10, 6), rubber, 0, 0, 0).scale.set(.046, .029, .034)
    part(new T.SphereGeometry(1, 8, 4), rubber, 0, .006, .035).scale.set(.036, .012, .022)
    part(new T.BoxGeometry(.045, .017, .015), brass, 0, 0, -.03)
    part(new T.BoxGeometry(.032, .009, .005), this.light, 0, 0, -.039)
    mergeStatic(body)
    body.position.copy(dock)
    body.quaternion.copy(clipped)
    pelvis.add(body)
  }

  /** Return the left hand's grip weight. The first and last portions of
   * the reach leave the prop fixed, even when reversing mid-gesture. */
  update(p: ReyPoseInput, rig: ReyRig): number {
    const dt = Number.isFinite(p.dt) ? T.MathUtils.clamp(p.dt, 0, .1) : 0
    const depth = p.waterDepth ?? 0
    const need = p.swimming && (p.diving || depth > .62)
    const pre = p.rebreatherBlend ?? 0
    const target = need ? 1 : Number.isFinite(pre) ? T.MathUtils.clamp(pre, 0, 1) : 0
    this.travel = p.reset ? target : this.travel + T.MathUtils.clamp(target - this.travel, -dt / .62, dt / .62)
    if (!this.object.visible) return 0
    const t = this.mouthBlend
    const bow = 4 * t * (1 - t)
    const { head, torso } = rig
    // Both anchors in pelvis space, following the actual animated jaw.
    this.mouth.set(0, .159, -.178 * reyFaceDepth.value - .048)
      .applyQuaternion(head.quaternion).add(head.position)
      .applyQuaternion(torso.quaternion).add(torso.position)
    this.orientation.multiplyQuaternions(torso.quaternion, head.quaternion)
    const unit = this.object
    unit.position.copy(dock).lerp(this.mouth, t)
    unit.position.x -= .098 * bow
    unit.position.z -= .148 * bow
    unit.quaternion.copy(clipped).slerp(this.orientation, t)
    if (this.seated && depth > 0) {
      this.puff -= dt
      if (this.puff <= 0) {
        const tip = unit.localToWorld(this.outlet.set(.099, 0, 0))
        if (tip.y + .04 < rig.object.getWorldPosition(this.mouth).y + depth) {
          exhaleBubbles(tip.x, tip.y, tip.z, 3)
          this.puff = 1.24
        }
      }
    } else this.puff = 0
    return smoothstep(this.travel, 0, .19) * (1 - smoothstep(this.travel, .82, 1))
  }

  dispose(): void {
    this.object.traverse(part => {
      if (part instanceof T.Mesh) { part.geometry.dispose(); part.material.dispose() }
    })
    this.object.removeFromParent()
  }
}
