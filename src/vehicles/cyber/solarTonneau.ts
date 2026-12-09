/**
 * The Cyber's solar tonneau (issue 450): the vault cover is a photovoltaic array that, once the
 * truck has stood still with room beside it, unfolds origami-style out to the left and right and
 * folds back the moment it drives. Generated, not modelled: one panel shape per design, drawn as
 * two instanced meshes (aluminium backing and the cells inset in it, so the frame shows as fine
 * bright lines between cells), posed from a single fold value 0 (stowed) .. 1 (deployed).
 *
 * Three designs, chosen live with cyber.solarDesign (0 = the plain tonneau, no array):
 *   1  Miura-ori fan wings     four skewed parallelogram leaves a side, zig-zag folded, fanning out flat
 *   2  Twin accordion bi-fold  two arrays a side (fore and aft), each two leaves flipping out in turn
 *   3  Hex-petal canopy wings  three petals a side, swinging out round a rear pivot into a half-hex fan
 *
 * The cover's frame: the deck plane from the roof glass's back edge to the tailgate
 * (cyber_build.py ROOF_END, TAIL_Y, deck_z, COVER_HALF), carried to the Leviathan's size the same way.
 */
import * as T from 'three/webgpu'
import { defineParam } from '../../../shared/params'

/** Which array the vault carries: 0 none, 1 Miura-ori fan, 2 twin bi-fold, 3 hex petals. */
export const cyberSolarDesign = defineParam({
  id: 'cyber.solarDesign', label: 'Solar tonneau design (0 off, 1 Miura, 2 bi-fold, 3 petals)', group: 'Cyber', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 3, step: 1,
})

/** Seconds standing still with clear sides before the array unfolds. */
export const cyberSolarDelay = defineParam({
  id: 'cyber.solarDelay', label: 'Solar unfold delay (s)', group: 'Cyber', scope: 'client',
  default: 1.5, min: 0, max: 10, step: 0.25,
})

/** Seconds to unfold fully (folding back takes 40% of this). */
export const cyberSolarUnfold = defineParam({
  id: 'cyber.solarUnfold', label: 'Solar unfold time (s)', group: 'Cyber', scope: 'client',
  default: 3, min: 0.5, max: 10, step: 0.25,
})

/** The vault cover in the body frame (+X right, +Y up over the drawing's ground, +Z rear). */
export interface CoverFrame {
  /** z of the cover's front (roof glass's back edge) and back (tailgate). */
  readonly z0: number
  readonly z1: number
  /** Height over the drawing's ground at z0 and z1 (the deck plane). */
  readonly y0: number
  readonly y1: number
  /** Half width at the front and at the tailgate. */
  readonly half0: number
  readonly half1: number
}

/** The standard truck's cover (Blender y -> game z = -y). */
const STD_COVER: CoverFrame = { z0: 0.858, z1: 2.84, y0: 1.625, y1: 1.358, half0: 0.80, half1: 0.93 }
/** The Leviathan's: the same carried by its affine (wide 1.23, tall 1.145, nose 3.02 / tail -4.00 over the standard's 2.80 / -2.84). */
const KA = (3.02 + 4.0) / (2.80 + 2.84), KB = 3.02 - 2.80 * KA
const LEVI_COVER: CoverFrame = {
  z0: -(-0.858 * KA + KB), z1: -(-2.84 * KA + KB),
  y0: 1.625 * 1.145, y1: 1.358 * 1.145, half0: 0.80 * 1.23, half1: 0.93 * 1.23,
}
export function coverFrame(leviathan: boolean): CoverFrame { return leviathan ? LEVI_COVER : STD_COVER }

/** How far each wing reaches out past the cover's side when deployed (metres): what the clearance check looks for. */
export function solarReach(design: number, cover: CoverFrame): number {
  const len = cover.z1 - cover.z0
  if (design === 1) return 4 * Math.min((cover.half0 + cover.half1) / 2 * 0.92, 0.44)
  if (design === 2) return 2 * cover.half0 * 0.95
  if (design === 3) return Math.min(2.2, len * 0.75)
  return 0
}

/** One leaf: its width across (x), length along (z), and how much its far end narrows (a petal's taper). */
interface Leaf { w: number; l: number; taper: number }

const smooth = (t: number) => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c) }
/** A stage of the fold: 0..1 over [a, b] of the whole. */
const stage = (t: number, a: number, b: number) => smooth((t - a) / (b - a))

/** Cells per leaf across and along, the gap between them and the panel's thickness (metres). */
const CELLS_X = 3, CELLS_Z = 5, GAP = 0.014, THICK = 0.018
/** Room between two leaves stacked stowed. */
const STACK = THICK + 0.004

/**
 * A leaf's geometry in its own frame: hinge edge along z at x = 0, the leaf out along +x, its top
 * face at y = 0 and its back at y = -THICK. `cells`: the photovoltaic cells inset on both faces
 * (bifacial, so a leaf stowed face down still shows cells), else the aluminium backing.
 */
function leafGeometry(leaf: Leaf, cells: boolean): T.BufferGeometry {
  const parts: T.BufferGeometry[] = []
  const { w, l, taper } = leaf
  if (!cells) {
    const g = new T.BoxGeometry(w, THICK, l)
    g.translate(w / 2, -THICK / 2, l / 2)
    parts.push(g)
  } else {
    const cw = (w - GAP * (CELLS_X + 1)) / CELLS_X, cl = (l - GAP * (CELLS_Z + 1)) / CELLS_Z
    for (let i = 0; i < CELLS_X; i++) for (let j = 0; j < CELLS_Z; j++) {
      const cx = GAP + cw / 2 + i * (cw + GAP), cz = GAP + cl / 2 + j * (cl + GAP)
      const top = new T.PlaneGeometry(cw, cl); top.rotateX(-Math.PI / 2); top.translate(cx, 0.0015, cz)
      const bot = new T.PlaneGeometry(cw, cl); bot.rotateX(Math.PI / 2); bot.translate(cx, -THICK - 0.0015, cz)
      parts.push(top, bot)
    }
  }
  // One buffer, positions and normals only (no uv: the showroom pipelines carry none).
  let count = 0
  for (const p of parts) count += p.index ? p.index.count : p.attributes.position.count
  const pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3)
  let o = 0
  for (const p of parts) {
    const g = p.index ? p.toNonIndexed() : p
    const a = g.attributes.position.array as Float32Array, n = g.attributes.normal.array as Float32Array
    for (let k = 0; k < a.length; k += 3) {
      // Taper: the leaf narrows toward its far end (z = l), toward its hinge edge.
      pos[o + k] = a[k] * (1 - taper * Math.max(0, Math.min(1, a[k + 2] / l))); pos[o + k + 1] = a[k + 1]; pos[o + k + 2] = a[k + 2]
      nrm[o + k] = n[k]; nrm[o + k + 1] = n[k + 1]; nrm[o + k + 2] = n[k + 2]
    }
    o += a.length
    if (g !== p) g.dispose()
    p.dispose()
  }
  const out = new T.BufferGeometry()
  out.setAttribute('position', new T.BufferAttribute(pos, 3))
  out.setAttribute('normal', new T.BufferAttribute(nrm, 3))
  out.computeBoundingSphere()
  return out
}

/** A pose: each leaf's matrix in the array's frame at fold value t. */
type Pose = (out: T.Matrix4, t: number) => void
interface Design { leaf: Leaf; poses: Pose[] }

const rot = new T.Matrix4(), tr = new T.Matrix4(), mir = new T.Matrix4().makeScale(-1, 1, 1), shear = new T.Matrix4()

/** The hinge on the cover's side edge for `side`: x = side * half, mirrored on the left. */
function sideHinge(out: T.Matrix4, side: number, half: number, y: number, z: number): T.Matrix4 {
  out.makeTranslation(side * half, y, z)
  if (side < 0) out.multiply(mir)
  return out
}

/**
 * The array's frame is flat (the deck's slope is on its parent): +X right, +Y up off the deck, +Z
 * back. Leaves hinge on the cover's side edges at x = ±half; stowed, they lie on the cover.
 */
function buildDesign(design: number, half: number, len: number): Design {
  const d = foldingLeaves(design, half, len)
  // The tonneau itself is the array's fixed centre panel, the full cover in every design: the
  // folding leaves stow on top of it and unfold off its side edges. The same leaf, stretched
  // (its cells grow with it) and a little thinner.
  const sx = (2 * half - 0.02) / d.leaf.w, sz = (len * 0.94) / d.leaf.l
  d.poses.unshift(out => out.makeTranslation(-half + 0.01, 0.0, len * 0.03).multiply(rot.makeScale(sx, 0.6, sz)))
  return d
}

function foldingLeaves(design: number, half: number, len: number): Design {
  if (design === 1) {
    // Miura-ori fan wings: a strip of four leaves a side, zig-zag folded flat on its half of the
    // cover (an accordion stack, each fold a half turn). Each leaf is sheared along the truck,
    // alternately one way and the other, so the strip's fold lines are Miura's zig-zag and the
    // opened wing fans back. The folds open one after another from the side edge outward.
    const n = 4, w = Math.min(half * 0.92, 0.44), l = len * 0.9, skew = 0.16
    const leaf: Leaf = { w, l, taper: 0 }
    const poses: Pose[] = []
    for (const side of [1, -1]) {
      for (let k = 0; k < n; k++) {
        poses.push((out, t) => {
          sideHinge(out, side, half, 0.02, len * 0.05, )
          // Walk the chain from the side hinge out to leaf k.
          for (let j = 0; j <= k; j++) {
            const open = stage(t, j * 0.17, j * 0.17 + 0.42)
            // Leaf 0 folds back over the cover (+pi); then the folds alternate (an accordion).
            const sign = j % 2 === 0 ? 1 : -1
            if (j > 0) {
              // Up (in the world) is the previous leaf's +y if it lies face up, -y if face down.
              const up = j % 2 === 1 ? -1 : 1
              out.multiply(tr.makeTranslation(w, up * STACK * (1 - open), shearZ(j - 1, skew) * w))
            }
            out.multiply(rot.makeRotationZ(sign * Math.PI * (1 - open)))
          }
          // The leaf's own shear (z slides with x): the zig-zag.
          return out.multiply(shear.set(1, 0, 0, 0, 0, 1, 0, 0, shearZ(k, skew), 0, 1, 0, 0, 0, 0, 1))
        })
      }
    }
    return { leaf, poses }
  }
  if (design === 2) {
    // Twin accordion bi-fold arrays: a fore and an aft array a side, each two leaves. The inner
    // leaf flips out over the side edge, then the outer leaf, stowed under it, flips out beyond
    // it. The aft array follows the fore by a beat.
    const w = half * 0.95, l = len * 0.47
    const leaf: Leaf = { w, l, taper: 0 }
    const poses: Pose[] = []
    for (const side of [1, -1]) {
      for (const [z, delay] of [[0.02 * len, 0], [0.51 * len, 0.12]] as const) {
        const inner = (out: T.Matrix4, t: number) =>
          sideHinge(out, side, half, 0.02 + 2 * STACK, z).multiply(rot.makeRotationZ(Math.PI * (1 - stage(t, delay, delay + 0.5))))
        poses.push(inner)
        poses.push((out, t) => {
          const open = stage(t, delay + 0.4, delay + 0.88)
          inner(out, t)
          // Stowed under the inner leaf (its +y, the inner lying face down): fold back by -pi.
          return out.multiply(tr.makeTranslation(w, STACK * (1 - open), 0)).multiply(rot.makeRotationZ(-Math.PI * (1 - open)))
        })
      }
    }
    return { leaf, poses }
  }
  // Hex-petal canopy wings: three rhombic petals a side (sheared leaves, their far end swept
  // inward, the cut of a hexagon's sixths), stacked on the cover, each pivoting about an upright
  // axis at the cover's rear outer corner and swinging out and forward in turn to 55, 100 and
  // 145 degrees: a half hexagon of cells beside and behind the truck.
  const w = half * 0.62, l = len * 0.92
  const leaf: Leaf = { w, l, taper: 0 }
  const poses: Pose[] = []
  for (const side of [1, -1]) {
    for (let k = 0; k < 3; k++) {
      poses.push((out, t) => {
        const swing = stage(t, 0.05 + k * 0.12, 0.6 + k * 0.13)
        const yaw = swing * (55 + 45 * k) * Math.PI / 180
        // Stowed (yaw 0): the petal's length runs forward from the rear corner, its width inward.
        // Left and right stacks at their own heights: stowed, their far ends overlap on the centreline.
        sideHinge(out, side, half - 0.01, 0.02 + ((2 - k) + (side < 0 ? 3 : 0)) * STACK, len)
        out.multiply(rot.makeRotationY(Math.PI - yaw))
        // Shear: x slides along z as z grows, so the petal's far end leans inward over the cover (a rhombus).
        return out.multiply(shear.set(1, 0, 0.25, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1))
      })
    }
  }
  return { leaf, poses }
}

/** Leaf k's shear in the Miura strip: alternately back and forward. */
function shearZ(k: number, skew: number): number { return k % 2 === 0 ? skew : -skew }

export class SolarTonneau {
  readonly object = new T.Group()
  /** 0 stowed .. 1 deployed, as drawn. */
  fold = 0
  private design = -1
  private backing: T.InstancedMesh | null = null
  private cells: T.InstancedMesh | null = null
  private poses: Pose[] = []
  private readonly array = new T.Group()
  private readonly m = new T.Matrix4()
  private readonly owned: T.BufferGeometry[] = []
  private readonly half: number
  private readonly len: number

  constructor(readonly cover: CoverFrame, ground: number, private readonly mats: { frame: T.Material; cell: T.Material }) {
    this.object.name = 'cyber-solar-tonneau'
    // The array's frame: origin at the cover's front centre on the deck, +Z back along the deck.
    this.len = Math.hypot(cover.z1 - cover.z0, cover.y1 - cover.y0)
    this.half = (cover.half0 + cover.half1) / 2
    this.object.position.set(0, cover.y0 - ground, cover.z0)
    this.object.rotation.x = Math.atan2(-(cover.y1 - cover.y0), cover.z1 - cover.z0)
    this.object.add(this.array)
  }

  /** Build (or rebuild) the array for a design; 0 removes it. */
  setDesign(design: number): void {
    design = Math.round(design)
    if (design === this.design) return
    this.design = design
    this.array.clear()
    for (const g of this.owned) g.dispose()
    this.owned.length = 0
    this.backing = this.cells = null
    this.poses = []
    if (design < 1 || design > 3) return
    const d = buildDesign(design, this.half, this.len)
    const back = leafGeometry(d.leaf, false), cell = leafGeometry(d.leaf, true)
    this.owned.push(back, cell)
    this.backing = new T.InstancedMesh(back, this.mats.frame, d.poses.length)
    this.cells = new T.InstancedMesh(cell, this.mats.cell, d.poses.length)
    for (const m of [this.backing, this.cells]) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false }
    this.backing.name = 'cyber-solar-frame'; this.cells.name = 'cyber-solar-cells'
    this.array.add(this.backing, this.cells)
    this.poses = d.poses
    this.pose(this.fold)
  }

  /** Pose every leaf at fold value t. */
  pose(t: number): void {
    this.fold = t
    if (!this.backing || !this.cells) return
    for (let i = 0; i < this.poses.length; i++) {
      this.poses[i](this.m, t)
      this.backing.setMatrixAt(i, this.m)
      this.cells.setMatrixAt(i, this.m)
    }
    this.backing.instanceMatrix.needsUpdate = true
    this.cells.instanceMatrix.needsUpdate = true
  }

  /** Ease toward deployed while `deploy`, else back to stowed. */
  update(deploy: boolean, dt: number): void {
    const target = deploy ? 1 : 0
    if (this.fold === target) return
    const rate = 1 / Math.max(0.1, cyberSolarUnfold.value) * (deploy ? 1 : 2.5)
    const next = deploy ? Math.min(1, this.fold + rate * dt) : Math.max(0, this.fold - rate * dt)
    this.pose(next)
  }

  /** Triangles drawn (both instanced meshes, all leaves). */
  triangles(): number {
    if (!this.backing || !this.cells) return 0
    const tri = (g: T.BufferGeometry) => g.attributes.position.count / 3
    return (tri(this.backing.geometry) + tri(this.cells.geometry)) * this.poses.length
  }

  /** World-free export of the leaves at fold t, for the Blender previews (tools): positions in the body frame. */
  exportLeaves(t: number): { positions: Float32Array; cells: boolean }[] {
    const out: { positions: Float32Array; cells: boolean }[] = []
    if (!this.backing || !this.cells) return out
    this.pose(t)
    this.object.updateMatrixWorld(true)
    for (const [mesh, cells] of [[this.backing, false], [this.cells, true]] as const) {
      for (let i = 0; i < this.poses.length; i++) {
        mesh.getMatrixAt(i, this.m)
        this.m.premultiply(this.array.matrixWorld)
        const g = mesh.geometry.clone().applyMatrix4(this.m)
        out.push({ positions: g.attributes.position.array as Float32Array, cells })
        g.dispose()
      }
    }
    return out
  }

  dispose(): void {
    for (const g of this.owned) g.dispose()
    this.object.removeFromParent()
  }
}
