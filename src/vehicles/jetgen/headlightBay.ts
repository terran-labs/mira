import * as T from 'three/webgpu'
import { cutBay, outline, type Aperture } from './headlightAperture'

export const JET_HEADLIGHT_DEFAULT = 'wing-root-ribbon'
export const JET_RIBBON = {
  title: 'Wing-root ribbon',
  notes: 'A single swept window and recessed light guide in each inner leading edge. The outer booms keep their painted skin.',
  // Shipped inner panel: zLeading = 0.2 * |x| - 0.5, y = -0.02 * (|x| - 0.5).
  // Stop well inboard of the booms, whose widest inboard edge is at |x| = 1.22 m.
  x: 0.98,
  y: -0.0096,
  width: 0.172,
  height: 0.016,
  slope: -0.02,
  exponent: 3.6,
  back: -0.174,
  backSweep: 0.2,
  recess: 0.082,
  elements: 1,
  shape: 'slit',
  innerWing: true,
} as const satisfies Aperture & { title: string; notes: string; elements: number; shape: 'slit'; innerWing: true }

type Bay = Aperture & { elements: number; shape: 'round' | 'slit' | 'bank' }
export type OpticalSurface = 'chrome' | 'dark' | 'glass' | 'lens'
type Mount = (geometry: T.BufferGeometry, surface: OpticalSurface, name: string) => void

type Profile = (angle: number, ring: number) => T.Vector3
function shell(rows: number, point: Profile, segments = 48) {
  const vertices: number[] = [],
    indices: number[] = []
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < segments; i++) {
      const p = point((i * Math.PI * 2) / segments, j)
      vertices.push(p.x, p.y, p.z)
      if (!j) continue
      const a = (j - 1) * segments + i,
        b = (j - 1) * segments + ((i + 1) % segments)
      indices.push(a, b, a + segments, b, b + segments, a + segments)
    }
  const g = new T.BufferGeometry()
  g.setAttribute('position', new T.Float32BufferAttribute(vertices, 3))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

/** Both Forge and the playable Jet fit their optics to the skin they actually generate. */
export function buildHeadlightBay(
  host: T.Mesh[], a: Bay, side: number, mount: Mount,
  detail = { reveal: 40, reflector: 96, flutes: 24, lens: 48 },
): T.Vector3 {
  const { glass: window, surface } = cutBay(host, a, side)
  mount(window, 'glass', 'Flush aero glass')
  // The clear fairing follows the skin. The optical bed is a separate bulkhead
  // behind the deepest edge, so a tapered nose cannot turn a reflector inside out.
  let bed = -Infinity
  for (let i = 0; i < 40; i++) {
    const p = outline(a, side, (i * Math.PI) / 20, 0.999)
    bed = Math.max(bed, surface(p.x, p.y))
  }
  bed += a.recess
  const wrap = (
    rings: readonly (readonly [radius: number, setback: number, atBed?: boolean])[],
    m: OpticalSurface,
    name: string,
  ) =>
    mount(
      shell(
        rings.length,
        (t, j) => {
          const [r, d, atBed] = rings[j],
            p = outline(a, side, t, r)
          const z = (atBed ? bed : surface(p.x, p.y)) + d
          return new T.Vector3(p.x, p.y, z)
        },
        detail.reveal,
      ),
      m,
      name,
    )
  wrap(
    [
      [0.999, 0],
      [0.97, 0.016],
      [0.91, 0.032],
    ],
    'chrome',
    'Window reveal',
  )
  wrap(
    [
      [0.911, 0.031],
      [0.87, 0.08, true],
      [0.001, 0.1, true],
    ],
    'dark',
    'Recessed optical chamber',
  )
  for (let k = 0; k < a.elements; k++) {
    const u = ((k + 0.5) / a.elements) * 1.48 - 0.74
    const cx = side * (a.x + a.width * u),
      cy = a.y + a.width * u * a.slope
    const rx = a.width * (a.shape === 'slit' ? 0.83 : 0.69 / a.elements)
    const ry = a.height * (a.elements === 1 ? 0.71 : 0.59)
    // Seat each bowl aft of the window over its entire mouth. Staggering these
    // planes along a swept chine leaves every projector facing down the beam.
    let seat = -Infinity
    for (let i = 0; i < 48; i++) {
      const t = (i * Math.PI) / 24,
        x = cx + side * rx * Math.cos(t),
        y = cy + ry * Math.sin(t) + (x - cx) * side * a.slope
      seat = Math.max(seat, surface(x, y))
    }
    const point = (t: number, r: number, depth: number) => {
      const x = cx + side * rx * Math.cos(t) * r
      const y = cy + ry * Math.sin(t) * r + (x - cx) * side * a.slope
      return new T.Vector3(x, y, seat + depth)
    }
    mount(
      shell(
        6,
        (t, j) => {
          const r = [1, 0.93, 0.83, 0.66, 0.44, 0.32][j]
          const flute = (j > 1 ? 0.009 : 0.0015) * Math.cos(detail.flutes * t)
          return point(t, r, a.recess * (0.33 + (1 - r * r) * 0.61) + flute)
        },
        detail.reflector,
      ),
      'chrome',
      'Fluted reflector',
    )
    mount(
      shell(5, (t, j) => {
        const radius = [1, 0.88, 0.68, 0.36, 0.001][j]
        if (a.shape === 'slit') {
          // A narrow light guide fills the slot behind its lip.
          const u = Math.sign(Math.cos(t)) * Math.sqrt(Math.abs(Math.cos(t)))
          const v = Math.sign(Math.sin(t)) * Math.sqrt(Math.abs(Math.sin(t)))
          const x = cx + side * rx * 0.89 * u * radius
          const y = cy + ry * 0.23 * v * radius + (x - cx) * side * a.slope
          return new T.Vector3(x, y, seat + a.recess * (0.27 - 0.018 * j))
        }
        return point(t, 0.36 * radius, a.recess * (0.64 - 0.045 * j))
      }, detail.lens),
      'lens',
      'Projector lens',
    )
  }
  return new T.Vector3(a.x * side, a.y, surface(a.x * side, a.y))
}
