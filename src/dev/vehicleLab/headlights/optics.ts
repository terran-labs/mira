import * as T from 'three/webgpu'
import { headlampGeometry, headlampMounts, headlampPodGeometry } from '../../../vehicles/effects/headlampOptics'
import { JET_POD_POSE } from '../../../vehicles/effects/lamps'
import { chrome, darkMetal, glass, lamp } from '../materials'
import { cutBay, outline, type Aperture } from './aperture'

interface Study extends Aperture {
  title: string
  elements: number
  shape: 'round' | 'slit' | 'bank'
  /** Limit the host to the primary panel and use the swept leading-edge cut. */
  innerWing?: boolean
  /** Where separate windows sit along each wing. A single window uses its center. */
  spans?: readonly number[]
  notes?: string
}
export const bays = {
  'cheek-chin': {
    title: 'Flush cheek chin bays',
    x: 0.287,
    y: -0.046,
    width: 0.132,
    height: 0.044,
    slope: 0.08,
    exponent: 2.8,
    back: -1.36,
    recess: 0.112,
    elements: 2,
    shape: 'round',
  },
  'boom-nose': {
    title: 'Boom-nose embedded optics',
    x: 1.555,
    y: -0.052,
    width: 0.067,
    height: 0.061,
    slope: 0,
    exponent: 2,
    back: -0.87,
    recess: 0.14,
    elements: 1,
    shape: 'round',
  },
  'dual-slit': {
    title: 'Under-chine dual-slit visor',
    x: 0.221,
    y: -0.077,
    width: 0.172,
    height: 0.018,
    slope: 0.1,
    exponent: 4.4,
    back: -1.36,
    recess: 0.087,
    elements: 1,
    shape: 'slit',
  },
  'wing-root': {
    title: 'Wing-root leading-edge bays',
    x: 1.01,
    y: -0.011,
    width: 0.303,
    height: 0.041,
    slope: -0.017,
    exponent: 3.4,
    back: 0.56,
    recess: 0.135,
    elements: 4,
    shape: 'bank',
  },
  'wing-root-ribbon': {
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
  },
  'wing-root-paired': {
    title: 'Wing-root paired projectors',
    notes: 'Two compact projector windows per leading edge, separated by a painted rib. The outer booms remain opaque.',
    x: 0.98,
    y: -0.0096,
    width: 0.059,
    height: 0.018,
    slope: -0.02,
    exponent: 2.5,
    back: -0.174,
    backSweep: 0.2,
    recess: 0.082,
    elements: 1,
    shape: 'round',
    innerWing: true,
    spans: [-0.09, 0.09],
  },
  'nose-intake': {
    title: 'Nose-intake integrated projectors',
    x: 0.453,
    y: -0.194,
    width: 0.118,
    height: 0.046,
    slope: 0.38,
    exponent: 3.3,
    back: 0.06,
    recess: 0.115,
    elements: 2,
    shape: 'bank',
  },
} as const satisfies Record<string, Study>
export type Scheme = keyof typeof bays | 'stock'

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

export function fitOptics(jet: T.Object3D, scheme: Scheme) {
  const hardware = new T.Group(),
    origins: T.Vector3[] = []
  const silver = chrome({ side: T.DoubleSide }),
    graphite = darkMetal({ side: T.DoubleSide })
  const cover = glass({ color: 0x98c9de, opacity: 0.115, side: T.FrontSide })
  const lens = lamp('head', { side: T.DoubleSide })
  lens.color.setHex(0x80aabb)
  lens.metalness = 0.46
  function mount(g: T.BufferGeometry, m: T.Material, name: string) {
    const mesh = new T.Mesh(g, m)
    mesh.name = name
    hardware.add(mesh)
    return mesh
  }
  if (scheme === 'stock') {
    for (const seat of headlampMounts('jet', JET_POD_POSE, 1)!) {
      const glassUnit = headlampGeometry()
      // The shipped unit groups bezel and lens vertices via lampPart.
      const index = glassUnit.index!,
        part = glassUnit.getAttribute('lampPart')
      let split = 0
      while (split < index.count && !part.getX(index.getX(split))) split += 3
      glassUnit.addGroup(0, split, 0)
      glassUnit.addGroup(split, index.count - split, 1)
      const unit = new T.Mesh(glassUnit, [silver, lens])
      unit.applyMatrix4(seat.local)
      hardware.add(unit)
      mount(headlampPodGeometry(), silver, 'Stock pod').applyMatrix4(seat.local)
      origins.push(seat.at.clone())
    }
  } else {
    const study: Study = bays[scheme]
    const hosts = study.innerWing ? ['jet-panel'] : ['jet-paint', 'jet-dark', 'jet-panel']
    const host = jet.children.filter((o): o is T.Mesh => o instanceof T.Mesh && hosts.includes(o.name))
    for (const side of [-1, 1]) for (const span of study.spans ?? [0]) {
      const a = {
        ...study,
        x: study.x + span,
        y: study.y + study.slope * span,
        back: study.back + (study.backSweep ?? 0) * span,
      }
      const { glass: window, surface } = cutBay(host, a, side)
      mount(window, cover, 'Flush aero glass')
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
        m: T.Material,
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
            40,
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
        silver,
        'Window reveal',
      )
      wrap(
        [
          [0.911, 0.031],
          [0.87, 0.08, true],
          [0.001, 0.1, true],
        ],
        graphite,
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
              const flute = (j > 1 ? 0.009 : 0.0015) * Math.cos(24 * t)
              return point(t, r, a.recess * (0.33 + (1 - r * r) * 0.61) + flute)
            },
            96,
          ),
          silver,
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
          }),
          lens,
          'Projector lens',
        )
      }
      origins.push(new T.Vector3(a.x * side, a.y, surface(a.x * side, a.y)))
    }
  }
  jet.add(hardware)
  return {
    hardware,
    origins,
    setLit(on: boolean) {
      lens.emissiveIntensity = on ? 17 : 0
    },
    dispose() {
      hardware.removeFromParent()
      hardware.traverse((o) => {
        if (o instanceof T.Mesh) o.geometry.dispose()
      })
      for (const m of [silver, graphite, cover, lens]) m.dispose()
    },
  }
}
