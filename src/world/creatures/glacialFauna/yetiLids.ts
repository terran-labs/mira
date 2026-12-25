/** Open the eyes in the face itself. The last row of the upper lid and
 * the first row of the cheek meet at rest, with a small overlap in depth.
 * Only the upper edge turns about the cornea. Both corners stay sewn. */
import * as THREE from 'three/webgpu'
import { grip, restOf, type Hold } from '../worldFauna/skin'
import { mix, smooth } from '../worldFauna/sculpt'
import type { YetiSkeleton } from './yetiSkeleton'

export function shapeLids(g: THREE.BufferGeometry, b: YetiSkeleton, skin: Hold,
  face: THREE.Color, light: THREE.Color) {
  const { position, color, skinWeight, skinIndex, normal } = g.attributes
  const cheek = normal.clone()
  const index = g.index!
  const { bones } = skin
  const rest = restOf(b.skull, skin.root)
  const shares = new Map<THREE.Object3D, number>()
  const indices4: number[] = [], weights4: number[] = []
  // Both near meshes have 10 landmarks and two sections per interval. The seam is at
  // the centre of the nose. Spend most of each half on the visible face.
  const pitch = position.count / 19, half = (pitch-1)/2
  if (!Number.isInteger(half) || half < 10) throw Error('The eyelid needs the front rows of the face')
  const steps = half > 16 ? 12 : 6
  const start = half > 16 ? 2 : 1, end = start + steps
  const e = b.eye, radius = b.radius
  const edge = 6, lining = edge + 1
  const indices: number[] = []
  for (let i = 0; i < index.count; i += 3) {
    const first = index.getX(i)
    const k = first % pitch
    const col = Math.min(k, pitch - 2 - k)
    if (Math.floor(first / pitch) === lining && col >= start && col < end) continue
    indices.push(first, index.getX(i+1), index.getX(i+2))
  }
  g.setIndex(indices)

  // Across the closed eye the lash line bows down. The short row just
  // above it follows the lash. Each higher row gives more to the skull.
  const rise = [1.5, 1.13, .81, .115, 0, 0, 0, -.49, -.91, -1.38]
  const follow = [0, .17, .48, .97, 1, 1]
  const p = new THREE.Vector3(), to = new THREE.Vector3()
  // Keep the same angle at each station all the way to the jaw. Moving
  // just the rows by the eyes pulls the temples into a point below them.
  const rim = end + (steps === 12 ? 3 : 1)
  const eyeWidth = .96*e
  const outer = Math.asin((.143 + eyeWidth)/.316)
  for (let row = 0; row < position.count/pitch; row++) {
    const center = row*pitch, v = row-2
    const width = position.getZ(center + half/2)
    const x = position.getX(center), y = position.getY(center)
    const dx = (x-position.getX(center+half))*.5, dy = (y-position.getY(center+half))*.5
    for (const s of [-1, 1]) for (let k = 0; k <= half; k++) {
      const i = center + (s > 0 ? k : 2*half-k)
      const phase = THREE.MathUtils.clamp((k-start)/steps, 0, 1)
      const u = -Math.cos(Math.PI*phase)
      const z = (.143 + eyeWidth*u) * Math.min(1, k/start)
      const angle = k <= end ? Math.asin(z/.316) : k <= rim
        ? THREE.MathUtils.lerp(outer, Math.PI/2, (k-end)/(rim-end))
        : Math.PI/2 * (1 + (k-rim)/(half-rim))
      const front = Math.cos(angle)
      // Sample the uncut cheek at this longitude. Recomputing normals
      // along the slit leaves two vertical highlights at the corners.
      const station = angle * half / Math.PI
      const j = Math.min(half-1, Math.floor(station))
      const a = center + (s > 0 ? j : 2*half-j)
      p.fromBufferAttribute(cheek,a).lerp(to.fromBufferAttribute(cheek,a+s),station-j).normalize()
      normal.setXYZ(i,p.x,p.y,p.z)
      const height = y + dy*(front-1)
      p.set(x + dx*(front-1), height, s*width*Math.sin(angle))
      let move = 0, slide = 0
      if (v >= 0 && v < rise.length && k <= end) {
        const arc = 1 - u*u
        const lash = -.085 - .44*arc
        const offset = e * (rise[v] + lash * (1 - smooth(Math.abs(rise[v]), 0, 1.4)))
        const depth = .306 - radius + Math.sqrt(Math.max(0, radius**2 - offset**2 - (eyeWidth*u)**2))
        const corner = Math.sqrt(arc) * (.88 + .12*arc)
        const t = Math.min(1, k/start) * smooth(row,2,4) * (1-smooth(row,9,11))
        p.lerp(to.set(depth, -.028 + offset, s*z), t)
        if (row === edge) p.x += .001 * corner
        // Turn the skin in behind the lash to meet the side of the
        // cornea. Otherwise an oblique view sees pale fur through the slit.
        if (row === lining) {
          const fold = smooth(arc, 0, .22)
          p.x = THREE.MathUtils.lerp(p.x, .244, fold)
          p.z -= s*u*e*.14*fold
        }
        if (row === lining+1) {
          p.y += e * .042 * corner
          p.x -= .002 * corner
        }
        move = row <= lining ? follow[v]*corner*t : 0
        slide = (t-move) * (1-smooth(Math.abs(rise[v]), .58, 1.37))
      }
      position.setXYZ(i,p.x,p.y,p.z)
      shares.clear()
      skin.weigh(to.copy(p).applyMatrix4(rest), 1-move-slide, shares)
      if (move) shares.set(b.lids, move)
      if (slide) shares.set(b.gaze, slide)
      indices4.length = weights4.length = 0
      grip(shares, bones, indices4, weights4)
      skinIndex.setXYZW(i, indices4[0], indices4[1], indices4[2], indices4[3])
      skinWeight.setXYZW(i, weights4[0], weights4[1], weights4[2], weights4[3])
      const tone = smooth(front,-.08,.87)*(.42+.5*(1-smooth(height,-.18,.03))+.12*Math.sin(angle))
      const lash = row === edge || row === lining ? Math.sqrt(1-u*u) : 0
      const shade = mix(face, light, tone).multiplyScalar(1.34 * (1 - .55*lash))
      color.setXYZ(i, shade.r, shade.g, shade.b)
    }
  }
}
