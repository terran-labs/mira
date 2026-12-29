import * as T from 'three/webgpu'
import type { AddForm, Surface } from './sculptForms'
import { frontPatch } from './sculptGeometry'

const { smoothstep, lerp, clamp } = T.MathUtils
const radius = .061
const centreDepth = .046
const sides = 20
const dome = (x: number, y: number) => Math.sqrt(Math.max(0, radius * radius - x * x - y * y)) - centreDepth
const zero = () => 0

/** Eye space has the same handedness as the head. The cornea faces local -Z. */
function socket(side: number) {
  return new T.Matrix4().makeRotationFromEuler(new T.Euler(.34, -side * .46, 0, 'YXZ'))
    .setPosition(side * .084, .262, -.098)
}

/** Sink the facial loft behind the globe, with a soft transition into the cheek and nasal bridge. */
export function carveSockets(geometry: T.BufferGeometry): void {
  const p = geometry.attributes.position
  const local = new T.Vector3()
  for (const side of [-1, 1]) {
    const frame = socket(side), inverse = frame.clone().invert()
    for (let i = 0; i < p.count; i++) {
      if (p.getX(i) * side <= 0 || p.getZ(i) > 0) continue
      local.fromBufferAttribute(p, i).applyMatrix4(inverse)
      const r = Math.hypot(local.x, local.y * 1.05)
      if (r >= .077 || local.z > .056) continue
      const cheek = smoothstep(-local.y, .019, .05)
      const brow = smoothstep(local.y, .022, .05)
      const ridge = (.005 * cheek + .014 * brow) * (1 - smoothstep(r, .053, .077))
      local.z = lerp(.034 - .038 * (r / .06) ** 2, local.z - ridge, smoothstep(r, .038, .064))
      local.applyMatrix4(frame)
      p.setXYZ(i, local.x, local.y, local.z)
    }
  }
  // Keep the loft's smooth tangent across the buried join. The exposed
  // edge and the eyelid use the same outward normal field.
  const n = new T.Vector3()
  for (const side of [-1, 1]) {
    const frame = socket(side), inverse = frame.clone().invert()
    for (let i = 0; i < p.count; i++) {
      local.fromBufferAttribute(p, i).applyMatrix4(inverse)
      const r = Math.hypot(local.x, local.y)
      if (r > .085 || Math.abs(local.z) > .05) continue
      n.fromBufferAttribute(geometry.attributes.normal, i)
      n.lerp(orbitNormal(local).transformDirection(frame), 1 - smoothstep(r, .059, .085)).normalize()
      geometry.attributes.normal.setXYZ(i, n.x, n.y, n.z)
    }
  }
}

function orbitNormal(v: T.Vector3): T.Vector3 {
  return v.set(v.x * 10, .1 + Math.max(0, v.y) * 11, -1).normalize()
}

type Ring = readonly [number, number, number]
type Span = { offset: number; geometry: T.BufferGeometry; frame: T.Matrix4; side: number; fixed?: number }

/** Both eyes stay in the head draw. Only the lids and the optical surfaces move.
 * The sclera shares its inner edge with the iris, so looking sideways cannot
 * open a crack. The stationary glints sit just above the polished surface. */
export class ReyEyes {
  private readonly lids: Span[] = []
  private readonly optics: Span[] = []
  private readonly point = new T.Vector3()
  private readonly normal = new T.Vector3()
  private blink = -1
  private gaze = 0
  private elevation = 0
  private depth = 1

  constructor(private readonly offset: () => number) {}

  build(add: AddForm, side: number): void {
    const frame = socket(side)
    const ring = (surface: Surface, rows: Ring[], shade?: (i: number) => Surface) => {
      const geometry = frontPatch([0, 0], rows, zero, sides)
      const p = geometry.attributes.position
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), y = p.getY(i)
        p.setZ(i, p.getZ(i) - dome(x, y))
      }
      this.optics.push({ offset: this.offset(), geometry, frame, side, fixed: surface === 'sclera' ? sides : 0 })
      add(surface, geometry.clone().applyMatrix4(frame), undefined, shade)
    }
    // The leading edge of the upper lid travels farther than the lower.
    const lid = frontPatch([0, 0], Array(7).fill([1, 1, 0]), zero, sides)
    this.shapeLid(lid, 0, side)
    this.lids.push({ offset: this.offset(), geometry: lid, frame, side })
    add('skin', lid.clone().applyMatrix4(frame))
    ring('sclera', [[.049, .046, 0], [.033, .033, 0]])
    ring('irisRim', [[.033, .033, 0], [.030, .030, .0006]])
    ring('iris', [[.030, .030, .0006], [.024, .025, .0007], [.017, .021, .0004]],
      i => i < sides ? 'irisRim' : 'iris')
    ring('pupil', [[.017, .021, .0004], [.012, .014, .0008], [0, 0, .001]])
    for (const [x, y, size] of [[.009, .013, .005], [-.009, -.010, .002]]) {
      const glint = frontPatch([x, y], [[size, size, .0013], [0, 0, .0018]], (u, v) => -dome(u, v), 8)
      add('sclera', glint.applyMatrix4(frame))
    }
  }

  private shapeLid(g: T.BufferGeometry, blink: number, side: number): void {
    const p = g.attributes.position
    for (let i = 0; i < sides; i++) {
      const angle = i * 2 * Math.PI / sides, c = Math.cos(angle), s = Math.sin(angle)
      const arch = Math.max(s, 0)
      const seam = -.008 * s * s + .003 * side * c
      const lip = lerp((s > 0 ? .038 : .031) * s + .003 * side * c, seam, blink)
      const x = .042 * c
      // Bury the outside loop. Roll the brow over its crease, then follow the
      // sphere until the wet inner edge dips back underneath it.
      p.setXYZ(i, .077 * c, .070 * s, .032)
      p.setXYZ(sides + i, .056 * c, .053 * s, -.006 - .014 * arch)
      p.setXYZ(2 * sides + i, .050 * c, .046 * s, -.005 - .007 * arch)
      for (let row = 3; row < 7; row++) {
        const u = row === 3 ? .28 : row === 4 ? .68 : row === 5 ? .95 : 1
        const px = lerp(.050 * c, x, u)
        const py = lerp(.046 * s, lip, u)
        const roll = row === 6 ? .0028 : row === 5 ? .005 : .007
        p.setXYZ(row * sides + i, px, py, -dome(px, py) - roll)
      }
    }
    g.computeVertexNormals()
    for (let i = 0; i < 2 * sides; i++) {
      const n = orbitNormal(this.normal.fromBufferAttribute(p, i))
      g.attributes.normal.setXYZ(i, n.x, n.y, n.z)
    }
  }

  update(head: T.BufferGeometry, blink: number, gaze: number, depth: number, elevation = 0): void {
    blink = Number.isFinite(blink) ? clamp(blink, 0, 1) : 0
    gaze = Number.isFinite(gaze) ? clamp(gaze, -1, 1) : 0
    elevation = Number.isFinite(elevation) ? clamp(elevation, -1, 1) : 0
    if (blink === this.blink && gaze === this.gaze && elevation === this.elevation && depth === this.depth) return
    const { position, normal } = head.attributes
    const first = this.blink < 0
    const write = (span: Span, lid: boolean) => {
      const attributes = span.geometry.attributes
      const dx = .0065 * gaze - .009 * span.side
      for (let i = 0; i < attributes.position.count; i++) {
        const v = this.point.fromBufferAttribute(attributes.position, i)
        const n = this.normal
        if (lid) n.fromBufferAttribute(attributes.normal, i)
        else {
          if (i >= (span.fixed ?? 0)) {
            const lift = v.z + dome(v.x, v.y)
            v.x += dx
            v.y += .005 * elevation - .002
            v.z = lift - dome(v.x, v.y)
          }
          n.set(v.x, v.y, v.z - centreDepth)
        }
        v.applyMatrix4(span.frame)
        n.transformDirection(span.frame)
        n.z /= depth
        n.normalize()
        position.setXYZ(span.offset + i, v.x, v.y, v.z * depth)
        normal.setXYZ(span.offset + i, n.x, n.y, n.z)
      }
    }
    if (blink !== this.blink || depth !== this.depth) for (const lid of this.lids) {
      this.shapeLid(lid.geometry, blink, lid.side)
      write(lid, true)
    }
    if (first || gaze !== this.gaze || elevation !== this.elevation || depth !== this.depth) for (const span of this.optics) write(span, false)
    position.needsUpdate = normal.needsUpdate = true
    this.blink = blink
    this.gaze = gaze
    this.elevation = elevation
    this.depth = depth
  }
}
