import * as T from 'three/webgpu'
import { bindPackedSources, sharedPaletteMaterial } from '../../vehicles/skins/sharedPlain'

export type Detail = 'near' | 'middle' | 'far'
export type Point = [number, number, number]
type Section = [radius: number, height: number]
export const tau = 2 * Math.PI

function finish(color: number, roughness: number, metalness: number, emissive = 0, emissiveIntensity = 1) {
  return new T.MeshStandardMaterial({ color, roughness, metalness, emissive, emissiveIntensity })
}

// Uniform data for the existing fleet palette. Each rigid assembly takes one draw.
const paints = {
  steel: finish(0xd3d9dd, .29, .78),
  satin: finish(0xb5bcc4, .34, .72),
  tile: finish(0x252830, .81, .07),
  coal: finish(0x161c24, .75, .08),
  iron: finish(0x4d5a68, .51, .56),
  frame: finish(0x87939c, .42, .51),
  enamel: finish(0xeee9db, .4, .22),
  copper: finish(0xe07537, .39, .49),
  window: finish(0x163343, .16, .57, 0x092433),
  warm: finish(0xffd9a0, .35, .12, 0xffb764, 3),
  ice: finish(0xb6f4ff, .29, .1, 0x76eaff, 3),
}
type Paint = keyof typeof paints
const slots = Object.keys(paints) as Paint[]
const palette = Object.values(paints)
const cube = new T.BoxGeometry()
const up = new T.Vector3(0, 1, 0)

/** Metres. Shared normals along turned surfaces, hard edges between cut faces. */
export class Metalwork {
  private positions: number[] = []
  private normals: number[] = []
  private indices: number[] = []
  private surface: number[] = []

  private vertex(p: T.Vector3, n: T.Vector3, paint: Paint) {
    this.positions.push(p.x, p.y, p.z)
    this.normals.push(n.x, n.y, n.z)
    this.surface.push(slots.indexOf(paint))
  }

  private append(g: T.BufferGeometry, paint: Paint, transform: T.Matrix4) {
    const base = this.surface.length
    const normal = new T.Matrix3().getNormalMatrix(transform)
    const p = new T.Vector3(), n = new T.Vector3()
    const pos = g.getAttribute('position'), norm = g.getAttribute('normal')
    for (let i = 0; i < pos.count; i++) {
      this.vertex(p.fromBufferAttribute(pos, i).applyMatrix4(transform),
        n.fromBufferAttribute(norm, i).applyNormalMatrix(normal), paint)
    }
    const index = g.index
    for (let i = 0; i < (index?.count ?? pos.count); i++) this.indices.push(base + (index ? index.getX(i) : i))
  }

  box(paint: Paint, center: Point, size: Point, yaw = 0) {
    this.append(cube, paint, new T.Matrix4().makeRotationY(yaw).scale(new T.Vector3(...size)).setPosition(...center))
  }

  beam(paint: Paint, a: Point, b: Point, width: number, depth = width) {
    const start = new T.Vector3(...a), axis = new T.Vector3(...b).sub(start)
    const center = start.addScaledVector(axis, .5)
    const scale = new T.Vector3(width, axis.length(), depth)
    this.append(cube, paint, new T.Matrix4().compose(center, new T.Quaternion().setFromUnitVectors(up, axis.normalize()), scale))
  }

  plate(paint: Paint, points: [number, number][], z: number, thickness: number, bevel: number) {
    const shape = new T.Shape(points.map(([x, y]) => new T.Vector2(x, y)))
    const g = new T.ExtrudeGeometry(shape, { depth: thickness - bevel * 2, bevelEnabled: bevel > 0,
      bevelThickness: bevel, bevelSize: bevel, bevelSegments: 1 })
    this.append(g, paint, new T.Matrix4().makeTranslation(0, 0, z - thickness / 2 + bevel))
    g.dispose()
  }

  /** Follow the profile from bottom to top on the outside, top to bottom inside.
   * Angular cuts split the paint without breaking the highlight at either seam. */
  turn(paint: Paint, profile: Section[], count: number, start = 0, span = tau, x = 0, z = 0) {
    const base = this.surface.length
    const p = new T.Vector3(), n = new T.Vector3()
    for (let j = 0; j < profile.length; j++) {
      const [r, y] = profile[j]
      const [ra, ya] = profile[Math.max(0, j - 1)]
      const [rb, yb] = profile[Math.min(profile.length - 1, j + 1)]
      for (let i = 0; i <= count; i++) {
        const angle = start + i / count * span, s = Math.sin(angle), c = Math.cos(angle)
        this.vertex(p.set(x + r * s, y, z + r * c), n.set((yb - ya) * s, ra - rb, (yb - ya) * c).normalize(), paint)
        if (!i || !j) continue
        const k = base + j * (count + 1) + i, a = k - count - 2
        if (profile[j - 1][0]) this.indices.push(a, a + 1, k)
        if (r) this.indices.push(a, k, k - 1)
      }
    }
  }

  mesh(name: string) {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.setAttribute('normal', new T.Float32BufferAttribute(this.normals, 3))
    g.setAttribute('surfaceId', new T.Float32BufferAttribute(this.surface, 1))
    g.setIndex(this.indices)
    g.computeBoundingSphere()
    const m = new T.Mesh(g, sharedPaletteMaterial(T.FrontSide))
    bindPackedSources(m, m.material, palette)
    m.name = name
    m.receiveShadow = true
    return m
  }
}
