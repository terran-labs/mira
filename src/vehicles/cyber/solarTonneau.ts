/**
 * The Leviathan's solar tonneau (issue 450): a photovoltaic array stowed in the 6x6's vault that,
 * once the truck has stood still with room around it, comes out and opens like a map, one page
 * into three and three into nine, and goes back the moment it drives (the owner's design and
 * choreography, 9 December 2026).
 *
 *   Driving           the ribbed vault cover is closed, the nine-sheet stack stowed under it.
 *   1  Roll up        the cover's slats run forward under the housing lip at the front of the bed,
 *                     opening the vault onto the stack lying on its floor.
 *   2  Lift           twin telescoping struts raise the stack out of the vault, clear of the rails
 *                     and the roof's line.
 *   3  1 -> 3         the left page opens like a book to the left, then the right to the right.
 *   4  3 -> 9         each column's aft page opens back past the tailgate, then its fore page
 *                     forward over the roof, tilted up to clear the peak: a 3 x 3 canopy.
 * Driving runs it all back the other way: 9 -> 3 -> 1, down into the vault, the cover rolls shut.
 *
 * Generated, not modelled: nine copies of one page (one geometry, so every page has exactly the
 * same cell grid) as two instanced meshes, the aluminium backing with its bevelled frame and the
 * cells inset in it on both faces, the backing's bright metal showing between them as busbars;
 * the cover's slats as one instanced mesh, the vault's tub and the struts. All posed from one fold
 * value from closed (0) to deployed (1). CyberSkin reads these part transforms into one draw
 * while the cover is moving or open. The continuous deck takes its place when shut.
 *
 * The cover's frame: the deck plane from the roof glass's back edge to the tailgate
 * (cyber_build.py ROOF_END, TAIL_Y, deck_z, COVER_HALF), carried to the Leviathan's size.
 */
import * as T from 'three/webgpu'
import { defineParam } from '../../../shared/params'
import { LEVIATHAN_CARRY } from './leviathanCarry'
import { StockParts, type Point } from '../omega/stockGeometry'
import { coverHalf, deckHeight, OFFROAD_GLASS_END, OFFROAD_TAIL } from './shape'
import { retire } from '../../core/retire'

/** The Leviathan's unfolding solar array: 0 the plain tonneau, 1 the 3 x 3 book-fold array. */
export const cyberSolarArray = defineParam({
  id: 'cyber.solarArray', label: 'Leviathan solar array (3 x 3 book fold)', group: 'Cyber', scope: 'client',
  default: 1, min: 0, max: 1, step: 1,
})

/** Seconds standing still with room around it before the array unfolds. */
export const cyberSolarDelay = defineParam({
  id: 'cyber.solarDelay', label: 'Solar unfold delay (s)', group: 'Cyber', scope: 'client',
  default: 1.5, min: 0, max: 10, step: 0.25,
})

/** Seconds to unfold fully (folding back takes 40% of this). */
export const cyberSolarUnfold = defineParam({
  id: 'cyber.solarUnfold', label: 'Solar unfold time (s)', group: 'Cyber', scope: 'client',
  default: 6, min: 0.5, max: 15, step: 0.25,
})

/** Sun elevation `sin(altitude)` (~2.3 deg) required to start auto-deploying the solar canopy (#2107). */
export const SOLAR_DEPLOY_SUN_Y = 0.04
/** Sun elevation `sin(altitude)` (horizon) at or below which a deployed solar canopy stows (#2107). */
export const SOLAR_STOW_SUN_Y = 0.0

/**
 * Daytime hysteresis gate for auto-deploying solar panels (#2107):
 * deploys once the sun is cleanly above the horizon (`sunY >= SOLAR_DEPLOY_SUN_Y`),
 * stows once the sun reaches or drops below the horizon (`sunY <= SOLAR_STOW_SUN_Y`),
 * and holds its prior state inside `(SOLAR_STOW_SUN_Y, SOLAR_DEPLOY_SUN_Y)` to prevent
 * horizon chatter. Returns `true` when `sunY` is `null` (headless scenes with no sky).
 */
export function solarDaytime(sunY: number | null, wasDaytime: boolean): boolean {
  if (sunY === null) return true
  if (!Number.isFinite(sunY)) return false
  return wasDaytime ? sunY > SOLAR_STOW_SUN_Y : sunY >= SOLAR_DEPLOY_SUN_Y
}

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
const STD_COVER: CoverFrame = {
  z0: -OFFROAD_GLASS_END, z1: OFFROAD_TAIL, y0: deckHeight(OFFROAD_GLASS_END), y1: deckHeight(-OFFROAD_TAIL),
  half0: coverHalf(OFFROAD_GLASS_END, 1), half1: coverHalf(-OFFROAD_TAIL, 1),
}
/** The Leviathan's: the same carried by its affine (wide 1.23, tall 1.145, nose 3.02 / tail -4.00 over the standard's 2.80 / -2.84). */
const carry = LEVIATHAN_CARRY.elements
const LEVI_COVER: CoverFrame = {
  z0: STD_COVER.z0 * carry[10] + carry[14], z1: STD_COVER.z1 * carry[10] + carry[14],
  y0: STD_COVER.y0 * carry[5], y1: STD_COVER.y1 * carry[5],
  half0: coverHalf(OFFROAD_GLASS_END, carry[0]) * carry[0], half1: coverHalf(-OFFROAD_TAIL, carry[0]) * carry[0],
}
export function coverFrame(leviathan: boolean): CoverFrame { return leviathan ? LEVI_COVER : STD_COVER }

// The first slat runs under the housing lip. The stack rises behind it.
const HOUSING = 0.18
const COVER_INSET = 0.03
const SLAT_FRONT = HOUSING - COVER_INSET
export const PAGE_FRONT = SLAT_FRONT + 0.03
// Leave the tailgate return and lamp carrier under a fixed rear sill.
const REAR_SILL = 0.17

/**
 * The page: a rectangle squared off from the cover's trapezoid (its narrower front width, so the
 * side pages hinge on one straight line), the deck's length less a margin. Width across (x) and
 * length along the deck (z), metres.
 */
export function pageSize(cover: CoverFrame): { w: number; l: number } {
  return { w: 2 * cover.half0 - 0.02, l: deckLength(cover) - COVER_INSET - PAGE_FRONT - REAR_SILL }
}

/** The cover's length along the deck. */
export function deckLength(cover: CoverFrame): number { return Math.hypot(cover.z1 - cover.z0, cover.y1 - cover.y0) }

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
/** How far the struts raise the stack's bottom page over the deck before the first page opens. */
const LIFT = 0.28
/** The vault's depth under the deck (its floor stays above the rear wheel wells' roof). */
const VAULT_DEPTH = 0.26
/** Slats in the roll-up cover. */
const SLATS = 24

/** The seat lands on the bed floor. Flip a smaller copy under the central
 * page so the two boxed sections telescope between opposing flanges. */
function liftPedestal() {
  const parts = new StockParts(true)
  const role = 'post'
  const section = (w: number, l: number, h: number): Point[] => [
    [-w, l - 0.023, h], [0.023 - w, l, h], [w - 0.023, l, h], [w, l - 0.023, h],
    [w, 0.023 - l, h], [w - 0.023, -l, h], [0.023 - w, -l, h], [-w, 0.023 - l, h],
  ]
  parts.rings(role, [
    section(0.238, 0.33, 0), section(0.238, 0.33, 0.09), section(0.23, 0.322, 0.12),
    section(0.113, 0.172, 0.12), section(0.113, 0.172, 0.91),
    section(0.124, 0.184, 0.93), section(0.124, 0.184, 1),
  ], 0)
  for (const side of [-1, 1]) {
    // A triangular web on each outboard face carries lateral loads from the wings.
    parts.rings(role, [-0.024, 0.024].map(z => [
      [side * 0.11, z, 0.118], [side * 0.214, z, 0.118], [side * 0.11, z, 0.82],
    ]), 0)
    for (const end of [-1, 1]) {
      parts.rings(role, [0.119, 0.176].map(h =>
        Array.from({ length: 6 }, (_, i): Point => [
          side * 0.183 + Math.cos(i * Math.PI / 3) * 0.021,
          end * 0.258 + Math.sin(i * Math.PI / 3) * 0.021, h,
        ])), 0)
    }
  }
  const post = parts.build().children[0] as T.Mesh<T.BufferGeometry, T.Material>
  post.material.dispose()
  return post.geometry
}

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

/**
 * The choreography at fold value t, each part 0..1 in turn: the cover rolls, the stack lifts, the
 * left page opens then the right, the aft pages then the fore. Folding back runs it in reverse.
 */
export function solarPhases(t: number) {
  return {
    roll: stage(t, 0, 0.18),
    lift: stage(t, 0.18, 0.36),
    left: stage(t, 0.36, 0.54),
    right: stage(t, 0.46, 0.64),
    aft: stage(t, 0.66, 0.82),
    fore: stage(t, 0.76, 0.94),
  }
}

/** One quad, wound to face `inside` (a point the face looks toward). */
function quadToward(out: number[], a: T.Vector3, b: T.Vector3, c: T.Vector3, d: T.Vector3, inside: T.Vector3): void {
  const n = new T.Vector3().subVectors(b, a).cross(new T.Vector3().subVectors(c, a))
  const centre = a.clone().add(b).add(c).add(d).multiplyScalar(0.25)
  const v = n.dot(inside.clone().sub(centre)) >= 0 ? [a, b, c, a, c, d] : [a, c, b, a, d, c]
  for (const p of v) out.push(p.x, p.y, p.z)
}

const rot = new T.Matrix4(), tr = new T.Matrix4()

export class SolarTonneau {
  readonly object = new T.Group()
  /** 0 closed .. 1 deployed, as drawn. */
  fold = 0
  private backing: T.InstancedMesh | null = null
  private cells: T.InstancedMesh | null = null
  private slats: T.InstancedMesh | null = null
  private struts: T.InstancedMesh | null = null
  /** What only shows once the cover opens: the pages, the vault's tub and the struts. */
  private readonly array = new T.Group()
  /** The cover and its housing lip: shown whenever the array is built. */
  private readonly lid = new T.Group()
  private readonly m = new T.Matrix4()
  private readonly col = new T.Matrix4()
  private readonly q = new T.Quaternion()
  private readonly v = new T.Vector3()
  private readonly s = new T.Vector3()
  private readonly owned: T.BufferGeometry[] = []
  private readonly w: number
  private readonly l: number
  /** The cover's length along the deck. */
  private readonly len: number
  private enabled = false
  private disposed = false

  constructor(readonly cover: CoverFrame, ground: number, private readonly mats: { frame: T.Material; cell: T.Material; tonneau: T.Material; liner: T.Material; strut: T.Material }) {
    this.object.name = 'cyber-solar-tonneau'
    const { w, l } = pageSize(cover)
    this.w = w; this.l = l; this.len = deckLength(cover)
    // The array's frame: origin on the deck at the cover's front centre (3 cm in), +Z back along the deck.
    this.object.position.set(0, cover.y0 - ground, cover.z0 + COVER_INSET)
    this.object.rotation.x = Math.atan2(-(cover.y1 - cover.y0), cover.z1 - cover.z0)
    this.object.add(this.array, this.lid)
  }

  /** The cover's half width at `z` along the deck (it widens toward the tailgate). */
  private halfAt(z: number): number {
    const c = this.cover
    return c.half0 + (c.half1 - c.half0) * Math.max(0, Math.min(1, (z + COVER_INSET) / this.len))
  }

  private clearMeshes(): void {
    const dropped = [...this.array.children, ...this.lid.children]
    this.array.clear()
    this.lid.clear()
    for (const m of [this.backing, this.cells, this.slats, this.struts]) m?.dispose()
    for (const g of this.owned) g.dispose()
    this.owned.length = 0
    this.backing = this.cells = this.slats = this.struts = null
    if (dropped.length) retire(...dropped)
  }

  /** Build the array (true) or remove it (false). */
  setEnabled(on: boolean): void {
    if (on === this.enabled) return
    this.enabled = on
    this.clearMeshes()
    if (!on) return
    const back = pageGeometry(this.w, this.l, false), cell = pageGeometry(this.w, this.l, true)
    this.owned.push(back, cell)
    this.backing = new T.InstancedMesh(back, this.mats.frame, PAGES.length)
    this.cells = new T.InstancedMesh(cell, this.mats.cell, PAGES.length)
    this.backing.name = 'cyber-solar-frame'; this.cells.name = 'cyber-solar-cells'
    // The vault's tub, open at the top: its floor VAULT_DEPTH under the deck, walls on the cover's edges.
    const front = SLAT_FRONT, rear = PAGE_FRONT + this.l + 0.01, d = -VAULT_DEPTH
    const P = (x: number, y: number, z: number) => new T.Vector3(x, y, z)
    const hf = this.halfAt(front), hr = this.halfAt(rear)
    const inside = P(0, d / 2, (front + rear) / 2), tub: number[] = []
    quadToward(tub, P(-hf, d, front), P(hf, d, front), P(hr, d, rear), P(-hr, d, rear), P(0, 1, (front + rear) / 2))
    quadToward(tub, P(-hf, d, front), P(-hr, d, rear), P(-hr, 0, rear), P(-hf, 0, front), inside)
    quadToward(tub, P(hf, d, front), P(hr, d, rear), P(hr, 0, rear), P(hf, 0, front), inside)
    quadToward(tub, P(-hf, d, front), P(hf, d, front), P(hf, 0, front), P(-hf, 0, front), inside)
    quadToward(tub, P(-hr, d, rear), P(hr, d, rear), P(hr, 0, rear), P(-hr, 0, rear), inside)
    const end = this.len - COVER_INSET, he = this.halfAt(end)
    quadToward(tub, P(-hr, 0, rear), P(hr, 0, rear), P(he, 0, end), P(-he, 0, end), P(0, 1, end))
    const tubGeo = new T.BufferGeometry()
    tubGeo.setAttribute('position', new T.Float32BufferAttribute(tub, 3))
    tubGeo.computeVertexNormals()
    const tubMesh = new T.Mesh(tubGeo, this.mats.liner)
    tubMesh.name = 'cyber-solar-vault'
    const pedestal = liftPedestal()
    this.struts = new T.InstancedMesh(pedestal, this.mats.strut, 4)
    this.struts.name = 'cyber-solar-struts'
    // The cover's slats: one unit-wide slat, ribbed by the gaps between them, scaled to the cover's width.
    const pitch = (end - SLAT_FRONT) / SLATS
    const slat = new T.BoxGeometry(1, 0.012, pitch * 0.92)
    slat.translate(0, 0.006, 0); slat.deleteAttribute('uv')
    this.slats = new T.InstancedMesh(slat, this.mats.tonneau, SLATS)
    this.slats.name = 'cyber-solar-cover'
    // The housing lip the slats run under, across the front of the bed.
    const lip = new T.BoxGeometry(1, 0.03, HOUSING + 0.01)
    lip.translate(0, 0.015, (HOUSING + 0.01) / 2 - COVER_INSET); lip.deleteAttribute('uv')
    const lipMesh = new T.Mesh(lip, this.mats.tonneau)
    lipMesh.scale.x = 2 * this.cover.half0 + 0.01
    lipMesh.name = 'cyber-solar-housing'
    this.owned.push(tubGeo, pedestal, slat, lip)
    // Cast shadows ONLY from the unfolded 3x3 canopy backing; cells are coplanar with backing,
    // slats and lip sit flush on the bed, the lift sits under the panels (#445).
    for (const m of [this.backing, this.cells, this.struts, this.slats, tubMesh, lipMesh]) {
      m.castShadow = m === this.backing
      m.receiveShadow = true
      m.frustumCulled = false
    }
    this.array.add(tubMesh, this.struts, this.backing, this.cells)
    this.lid.add(this.slats, lipMesh)
    this.pose(this.fold)
  }

  get isEnabled(): boolean { return this.enabled }
  /** How far the cover has rolled open, 0 closed .. 1 open. */
  get coverOpen(): number { return solarPhases(this.fold).roll }
  /** Whether anything under the cover is drawn (the vault, the stack, the struts). */
  get arrayShown(): boolean { return this.array.visible }

  /** Where the stack's bottom page's top face stands over the deck (its floor when stowed, LIFT when raised). */
  private baseY(t: number): number {
    const lift = solarPhases(t).lift
    return (-VAULT_DEPTH + THICK) * (1 - lift) + LIFT * lift
  }

  /** Page `i`'s matrix in the array's frame at fold value t. */
  pageMatrix(i: number, t: number, out: T.Matrix4): T.Matrix4 {
    const { column, part } = PAGES[i]
    const w = this.w, l = this.l
    const ph = solarPhases(t)
    const baseY = this.baseY(t)
    // 1 -> 3: the left page opens, then the right, each a half turn about its hinge on the centre
    // page's side edge. Their sheets fall to the centre's level as they open.
    const open = column === 'L' ? ph.left : column === 'R' ? ph.right : 1
    const flat = (layer: number, o: number) => layer * LAYER * (1 - o)
    const col = this.col
    if (column === 'C') col.makeTranslation(-w / 2, baseY, PAGE_FRONT)
    else {
      const side = column === 'R' ? 1 : -1
      // Folded (open 0) the page lies over the centre, face down; open, beside it, face up.
      col.makeTranslation(side * w / 2, baseY + flat(STACK[column].base, open), PAGE_FRONT)
        .multiply(rot.makeRotationZ(side * Math.PI * (1 - open)))
      // The page's own frame runs from its hinge outward: on the left, mirror it.
      if (side < 0) col.multiply(tr.makeTranslation(-w, 0, 0))
    }
    if (part === 'base') return out.copy(col)
    // 3 -> 9: the aft pages open back about each column's rear edge, then the fore pages forward
    // about its front edge. Folded, a page lies on its column's face, so many layers off it (on
    // the side columns, folded face down, their face is the stack's down).
    const local = Math.abs(STACK[column][part] - STACK[column].base)
    if (part === 'aft') {
      return out.copy(col).multiply(tr.makeTranslation(0, flat(local, ph.aft), l)).multiply(rot.makeRotationX(-Math.PI * (1 - ph.aft)))
    }
    // A half turn about the front edge places the fore page in the column’s plane.
    return out.copy(col).multiply(tr.makeTranslation(0, flat(local, ph.fore), 0)).multiply(rot.makeRotationX(Math.PI * (1 - ph.fore))).multiply(tr.makeTranslation(0, 0, -l))
  }

  /** Pose everything at fold value t. */
  pose(t: number): void {
    const safeT = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0
    this.fold = safeT
    if (!this.backing || !this.cells || !this.slats || !this.struts) return
    const ph = solarPhases(safeT)
    // Under the cover nothing is drawn until it starts to open.
    this.array.visible = ph.roll > 0
    for (let i = 0; i < PAGES.length; i++) {
      this.pageMatrix(i, safeT, this.m)
      this.backing.setMatrixAt(i, this.m)
      this.cells.setMatrixAt(i, this.m)
    }
    // The cover: every slat slides forward by the roll's share of the cover; one that passes the
    // housing's back edge has gone under it (drawn at no size).
    const front = SLAT_FRONT, rear = this.len - COVER_INSET, pitch = (rear - front) / SLATS
    for (let k = 0; k < SLATS; k++) {
      const z = front + (k + 0.5) * pitch - ph.roll * (rear - front + pitch)
      const hidden = z < front - pitch * 0.4
      this.m.compose(this.v.set(0, 0, z), this.q.identity(), this.s.set(hidden ? 0 : 2 * this.halfAt(z) + 0.01, hidden ? 0 : 1, hidden ? 0 : 1))
      this.slats.setMatrixAt(k, this.m)
    }
    // The floor and the underside of the centre panel set both ends of
    // the lift. Keep the upper section engaged as the stack rises.
    const top = this.baseY(safeT) - THICK - 0.0008, span = Math.max(0, top + VAULT_DEPTH)
    let k = 0
    for (const x of [-w4(this.w), w4(this.w)]) {
      const z = PAGE_FRONT + this.l / 2
      this.m.compose(this.v.set(x, -VAULT_DEPTH, z), this.q.identity(), this.s.set(1, Math.max(1e-4, span * 0.54), 1))
      this.struts.setMatrixAt(k++, this.m)
      this.m.compose(this.v.set(x, top, z), this.q.set(1, 0, 0, 0), this.s.set(0.78, Math.max(1e-4, span * 0.52), 0.78))
      this.struts.setMatrixAt(k++, this.m)
    }
    this.struts.visible = span > 0.02
    for (const mesh of [this.backing, this.cells, this.slats, this.struts]) mesh.instanceMatrix.needsUpdate = true
  }

  /** Ease toward deployed while `deploy`, else back to closed. */
  update(deploy: boolean, dt: number): void {
    const target = deploy && this.enabled ? 1 : 0
    if (this.fold === target) return
    const step = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.5) : 0
    if (step === 0) return
    const rate = 1 / Math.max(0.1, cyberSolarUnfold.value) * (target ? 1 : 2.5)
    this.pose(target ? Math.min(1, this.fold + rate * step) : Math.max(0, this.fold - rate * step))
  }

  /** Triangles drawn (the pages, the cover, the vault and the struts). */
  triangles(): number {
    if (!this.backing || !this.cells || !this.slats || !this.struts) return 0
    const tri = (g: T.BufferGeometry) => (g.index ? g.index.count : g.attributes.position.count) / 3
    return (tri(this.backing.geometry) + tri(this.cells.geometry)) * PAGES.length + tri(this.slats.geometry) * SLATS + tri(this.struts.geometry) * 4 + 12 + 10
  }

  /** Every drawn part's positions at fold t, in the body frame, for the Blender previews and tests. */
  exportParts(t: number): { positions: Float32Array; part: 'frame' | 'cells' | 'cover' | 'vault' | 'strut' }[] {
    const out: { positions: Float32Array; part: 'frame' | 'cells' | 'cover' | 'vault' | 'strut' }[] = []
    if (!this.backing || !this.cells || !this.slats || !this.struts) return out
    this.pose(t)
    this.object.updateMatrixWorld(true)
    const flat = (g: T.BufferGeometry) => (g.index ? g.toNonIndexed() : g.clone())
    const instanced = (mesh: T.InstancedMesh, part: 'frame' | 'cells' | 'cover' | 'strut') => {
      if (!mesh.visible || !mesh.parent?.visible) return
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, this.m)
        if (Math.abs(this.m.determinant()) < 1e-12) continue
        this.m.premultiply(mesh.matrixWorld)
        const g = flat(mesh.geometry).applyMatrix4(this.m)
        out.push({ positions: g.attributes.position.array as Float32Array, part })
        g.dispose()
      }
    }
    instanced(this.backing, 'frame'); instanced(this.cells, 'cells'); instanced(this.slats, 'cover'); instanced(this.struts, 'strut')
    for (const group of [this.array, this.lid]) {
      if (!group.visible) continue
      for (const o of group.children) {
        if (!(o instanceof T.Mesh) || o instanceof T.InstancedMesh) continue
        const g = flat(o.geometry).applyMatrix4(o.matrixWorld)
        out.push({ positions: g.attributes.position.array as Float32Array, part: o.name === 'cyber-solar-vault' ? 'vault' : 'cover' })
        g.dispose()
      }
    }
    return out
  }

  /** Expose every solar vault, strut, slat, and panel mesh during covered warm-up (#408). */
  drawCoveredParts(draw: () => void): void {
    const prevObj = this.object.visible
    const prevArr = this.array.visible
    const prevLid = this.lid.visible
    const prevStruts = this.struts?.visible ?? false
    if (this.enabled) {
      this.object.visible = true
      this.array.visible = true
      this.lid.visible = true
      if (this.struts) this.struts.visible = true
    }
    try {
      draw()
    } finally {
      this.object.visible = prevObj
      this.array.visible = prevArr
      this.lid.visible = prevLid
      if (this.struts) this.struts.visible = prevStruts
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.enabled = false
    this.clearMeshes()
    this.object.removeFromParent()
    retire(this.object)
  }
}

/** The struts stand under the centre page's quarter lines. */
const w4 = (w: number) => w / 4
