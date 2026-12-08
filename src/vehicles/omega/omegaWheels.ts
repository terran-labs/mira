/**
 * The Omega's running gear, drawn (issue 451): every wheel of a build in two instanced draws,
 * the rubber and the metal, so four wheels or six cost the same. Each instance is placed once
 * a frame from the suspension: where its hub is, how far it is steered, how far it has turned.
 *
 *   road     a squared tyre with tread blocks on a five spoke wheel
 *   offroad  the same wheel, drawn larger and wider, with two rows of tall knobs
 *   tracks   a triangular pod on each hub: a rubber belt round a drive sprocket and two idlers.
 *            A pod does not spin; it rocks on its hub to lie along the ground.
 *
 * Everything is built at the standard size, axle along X, and scaled per instance, so the live
 * tyre size setting moves no vertices.
 */
import * as T from 'three/webgpu'
import { Batch, craftMaterial, disposeCraft } from './craftKit'
import { OMEGA, OMEGA_COLOURS } from './omegaBody'
import type { OmegaRunningGear } from './omegaChassis'

/** A pod's belt runs round these three centres (z along the body, y up from the hub), at POD_CORNER. */
const POD_CENTRES: readonly (readonly [number, number])[] = [[0, 0.02], [-0.5, -0.34], [0.5, -0.34]]
const POD_CORNER = 0.15
/** From a pod's hub down to the bottom of its belt, at size 1: what stands in for a wheel's radius. */
export const POD_RADIUS = 0.34 + POD_CORNER
const POD_WIDTH = 0.4

/** The outline of a belt round `centres` at distance `r`, counter-clockwise, as shape points. */
function beltOutline(centres: readonly (readonly [number, number])[], r: number, steps = 6): T.Vector2[] {
  const points: T.Vector2[] = [], n = centres.length
  // Signed area decides which way round the centres run, so the arcs always bulge outward.
  let area = 0
  for (let i = 0; i < n; i++) { const a = centres[i], b = centres[(i + 1) % n]; area += a[0] * b[1] - b[0] * a[1] }
  const order = area > 0 ? [...centres] : [...centres].reverse()
  for (let i = 0; i < n; i++) {
    const before = order[(i + n - 1) % n], at = order[i], after = order[(i + 1) % n]
    // Outward normals of the edge arriving and the edge leaving this corner.
    let from = Math.atan2(at[1] - before[1], at[0] - before[0]) - Math.PI / 2
    let to = Math.atan2(after[1] - at[1], after[0] - at[0]) - Math.PI / 2
    while (to < from) to += Math.PI * 2
    for (let s = 0; s <= steps; s++) {
      const angle = from + (to - from) * s / steps
      points.push(new T.Vector2(at[0] + Math.cos(angle) * r, at[1] + Math.sin(angle) * r))
    }
  }
  return points
}

export class OmegaWheels {
  readonly object = new T.Group()
  /** The rubber, then the metal. */
  readonly meshes: T.InstancedMesh[] = []
  private readonly matrix = new T.Matrix4()
  private readonly place = new T.Vector3()
  private readonly turn = new T.Quaternion()
  private readonly size = new T.Vector3()
  private readonly euler = new T.Euler(0, 0, 0, 'YXZ')

  constructor(readonly gear: OmegaRunningGear, readonly count: number) {
    this.object.name = `omega-${gear}`
    const rubber = craftMaterial('tyre', 0x0a0a0b, { roughness: 0.95 })
    const steel = craftMaterial('chrome', OMEGA_COLOURS.steel, { roughness: 0.35, metalness: 0.9 })
    const b = new Batch()
    if (gear === 'tracks') this.pod(b, rubber, steel)
    else this.wheel(b, rubber, steel, gear === 'offroad')
    const holder = new T.Group()
    for (const part of b.build(holder, this.object.name)) {
      const mesh = new T.InstancedMesh(part.geometry, part.material, count)
      mesh.name = part.name
      mesh.castShadow = mesh.receiveShadow = true
      // The wheels never leave the body: one fixed sphere round it, so no instance is measured each frame.
      mesh.boundingSphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 5.5)
      this.meshes.push(mesh)
      this.object.add(mesh)
    }
    for (let i = 0; i < count; i++) this.set(i, 0, 0, 0, 0, 0, 1, 1)
    this.commit()
  }

  /** A wheel at the standard size: the tyre, its tread, a dark rim, a steel hub and five spokes. */
  private wheel(b: Batch, rubber: T.Material, steel: T.Material, knobbly: boolean): void {
    const r = OMEGA.wheelRadius, w = OMEGA.wheelWidth, side: [number, number, number] = [0, 0, Math.PI / 2]
    b.add(rubber, new T.CylinderGeometry(r, r, w, 24, 1, true), [0, 0, 0], side)
    for (const end of [-1, 1]) {
      b.add(rubber, new T.RingGeometry(r * 0.6, r, 24), [end * w / 2, 0, 0], [0, end * Math.PI / 2, 0])
      // The rim's dark barrel, set in from the sidewall.
      b.add(rubber, new T.CylinderGeometry(r * 0.6, r * 0.6, 0.02, 16), [end * (w / 2 - 0.05), 0, 0], side)
      b.add(steel, new T.CylinderGeometry(0.1, 0.1, 0.04, 10), [end * (w / 2 - 0.03), 0, 0], side)
      for (let s = 0; s < 5; s++) {
        const a = s / 5 * Math.PI * 2
        b.box(steel, [0.02, r * 0.5, 0.06], [end * (w / 2 - 0.04), Math.cos(a) * r * 0.35, Math.sin(a) * r * 0.35], [a, 0, 0])
      }
    }
    // Tread: blocks round the tyre, so a turning wheel is seen to turn. Knobbly tyres carry two staggered rows of tall ones.
    const blocks = knobbly ? 14 : 18, tall = knobbly ? 0.05 : 0.016
    for (let row = 0; row < (knobbly ? 2 : 1); row++) for (let s = 0; s < blocks; s++) {
      const a = (s + row * 0.5) / blocks * Math.PI * 2
      const x = knobbly ? (row ? 1 : -1) * w * 0.25 : 0
      b.box(rubber, [knobbly ? w * 0.42 : w * 0.9, tall, knobbly ? 0.09 : 0.07], [x, Math.cos(a) * (r + tall / 2), Math.sin(a) * (r + tall / 2)], [a, 0, 0])
    }
  }

  /** A track pod at size 1: the belt as one band round three wheels, lugs along its run, and the wheels in steel. */
  private pod(b: Batch, rubber: T.Material, steel: T.Material): void {
    const outer = new T.Shape(beltOutline(POD_CENTRES, POD_CORNER))
    outer.holes.push(new T.Path(beltOutline(POD_CENTRES, POD_CORNER - 0.045).reverse()))
    const belt = new T.ExtrudeGeometry(outer, { depth: POD_WIDTH, bevelEnabled: false, curveSegments: 1 })
    // The shape was drawn along the body (its x) and up (its y); stand it up along Z with its depth across X.
    belt.rotateY(Math.PI / 2)
    b.add(rubber, belt, [-POD_WIDTH / 2, 0, 0])
    // Lugs on the ground run.
    for (let s = 0; s < 9; s++) b.box(rubber, [POD_WIDTH, 0.03, 0.05], [0, -POD_RADIUS - 0.012, -0.48 + s * 0.12])
    const side: [number, number, number] = [0, 0, Math.PI / 2]
    // The drive sprocket on the hub and an idler at each foot, inside the belt.
    b.add(steel, new T.CylinderGeometry(0.1, 0.1, POD_WIDTH * 0.8, 10), [0, POD_CENTRES[0][1], 0], side)
    for (const [z, y] of POD_CENTRES.slice(1)) b.add(steel, new T.CylinderGeometry(0.1, 0.1, POD_WIDTH * 0.8, 10), [0, y, z], side)
    // The frame that joins them: two struts down from the hub and a beam along the foot.
    for (const sign of [-1, 1]) b.box(steel, [0.06, 0.04, 0.62], [0, -0.16, sign * 0.25], [sign * 0.62, 0, 0])
    b.box(steel, [0.06, 0.05, 1], [0, -0.34, 0])
  }

  /**
   * Place wheel `i`: its hub in the body's frame, its steering angle about +Y, how far it has
   * turned about its axle (for a pod, how far it rocks), and its size and width as multiples
   * of the standard.
   */
  set(i: number, x: number, y: number, z: number, steer: number, spin: number, size: number, width: number): void {
    this.euler.set(spin, steer, 0)
    this.matrix.compose(this.place.set(x, y, z), this.turn.setFromEuler(this.euler), this.size.set(width, size, size))
    for (const mesh of this.meshes) mesh.setMatrixAt(i, this.matrix)
  }

  /** Send this frame's placements to the renderer. */
  commit(): void {
    for (const mesh of this.meshes) mesh.instanceMatrix.needsUpdate = true
  }

  /** Triangles drawn: each mesh's, times the wheels. */
  get triangles(): number {
    let n = 0
    for (const mesh of this.meshes) n += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3 * this.count
    return n
  }

  dispose(): { geometries: number; materials: number } {
    for (const mesh of this.meshes) mesh.dispose()
    return disposeCraft(this.object)
  }
}
