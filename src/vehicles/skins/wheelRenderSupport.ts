import { Matrix4, Object3D, Vector3 } from 'three/webgpu'
import { rigidCurve } from '../../../shared/previewParams'
import { copyCurveState, curveOffsetAt, rigidCurveMatrix } from '../../world/curve'

/** Solves the drawn hub height along its existing suspension axis against a sampled support plane. */
export class WheelRenderSupport {
  private readonly bend = new Vector3()
  private readonly drawnToLocal = new Matrix4()
  private readonly pivot = new Vector3()
  private readonly point = new Vector3()
  private readonly tangent = new Vector3()
  private readonly across = new Vector3()
  private readonly offset = new Vector3()
  readonly normal = new Vector3()

  setFrame(root: Object3D): void {
    root.updateWorldMatrix(true, false)
    copyCurveState(this.bend)
    if (!rigidCurve.value) this.bend.z = 0
    this.pivot.setFromMatrixPosition(root.matrixWorld)
    rigidCurveMatrix(this.bend, this.pivot, this.drawnToLocal)
      .multiply(root.matrixWorld).invert()
  }

  private toLocal(point: Vector3): Vector3 {
    curveOffsetAt(this.bend, point.x, point.y, point.z, this.offset)
    return point.add(this.offset).applyMatrix4(this.drawnToLocal)
  }

  setPlane(point: Vector3, normal: Vector3): boolean {
    // Use a symmetric sample to get the tangent of the rendered surface at the contact.
    this.tangent.set(normal.y, -normal.x, 0).normalize()
    this.across.crossVectors(normal, this.tangent)
    this.point.copy(point)
    this.point.addScaledVector(this.tangent, -.05)
    this.toLocal(this.point)
    this.tangent.multiplyScalar(.05).add(point)
    this.toLocal(this.tangent).sub(this.point)
    this.point.copy(point).addScaledVector(this.across, -.05)
    this.toLocal(this.point)
    this.across.multiplyScalar(.05).add(point)
    this.toLocal(this.across).sub(this.point)
    this.normal.crossVectors(this.tangent, this.across).normalize()
    this.toLocal(this.point.copy(point))
    // A wall or a nearly sideways suspension can't support articulation along this axis.
    return this.normal.y > .5
  }

  height(hub: Vector3, treadExtent: number): number {
    const n = this.normal, p = this.point
    if (!(n.y > 1e-4) || !Number.isFinite(treadExtent + hub.x + hub.y + hub.z)) return hub.y
    return p.y + (treadExtent + n.x * (p.x - hub.x) + n.z * (p.z - hub.z)) / n.y
  }
}
