import * as T from 'three/webgpu'

const DOWN = new T.Vector3(0, -1, 0)

/** Project a pole into the hinge plane, including the straight-on case. */
export function projectPole(bend: T.Vector3, axis: T.Vector3): void {
  bend.addScaledVector(axis, -bend.dot(axis))
  if (bend.lengthSq() < 1e-8) {
    if (Math.abs(axis.x) < .9) bend.set(1, 0, 0)
    else bend.set(0, 0, -1)
    bend.addScaledVector(axis, -bend.dot(axis))
  }
  bend.normalize()
}

/** Aim a pair of bones at a contact with the elbow/knee bending toward the supplied pole. */
export class ContactIK {
  private readonly direction = new T.Vector3()
  private readonly bend = new T.Vector3()
  private readonly upper = new T.Vector3()
  private readonly lower = new T.Vector3()
  private readonly inverse = new T.Quaternion()

  solve(first: T.Group, second: T.Group, target: T.Vector3, pole: T.Vector3, lowerLength: number): void {
    first.parent!.worldToLocal(this.direction.copy(target)).sub(first.position)
    const upperLength = second.position.length()
    const reach = T.MathUtils.clamp(this.direction.length(), .02, upperLength + lowerLength - .001)
    if (this.direction.lengthSq() < 1e-8) this.direction.copy(DOWN)
    else this.direction.normalize()
    projectPole(this.bend.copy(pole), this.direction)
    const along = (reach * reach + upperLength * upperLength - lowerLength * lowerLength) / (2 * reach)
    this.upper.copy(this.direction).multiplyScalar(along)
      .addScaledVector(this.bend, Math.sqrt(Math.max(0, upperLength * upperLength - along * along)))
    this.lower.copy(this.direction).multiplyScalar(reach).sub(this.upper)
    first.quaternion.setFromUnitVectors(DOWN, this.upper.normalize())
    this.lower.applyQuaternion(this.inverse.copy(first.quaternion).invert())
    second.quaternion.setFromUnitVectors(DOWN, this.lower.normalize())
  }
}
