import * as T from 'three/webgpu'
import { headlampGeometry, headlampMounts, headlampPodGeometry } from '../../../vehicles/effects/headlampOptics'
import { JET_POD_POSE } from '../../../vehicles/effects/lamps'
import { chrome, darkMetal, glass, lamp } from '../materials'
import { buildHeadlightBay, JET_HEADLIGHT_DEFAULT, JET_RIBBON } from '../../../vehicles/jetgen/headlightBay'
import type { Aperture } from '../../../vehicles/jetgen/headlightAperture'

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
  [JET_HEADLIGHT_DEFAULT]: JET_RIBBON,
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

export function fitOptics(jet: T.Object3D, scheme: Scheme) {
  const hardware = new T.Group(),
    origins: T.Vector3[] = []
  const silver = chrome({ side: T.DoubleSide }),
    graphite = darkMetal({ side: T.DoubleSide })
  const cover = glass({ color: 0x98c9de, opacity: 0.115, side: T.FrontSide })
  const lens = lamp('head', { side: T.DoubleSide })
  lens.color.setHex(0x80aabb)
  lens.metalness = 0.46
  const materials = { chrome: silver, dark: graphite, glass: cover, lens }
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
      origins.push(buildHeadlightBay(host, a, side, (geometry, surface, name) =>
        mount(geometry, materials[surface], name)
      ))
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
