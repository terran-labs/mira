import * as THREE from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { Builder, bodyRings, loft, surfRings, type Mat } from './shapes'
import { SHIPPED_JET } from './shipped'
import { setRole } from '../skins/showroom'

/** Far-distance geometry uses the design's outline, without intakes, joints or moving parts. */
class SilhouetteBuilder extends Builder {
  readonly ringPanels: THREE.BufferGeometry[] = []
  constructor() { super(.1, true, true) }

  override body(mat: Mat, keys: number[][], o: Parameters<Builder['body']>[2] = {}): void {
    if (mat !== 'paint') return
    // Preserve the nose, widest station and nozzle exit instead of sampling a dense loft.
    const middle = keys.slice(1, -1).reduce((a, b) => b[1] > a[1] ? b : a, keys[1])
    const stations = [keys[0], middle, keys[keys.length - 1]]
    for (const mirror of o.mirror ? [false, true] : [false]) {
      this.add('paint', loft(bodyRings(stations, o.x ?? 0, 1, 4, mirror, true)))
    }
  }

  override fuselage(keys: number[][]): void { this.body('paint', keys) }
  override cockpit(): void {
    this.body('paint', [[-2.9, .01, .01, .01, .15, 2], [-1.6, .3, .38, .06, .2, 2], [-.7, .01, .01, .01, .4, 2]])
  }
  override port(): void {}
  override leg(): void {}

  override surf(keys: number[][], o: Parameters<Builder['surf']>[1] = {}): void {
    for (const mirror of o.mirror === false ? [false] : [false, true]) {
      // One four-point aerofoil on each authored station, including the drooped wingtip.
      const rings = surfRings(keys, 1, 4, mirror, false, true).rings.filter((_, i) => i % 2 === 0)
      const end = keys[keys.length - 1], before = keys[keys.length - 2]
      const dx = (end[0] - before[0]) * (mirror ? -1 : 1), dy = end[1] - before[1]
      if (o.mirror !== false && end[0] === 0 && Math.abs(dx) > 1e-6) {
        for (const p of rings[rings.length - 1]) { p.y -= dy / dx * p.x; p.x = 0 }
      }
      const geometry = loft(rings)
      if (o.flap) this.ringPanels.push(geometry)
      else this.add('paint', geometry)
    }
  }
}

function createSilhouetteGeometry(): THREE.BufferGeometry {
  const builder = new SilhouetteBuilder(); SHIPPED_JET.build(builder)
  const parts = builder.pieces.map(p => p.geometry)
  // Put the six ring panels last so both poses draw from the same vertex and index buffers.
  const stowedCount = parts.reduce((n, g) => n + (g.index?.count ?? g.getAttribute('position').count), 0)
  parts.push(...builder.ringPanels)
  const geometry = mergeGeometries(parts); parts.forEach(g => g.dispose())
  geometry.userData.stowedCount = stowedCount
  return geometry
}

let silhouetteGeometry: THREE.BufferGeometry | undefined

let submergedGeometry: THREE.BufferGeometry | undefined

/** Both draw ranges are shared and immutable, so nearby actors can use different poses. */
export function jetSilhouetteGeometry(stowed: boolean): THREE.BufferGeometry {
  const full = silhouetteGeometry ??= createSilhouetteGeometry()
  if (!stowed) return full
  if (!submergedGeometry) {
    const g = new THREE.BufferGeometry()
    g.setIndex(full.index)
    for (const [name, attribute] of Object.entries(full.attributes)) g.setAttribute(name, attribute)
    g.setDrawRange(0, full.userData.stowedCount)
    submergedGeometry = g
  }
  return submergedGeometry
}

/** One opaque draw beyond 120 metres. The outline is shared and paint belongs to the mesh. */
export function buildJetSilhouette(): THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial> {
  const geometry = jetSilhouetteGeometry(false)
  // The same plain numbers as the closer levels' paint, so the jet does not turn pale when it
  // steps down to the outline at 120 metres.
  const mesh = new THREE.Mesh(geometry, setRole(new THREE.MeshStandardMaterial({ color: SHIPPED_JET.paint, metalness: .8, roughness: .3 }), 'paint'))
  mesh.name = 'jet-silhouette'
  return mesh
}
