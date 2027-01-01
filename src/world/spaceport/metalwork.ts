import * as T from 'three/webgpu'
import { bindPackedSources, PALETTE_SLOTS, sharedPaletteMaterial } from '../../vehicles/skins/sharedPlain'

export type Detail = 'near' | 'middle' | 'far'
/** Heights relative to the mount datum. The final site supplies its graded sampler. */
export type Ground = (x: number, z: number) => number
export type Point = [number, number, number]
type Section = [radius: number, height: number]
export const tau = 2 * Math.PI

function finish(color: number, roughness: number, metalness: number, emissive = 0, emissiveIntensity = 1) {
  return new T.MeshStandardMaterial({ color, roughness, metalness, emissive, emissiveIntensity })
}

// Uniform data for the existing fleet palette. Each rigid assembly takes one draw.
const paints = {
  steel: finish(0xf5eadc, .205, .91),
  satin: finish(0xd6c8b9, .32, .69),
  tile: finish(0x252830, .81, .07),
  slate: finish(0x2c3036, .77, .09),
  coal: finish(0x161c24, .75, .08),
  iron: finish(0x463c39, .48, .48),
  frame: finish(0xaf5536, .46, .34),
  enamel: finish(0xeee9db, .4, .22),
  weld: finish(0xada199, .34, .78),
  stone: finish(0x998275, .85, .04),
  rib: finish(0x80503d, .51, .35),
  copper: finish(0xe07537, .39, .49),
  window: finish(0x163343, .16, .57, 0x092433),
  warm: finish(0xffd9a0, .35, .12, 0xffb764, 3),
  paving: finish(0xb3bcc3, .62, .18, 0xb3bcc3, .038),
  joint: finish(0x74696a, .78, .12),
  edgeLight: finish(0xffc57a, .35, .12, 0xffc57a, 2),
  ice: finish(0xb6f4ff, .29, .1, 0x76eaff, 3),
}
type Paint = keyof typeof paints
const slots = Object.keys(paints) as Paint[]
// The palette interpolates emission between vertices. Paint a few samples of
// the falloff at build time, then change only their common gain at dusk.
type Lighting = 'hull' | 'rail' | 'mast'
export class PortLighting {
  private samples: { lamp: T.MeshStandardMaterial; power: number; hull: boolean }[] = []

  sample(role: Lighting, paint: Paint, band: number) {
    const lamp = paints[paint].clone()
    let power = 0
    if (role === 'hull') {
      if (paint === 'steel') {
        power = [.16, .116, .071, .037, .017, .006][band]
        lamp.color.multiply(new T.Color([0xe1aa8a, 0xe6c6af, 0xf0e0d1, 0xfff4e9, 0xffffff, 0xffffff][band]))
        lamp.roughness += [0, .03, -.008, .012, .018, 0][band]
      } else if (paint === 'iron') power = band ? .008 : .079
      else if (paint === 'satin') power = .026
    } else if (role === 'rail') power = band ? .007 : .045
    else power = 4.2
    lamp.emissive.setHex(0xffad68)
    lamp.emissiveIntensity = 0
    this.samples.push({ lamp, power, hull: role === 'hull' })
    return lamp
  }

  set(night: number, proximity: number) {
    for (const s of this.samples) s.lamp.emissiveIntensity = night * s.power * (s.hull ? proximity : 1)
  }
}
const cube = new T.BoxGeometry()
const up = new T.Vector3(0, 1, 0)

/** Metres. Shared normals along turned surfaces, hard edges between cut faces. */
export class Metalwork {
  private positions: number[] = []
  private normals: number[] = []
  private indices: number[] = []
  private surface: number[] = []

  get indexCount() { return this.indices.length }
  get vertexCount() { return this.surface.length }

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

  face(paint: Paint, a: Point, b: Point, c: Point, d: Point) {
    const first = this.surface.length
    const p = new T.Vector3(...a)
    const normal = new T.Vector3(...b).sub(p).cross(new T.Vector3(...d).sub(p)).normalize()
    for (const point of [a, b, c, d]) this.vertex(p.set(...point), normal, paint)
    this.indices.push(first, first + 1, first + 2, first, first + 2, first + 3)
  }

  wheel(x: number, y: number, z: number, segments: number) {
    const hub = new T.CylinderGeometry(1.18, 1.18, .84, segments)
    this.append(hub, 'iron', new T.Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, y, z))
    hub.dispose()
    const axle = new T.CylinderGeometry(.49, .49, 1.16, segments)
    this.append(axle, 'copper', new T.Matrix4().makeRotationZ(Math.PI / 2).setPosition(x, y, z))
    axle.dispose()
  }

  /** Flat, closely spaced ceramic faces over a continuous dark backing. */
  tile(angle: number, y: number, radius: number, size: number, dark: boolean) {
    const base = this.surface.length
    const n = new T.Vector3(Math.sin(angle), 0, Math.cos(angle))
    for (let i = 0; i < 6; i++) {
      const a = i * tau / 6 + tau / 12
      const dx = Math.cos(a) * size
      const p = new T.Vector3(n.x * radius + n.z * dx, y + Math.sin(a) * size, n.z * radius - n.x * dx)
      this.vertex(p, n, dark ? 'tile' : 'slate')
    }
    for (let i = 1; i <= 4; i++) this.indices.push(base, base + i, base + i + 1)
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
      // Use equal weights on the two tangents. A long straight barrel section
      // must not flatten the normal of the narrow rolled shoulder next to it.
      const before = Math.hypot(r - ra, y - ya) || 1, after = Math.hypot(rb - r, yb - y) || 1
      const radial = (y - ya) / before + (yb - y) / after
      const vertical = (ra - r) / before + (r - rb) / after
      for (let i = 0; i <= count; i++) {
        const angle = start + i / count * span, s = Math.sin(angle), c = Math.cos(angle)
        this.vertex(p.set(x + r * s, y, z + r * c), n.set(radial * s, vertical, radial * c).normalize(), paint)
        if (!i || !j) continue
        const k = base + j * (count + 1) + i, a = k - count - 2
        if (profile[j - 1][0]) this.indices.push(a, a + 1, k)
        if (r) this.indices.push(a, k, k - 1)
      }
    }
  }

  mesh(name: string, lighting?: PortLighting, role?: Lighting) {
    const palette: T.MeshStandardMaterial[] = []
    const localSlots = new Map<number, number>()
    for (let i = 0; i < this.surface.length; i++) {
      const paint = slots[this.surface[i]], y = this.positions[i * 3 + 1]
      let band = -1
      if (role === 'hull') {
        if (paint === 'steel') band = y < 4 ? 0 : y < 10 ? 1 : y < 17 ? 2 : y < 25 ? 3 : y < 33 ? 4 : 5
        if (paint === 'iron') band = y < 16 ? 0 : 1
        if (paint === 'satin') band = 0
      }
      if (role === 'rail' && (paint === 'frame' || paint === 'rib' || paint === 'iron')) band = y < -1 ? 0 : 1
      if (role === 'mast' && paint === 'warm' && y > 84) band = 0
      const key = this.surface[i] * 8 + band
      let slot = localSlots.get(key)
      if (slot === undefined) {
        slot = palette.length
        localSlots.set(key, slot)
        palette.push(band < 0 || !role || !lighting ? paints[paint] : lighting.sample(role, paint, band))
      }
      this.surface[i] = slot
    }
    if (palette.length > PALETTE_SLOTS) throw new Error(name + ' exceeds the shared palette')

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
