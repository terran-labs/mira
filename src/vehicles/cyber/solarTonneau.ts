/**
 * The Leviathan's solar tonneau (issue 450): the 6x6's vault cover is a photovoltaic array that
 * opens like a map, one page into three and three into nine, once the truck has stood still with
 * room around it, and folds back the moment it drives (the owner's design, 9 December 2026).
 *
 *   Folded (driving)  one bed-sized panel lying flush on the vault: the top sheet of a stack of nine
 *                     sunk into the vault, so nothing stands on the deck.
 *   Stage 1, 1 -> 3   the stack rises 10 cm clear of the deck; the left page opens like a book to the
 *                     left (-X), then the right page to the right (+X): a row of three.
 *   Stage 2, 3 -> 9   each column's aft page opens back past the tailgate, then its fore page forward
 *                     over the roof, tilted a little up to clear the peak: a 3 x 3 canopy.
 * Folding back runs the same path in reverse (9 -> 3 -> 1, flush).
 *
 * Generated, not modelled: nine copies of one leaf (one geometry, so every page has exactly the
 * same cell grid), drawn as two instanced meshes: the aluminium backing with its bevelled frame,
 * and the cells inset in it on both faces (a page folded face down still shows cells), the
 * backing's bright metal showing between the cells as fine busbar lines. Posed from one fold
 * value, 0 (stowed) .. 1 (deployed).
 *
 * The cover's frame: the deck plane from the roof glass's back edge to the tailgate
 * (cyber_build.py ROOF_END, TAIL_Y, deck_z, COVER_HALF), carried to the Leviathan's size.
 */
import * as T from 'three/webgpu'
import { defineParam } from '../../../shared/params'

/** The Leviathan's unfolding solar array: 0 the plain tonneau, 1 the 3 x 3 book-fold array. */
export const cyberSolarArray = defineParam({
  id: 'cyber.solarArray', label: 'Leviathan solar array (3 x 3 book fold)', group: 'Cyber', scope: 'client',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

/** Seconds standing still with room around it before the array unfolds. */
export const cyberSolarDelay = defineParam({
  id: 'cyber.solarDelay', label: 'Solar unfold delay (s)', group: 'Cyber', scope: 'client',
  default: 1.5, min: 0, max: 10, step: 0.25,
})

/** Seconds to unfold fully (folding back takes 40% of this). */
export const cyberSolarUnfold = defineParam({
  id: 'cyber.solarUnfold', label: 'Solar unfold time (s)', group: 'Cyber', scope: 'client',
  default: 4, min: 0.5, max: 12, step: 0.25,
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

/**
 * The page: a rectangle squared off from the cover's trapezoid (its narrower front width, so the
 * side pages hinge on one straight line), the deck's length less a margin. Width across (x) and
 * length along the deck (z), metres.
 */
export function pageSize(cover: CoverFrame): { w: number; l: number } {
  return { w: 2 * cover.half0 - 0.02, l: Math.hypot(cover.z1 - cover.z0, cover.y1 - cover.y0) - 0.06 }
}

/** How far the deployed array reaches past the cover: each side (x) and behind the tailgate (z). */
export function solarReach(cover: CoverFrame): { side: number; aft: number } {
  const { w, l } = pageSize(cover)
  return { side: w + (w / 2 - cover.half0) + 0.05, aft: l }
}

const smooth = (t: number) => { const c = Math.max(0, Math.min(1, t)); return c * c * (3 - 2 * c) }
/** A stage of the fold: 0..1 over [a, b] of the whole. */
const stage = (t: number, a: number, b: number) => smooth((t - a) / (b - a))

/** Cells across and along a page, the gap between them (the busbar lines), the frame border and the sheet's thickness. */
const CELLS_X = 8, CELLS_Z = 10, GAP = 0.008, BORDER = 0.03, THICK = 0.005
/** Pitch of the stack: a sheet folded about a hinge lands its own thickness past the hinge line, so two thicknesses and a hair. */
const LAYER = 2 * THICK + 0.0015
/** How far the stack rises off the deck before the first page opens. */
const LIFT = 0.10
/** The fore pages' upward tilt, so their far end clears the roof's peak and the windscreen. */
const FORE_TILT = 0.10

/**
 * The page's geometry in its own frame: from x = 0 to w, z = 0 to l, top face at y = 0 and back at
 * y = -THICK. `cells`: the cells on both faces; else the backing, a plate with a bevelled rim.
 */
function pageGeometry(w: number, l: number, cells: boolean): T.BufferGeometry {
  const parts: T.BufferGeometry[] = []
  if (!cells) {
    // The plate, and a bevel: its rim chamfered 45 degrees on the top and the back.
    const b = Math.min(THICK * 0.4, 0.002)
    const shape = new T.Shape()
    shape.moveTo(0, 0); shape.lineTo(w, 0); shape.lineTo(w, l); shape.lineTo(0, l); shape.closePath()
    const g = new T.ExtrudeGeometry(shape, { depth: THICK - 2 * b, bevelEnabled: true, bevelThickness: b, bevelSize: b, bevelSegments: 1, curveSegments: 1 })
    // Extruded along +z from the xy plane: lay it in xz, top face up at y = 0.
    g.rotateX(Math.PI / 2)
    g.translate(0, -b, 0)
    parts.push(g)
  } else {
    const inner = [BORDER, w - BORDER, BORDER, l - BORDER]
    const cw = (inner[1] - inner[0] - GAP * (CELLS_X - 1)) / CELLS_X
    const cl = (inner[3] - inner[2] - GAP * (CELLS_Z - 1)) / CELLS_Z
    for (let i = 0; i < CELLS_X; i++) for (let j = 0; j < CELLS_Z; j++) {
      const cx = inner[0] + cw / 2 + i * (cw + GAP), cz = inner[2] + cl / 2 + j * (cl + GAP)
      const top = new T.PlaneGeometry(cw, cl); top.rotateX(-Math.PI / 2); top.translate(cx, 0.0008, cz)
      const bot = new T.PlaneGeometry(cw, cl); bot.rotateX(Math.PI / 2); bot.translate(cx, -THICK - 0.0008, cz)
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
    pos.set(g.attributes.position.array as Float32Array, o)
    nrm.set(g.attributes.normal.array as Float32Array, o)
    o += g.attributes.position.array.length
    if (g !== p) g.dispose()
    p.dispose()
  }
  const out = new T.BufferGeometry()
  out.setAttribute('position', new T.BufferAttribute(pos, 3))
  out.setAttribute('normal', new T.BufferAttribute(nrm, 3))
  out.computeBoundingSphere()
  return out
}

/** The nine pages, in instance order. */
type Column = 'L' | 'C' | 'R'
type Page = { column: Column; part: 'base' | 'aft' | 'fore' }
export const PAGES: readonly Page[] = (['C', 'R', 'L'] as const).flatMap(column => (['base', 'aft', 'fore'] as const).map(part => ({ column, part })))

/**
 * Each sheet's height in the folded stack, in layers over the centre page (0 at the bottom): the
 * centre's aft and fore pages fold onto it (aft on top), then the right column folds over face
 * down with its own aft and fore pages under it, then the left the same way on top.
 */
const STACK: Record<Column, Record<Page['part'], number>> = {
  C: { base: 0, fore: 1, aft: 2 },
  R: { aft: 3, fore: 4, base: 5 },
  L: { aft: 6, fore: 7, base: 8 },
}
/** Sheets in the stack, less one: the top sheet lies flush with the deck when folded. */
const TOP = 8

const rot = new T.Matrix4(), tr = new T.Matrix4()

export class SolarTonneau {
  readonly object = new T.Group()
  /** 0 stowed .. 1 deployed, as drawn. */
  fold = 0
  private backing: T.InstancedMesh | null = null
  private cells: T.InstancedMesh | null = null
  private readonly array = new T.Group()
  private readonly m = new T.Matrix4()
  private readonly col = new T.Matrix4()
  private readonly owned: T.BufferGeometry[] = []
  private readonly w: number
  private readonly l: number
  private enabled = false

  constructor(readonly cover: CoverFrame, ground: number, private readonly mats: { frame: T.Material; cell: T.Material }) {
    this.object.name = 'cyber-solar-tonneau'
    const { w, l } = pageSize(cover)
    this.w = w; this.l = l
    // The array's frame: origin on the deck at the cover's front centre, +Z back along the deck.
    this.object.position.set(0, cover.y0 - ground, cover.z0 + 0.03)
    this.object.rotation.x = Math.atan2(-(cover.y1 - cover.y0), cover.z1 - cover.z0)
    this.object.add(this.array)
  }

  /** Build the array (true) or remove it (false). */
  setEnabled(on: boolean): void {
    if (on === this.enabled) return
    this.enabled = on
    this.array.clear()
    for (const g of this.owned) g.dispose()
    this.owned.length = 0
    this.backing = this.cells = null
    if (!on) return
    const back = pageGeometry(this.w, this.l, false), cell = pageGeometry(this.w, this.l, true)
    this.owned.push(back, cell)
    this.backing = new T.InstancedMesh(back, this.mats.frame, PAGES.length)
    this.cells = new T.InstancedMesh(cell, this.mats.cell, PAGES.length)
    for (const m of [this.backing, this.cells]) { m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false }
    this.backing.name = 'cyber-solar-frame'; this.cells.name = 'cyber-solar-cells'
    this.array.add(this.backing, this.cells)
    this.pose(this.fold)
  }

  get isEnabled(): boolean { return this.enabled }

  /** Page `i`'s matrix in the array's frame at fold value t. */
  pageMatrix(i: number, t: number, out: T.Matrix4): T.Matrix4 {
    const { column, part } = PAGES[i]
    const w = this.w, l = this.l
    // The stack rises out of the vault: folded, its top sheet lies flush on the deck.
    const lift = stage(t, 0, 0.1)
    const baseY = -TOP * LAYER * (1 - lift) + LIFT * lift
    // Stage 1: the left page opens, then the right, each a half turn about its hinge on the
    // centre page's side edge. Their sheets fall to the centre's level as they open.
    const open = column === 'L' ? stage(t, 0.1, 0.34) : column === 'R' ? stage(t, 0.22, 0.46) : 1
    const flat = (layer: number, o: number) => layer * LAYER * (1 - o)
    const col = this.col
    if (column === 'C') col.makeTranslation(-w / 2, baseY, 0)
    else {
      const side = column === 'R' ? 1 : -1
      // Folded (open 0) the page lies over the centre, face down; open, beside it, face up.
      col.makeTranslation(side * w / 2, baseY + flat(STACK[column].base, open), 0)
        .multiply(rot.makeRotationZ(side * Math.PI * (1 - open)))
      // The page's own frame runs from its hinge outward: on the left, mirror it.
      if (side < 0) col.multiply(tr.makeTranslation(-w, 0, 0))
      // Face down while folded: its local up is the stack's down, so its attached pages sit under it.
    }
    if (part === 'base') return out.copy(col)
    // Stage 2: the aft pages open back about the column's rear edge, then the fore pages forward
    // about its front edge, every column together.
    // Folded, a page lies on its column's face, so many layers off it: above the centre column, and
    // above the side columns too in their own frame (folded face down, their face is the stack's down).
    const local = Math.abs(STACK[column][part] - STACK[column].base)
    if (part === 'aft') {
      // A half turn about the rear edge, through upright (-pi: folded back over the column).
      const a = stage(t, 0.5, 0.74)
      return out.copy(col).multiply(tr.makeTranslation(0, flat(local, a), l)).multiply(rot.makeRotationX(-Math.PI * (1 - a)))
    }
    // A half turn about the front edge, through upright, ending tilted up by FORE_TILT over the cab.
    const f = stage(t, 0.64, 0.9)
    return out.copy(col).multiply(tr.makeTranslation(0, flat(local, f), 0)).multiply(rot.makeRotationX(Math.PI * (1 - f) + FORE_TILT * f)).multiply(tr.makeTranslation(0, 0, -l))
  }

  /** Pose every page at fold value t. */
  pose(t: number): void {
    this.fold = t
    if (!this.backing || !this.cells) return
    for (let i = 0; i < PAGES.length; i++) {
      this.pageMatrix(i, t, this.m)
      this.backing.setMatrixAt(i, this.m)
      this.cells.setMatrixAt(i, this.m)
    }
    this.backing.instanceMatrix.needsUpdate = true
    this.cells.instanceMatrix.needsUpdate = true
  }

  /** Ease toward deployed while `deploy`, else back to stowed. */
  update(deploy: boolean, dt: number): void {
    const target = deploy && this.enabled ? 1 : 0
    if (this.fold === target) return
    const rate = 1 / Math.max(0.1, cyberSolarUnfold.value) * (target ? 1 : 2.5)
    this.pose(target ? Math.min(1, this.fold + rate * dt) : Math.max(0, this.fold - rate * dt))
  }

  /** Triangles drawn (both instanced meshes, all nine pages). */
  triangles(): number {
    if (!this.backing || !this.cells) return 0
    const tri = (g: T.BufferGeometry) => g.attributes.position.count / 3
    return (tri(this.backing.geometry) + tri(this.cells.geometry)) * PAGES.length
  }

  /** Every page's world positions at fold t, in the body frame, for the Blender previews and tests. */
  exportPages(t: number): { positions: Float32Array; cells: boolean }[] {
    const out: { positions: Float32Array; cells: boolean }[] = []
    if (!this.backing || !this.cells) return out
    this.pose(t)
    this.object.updateMatrixWorld(true)
    for (const [mesh, cells] of [[this.backing, false], [this.cells, true]] as const) {
      for (let i = 0; i < PAGES.length; i++) {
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
