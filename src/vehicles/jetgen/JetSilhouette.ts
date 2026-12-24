import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { Builder, bodyRings, loft, surfRings, type Mat } from './shapes'
import { SHIPPED_JET, type JetDesign } from './shipped'
import { silhouetteMaterial } from '../skins/sharedPlain'
import { setRole } from '../skins/showroom'

const SINGLE = [false] as const
const MIRRORED = [false, true] as const

/** Far-distance geometry uses the design's outline, without intakes, joints or moving parts. */
class SilhouetteBuilder extends Builder {
  readonly ringPanels: THREE.BufferGeometry[] = []
  constructor() { super(.1, true, true) }

  override body(mat: Mat, keys: number[][], o: Parameters<Builder['body']>[2] = {}): void {
    if (mat !== 'paint') return
    // Preserve the nose, widest station and nozzle exit instead of sampling a dense loft.
    let middle = keys[1]
    for (let i = 2; i < keys.length - 1; i++) if (keys[i][1] > middle[1]) middle = keys[i]
    const stations = [keys[0], middle, keys[keys.length - 1]]
    const sides = o.mirror ? MIRRORED : SINGLE
    const ox = o.x ?? 0
    for (let s = 0; s < sides.length; s++) {
      this.add('paint', loft(bodyRings(stations, ox, 1, 4, sides[s], true)))
    }
  }

  override fuselage(keys: number[][]): void { this.body('paint', keys) }
  override cockpit(): void {
    this.body('paint', [[-2.9, .01, .01, .01, .15, 2], [-1.6, .3, .38, .06, .2, 2], [-.7, .01, .01, .01, .4, 2]])
  }
  override port(): void {}
  override leg(): void {}

  override surf(keys: number[][], o: Parameters<Builder['surf']>[1] = {}): void {
    const sides = o.mirror === false ? SINGLE : MIRRORED
    const end = keys[keys.length - 1], before = keys[keys.length - 2]
    const baseDx = end[0] - before[0], dy = end[1] - before[1]
    const trimTip = o.mirror !== false && end[0] === 0 && Math.abs(baseDx) > 1e-6
    for (let s = 0; s < sides.length; s++) {
      const mirror = sides[s]
      // One four-point aerofoil on each authored station, including the drooped wingtip.
      const allRings = surfRings(keys, 1, 4, mirror, false, true).rings
      const rings: typeof allRings = []
      for (let i = 0; i < allRings.length; i += 2) rings.push(allRings[i])
      if (trimTip) {
        const slope = dy / (baseDx * (mirror ? -1 : 1))
        const tipRing = rings[rings.length - 1]
        for (let i = 0; i < tipRing.length; i++) { tipRing[i].y -= slope * tipRing[i].x; tipRing[i].x = 0 }
      }
      const geometry = loft(rings)
      if (o.flap) this.ringPanels.push(geometry)
      else this.add('paint', geometry)
    }
  }
}

function createSilhouetteGeometry(design: JetDesign): THREE.BufferGeometry {
  const builder = new SilhouetteBuilder(); design.build(builder)
  const parts: THREE.BufferGeometry[] = []
  let stowedCount = 0
  for (let i = 0; i < builder.pieces.length; i++) {
    const g = builder.pieces[i].geometry
    parts.push(g)
    stowedCount += g.index?.count ?? g.getAttribute('position').count
  }
  // Put the six ring panels last so both poses draw from the same vertex and index buffers.
  for (let i = 0; i < builder.ringPanels.length; i++) parts.push(builder.ringPanels[i])
  const geometry = mergeGeometries(parts)
  for (let i = 0; i < parts.length; i++) parts[i].dispose()
  geometry.deleteAttribute('uv')
  geometry.setAttribute('surfaceId', new THREE.BufferAttribute(new Float32Array(geometry.getAttribute('position').count), 1))
  geometry.userData.stowedCount = stowedCount
  return geometry
}

const silhouettes = new WeakMap<JetDesign, { full: THREE.BufferGeometry; stowed?: THREE.BufferGeometry }>()

/** Both draw ranges are shared and immutable, so nearby actors can use different poses. */
export function jetSilhouetteGeometry(stowed: boolean, design = SHIPPED_JET): THREE.BufferGeometry {
  let entry = silhouettes.get(design)
  if (!entry) {
    entry = { full: createSilhouetteGeometry(design) }
    silhouettes.set(design, entry)
  }
  const { full } = entry
  if (!stowed) return full
  if (!entry.stowed) {
    const g = new THREE.BufferGeometry()
    g.setIndex(full.index)
    for (const [name, attribute] of Object.entries(full.attributes)) g.setAttribute(name, attribute)
    g.setDrawRange(0, full.userData.stowedCount)
    entry.stowed = g
  }
  return entry.stowed
}

/** The silhouette's paint: the same plain numbers as the closer levels' paint, so the jet does not
 * turn pale when it steps down to the outline at 120 metres. */
export function jetSilhouettePaint(): THREE.MeshStandardMaterial {
  return setRole(new THREE.MeshStandardMaterial({ color: SHIPPED_JET.paint, metalness: .8, roughness: .3 }), 'paint')
}

/** One opaque draw beyond 120 metres. The outline is shared; `paint` belongs to the jet. */
export function buildJetSilhouette(paint = jetSilhouettePaint()): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardNodeMaterial> {
  const mesh = new THREE.Mesh(jetSilhouetteGeometry(false))
  mesh.name = 'jet-silhouette'
  silhouetteMaterial(mesh, paint)
  return mesh as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardNodeMaterial>
}
