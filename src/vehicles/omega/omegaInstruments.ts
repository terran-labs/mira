import * as T from 'three/webgpu'
import { markRange } from '../../fx/updateRanges'
import { speedUnit, speedValue } from '../../ui/units'
import { releaseVehicleGeometry } from '../skins/geometryLifetime'
import { mergedSurfaces } from '../skins/mergeStatic'

type Point = readonly [number, number]
type Quad = readonly [Point, Point, Point, Point]

// Coordinates in a 246 × 95 layout. Winding faces the driver on the exported quad.
const rect = (x: number, y: number, width: number, height: number): Quad =>
  [[x, y], [x, y + height], [x + width, y + height], [x + width, y]]

function stroke(x: number, y: number, from: Point, to: Point): Quad {
  const dx = to[0] - from[0], dy = to[1] - from[1]
  const k = 1.25 / Math.hypot(dx, dy)
  const nx = -dy * k, ny = dx * k
  const a = x + from[0], b = y + from[1], c = x + to[0], d = y + to[1]
  return [[a - nx, b - ny], [a + nx, b + ny], [c + nx, d + ny], [c - nx, d - ny]]
}

type Path = readonly Point[]
const letters: Record<string, readonly Path[]> = {
  K: [[[0, 0], [0, 12]], [[8, 0], [0, 6], [8, 12]]],
  M: [[[0, 12], [0, 0], [4, 7], [8, 0], [8, 12]]],
  '/': [[[1, 12], [7, 0]]],
  H: [[[0, 0], [0, 12]], [[8, 0], [8, 12]], [[0, 6], [8, 6]]],
  P: [[[0, 12], [0, 0], [8, 0], [8, 6], [0, 6]]],
  D: [[[0, 12], [0, 0], [7, 0], [8, 12], [0, 12]]],
  R: [[[0, 12], [0, 0], [8, 0], [8, 6], [0, 6]], [[3, 6], [8, 12]]],
  I: [[[4, 0], [4, 12]]],
  V: [[[0, 0], [4, 12], [8, 0]]],
  E: [[[8, 0], [0, 0], [0, 12], [8, 12]], [[0, 6], [7, 6]]],
}

function textQuads(text: string, x: number, y: number): Quad[] {
  return Array.from(text).flatMap((letter, index) =>
    letters[letter].flatMap(path => path.slice(1).map((to, i) => stroke(x + index * 13, y, path[i], to))))
}

const digitQuads = [12, 49, 86].flatMap(x => [
  rect(x + 5, 16, 22, 5), rect(x + 27, 21, 5, 22), rect(x + 27, 51, 5, 22),
  rect(x + 5, 73, 22, 5), rect(x, 51, 5, 22), rect(x, 21, 5, 22), rect(x + 5, 44, 22, 5),
])
const metricQuads = textQuads('KM/H', 135, 57)
const imperialQuads = textQuads('MPH', 135, 57)
const quads = [
  ...digitQuads, ...metricQuads, ...textQuads('DRIVE', 135, 16),
  rect(135, 45, 98, 2), rect(135, 34, 98, 8),
]
const triangles = [0, 1, 2, 0, 2, 3]
const componentsPerQuad = triangles.length * 3
export const OMEGA_INSTRUMENT_TRIANGLES = quads.length * 2

// Seven segments, clockwise from the top, with the middle bar last.
const digitMask = [0x3f, 0x06, 0x5b, 0x4f, 0x66, 0x6d, 0x7d, 0x07, 0x7f, 0x6f]

export function omegaInstrumentReading(speed: number, drive: number, units?: number): {
  speed: number; drive: number; imperial: boolean
} {
  return {
    speed: Math.min(999, Math.round(speedValue(speed, units))),
    drive: Math.round(T.MathUtils.clamp(Number.isFinite(drive) ? drive : 0, 0, 1) * 100),
    imperial: speedUnit(units) === 'mph',
  }
}

interface InstrumentTemplate {
  start: number
  metric: Float32Array
  imperial: Float32Array
}

const templates = new WeakMap<T.BufferGeometry, InstrumentTemplate>()

/** Find all four UV corners in the two exported triangles. Legacy screen solids have no such quad. */
function screenFrame(screen: T.Mesh): T.Vector3[] | undefined {
  const geometry = screen.geometry
  const positions = geometry.getAttribute('position'), uv = geometry.getAttribute('uv')
  if (!positions || !uv || (geometry.index?.count ?? positions.count) !== 6) return
  const corners = new Map<number, T.Vector3>()
  for (let i = 0; i < 6; i++) {
    const j = geometry.index?.getX(i) ?? i
    const u = uv.getX(j), v = uv.getY(j)
    const x = Math.round(u), y = Math.round(v)
    if (!(Math.abs(u - x) <= 0.01 && Math.abs(v - y) <= 0.01 && x >= 0 && x <= 1 && y >= 0 && y <= 1)) return
    const point = new T.Vector3().fromBufferAttribute(positions, j)
    const key = x + 2 * y, previous = corners.get(key)
    if (previous && previous.distanceToSquared(point) > 1e-8) return
    corners.set(key, point)
  }
  const frame = [corners.get(0), corners.get(1), corners.get(2), corners.get(3)]
  if (frame.some(p => !p)) return
  return frame as T.Vector3[]
}

/** Give the authored backing the existing matte slot and the lit marks the existing screen slot. */
export function addOmegaInstrumentGeometry(fascia: T.Group, screenMaterial: T.MeshStandardMaterial, matte: T.MeshStandardMaterial):
  ((hull: T.Group) => void) | undefined {
  const screens = fascia.children.filter((o): o is T.Mesh => o instanceof T.Mesh && o.material === screenMaterial)
  if (screens.length !== 1) return
  const screen = screens[0]
  const frame = screenFrame(screen)
  if (!frame) return
  const [tl, tr, bl] = frame
  const across = new T.Vector3().subVectors(tr, tl)
  const down = new T.Vector3().subVectors(bl, tl)
  const normal = new T.Vector3().crossVectors(down, across).normalize()
  if (normal.z <= 0) return

  const point = new T.Vector3()
  const build = (layout: readonly Quad[]) => Float32Array.from(layout.flatMap(quad => triangles.flatMap(i => {
    const [x, y] = quad[i]
    point.copy(tl).addScaledVector(across, x / 246).addScaledVector(down, y / 95).addScaledVector(normal, 0.0008)
    return [point.x, point.y, point.z]
  })))
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.BufferAttribute(build(quads), 3))
  geometry.computeVertexNormals()
  screen.material = matte
  const marks = new T.Mesh(geometry, screenMaterial)
  const imperial = build(imperialQuads)
  fascia.add(marks)
  return hull => {
    if (marks.parent) {
      // A failed static merge must leave the original screen and no second draw.
      marks.removeFromParent()
      geometry.dispose()
      screen.material = screenMaterial
      return
    }
    recordOmegaInstrumentRange(hull, screenMaterial, imperial)
  }
}

/** Record the lit range after the fascia has merged into the hull, before the stock draw is cached. */
function recordOmegaInstrumentRange(hull: T.Group, screen: T.MeshStandardMaterial, imperial: Float32Array): void {
  for (const mesh of hull.children) {
    if (!(mesh instanceof T.Mesh) || Array.isArray(mesh.material)) continue
    const slot = mergedSurfaces.get(mesh.material)?.indexOf(screen) ?? -1
    if (slot < 0) continue
    const ids = mesh.geometry.getAttribute('surfaceId').array
    const first = ids.indexOf(slot), count = OMEGA_INSTRUMENT_TRIANGLES * 3
    if (first < 0 || ids.lastIndexOf(slot) !== first + count - 1) continue
    const position = mesh.geometry.getAttribute('position').array
    const start = first * 3
    templates.set(mesh.geometry, { start, metric: new Float32Array(position.slice(start, start + count * 3)), imperial })
  }
}

export class OmegaInstruments {
  private reading: ReturnType<typeof omegaInstrumentReading> | undefined

  static mount(hull: T.Group): OmegaInstruments | undefined {
    for (const mesh of hull.children) {
      if (!(mesh instanceof T.Mesh)) continue
      const shared = mesh.geometry
      const template = templates.get(shared)
      if (!template) continue
      mesh.geometry = shared.clone()
      releaseVehicleGeometry(shared)
      mesh.geometry.computeBoundingSphere()
      const position = mesh.geometry.getAttribute('position') as T.BufferAttribute
      position.setUsage(T.DynamicDrawUsage)
      const instruments = new OmegaInstruments(position, template)
      instruments.update(0, 0)
      return instruments
    }
  }

  private constructor(private readonly position: T.BufferAttribute, private readonly template: InstrumentTemplate) {}

  update(metresPerSecond: number, drive: number, units?: number): void {
    const reading = omegaInstrumentReading(metresPerSecond, drive, units)
    const previous = this.reading
    if (previous && reading.speed === previous.speed && reading.drive === previous.drive && reading.imperial === previous.imperial) return
    this.reading = reading

    const { start, metric, imperial } = this.template
    const values = this.position.array as Float32Array
    values.set(metric, start)
    if (reading.imperial) values.set(imperial, start + digitQuads.length * componentsPerQuad)
    const digits = [Math.floor(reading.speed / 100), Math.floor(reading.speed / 10) % 10, reading.speed % 10]
    for (let i = 0; i < digits.length; i++) {
      const mask = reading.speed < (i === 0 ? 100 : i === 1 ? 10 : 0) ? 0 : digitMask[digits[i]]
      for (let segment = 0; segment < 7; segment++) {
        if (mask & (1 << segment)) continue
        const offset = start + (i * 7 + segment) * componentsPerQuad
        for (let j = 3; j < componentsPerQuad; j++) values[offset + j] = values[offset + j % 3]
      }
    }

    // Pull the right edge of the filled bar toward its left edge. Zero drive is an empty rail.
    const bar = start + metric.length - componentsPerQuad
    for (let j = 0; j < triangles.length; j++) {
      const corner = triangles[j]
      if (corner < 2) continue
      const left = bar + (corner === 2 ? 3 : 0)
      const right = bar + j * 3
      for (let k = 0; k < 3; k++) values[right + k] = T.MathUtils.lerp(values[left + k], values[right + k], reading.drive / 100)
    }
    markRange(this.position, start, metric.length)
    this.position.needsUpdate = true
  }
}
