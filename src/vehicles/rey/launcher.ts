import * as T from 'three/webgpu'
import { PALM, RAKE } from './axialGrapple'

export const WRIST_Y = -.236

/** Wrap the existing skinned pads, preserving vertex order from the open hand.
 * The support rail is straight. Only the dominant fingers follow the rake. */
export function heldDigit(open: T.BufferGeometry, finger: number, side: number): T.BufferGeometry {
  const grip = open.clone()
  const profile = [0, .008, .012, .012, .012, .013, .010, 0]
  const angle = [3.19, 2.87, 2.42, 1.84, 1.02, .33, .03, -.14]
  const sides = grip.attributes.position.count / profile.length
  for (let row = 0; row < angle.length; row++) {
    for (let j = 0; j < sides; j++) {
      const a = j * 2 * Math.PI / sides
      const r = .028 + profile[row] * Math.sin(a)
      grip.attributes.position.setXYZ(row * sides + j,
        finger * .025 + profile[row] * Math.cos(a),
        -r * Math.sin(angle[row]), r * Math.cos(angle[row]))
    }
  }
  grip.computeVertexNormals()
  return grip.rotateZ(side > 0 ? RAKE : 0).translate(0, WRIST_Y + PALM.y, PALM.z)
}
