/**
 * The cockpit as seen from the seat: a smooth matte bowl with a slim rail (#213).
 *
 * The owner, 4 December 2026: no hexagon shapes or patches of different coloured materials
 * inside any cockpit; cockpits are "simple, smooth little bowls, smooth, gentle, matte
 * surfaces so they're not distracting"; and a slim rail round the near edge, done the same
 * for all vehicles.
 *
 * One module for every vehicle. While the cockpit camera rides the vehicle its player drives,
 * the vehicle's own body is hidden from that view and this stands in for it: one shallow
 * bowl round the driver, one matte material in one quiet colour (the vehicle's own tint,
 * darkened), and round its rim a slim rail with a thin teal line. Nothing rises above the
 * rim, which lies well under the horizon, so nothing crosses the sky or the scope. From
 * outside, and for every other player, the vehicle is unchanged.
 *
 * `vehicle.cockpitTreatment` picks it: 0 is the cockpit as shipped, the default, until the
 * owner chooses; 1 to 3 are three variants of this one direction.
 *
 *   1 Shallow   a shallow bowl with a hairline rail.
 *   2 Deep      a deeper bowl with a slightly fuller rail.
 *   3 Night     the shallow bowl; its teal line glows faintly after dark only.
 *
 * The bowl is opaque (nothing for the water's draw order). It is made when the vehicle is,
 * if a treatment is chosen then, so the vehicle's own warm-up builds its two materials under
 * the veil; chosen later in play it is made on the spot, which is for previewing only.
 */
import * as THREE from 'three/webgpu'
import { defineParam, params } from '../../shared/params'

const G = { group: 'Vehicle looks', scope: 'client' as const }
export const cockpitTreatment = defineParam({ ...G, id: 'vehicle.cockpitTreatment', label: 'Cockpit (preview): 0 shipped, 1 shallow bowl, 2 deep bowl, 3 shallow with a night line', default: 0, min: 0, max: 3, step: 1 })
export const cockpitBowlDepth = defineParam({ ...G, id: 'cockpit.bowlDepth', label: 'Cockpit bowl depth (1 as designed)', default: 1, min: 0.4, max: 2, step: 0.05 })
export const cockpitRail = defineParam({ ...G, id: 'cockpit.railThickness', label: 'Cockpit rail thickness (1 as designed)', default: 1, min: 0.3, max: 3, step: 0.05 })
export const cockpitTint = defineParam({ ...G, id: 'cockpit.tint', label: 'Cockpit takes the vehicle\'s colour (0 grey, 1 all of it)', default: 0.4, min: 0, max: 1, step: 0.05 })

/** Each variant: how far the bowl's floor lies under its rim, the rail's radius, metres, and whether its line glows at night. */
const VARIANTS = [null, { depth: 0.2, rail: 0.007, night: false }, { depth: 0.36, rail: 0.012, night: false }, { depth: 0.2, rail: 0.007, night: true }] as const
/** The rim: this far out from the eye and this far below it, all the way round (21 degrees under the horizon). */
const RIM_OUT = 0.82, RIM_DOWN = 0.315
const TEAL = new THREE.Color(0x49e6ff), GREY = new THREE.Color(0x565b62)

/** A surface swept all the way round the driver: `section(v)` is (out from the eye, up) at `v` across it. One welded grid, smooth normals. */
function ring(around: number, across: number, section: (v: number) => [number, number]): THREE.BufferGeometry {
  const pos: number[] = [], index: number[] = []
  for (let i = 0; i < around; i++) {
    const a = i / around * Math.PI * 2
    for (let j = 0; j <= across; j++) { const [r, y] = section(j / across); pos.push(Math.sin(a) * r, y, -Math.cos(a) * r) }
  }
  for (let i = 0; i < around; i++) for (let j = 0; j < across; j++) {
    const p = i * (across + 1) + j, q = ((i + 1) % around) * (across + 1) + j
    index.push(p, q, p + 1, p + 1, q, q + 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
  g.setIndex(index)
  g.computeVertexNormals()
  return g
}

/** The bowl, its rail and the rail's line for a variant, in the eye's frame (forward -Z, up +Y, metres). */
export function cockpitBowlParts(variant: number, depthScale = 1, railScale = 1): { bowl: THREE.BufferGeometry; rail: THREE.BufferGeometry; line: THREE.BufferGeometry } | null {
  const v = VARIANTS[Math.max(0, Math.min(3, Math.round(variant)))]
  if (!v) return null
  const depth = v.depth * depthScale, rail = v.rail * railScale, lip = 0.03
  // From the floor under the driver out and up to the rim in one curve, then over a rounded
  // lip and down the outside a little, so the rim is never a thin edge.
  const bowl = ring(96, 28, (t) => {
    if (t < 0.8) { const k = t / 0.8, e = Math.sin(k * Math.PI / 2); return [0.1 + (RIM_OUT - lip - 0.1) * e, -RIM_DOWN - lip - depth * (1 - k * k)] }
    const phi = Math.PI * (t - 0.8) / 0.2
    return [RIM_OUT - lip * Math.cos(phi) + (phi > Math.PI * 0.99 ? 0 : 0), -RIM_DOWN - lip + lip * Math.sin(phi) - (t > 0.99 ? 0.06 : 0)]
  })
  // The rail sits on the rim's crown; the line is a hair on top of the rail.
  const top = -RIM_DOWN + rail * 0.6
  return {
    bowl,
    rail: ring(96, 10, (t) => [RIM_OUT - lip + rail * 1.6 * Math.cos(t * Math.PI * 2), top + rail * Math.sin(t * Math.PI * 2)]),
    line: ring(96, 6, (t) => [RIM_OUT - lip + rail * 0.3 * Math.cos(t * Math.PI * 2), top + rail + rail * 0.3 * Math.sin(t * Math.PI * 2)]),
  }
}

export class CockpitBowl {
  private group: THREE.Group | null = null
  private key = ''
  private night = false
  private readonly matte = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 })
  private readonly lineMaterial = new THREE.MeshBasicMaterial()
  /** What was hidden of the vehicle's own body, with how each was before. */
  private readonly hidden = new Map<THREE.Object3D, boolean>()
  private readonly eye = new THREE.Vector3()

  /**
   * `vehicle` is the vehicle's object, `seat` the driver's eye on it, `tint` its body colour
   * as it is now, and `exposure` the renderer's tone-mapping exposure (raised at night).
   */
  constructor(
    private readonly vehicle: THREE.Object3D, private readonly seat: THREE.Object3D,
    private readonly tint: () => THREE.Color, private readonly exposure: () => number,
  ) {
    // Made with the vehicle when a treatment is already chosen, so its warm-up builds it unseen.
    if (Math.round(cockpitTreatment.value) > 0) this.build()
  }

  private wanted(): string {
    return `${Math.round(cockpitTreatment.value)} ${cockpitBowlDepth.value} ${cockpitRail.value}`
  }

  private build(): void {
    this.discard()
    const variant = Math.round(cockpitTreatment.value)
    const parts = cockpitBowlParts(variant, cockpitBowlDepth.value, cockpitRail.value)
    this.key = this.wanted()
    if (!parts) return
    this.night = VARIANTS[variant]!.night
    const group = new THREE.Group()
    group.name = 'cockpit-bowl'
    for (const g of [parts.bowl, parts.rail]) { const mesh = new THREE.Mesh(g, this.matte); mesh.castShadow = false; mesh.receiveShadow = false; group.add(mesh) }
    group.add(new THREE.Mesh(parts.line, this.lineMaterial))
    group.position.copy(this.seat.position)
    group.visible = false
    this.vehicle.add(group)
    this.group = group
  }

  /** Call at the end of the vehicle's update, every drawn frame, with the game's camera and whether this player drives it. */
  update(camera: THREE.Camera | undefined, local: boolean): void {
    const variant = Math.round(cockpitTreatment.value)
    const riding = local && variant > 0 && Math.round(Number(params.get('camera.mode')?.value ?? 0)) === 1 && !!camera &&
      this.seat.getWorldPosition(this.eye).distanceTo(camera.position) < 0.6
    if (!riding) { this.restore(); return }
    if (this.key !== this.wanted()) this.build()
    if (!this.group) return
    // One quiet colour: the vehicle's own, greyed and darkened. Matte, so it takes no highlight.
    this.matte.color.copy(GREY).lerp(this.tint(), cockpitTint.value).multiplyScalar(0.5)
    // The line is unlit, so the exposure the night raises would brighten it. It is held down
    // against that: quieter after dark in the plain variants, steady in the night variant, where
    // it is the one thing in the cockpit that shows at night.
    const lift = Math.max(1, this.exposure())
    this.lineMaterial.color.copy(TEAL).multiplyScalar(this.night ? 0.5 / lift : 0.5 / lift ** 1.5)
    // Every frame: a vehicle shows its own body again in its update, and its model can load late.
    for (const child of this.vehicle.children) {
      if (child === this.group || child === this.seat || !child.visible) continue
      if (!this.hidden.has(child)) this.hidden.set(child, true)
      child.visible = false
    }
    this.group.visible = true
  }

  private restore(): void {
    for (const [object, wasVisible] of this.hidden) object.visible = wasVisible
    this.hidden.clear()
    if (this.group) this.group.visible = false
  }

  private discard(): void {
    if (!this.group) return
    this.group.removeFromParent()
    this.group.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose() })
    this.group = null
  }

  dispose(): void { this.restore(); this.discard(); this.matte.dispose(); this.lineMaterial.dispose() }
}
