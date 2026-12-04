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
 * `vehicle.cockpitTreatment` picks it: 0 is the cockpit as shipped; 1 is the bowl, on in
 * beta for the owner to judge (`betaDefault`); 2 is a lower, narrower bowl that takes about
 * an eighth of the view where 1 takes a fifth.
 *
 * The bowl is opaque (nothing for the water's draw order) and lit like anything else: no
 * part of it glows. It is made as soon as its vehicle is, when a treatment is chosen then,
 * and handed to the covered entry precompile (`cockpitBowlMeshes`, through Materialize's
 * precompile list), so its materials are built under the veil and nothing is built when the
 * driver first looks out from the seat. Chosen later in play it is made on the spot.
 */
import * as THREE from 'three/webgpu'
import { defineParam, params } from '../../shared/params'

const G = { group: 'Vehicle looks', scope: 'client' as const }
export const cockpitTreatment = defineParam({ ...G, id: 'vehicle.cockpitTreatment', label: 'Cockpit (preview): 0 shipped, 1 smooth bowl, 2 low narrow bowl', default: 0, betaDefault: 1, min: 0, max: 2, step: 1 })
export const cockpitBowlDepth = defineParam({ ...G, id: 'cockpit.bowlDepth', label: 'Cockpit bowl depth (1 as designed)', default: 1, min: 0.4, max: 2, step: 0.05 })
export const cockpitRail = defineParam({ ...G, id: 'cockpit.railThickness', label: 'Cockpit rail thickness (1 as designed)', default: 1, min: 0.3, max: 3, step: 0.05 })
export const cockpitTint = defineParam({ ...G, id: 'cockpit.tint', label: 'Cockpit takes the vehicle\'s colour (0 grey, 1 all of it)', default: 0.12, min: 0, max: 1, step: 0.01 })

/**
 * Each variant: the rim's distance out from the eye and below it, all the way round, how far
 * the floor lies under the rim, and the rail's radius, metres. 1 has its rim 21 degrees under
 * the horizon; 2 has it 31 degrees under, nearer in.
 */
const VARIANTS = [null, { out: 0.82, down: 0.315, depth: 0.2, rail: 0.007 }, { out: 0.58, down: 0.35, depth: 0.16, rail: 0.006 }] as const
/** A warm neutral grey, which the vehicle's own colour only tints, and the teal the rail's line leans to. */
const TEAL = new THREE.Color(0x49e6ff), GREY = new THREE.Color(0x6a6761)

/** Every bowl that exists now, for the covered entry precompile. */
const live = new Set<THREE.Group>()
/** The meshes of every cockpit bowl, hidden or not: the covered precompile shows them for its draw so their materials are built unseen. */
export function* cockpitBowlMeshes(): Iterable<THREE.Mesh> {
  for (const group of live) for (const child of group.children) yield child as THREE.Mesh
}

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
  const v = VARIANTS[Math.max(0, Math.min(2, Math.round(variant)))]
  if (!v) return null
  const depth = v.depth * depthScale, rail = v.rail * railScale, lip = 0.03, RIM_OUT = v.out, RIM_DOWN = v.down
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
  private readonly matte = new THREE.MeshStandardMaterial({ name: 'cockpit-bowl', roughness: 1, metalness: 0 })
  /** The rail's line: the same matte surface in a lighter tone. Lit, so it is never brighter than the scene. */
  private readonly lineMaterial = new THREE.MeshStandardMaterial({ name: 'cockpit-bowl-line', roughness: 1, metalness: 0 })
  /** What was hidden of the vehicle's own body, with how each was before. */
  private readonly hidden = new Map<THREE.Object3D, boolean>()
  private readonly carried = new THREE.Vector3()
  private readonly turn = new THREE.Quaternion()

  /**
   * `vehicle` is the vehicle's object, `seat` the driver's eye on it, and `tint` its body
   * colour as it is now.
   */
  constructor(
    private readonly vehicle: THREE.Object3D, private readonly seat: THREE.Object3D,
    private readonly tint: () => THREE.Color,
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
    const group = new THREE.Group()
    group.name = 'cockpit-bowl'
    for (const g of [parts.bowl, parts.rail]) { const mesh = new THREE.Mesh(g, this.matte); mesh.castShadow = false; mesh.receiveShadow = false; group.add(mesh) }
    const line = new THREE.Mesh(parts.line, this.lineMaterial); line.castShadow = false; line.receiveShadow = false; group.add(line)
    group.position.copy(this.seat.position)
    group.visible = false
    this.vehicle.add(group)
    this.group = group
    live.add(group)
    this.paint()
  }

  /** Call at the end of the vehicle's update, every drawn frame, with the game's camera and whether this player drives it. */
  update(camera: THREE.Camera | undefined, local: boolean): void {
    const variant = Math.round(cockpitTreatment.value)
    // The chase camera says whose seat the lens is in (ChaseCamera's CameraSeat). Its word,
    // not the lens's distance from the seat: the water's lens rule holds the lens clear of a
    // surface and eases it through over a second, metres from a seat that has gone under, and
    // a distance test dropped the bowl for exactly those frames.
    const seated = camera?.userData?.seat as { vehicle: THREE.Object3D; at: THREE.Vector3 } | null | undefined
    const riding = local && variant > 0 && Math.round(Number(params.get('camera.mode')?.value ?? 0)) === 1 && !!camera && seated?.vehicle === this.vehicle
    if (!riding) { this.restore(); return }
    if (this.key !== this.wanted()) this.build()
    if (!this.group) return
    this.paint()
    // The bowl is the cockpit round the eye, so it goes where the lens has been carried from
    // the seat (nowhere, except through a water surface). Both ends are the last frame's, so a
    // fast vehicle's travel cancels out of the difference.
    this.carried.subVectors(camera.position, seated.at).applyQuaternion(this.vehicle.getWorldQuaternion(this.turn).invert())
    this.group.position.copy(this.seat.position).add(this.carried)
    // Every frame: a vehicle shows its own body again in its update, and its model can load late.
    // Its lamps and their beams (the effects root) and any light stay: the driver still sees by them.
    for (const child of this.vehicle.children) {
      if (child === this.group || child === this.seat || !child.visible || child.name === 'Vehicle effects' || (child as THREE.Light).isLight) continue
      if (!this.hidden.has(child)) this.hidden.set(child, true)
      child.visible = false
    }
    this.group.visible = true
  }

  /** One quiet neutral: warm grey with a hint of the vehicle's colour, mid-dark. Matte, so it takes no highlight and dims with the light. */
  private paint(): void {
    this.matte.color.copy(GREY).lerp(this.tint(), cockpitTint.value).multiplyScalar(0.42)
    // The line: the same surface, lighter, leaning a little to the buggy's teal. Present by day, and no brighter than what lights it.
    this.lineMaterial.color.copy(GREY).lerp(TEAL, 0.3).multiplyScalar(0.95)
  }

  private restore(): void {
    for (const [object, wasVisible] of this.hidden) object.visible = wasVisible
    this.hidden.clear()
    if (this.group) this.group.visible = false
  }

  private discard(): void {
    if (!this.group) return
    this.group.removeFromParent()
    live.delete(this.group)
    this.group.traverse(o => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose() })
    this.group = null
  }

  dispose(): void { this.restore(); this.discard(); this.matte.dispose(); this.lineMaterial.dispose() }
}
