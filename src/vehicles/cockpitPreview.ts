/**
 * Cockpit treatments for review (#213): three ways the buggy's cockpit could look from the
 * driver's seat, behind `vehicle.cockpitTreatment`. 0, the default, is the cockpit as shipped
 * and builds nothing here; the owner picks from previews before any cockpit changes in the game.
 *
 * Today the driver's view is the buggy's own hull seen from inside: a hex-skinned bonnet with
 * a turret well in its middle and flared wings to either side. A treatment replaces that view,
 * while the cockpit camera rides this vehicle, with generated geometry built round the eye:
 *
 *  1. Canopy bow: one continuous arch overhead and a slim dash below.
 *  2. Wraparound cowl: a low smooth coaming round the front, no pillars anywhere.
 *  3. Floating strip: a small instrument strip under uninterrupted glass.
 *  4. Bonnet and rail: today's bonnet kept, which is the buggy's face from the seat, with a
 *     slim dash rail round its near edge. Nothing of the buggy is hidden and nothing is
 *     added above the bonnet. The first three threw the bonnet away and read as black slabs.
 *
 * Everything is swept or lofted from curves with one normal a vertex, so no facet or seam
 * shows at arm's length, and nothing stands above about 17 degrees below the eye line ahead,
 * so the horizon and the scope are clear. Seen from outside, the vehicle is unchanged.
 */
import * as THREE from 'three/webgpu'
import { defineParam, params } from '../../shared/params'

export const cockpitTreatment = defineParam({
  id: 'vehicle.cockpitTreatment', label: 'Buggy cockpit (preview): 0 shipped, 1 canopy bow, 2 wraparound cowl, 3 floating strip, 4 bonnet and rail',
  group: 'Vehicle looks', scope: 'client', default: 0, min: 0, max: 4, step: 1,
})

// The accent is unlit, so it is kept dim: at night the exposure is raised several times over.
const SHELL = 0x18202c, ACCENT = 0x1f6f80

/** A surface swept round the driver: `section(v)` is (out from the eye, up) at `v` across it, at angle `a` (0 ahead). */
function sweep(from: number, to: number, around: number, across: number, section: (v: number, a: number) => [number, number]): THREE.BufferGeometry {
  const pos: number[] = [], index: number[] = []
  for (let i = 0; i <= around; i++) {
    const a = from + (to - from) * i / around
    for (let j = 0; j <= across; j++) {
      const [r, y] = section(j / across, a)
      pos.push(Math.sin(a) * r, y, -Math.cos(a) * r)
    }
  }
  for (let i = 0; i < around; i++) for (let j = 0; j < across; j++) {
    const p = i * (across + 1) + j, q = p + across + 1
    index.push(p, q, p + 1, p + 1, q, q + 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(index)
  // One welded grid: the normals are smooth all the way across.
  g.computeVertexNormals()
  return g
}
const ease = (t: number): number => { const c = Math.min(1, Math.max(0, t)); return c * c * (3 - 2 * c) }
const tube = (points: [number, number, number][], radius: number): THREE.BufferGeometry =>
  new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map(p => new THREE.Vector3(...p))), 96, radius, 14, false)

/** Geometry of a treatment, in the eye's frame: forward is -Z, up is +Y, metres. `shell` parts are the body; `accent` parts glow. */
export function cockpitParts(treatment: number): { shell: THREE.BufferGeometry[]; accent: THREE.BufferGeometry[] } {
  const shell: THREE.BufferGeometry[] = [], accent: THREE.BufferGeometry[] = []
  if (treatment === 1) {
    // One arch from sill to sill over the driver's head, well above the horizon ahead.
    shell.push(tube([[-0.86, -0.62, -0.18], [-0.8, -0.2, -0.42], [-0.56, 0.36, -0.66], [0, 0.6, -0.76], [0.56, 0.36, -0.66], [0.8, -0.2, -0.42], [0.86, -0.62, -0.18]], 0.017))
    // A slim dash: a rounded blade across the front, thickest in the middle.
    shell.push(sweep(-1.0, 1.0, 72, 16, (v, a) => {
      // Thinning toward its ends, which close on a round nose and never a cut edge.
      const end = Math.min(1, Math.max(0, (1.0 - Math.abs(a)) / 0.16)), cap = Math.sqrt(1 - (1 - end) ** 2)
      const fade = ease((1.0 - Math.abs(a)) / 0.5), th = Math.PI * 2 * v
      return [0.86 + 0.11 * cap * (0.45 + 0.55 * fade) * Math.cos(th), -0.44 + 0.03 * cap * (0.5 + 0.5 * fade) * Math.sin(th)]
    }))
    accent.push(tube([[-0.4, -0.405, -0.74], [0, -0.405, -0.865], [0.4, -0.405, -0.74]], 0.004))
  } else if (treatment === 2) {
    // A coaming round the front and sides: a rounded ridge that sinks away behind the shoulders.
    shell.push(sweep(-1.9, 1.9, 120, 20, (v, a) => {
      const end = Math.min(1, Math.max(0, (1.9 - Math.abs(a)) / 0.2)), cap = Math.sqrt(1 - (1 - end) ** 2)
      const fade = ease((1.9 - Math.abs(a)) / 0.9), th = Math.PI * v
      return [0.98 - 0.2 * cap * Math.cos(th), -0.54 + 0.15 * fade * cap * Math.sin(th) - 0.1 * (1 - fade)]
    }))
    accent.push(sweep(-0.9, 0.9, 80, 6, (v, a) => {
      const th = Math.PI * 2 * v
      return [0.985 + 0.0035 * Math.cos(th), -0.388 + 0.0035 * Math.sin(th) + 0 * a]
    }))
  } else if (treatment === 3) {
    // A strip of instruments hanging under the sightline: a capsule in section, bowed round the driver.
    shell.push(sweep(-0.42, 0.42, 56, 16, (v, a) => {
      // Round ends, as a capsule has: the section closes on a quarter circle over its last 4 cm.
      const end = Math.min(1, Math.max(0, (0.42 - Math.abs(a)) / 0.05)), fade = Math.sqrt(1 - (1 - end) ** 2), th = Math.PI * 2 * v
      return [0.8 + 0.03 * fade * Math.cos(th), -0.37 + 0.022 * fade * Math.sin(th)]
    }))
    accent.push(tube([[-0.24, -0.345, -0.762], [0, -0.345, -0.8], [0.24, -0.345, -0.762]], 0.003))
    // The foot of the glass: a hairline round the front, the only sign of the canopy.
    accent.push(sweep(-1.5, 1.5, 120, 6, (v, a) => {
      const fade = ease((1.5 - Math.abs(a)) / 0.6), th = Math.PI * 2 * v
      return [1.02 + 0.002 * fade * Math.cos(th), -0.56 + 0.002 * fade * Math.sin(th)]
    }))
  } else if (treatment === 4) {
    // A rail round the near edge of the bonnet, where the hull's dark tub lip shows today:
    // a slim rounded blade, close under the sightline's foot, thinning to a round nose behind
    // each shoulder. Low enough that it lies wholly below the bonnet's far edge.
    shell.push(sweep(-1.45, 1.45, 96, 14, (v, a) => {
      const end = Math.min(1, Math.max(0, (1.45 - Math.abs(a)) / 0.18)), cap = Math.sqrt(1 - (1 - end) ** 2), th = Math.PI * 2 * v
      // Nearer the eye than the bonnet's own lip, or the bonnet hides it: at 0.66 m out it lay under the hull.
      return [0.4 + 0.03 * cap * Math.cos(th), -0.262 + 0.013 * cap * Math.sin(th)]
    }))
    // The teal line the buggy already wears, along the rail's top edge ahead.
    accent.push(sweep(-0.7, 0.7, 64, 6, (v, a) => {
      const end = Math.min(1, Math.max(0, (0.7 - Math.abs(a)) / 0.1)), th = Math.PI * 2 * v
      return [0.402 + 0.002 * end * Math.cos(th), -0.248 + 0.002 * end * Math.sin(th)]
    }))
  }
  return { shell, accent }
}

/**
 * Shows a treatment in place of a vehicle's own body while the cockpit camera rides it.
 * Built on first use, so a game that never turns a treatment on pays nothing.
 */
export class CockpitPreview {
  private group: THREE.Group | null = null
  private built = 0
  /** What the treatment hid of the vehicle's own body, with how each was before. */
  private readonly hidden = new Map<THREE.Object3D, boolean>()
  private readonly eye = new THREE.Vector3()

  constructor(private readonly vehicle: THREE.Object3D, private readonly seat: THREE.Object3D) {}

  /** Call every drawn frame with the game's camera. */
  update(camera: THREE.Camera | undefined): void {
    const treatment = Math.round(cockpitTreatment.value)
    const riding = treatment > 0 && Math.round(Number(params.get('camera.mode')?.value ?? 0)) === 1 && !!camera &&
      this.seat.getWorldPosition(this.eye).distanceTo(camera.position) < 0.6
    if (!riding) { this.restore(); return }
    if (this.built !== treatment) this.build(treatment)
    // The bonnet treatment keeps the whole buggy in view and only adds to it.
    if (treatment === 4) { for (const [object, wasVisible] of this.hidden) object.visible = wasVisible; this.hidden.clear() }
    // Every frame: the vehicle shows its own body again each update, and its model can load late.
    else for (const child of this.vehicle.children) {
      if (child === this.group || child === this.seat || !child.visible) continue
      if (!this.hidden.has(child)) this.hidden.set(child, true)
      child.visible = false
    }
    this.group!.visible = true
  }

  private build(treatment: number): void {
    this.discard()
    const parts = cockpitParts(treatment)
    const shell = new THREE.MeshStandardMaterial({ color: SHELL, roughness: 0.34, metalness: 0.55, side: THREE.DoubleSide })
    const accent = new THREE.MeshBasicMaterial({ color: ACCENT })
    const group = new THREE.Group()
    group.name = 'cockpit-preview'
    for (const g of parts.shell) group.add(new THREE.Mesh(g, shell))
    for (const g of parts.accent) group.add(new THREE.Mesh(g, accent))
    group.position.copy(this.seat.position)
    this.vehicle.add(group)
    this.group = group
    this.built = treatment
  }

  private restore(): void {
    for (const [object, wasVisible] of this.hidden) object.visible = wasVisible
    this.hidden.clear()
    if (this.group) this.group.visible = false
  }

  private discard(): void {
    if (!this.group) return
    this.group.removeFromParent()
    const materials = new Set<THREE.Material>()
    this.group.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); materials.add(m.material as THREE.Material) } })
    for (const m of materials) m.dispose()
    this.group = null
    this.built = 0
  }

  dispose(): void { this.restore(); this.discard() }
}
