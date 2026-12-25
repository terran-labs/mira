/** Open the eyes in the face itself. The last row of the upper lid and
 * the first row of the cheek meet at rest, with a small overlap in depth.
 * Only the upper edge turns about the cornea. Both corners stay sewn. */
import * as THREE from 'three/webgpu'
import { mix, smooth } from '../worldFauna/sculpt'
import type { YetiSkeleton } from './yetiSkeleton'

export function shapeLids(g: THREE.BufferGeometry, b: YetiSkeleton, bones: readonly THREE.Object3D[],
  face: THREE.Color, light: THREE.Color) {
  const { position, color, skinWeight, skinIndex } = g.attributes
  const index = g.index!
  const skull = bones.indexOf(b.skull), lids = bones.indexOf(b.lids), gaze = bones.indexOf(b.gaze)
  // Both near meshes have 10 landmarks and two sections per interval. The seam is at
  // the centre of the nose. Spend most of each half on the visible face.
  const pitch = position.count / 19, half = (pitch-1)/2
  if (!Number.isInteger(half) || half < 10) throw Error('The eyelid needs the front rows of the face')
  const steps = half > 16 ? 12 : 6
  const start = half > 16 ? 2 : 1, end = start + steps
  const e = b.eye, radius = b.radius
  const edge = 7
  const indices: number[] = []
  for (let i = 0; i < index.count; i += 3) {
    const first = index.getX(i)
    const k = first % pitch
    const col = Math.min(k, pitch - 2 - k)
    if (Math.floor(first / pitch) === edge && col >= start && col < end) continue
    indices.push(first, index.getX(i+1), index.getX(i+2))
  }
  g.setIndex(indices)

  // Across the closed eye the lash line bows down. The short row just
  // above it follows the lash. Each higher row gives more to the skull.
  const rise = [1.5, 1.13, .8, .38, .05, 0, 0, -.49, -.91, -1.38]
  const follow = [0, .17, .48, .815, 1, 1]
  const p = new THREE.Vector3(), to = new THREE.Vector3()
  for (let row = 2; row <= 11; row++) {
    const v = row-2, upper = row <= edge
    const center = row*pitch
    // Put the displaced columns back around the temple. The seam
    // through the bridge of the nose keeps its original contour.
    const temple = center + Math.round(half*.5)
    const width = position.getZ(temple), sideX = position.getX(temple)
    const y = position.getY(center), x = position.getX(center)
    const blend = row === 2 || row === 11 ? .5 : 1
    for (const s of [-1, 1]) for (let k = 0; k <= half; k++) {
      const i = center + (s > 0 ? k : 2*half-k)
      p.fromBufferAttribute(position, i)
      if (k > end) {
        const a = (k-end-1) / (half-end-1) * Math.PI/2
        p.lerp(to.set(sideX-(x-sideX)*Math.sin(a), y, s*width*Math.cos(a)), blend)
      } else {
        const u = Math.max(-1, 2*(k-start)/steps - 1)
        const z = .143 + e*u
        const arc = 1 - u*u
        const lash = -.085 - .44*arc
        const dy = e * (rise[v] + lash * (1 - smooth(Math.abs(rise[v]), 0, 1.4)))
        const depth = .306 - radius + Math.sqrt(Math.max(0, radius**2 - dy**2 - (z-.143)**2))
        const corner = smooth(arc, 0, .78)
        const t = Math.min(1, k/start) * blend
        p.z = s * z * Math.min(1, k/start)
        p.y = y + t * (-.028 + dy - y)
        p.x += t * (depth - p.x + (row === edge ? .001 * corner : 0))
        // The lower lash follows the gaze but never opens with the upper
        // one. At the corners both lips of the slit have identical weights.
        if (row === edge+1) {
          p.y += e * .042 * corner
          p.x -= .002 * corner
        }
        const move = upper ? follow[v]*corner : 0
        const slide = t * (1-move) * (1-smooth(Math.abs(rise[v]), .58, 1.37))
        if (t > 0 && row < 11) {
          skinIndex.setXYZW(i, skull, lids, gaze, 0)
          skinWeight.setXYZW(i, 1-move-slide, move, slide, 0)
        }
      }
      position.setXYZ(i,p.x,p.y,p.z)
      const front = smooth(p.x, sideX-.02, sideX+.104)
      const tone = front*(.42+.5*(1-smooth(p.y,-.18,.03))+.12*Math.abs(p.z)/.316)
      const lash = row === edge && k > start && k < end
      const shade = mix(face, light, tone).multiplyScalar(1.34 * (lash ? .54 : 1))
      color.setXYZ(i, shade.r, shade.g, shade.b)
    }
  }
  g.computeVertexNormals()
  const normal = g.attributes.normal
  for (let i = 0; i < position.count; i += pitch) {
    const j = i + pitch-1
    p.fromBufferAttribute(normal, i).add(to.fromBufferAttribute(normal, j)).normalize()
    normal.setXYZ(i, p.x, p.y, p.z)
    normal.setXYZ(j, p.x, p.y, p.z)
  }
}
