/**
 * The Cyber's running gear between body and wheels (issue 450): for every wheel a double wishbone
 * (two legs to each arm), a coilover from the lower arm up into the well, and a half shaft from
 * the well's inner wall to the hub. Three instanced draws for the whole
 * truck whatever its wheel count (arms, coilovers, shafts), re-posed each frame from
 * the drawn hub so the arms swing and the coilover shortens as the wheel rises.
 *
 * Inboard points sit on the well's inner wall (cyber_build.py: the wells are cut from 0.54 m out,
 * times the build's width), so nothing crosses solid body. Track pods carry their own bogies and
 * get none of this.
 */
import * as T from 'three/webgpu'
import { retire } from '../../core/retire'
import type { WheelSpec } from '../MiraBuggy'
import { coilover, damperGeometry } from '../skins/coilover'
import { mergedMaterial } from '../skins/mergeStatic'
import { roadStudy } from './standardStudy'

/** Per build: the well's inner wall (half width, m), the hub's drawn rest height over the drawing's ground, and the drawing's ground. */
export interface LinkageFrame {
  readonly wall: number
  readonly restHubY: number
  readonly ground: number
  /** How far inboard of the hub the ball joints sit (inside the wheel's dish). */
  readonly joint: number
}

/** Parts per wheel: four arm legs, one shock body, one spring, one shaft. */
const LEGS = 4

const UP = new T.Vector3(0, 1, 0)

/** A unit cylinder or box along +Y from y = 0 to y = 1, normals only (the wheels' vertex layout: no uv). */
function unitAlongY(geo: T.BufferGeometry): T.BufferGeometry {
  geo.translate(0, 0.5, 0)
  geo.deleteAttribute('uv')
  return geo
}

export class CyberLinkages {
  readonly object = new T.Group()
  private readonly arms: T.InstancedMesh
  private readonly shocks: T.InstancedMesh
  private readonly shockMaterial: T.Material
  private readonly shafts: T.InstancedMesh
  private readonly owned: T.BufferGeometry[] = []
  private readonly m = new T.Matrix4()
  private readonly q = new T.Quaternion()
  private readonly a = new T.Vector3()
  private readonly b = new T.Vector3()
  private readonly d = new T.Vector3()
  private readonly s = new T.Vector3()
  private readonly joint = new T.Vector3()
  private readonly lowerJoint = new T.Vector3()
  private readonly seat = new T.Vector3()

  constructor(private readonly layout: readonly WheelSpec[], private readonly frame: LinkageFrame, mats: { arm: T.Material; shock: T.MeshStandardMaterial; spring: T.MeshStandardMaterial; shaft: T.Material }) {
    this.object.name = 'cyber-linkages'
    const n = layout.length
    const make = (geo: T.BufferGeometry, mat: T.Material, count: number, name: string) => {
      this.owned.push(geo)
      const mesh = new T.InstancedMesh(geo, mat, count)
      mesh.name = name
      mesh.castShadow = false
      mesh.receiveShadow = true
      mesh.frustumCulled = false
      this.object.add(mesh)
      return mesh
    }
    this.arms = make(unitAlongY(new T.BoxGeometry(1, 1, 1)), mats.arm, n * LEGS, 'cyber-arms')
    const damper = roadStudy ? coilover(.028, .052, .35, 5) : damperGeometry(
      unitAlongY(new T.CylinderGeometry(.028, .028, 1, 10)),
      unitAlongY(new T.CylinderGeometry(.052, .052, 1, 12, 1, true)).scale(1, .65, 1).translate(0, .35, 0),
    )
    this.shockMaterial = mergedMaterial([mats.shock, mats.spring])
    this.shocks = make(damper, this.shockMaterial, n, 'cyber-shocks')
    this.shafts = make(unitAlongY(new T.CylinderGeometry(1, 1, 1, 8, 1)), mats.shaft, n, 'cyber-shafts')
    for (let i = 0; i < n; i++) this.setWheel(i, this.a.set(layout[i].side * (frame.wall + 0.36), frame.restHubY - frame.ground, 0), 0)
  }

  /** A part from a to b with cross-section `w` by `h` (box) or radius `w` (cylinder). */
  private place(mesh: T.InstancedMesh, index: number, a: T.Vector3, b: T.Vector3, w: number, h = w): void {
    const d = this.d.subVectors(b, a)
    const len = d.length()
    if (len < 1e-5) d.set(0, 1, 0)
    else d.multiplyScalar(1 / len)
    this.q.setFromUnitVectors(UP, d)
    this.m.compose(a, this.q, this.s.set(w, Math.max(len, 1e-4), h))
    mesh.setMatrixAt(index, this.m)
  }

  /** Re-pose wheel `index`'s linkage to its drawn hub (body frame). */
  setWheel(index: number, hub: T.Vector3, _steer: number): void {
    const w = this.layout[index]
    if (!w || !Number.isFinite(hub.x) || !Number.isFinite(hub.y) || !Number.isFinite(hub.z)) return
    const side = w.side
    const f = this.frame
    const rest = f.restHubY - f.ground
    const z = hub.z
    const jointX = hub.x - side * f.joint
    // Inboard pivots on the well wall, 0.16 m fore and aft of the hub: the wishbone's two legs.
    const wall = side * (f.wall + 0.02)
    this.lowerJoint.set(jointX, hub.y - 0.11, z)
    this.joint.set(jointX, hub.y + 0.13, z)
    let k = index * LEGS
    for (const dz of [-0.17, 0.17]) {
      this.place(this.arms, k++, this.a.set(wall, rest - 0.13, z + dz), this.lowerJoint, 0.045, 0.03)
      this.place(this.arms, k++, this.a.set(wall, rest + 0.15, z + dz * 0.8), this.joint, 0.035, 0.025)
    }
    // Coilover: from 70% out along the lower arm up and in to its tower in the well.
    this.seat.set(wall + (jointX - wall) * 0.7, rest - 0.13 + (hub.y - 0.11 - (rest - 0.13)) * 0.7, z - 0.02)
    this.b.set(wall + side * 0.06, rest + 0.42, z - 0.05)
    this.place(this.shocks, index, this.seat, this.b, 1)
    // Half shaft: well wall to hub centre.
    this.place(this.shafts, index, this.a.set(wall, rest + 0.01, z), this.b.set(jointX, hub.y, z), 0.03)
    this.arms.instanceMatrix.needsUpdate = true
    this.shocks.instanceMatrix.needsUpdate = true
    this.shafts.instanceMatrix.needsUpdate = true
  }

  private disposed = false

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.arms.dispose()
    this.shocks.dispose()
    this.shockMaterial.dispose()
    this.shafts.dispose()
    for (const g of this.owned) g.dispose()
    this.object.removeFromParent()
    retire(this.object)
  }
}
