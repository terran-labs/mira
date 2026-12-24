/**
 * The Omega's suspension and drive linkages, drawn (issue 451): what joins each wheel to the
 * body. Per wheel, an upper and a lower control arm from the frame out to the knuckle, a coilover
 * from the frame down to the lower arm, and a half-shaft from the drive unit out to the hub. They
 * are generated here, not modelled into omega-*.glb, because they move: every one is placed once a
 * frame from where the suspension has the hub, so the arms swing and the shocks squeeze as the
 * wheel rides.
 *
 * Arms, shafts and coilovers update separate ranges of one packed showroom draw.
 * Track pods hang on their own mounts (trackPod.ts), so a tracked build draws none.
 *
 * Frame: the body's (+X right, +Y up, -Z forward), metres.
 */
import * as T from 'three/webgpu'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { retire } from '../../core/retire'
import { DynamicMeshBatch } from '../skins/dynamicBatch'
import { mergedMaterial } from '../skins/mergeStatic'
import { craftMaterial } from './craftKit'
import { OMEGA_COLOURS } from './omegaBody'

/** Links per wheel in the steel draw: lower arm (two legs), upper arm (two legs), half-shaft. */
const STEEL_PER_WHEEL = 5
/** Where the frame mounts stand, inboard (|x|) and above or below the rest hub (y), metres. */
const LOWER_IN_X = 0.42, LOWER_IN_DY = -0.1
const UPPER_IN_X = 0.5, UPPER_IN_DY = 0.17
const SHOCK_TOP_X = 0.58, SHOCK_TOP_DY = 0.4
const SHAFT_IN_X = 0.26
/** The knuckle's ball joints: in from the hub (x) and below and above it (y). */
const KNUCKLE_IN = 0.13, LOWER_OUT_DY = -0.11, UPPER_OUT_DY = 0.13
/** Each arm is a wishbone: its two legs splay this far fore and aft at the frame. */
const ARM_SPLAY = 0.16
/** Thicknesses: arms, shafts, the coilover's body. */
const ARM_R = 0.024, SHAFT_R = 0.028, SHOCK_R = 0.05
/** Share of the way out along the lower arm the shock meets it. */
const SHOCK_ON_ARM = 0.7

export interface LinkWheel {
  /** The hub now, body frame. */
  x: number; y: number; z: number
  /** The hub at rest (where the frame mounts are set from). */
  restY: number
  /** How far the hub stands out past the build's own track, metres: the extra arm a Monster stance needs (omegaStance.ts, #925). Absent: none. */
  step?: number
  /** How far the Monster stance has lifted the body over this hub, metres. Absent: none. */
  lift?: number
  /** The tyre on this hub: its radius and half width, metres, for links that must stay clear of it. Absent: not known, the stock wheel. */
  radius?: number; halfWidth?: number
}
const A = new T.Vector3(), B = new T.Vector3(), MID = new T.Vector3(), DIR = new T.Vector3(), SCALE = new T.Vector3()
const TURN = new T.Quaternion(), UP = new T.Vector3(0, 1, 0), M = new T.Matrix4()

export class OmegaLinkage {
  readonly object = new T.Group()
  private readonly steel: DynamicMeshBatch
  private readonly shocks: DynamicMeshBatch
  private readonly materials: T.Material[]
  readonly mesh: T.Mesh<T.BufferGeometry, T.Material>

  constructor(readonly count: number) {
    this.object.name = 'omega-linkage'
    const steel = craftMaterial('frame', 0x2b2e33, { roughness: 0.5, metalness: 0.75 }); steel.name = 'linkage-steel'
    const coil = craftMaterial('chrome', OMEGA_COLOURS.steel, { roughness: 0.3, metalness: 0.9 }); coil.name = 'linkage-coil'
    // A unit cylinder along +Y from 0 to 1: a link is this, stretched between its two ends.
    // Built as a plain DynamicMeshBatch so it shares the non-instanced showroom PBR pipeline (#151).
    const rod = new T.CylinderGeometry(1, 1, 1, 6, 1, false).translate(0, 0.5, 0)
    this.steel = new DynamicMeshBatch(rod, steel, count * STEEL_PER_WHEEL)
    rod.dispose()
    // The spring ridges keep the six turns and their outer diameter. Their
    // inner edges seat inside the shock body, which closes the visible profile.
    const shock = new T.CylinderGeometry(0.55, 0.55, 1, 6, 1, false).translate(0, 0.5, 0)
    const spring: T.BufferGeometry[] = [shock]
    const pitch = 0.1, halfWidth = 0.044
    for (let k = 0; k < 6; k++) {
      const y = 0.25 + k * pitch
      spring.push(new T.LatheGeometry([
        new T.Vector2(0.53, y - halfWidth),
        new T.Vector2(1.16, y),
        new T.Vector2(0.53, y + halfWidth),
      ], 6))
    }
    const mergedSpring = mergeGeometries(spring)!
    for (const part of spring) part.dispose()
    this.shocks = new DynamicMeshBatch(mergedSpring, coil, count)
    mergedSpring.dispose()
    const ranges = [this.steel.geometry, this.shocks.geometry]
    for (const [slot, geometry] of ranges.entries()) {
      geometry.setAttribute('surfaceId', new T.BufferAttribute(new Float32Array(geometry.attributes.position.count).fill(slot), 1))
    }
    const geometry = mergeGeometries(ranges)!
    for (const name of ['position', 'normal']) {
      const target = geometry.getAttribute(name) as T.BufferAttribute
      target.setUsage(T.StreamDrawUsage)
      let offset = 0
      for (const range of ranges) {
        const attribute = range.getAttribute(name) as T.BufferAttribute
        const end = offset + attribute.array.length
        // DynamicMeshBatch writes through these views directly into the rendered buffer.
        attribute.array = (target.array as Float32Array).subarray(offset, end)
        offset = end
      }
    }
    this.materials = [steel, coil, mergedMaterial([steel, coil])]
    this.mesh = new T.Mesh(geometry, this.materials[2])
    this.mesh.name = 'omega-linkage:packed'
    // Preserve the wheel-well receiver and fixed culling bounds (#445).
    this.mesh.receiveShadow = true
    geometry.boundingSphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 5.5)
    this.object.add(this.mesh)
  }

  /** Stretch slot `i` of `mesh` from A to B at radius `r`. */
  private link(mesh: DynamicMeshBatch, i: number, a: T.Vector3, b: T.Vector3, r: number): void {
    DIR.subVectors(b, a)
    const length = DIR.length()
    if (length < 1e-6) { M.makeScale(0, 0, 0); mesh.setMatrixAt(i, M, false); return }
    TURN.setFromUnitVectors(UP, DIR.divideScalar(length))
    M.compose(a, TURN, SCALE.set(r, length, r))
    mesh.setMatrixAt(i, M, false)
  }

  /** Place wheel `i`'s links from its hub. `side` is -1 left, 1 right. */
  set(i: number, side: number, wheel: LinkWheel): void {
    const { x, y, z, restY } = wheel, s = side, k = i * STEEL_PER_WHEEL
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z) || !Number.isFinite(restY) || !Number.isFinite(s)) return
    const kx = x - s * KNUCKLE_IN
    // The lower wishbone: two legs from the frame, fore and aft, to the lower ball joint.
    B.set(kx, y + LOWER_OUT_DY, z)
    for (const leg of [0, 1]) this.link(this.steel, k + leg, A.set(s * LOWER_IN_X, restY + LOWER_IN_DY, z + (leg ? 1 : -1) * ARM_SPLAY), B, ARM_R)
    // The upper wishbone, to the upper ball joint.
    B.set(kx, y + UPPER_OUT_DY, z)
    for (const leg of [0, 1]) this.link(this.steel, k + 2 + leg, A.set(s * UPPER_IN_X, restY + UPPER_IN_DY, z + (leg ? 1 : -1) * ARM_SPLAY * 0.8), B, ARM_R)
    // The half-shaft, from the drive unit to the hub.
    this.link(this.steel, k + 4, A.set(s * SHAFT_IN_X, restY, z), B.set(x - s * 0.05, y, z), SHAFT_R)
    // The coilover: from its frame mount down to the lower arm, SHOCK_ON_ARM of the way out.
    MID.set(s * LOWER_IN_X, restY + LOWER_IN_DY, z).lerp(A.set(kx, y + LOWER_OUT_DY, z), SHOCK_ON_ARM)
    this.link(this.shocks, i, MID, B.set(s * SHOCK_TOP_X, restY + SHOCK_TOP_DY, z + 0.06), SHOCK_R)
  }

  /** Send this frame's placements to the renderer. */
  commit(): void {
    this.mesh.geometry.attributes.position.needsUpdate = true
    this.mesh.geometry.attributes.normal.needsUpdate = true
  }

  /** Triangles drawn, for the budget. */
  get triangles(): number {
    return this.mesh.geometry.index!.count / 3
  }

  dispose(): void {
    this.object.removeFromParent()
    this.mesh.geometry.dispose()
    this.steel.geometry.dispose()
    this.shocks.geometry.dispose()
    for (const material of this.materials) material.dispose()
    retire(this.object, this.mesh)
  }
}
