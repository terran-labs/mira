/**
 * The Omega's suspension and drive linkages, drawn (issue 451): what joins each wheel to the
 * body. Per wheel, an upper and a lower control arm from the frame out to the knuckle, a coilover
 * from the frame down to the lower arm, and a half-shaft from the drive unit out to the hub. They
 * are generated here, not modelled into omega-*.glb, because they move: every one is placed once a
 * frame from where the suspension has the hub, so the arms swing and the shocks squeeze as the
 * wheel rides.
 *
 * Two instanced draws for any number of wheels: the dark steel (arms and shafts, one unit
 * cylinder stretched between its two ends) and the coilovers (a bright spring round a body).
 * Track pods hang on their own mounts (trackPod.ts), so a tracked build draws none.
 *
 * Frame: the body's (+X right, +Y up, -Z forward), metres.
 */
import * as T from 'three/webgpu'
import { DynamicMeshBatch } from '../skins/dynamicBatch'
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
}

const A = new T.Vector3(), B = new T.Vector3(), MID = new T.Vector3(), DIR = new T.Vector3(), SCALE = new T.Vector3()
const TURN = new T.Quaternion(), UP = new T.Vector3(0, 1, 0), M = new T.Matrix4()

export class OmegaLinkage {
  readonly object = new T.Group()
  readonly steel: DynamicMeshBatch
  readonly shocks: DynamicMeshBatch

  constructor(readonly count: number) {
    this.object.name = 'omega-linkage'
    const steel = craftMaterial('frame', 0x2b2e33, { roughness: 0.5, metalness: 0.75 }); steel.name = 'linkage-steel'
    const coil = craftMaterial('chrome', OMEGA_COLOURS.steel, { roughness: 0.3, metalness: 0.9 }); coil.name = 'linkage-coil'
    // A unit cylinder along +Y from 0 to 1: a link is this, stretched between its two ends.
    // Built as a plain DynamicMeshBatch so it shares the non-instanced showroom PBR pipeline (#151).
    const rod = new T.CylinderGeometry(1, 1, 1, 8, 1, false).translate(0, 0.5, 0)
    this.steel = new DynamicMeshBatch(rod, steel, count * STEEL_PER_WHEEL)
    rod.dispose()
    // The coilover: its body, and the spring as a ring stack round it (one shape, so one draw).
    const shock = new T.CylinderGeometry(0.55, 0.55, 1, 10, 1, false).translate(0, 0.5, 0)
    const spring: T.BufferGeometry[] = [shock]
    for (let k = 0; k < 6; k++) spring.push(new T.TorusGeometry(1, 0.16, 5, 12).rotateX(Math.PI / 2).translate(0, 0.25 + k * 0.1, 0))
    const mergedSpring = mergeGeometries(spring)
    this.shocks = new DynamicMeshBatch(mergedSpring, coil, count)
    mergedSpring.dispose()
    for (const mesh of [this.steel, this.shocks]) {
      // Underbody links sit in the wheel well under the chassis (matching MiraBuggySkin suspension):
      // skip shadow casting to cut shadow draws while keeping received chassis shadows (#445).
      mesh.castShadow = false
      mesh.receiveShadow = true
      // The links never leave the body: one fixed sphere round it, so no geometry scan runs each frame.
      mesh.geometry.boundingSphere = new T.Sphere(new T.Vector3(0, 0, 0.6), 5.5)
      this.object.add(mesh)
    }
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
  commit(): void { this.steel.commit(); this.shocks.commit() }

  /** Triangles drawn, for the budget. */
  get triangles(): number {
    let n = 0
    for (const mesh of [this.steel, this.shocks]) n += (mesh.geometry.index?.count ?? mesh.geometry.attributes.position.count) / 3
    return n
  }

  dispose(): void {
    for (const mesh of [this.steel, this.shocks]) {
      mesh.geometry.dispose()
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) m.dispose()
    }
  }
}

/** Join geometries that share attributes (position, normal, uv) into one, indexed. */
function mergeGeometries(parts: T.BufferGeometry[]): T.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], uv: number[] = [], index: number[] = []
  let base = 0
  for (const g of parts) {
    const p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv
    for (let i = 0; i < p.count; i++) {
      pos.push(p.getX(i), p.getY(i), p.getZ(i)); nor.push(n.getX(i), n.getY(i), n.getZ(i)); uv.push(u ? u.getX(i) : 0, u ? u.getY(i) : 0)
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) index.push(g.index.getX(i) + base)
    else for (let i = 0; i < p.count; i++) index.push(i + base)
    base += p.count
    g.dispose()
  }
  const out = new T.BufferGeometry()
  out.setAttribute('position', new T.Float32BufferAttribute(pos, 3))
  out.setAttribute('normal', new T.Float32BufferAttribute(nor, 3))
  out.setAttribute('uv', new T.Float32BufferAttribute(uv, 2))
  out.setIndex(index)
  return out
}
