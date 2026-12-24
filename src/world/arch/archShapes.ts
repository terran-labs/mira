/**
 * World arch (#993): the monolith's three looks as plain arrays.
 *
 * A doorway standing in the open: stone around clear air, wide and tall enough to drive or fly
 * through, with the other world seen in the frame. Nothing here fills the opening; `aperture`
 * only says where it is. Every look cuts the same hole, the outline the far view is drawn to
 * (`archOpeningTop`: straight jambs, then a half circle to the crown), through stone at least
 * three metres deep, so the flat far view standing in the middle of that depth is never seen
 * edge on.
 *
 * - 0, basalt trilithon: two battered legs and a lintel, and set between them a polished arch
 *   stone with a seam of light round its soffit.
 * - 1, obelisk pair: a slim arched door frame standing between two tall obelisks that lean over
 *   it, and a keystone floating between their tips, held by nothing.
 * - 2, canted slab: one great slab standing a few degrees off true, the doorway cut plumb
 *   through it and its cut face polished.
 *
 * Every look carries the same sign (a quiet row of world glyphs, one lit by the material, like a
 * sign over a door) and a designation plate, stands on a plinth with a forecourt and ramps to
 * the ground, and has two floor plates flanking the approach. On a wet site the forecourt runs
 * on as a causeway to the shore.
 *
 * No Three.js, DOM or Rapier imports, like `monumentShapes.ts` whose sweeps it is built from, so
 * a look can be built and checked in a headless test. `archMesh.ts` wraps the result.
 *
 * Frame: the arch's own (right, up, n) of `contract.ts` as (x, y, z), origin at the centre of the
 * opening, metres. +z is the front: the side a driver approaches from. +x is that driver's right.
 */
import type { RecipeId } from '../../../shared/recipes'
import {
  type Colours, type Frame, type GroundFn, type MonumentCollider, type Paint, type Profile, type RGB, type V3,
  ShapeBuilder, anchorY, bar, clamp, cross, level, mixc, monumentColours, sub,
} from '../terrain/monumentShapes'
import { ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, type ArchLook, type ArchStepPlate } from './contract'
import { DEFAULT_ARCH_DESTINATIONS, type Stroke, glyphStrokes, textStrokes } from './archGlyphs'

/** What a look needs to know of the world it stands on. */
export interface ArchWorld {
  /** The world's `terrain.look` (0..9): its stone tint, accent and weathering. */
  readonly look: number
  /** The line on the plate, as `archDesignation` makes it. */
  readonly designation: string
  /** The worlds on the sign, in order; `DEFAULT_ARCH_DESTINATIONS` when absent. `setDestinationIndex` indexes this. */
  readonly destinations?: readonly RecipeId[]
  /** How far the opening's foot stands above the ground under it, metres (`ArchSite`). */
  readonly groundDrop?: number
  /** The footing stands in liquid: the forecourt runs on as a causeway to the shore. */
  readonly wet?: boolean
  /** Causeway length when `wet` and no `ground` is given to find the shore with, metres. */
  readonly causewayLength?: number
  /**
   * Ground height at (right, n) in the arch's frame, metres, relative to the opening's FOOT
   * (so about `-groundDrop` under the sill). Flat ground is assumed without it.
   */
  readonly ground?: GroundFn
}

/** One detail level's drawn geometry. `mark` says what a vertex is, for the material. */
export interface ArchLodMesh {
  position: Float32Array
  normal: Float32Array
  color: Float32Array
  /** Three floats a vertex: glow, gloss, course (as `monumentShapes.ts`). */
  surf: Float32Array
  /** One float a vertex: see the MARK constants. */
  mark: Float32Array
  /** One float a vertex: its height above the ground under it, metres (negative when buried). */
  bed: Float32Array
  index: Uint32Array
}

/** Where the clear opening is, in the arch's frame. The far view is drawn here by another part. */
export interface ArchAperture {
  readonly centre: V3
  readonly right: V3
  readonly up: V3
  readonly n: V3
  /** The opening's box: its width, and its height at the crown. */
  readonly width: number
  readonly height: number
  /** How deep the stone is round the hole, front to back, metres. The far view stands at half of it. */
  readonly depth: number
  /**
   * The hole's edge in the opening's plane as (right, up) points from its centre, from the foot
   * of the left jamb over the crown to the foot of the right jamb. The same for every look.
   */
  readonly outline: readonly (readonly [number, number])[]
}

export interface ArchShape {
  /** LOD0 near, LOD1, LOD2: three separate builds, never one mesh thinned. */
  readonly lods: readonly [ArchLodMesh, ArchLodMesh, ArchLodMesh]
  readonly triangles: readonly [number, number, number]
  /** Boxes for the legs, lintel, the stone round the hole, plinth, ramps and causeway. The opening holds none. */
  readonly colliders: MonumentCollider[]
  readonly plates: readonly [ArchStepPlate, ArchStepPlate]
  readonly aperture: ArchAperture
  /** Top of the stone above the opening's centre, metres. */
  readonly top: number
  /** How many glyphs the sign carries. */
  readonly glyphCount: number
  /**
   * Where rain runs off, for the material: the top edge as a line (its height above the opening's
   * centre at x = 0, and its slope), then two level ledges. A value far below the arch is unused.
   */
  readonly ledges: readonly [number, number, number, number]
}

/** Plain stone, and seams whose light is their `surf` glow. */
export const MARK_STONE = 0
/** Glyph k of the sign is `MARK_GLYPH + k`. */
export const MARK_GLYPH = 1
/** The floor plate that steps back, and the one that steps forward. */
export const MARK_PLATE_BACK = 30
export const MARK_PLATE_FORWARD = 31
/** The plate's lettering. */
export const MARK_LETTER = 40
/** The dark tile glyph k is inlaid in is `MARK_TILE + k`: it takes a soft light with its glyph. */
export const MARK_TILE = 60
/** A worn arris (a chamfer) carries this in its `surf` course channel instead of a mark. */
export const SURF_ARRIS = -1

const HW = ARCH_OPENING_WIDTH / 2
const H = ARCH_OPENING_HEIGHT
/** Where the jambs end and the half circle springs, metres above the opening's foot. */
const SPRING = H - HW
/** How far the level forecourt runs out in front of the opening, metres. */
const FORECOURT = 15
/** Where the floor plates lie on the forecourt. */
const PLATE_X = 5.2
const PLATE_Z = 10
const PLATE_RADIUS = 2
/** The steepest a ramp is laid: about 11 degrees, well inside what every vehicle climbs. */
const RAMP_SLOPE = 0.2

/**
 * Height of the hole's top edge above the opening's centre at `x` metres from the centre line:
 * the far view's `farOpeningTop` (farMesh.ts), kept equal to it. The join should leave one.
 */
export function archOpeningTop(x: number): number {
  const u = Math.min(1, Math.abs(x) / HW)
  return H / 2 - HW + HW * Math.sqrt(1 - u * u)
}

type Detail = 0 | 1 | 2
/** What a look hands back: the hole's depth, and its ledges with y from the opening's foot. */
interface Built { depth: number; ledges: readonly [number, number, number, number] }
type P2 = readonly [number, number]

class Kit {
  readonly b = new ShapeBuilder()
  readonly mark: number[] = []
  readonly colliders: MonumentCollider[] = []
  constructor(readonly detail: Detail, readonly C: Colours, readonly ground: GroundFn) {}

  /** Give every vertex added since the last call its mark. */
  seal(mark = MARK_STONE): void {
    const n = this.b.pos.length / 3
    while (this.mark.length < n) this.mark.push(mark)
  }

  box(p: V3, h: V3, q?: readonly [number, number, number, number]): void {
    this.colliders.push(q ? { kind: 'box', p, h, q } : { kind: 'box', p, h })
  }
}

interface PrismOptions {
  /** Chamfer and inlay strip width, metres. */
  c?: number
  g?: number
  /** Which `a` face carries the seam of light: +1, -1 or none. */
  glow?: -1 | 0 | 1
  /** The first sweep segment that carries it. */
  glowFrom?: number
  paint: Paint
  /** Paint for a face: 0 the -b face, 1 +a, 2 +b, 3 -a. */
  face?: (face: 0 | 1 | 2 | 3) => Paint | undefined
  cap?: Paint
  capStart?: boolean
  capEnd?: boolean
  /** Square edges at every detail level: for masses whose edges nobody sees. */
  plain?: boolean
}

const BAR_FACE = [0, -1, 1, 1, 1, -1, 2, -1, 3, 3, 3, -1] as const
const PLAIN_FACE = [0, 1, 2, 3] as const

/** A chamfered bar, `ha` by `hb` half sizes, carried along `frames`. The far level drops the chamfers. */
function prism(k: Kit, frames: readonly Frame[], ha: number, hb: number, o: PrismOptions): void {
  const plain = o.plain === true || k.detail === 2
  const profile: Profile = plain ? [[-ha, -hb], [ha, -hb], [ha, hb], [-ha, hb]] : bar(ha, hb, o.c ?? 0.2, o.g ?? 0.06)
  const faces: readonly number[] = plain ? PLAIN_FACE : BAR_FACE
  const chamfer: Paint = { c: mixc(o.paint.c, k.C.pale, 0.22), gloss: Math.max(0.4, o.paint.gloss ?? 0), course: SURF_ARRIS }
  const seam: Paint = { c: k.C.inlay, glow: 1, gloss: 0.3 }
  const glow = o.glow ?? 0, glowFrom = o.glowFrom ?? 0
  k.b.sweep(frames, profile, (edge, _t, seg) => {
    if (edge < 0) return o.cap ?? o.paint
    const face = faces[edge] ?? 0
    if (face < 0) return chamfer
    if (!plain && glow !== 0 && seg >= glowFrom && edge === (glow > 0 ? 3 : 9)) return seam
    return o.face?.(face as 0 | 1 | 2 | 3) ?? o.paint
  }, { capStart: o.capStart === true, capEnd: o.capEnd === true })
  k.seal()
}

/** A frame for a beam running along x: the profile's a is z (its +a face is the front), b is up. */
const across = (x: number, y: number, z: number, s = 1): Frame => ({ o: [x, y, z], u: [0, 0, s], v: [0, s, 0] })
/** A frame for a deck or ramp running along z: a is x, b is up. */
const along = (y: number, z: number): Frame => ({ o: [0, y, z], u: [1, 0, 0], v: [0, 1, 0] })

/** How far from (ox, oy) along the unit direction (dx, dy) a closed outline's edge is; 0 if it is not met. */
function castOut(outline: readonly P2[], ox: number, oy: number, dx: number, dy: number): number {
  let best = Infinity
  for (let i = 0; i < outline.length; i++) {
    const p = outline[i], q = outline[(i + 1) % outline.length]
    const ex = q[0] - p[0], ey = q[1] - p[1]
    const den = dx * ey - dy * ex
    if (Math.abs(den) < 1e-9) continue
    const t = ((p[0] - ox) * ey - (p[1] - oy) * ex) / den
    const s = ((p[0] - ox) * dy - (p[1] - oy) * dx) / den
    if (t > 1e-6 && s >= -1e-6 && s <= 1 + 1e-6 && t < best) best = t
  }
  return Number.isFinite(best) ? best : 0
}

interface PierceOptions {
  /** Half the stone's depth front to back, metres. */
  T: number
  /** The stone's outer edge, y from the opening's foot; it must hold the hole and reach below `deep`. */
  outline?: readonly P2[]
  /** Without an outline: a band this far past the hole all the way round. */
  band?: number
  deep: number
  stone: Paint
}

/**
 * Stone with the doorway cut through it. A section is carried up the left jamb, round the half
 * circle and down the right jamb on a path a metre outside the hole; its inner face is the cut
 * (polished, with a seam of light down its middle and a chamfer to either face) and its outer
 * reach at each frame is cast out to the stone's outline, so one sweep makes a canted slab, the
 * arch stone between a trilithon's legs or a slim door frame. The cut is the hole's exact edge.
 * Along the curve the cut's normals are the circle's own, so its polish reflects as one surface.
 */
function pierced(k: Kit, o: PierceOptions): void {
  const { T, deep, stone } = o
  const R = HW + 1
  const steps = k.detail === 0 ? 32 : k.detail === 1 ? 16 : 10
  const angles: number[] = []
  for (let i = 0; i <= steps; i++) angles.push((i / steps) * Math.PI)
  const jambY = [deep, 0]
  // A frame through every corner of the outline, so the corner is a vertex and not a chord.
  for (const [vx, vy] of o.outline ?? []) {
    if (vy > SPRING + 0.05) {
      const a = Math.atan2(vy - SPRING, vx)
      if (angles.every(b => Math.abs(a - b) > 0.01)) angles.push(a)
    } else if (vy > deep + 0.05 && jambY.every(y => Math.abs(y - vy) > 0.05)) jambY.push(vy)
  }
  angles.sort((a, b) => b - a)
  jambY.sort((a, b) => a - b)
  const frames: Frame[] = []
  const zAxis: V3 = [0, 0, 1]
  for (const y of jambY) frames.push({ o: [-R, y, 0], u: [1, 0, 0], v: zAxis })
  for (const a of angles) frames.push({ o: [R * Math.cos(a), SPRING + R * Math.sin(a), 0], u: [-Math.cos(a), -Math.sin(a), 0], v: zAxis })
  for (let i = jambY.length - 1; i >= 0; i--) frames.push({ o: [R, jambY[i], 0], u: [-1, 0, 0], v: zAxis })
  const reach = frames.map(f => (o.outline ? Math.max(0.15, castOut(o.outline, f.o[0], f.o[1], -f.u[0], -f.u[1])) : (o.band ?? 0.2)))

  const cut: Paint = { c: k.C.obsidian, gloss: 0.9 }
  const seam: Paint = { c: k.C.inlay, glow: 1, gloss: 0.3 }
  const arris: Paint = { c: mixc(stone.c, k.C.pale, 0.22), gloss: 0.45, course: SURF_ARRIS }
  const far = k.detail === 2
  const c = 0.34, g = 0.07
  // The section's +a side faces the hole: a = 1 is the cut, a = -reach the outside.
  const section = (out: number): Profile => {
    const c2 = Math.min(0.2, out * 0.4)
    return far
      ? [[1, -T], [1, T], [-out, T], [-out, -T]]
      : [[1 - c, -T], [1, -T + c], [1, -g], [1, g], [1, T - c], [1 - c, T], [-out + c2, T], [-out, T - c2], [-out, -T + c2], [-out + c2, -T]]
  }
  const paints: readonly Paint[] = far ? [cut, stone, stone, stone] : [arris, cut, seam, cut, arris, stone, arris, stone, arris, stone]
  const from = k.b.pos.length / 3
  k.b.sweep(frames, section(reach[0]), (edge, _t, seg) => {
    const p = paints[edge] ?? stone
    // No seam below the sill.
    return p === seam && Math.min(frames[seg]?.o[1] ?? 0, frames[seg + 1]?.o[1] ?? 0) < -1e-6 ? cut : p
  }, { sectionAt: i => section(reach[i] ?? reach[0]) })
  k.seal()

  // Round the half circle the cut, its seam and its chamfers take the circle's normal in the
  // opening's plane and keep their lean toward the faces; a band's outer face likewise.
  const pos = k.b.pos, nor = k.b.nor
  for (let v = from; v < pos.length / 3; v++) {
    const x = pos[v * 3], y = pos[v * 3 + 1] - SPRING
    if (y < -1e-4) continue
    const r = Math.hypot(x, y)
    if (r < 1e-6) continue
    const ix = -x / r, iy = -y / r
    const nz = nor[v * 3 + 2], flat = Math.sqrt(Math.max(0, 1 - nz * nz))
    const facing = nor[v * 3] * ix + nor[v * 3 + 1] * iy
    if (r < HW + c + 0.02 && facing > 0.2) { nor[v * 3] = ix * flat; nor[v * 3 + 1] = iy * flat }
    else if (!o.outline && r > HW + 0.6 && facing < -0.2) { nor[v * 3] = -ix * flat; nor[v * 3 + 1] = -iy * flat }
  }
}

/**
 * Boxes for stone pierced by the doorway: a pier either side up to the springing, bands that
 * step in over the half circle (each one wholly outside it, so none reaches into the opening)
 * and, when the stone goes on above the crown, a cap. `left` and `right` are how far the stone
 * reaches from the centre line either side.
 */
function pierceColliders(k: Kit, left: number, right: number, top: number, T: number): void {
  const bands = [0, 25, 50, 70, 90].map(d => (d * Math.PI) / 180)
  for (const side of [-1, 1] as const) {
    const outer = side < 0 ? left : right
    k.box([side * (HW + outer) / 2, SPRING / 2, 0], [(outer - HW) / 2, SPRING / 2, T])
    for (let i = 0; i + 1 < bands.length; i++) {
      const inner = HW * Math.cos(bands[i]), y0 = SPRING + HW * Math.sin(bands[i]), y1 = SPRING + HW * Math.sin(bands[i + 1])
      if (outer - inner < 0.05) continue
      k.box([side * (inner + outer) / 2, (y0 + y1) / 2, 0], [(outer - inner) / 2, (y1 - y0) / 2, T])
    }
  }
  if (top > H + 0.05) k.box([(right - left) / 2, (H + top) / 2, 0], [(left + right) / 2, (top - H) / 2, T])
}

/**
 * A flat ribbon `w` wide along `pts`, facing `n`: the inlaid strokes of a glyph, a letter or a
 * floor plate. Each segment is its own quad, run on by half a width so joints close.
 */
function ribbon(k: Kit, pts: readonly V3[], n: V3, w: number, paint: Paint, mark: number): void {
  const b = k.b
  for (let i = 0; i + 1 < pts.length; i++) {
    const p0 = pts[i], p1 = pts[i + 1]
    const d = sub(p1, p0)
    const len = Math.hypot(d[0], d[1], d[2])
    if (!(len > 1e-6)) continue
    const dir: V3 = [d[0] / len, d[1] / len, d[2] / len]
    const s = cross(n, dir)
    const hw = w / 2
    const base = b.pos.length / 3
    for (const [end, side] of [[0, -1], [0, 1], [1, -1], [1, 1]] as const) {
      const p = end === 0 ? p0 : p1, run = end === 0 ? -hw : hw
      b.pos.push(p[0] + dir[0] * run + s[0] * hw * side, p[1] + dir[1] * run + s[1] * hw * side, p[2] + dir[2] * run + s[2] * hw * side)
      b.nor.push(n[0], n[1], n[2])
      b.col.push(paint.c[0], paint.c[1], paint.c[2])
      b.surf.push(paint.glow ?? 0, paint.gloss ?? 0, paint.course ?? 0)
    }
    // Wound to face `n`.
    b.idx.push(base, base + 2, base + 1, base + 1, base + 2, base + 3)
  }
  k.seal(mark)
}

/** Carries a mark's own (x, y), metres from its centre, and a lift off the stone, to the arch's frame. */
type Place = (x: number, y: number, lift: number) => V3

/** Lay strokes on a face. */
function lay(k: Kit, strokes: readonly Stroke[], size: number, at: Place, lift: number, n: V3, paint: Paint, mark: number): void {
  for (const stroke of strokes) {
    ribbon(k, stroke.pts.map(p => at(p[0] * size, p[1] * size, lift)), n, stroke.w * size, paint, mark)
  }
}

/** An upright face at z, looking out along `side` (+1 the front, -1 the back), centred on (cx, cy). */
const onFace = (cx: number, cy: number, z: number, side: 1 | -1): Place =>
  (x, y, lift) => [cx + side * x, cy + y, z + side * lift]

/**
 * One glyph of the sign. The near level draws its strokes, the middle level one block (so the
 * lit one still shows from far off), the far level nothing.
 */
function glyph(k: Kit, recipe: RecipeId, index: number, size: number, at: Place, n: V3): void {
  if (k.detail === 2) return
  // Unlit, a mark is dull metal a shade off the stone; the material brightens the lit one.
  const paint: Paint = { c: mixc(k.C.body, k.C.pale, 0.5), gloss: 0.5 }
  // The tile it is inlaid in: polished and dark, and softly lit with its glyph so the lit one reads from far off.
  const tileLift = k.detail === 0 ? 0.02 : 0.06
  ribbon(k, [at(-0.02 * size, 0, tileLift), at(0.02 * size, 0, tileLift)], n, size * 1.26, { c: k.C.obsidian, gloss: 0.8 }, MARK_TILE + index)
  if (k.detail === 0) lay(k, glyphStrokes(recipe), size, at, 0.04, n, paint, MARK_GLYPH + index)
  else ribbon(k, [at(-0.12 * size, 0, 0.09), at(0.12 * size, 0, 0.09)], n, size * 0.5, paint, MARK_GLYPH + index)
}

/** The sign over the door: a level row, read left to right from the side that faces it. */
function glyphRow(k: Kit, recipes: readonly RecipeId[], cy: number, z: number, side: 1 | -1, size: number, span: number): void {
  const pitch = Math.min(size * 1.5, span / Math.max(1, recipes.length))
  recipes.forEach((recipe, i) => {
    const x = (i - (recipes.length - 1) / 2) * pitch
    glyph(k, recipe, i, Math.min(size, pitch * 0.8), onFace(side * x, cy, z, side), [0, 0, side])
  })
}

/** The designation plate: a polished inlaid panel with the world's line cut into it. */
function plate(k: Kit, text: string, cx: number, cy: number, z: number, side: 1 | -1, w: number, h: number): void {
  if (k.detail === 2) return
  const n: V3 = [0, 0, side]
  const at = onFace(cx, cy, z, side)
  const lift = k.detail === 0 ? 0.03 : 0.06
  ribbon(k, [at(-(w - h) / 2, 0, lift), at((w - h) / 2, 0, lift)], n, h, { c: k.C.obsidian, gloss: 0.85 }, MARK_STONE)
  if (k.detail !== 0) return
  const { strokes, width } = textStrokes(text)
  if (width <= 0) return
  const size = Math.min(h * 0.62, (w * 0.88) / width)
  lay(k, strokes, size, at, 0.055, n, { c: k.C.pale, gloss: 0.5 }, MARK_LETTER)
}

/** A ramp from the deck at z0 down (or up) to the ground, `dir` +1 to the front, -1 to the back. */
function ramp(k: Kit, z0: number, dir: 1 | -1, halfWidth: number): void {
  const g = k.ground
  let length = 5, yEnd = 0
  for (let i = 0; i < 4; i++) {
    yEnd = g(0, z0 + dir * length) - 0.35
    length = clamp(Math.abs(yEnd) / RAMP_SLOPE, 5, 45)
  }
  yEnd = g(0, z0 + dir * length) - 0.35
  const z1 = z0 + dir * length
  const deep = Math.min(anchorY(g, 0, z0, halfWidth), anchorY(g, 0, z1, halfWidth))
  // The frames ride a metre under the ramp's top so the section holds its own origin.
  const section: Profile = [[-halfWidth, deep], [halfWidth, deep], [halfWidth, 1], [-halfWidth, 1]]
  const paint: Paint = { c: k.C.paving, gloss: 0.08 }
  k.b.sweep([along(-1, z0), along(yEnd - 1, z1)], section, () => paint, { capEnd: true })
  k.seal()
  // One box under the ramp's top, turned about x to lie along it.
  const run = Math.hypot(yEnd, length)
  const turn = -dir * Math.asin(yEnd / run)
  const half = 0.6
  k.box(
    [0, yEnd / 2 - Math.cos(turn) * half, (z0 + z1) / 2 - Math.sin(turn) * half],
    [halfWidth, half, run / 2],
    [Math.sin(turn / 2), 0, 0, Math.cos(turn / 2)],
  )
}

/**
 * What every look stands on: the plinth with its forecourt, the ramps (or, on a wet site, the
 * causeway to the shore and its ramp), and the two floor plates.
 */
function footing(k: Kit, world: ArchWorld, halfWidth: number, back: number): void {
  const g = k.ground
  const zc = (FORECOURT - back) / 2, hz = (FORECOURT + back) / 2
  const deep = anchorY(g, 0, zc, Math.max(halfWidth, hz))
  const deck: Paint = { c: k.C.paving, gloss: 0.1 }
  // Battered: the plinth spreads as it goes down, so it sits in the ground like a footing and not a box on it.
  const spread = 0.3 * -deep
  prism(k, [level(0, deep, zc, (halfWidth + spread) / halfWidth, (hz + spread) / hz), level(0, -0.45, zc, (halfWidth + 0.135) / halfWidth, (hz + 0.135) / hz), level(0, 0, zc, 1, 1)], halfWidth, hz, {
    plain: true, capEnd: true, paint: { c: k.C.rim, gloss: 0.05, course: 1 }, cap: deck,
  })
  k.box([0, deep / 2, zc], [halfWidth, -deep / 2, hz])

  ramp(k, -back, -1, Math.min(halfWidth, 7))
  if (world.wet) {
    // Run level until the ground comes up to within a metre of the deck: that is the shore.
    let shore = FORECOURT + (world.causewayLength ?? 40)
    if (world.ground) {
      shore = FORECOURT + 140
      for (let z = FORECOURT + 2; z <= FORECOURT + 140; z += 2) {
        if (g(0, z) > -1) { shore = z; break }
      }
    }
    const half = 4.5, thick = 1.1
    prism(k, [along(-thick / 2, FORECOURT), along(-thick / 2, shore)], half, thick / 2, {
      c: 0.14, paint: { c: k.C.rim, gloss: 0.06 }, face: face => (face === 2 ? deck : undefined), capEnd: true,
    })
    k.box([0, -thick / 2, (FORECOURT + shore) / 2], [half, thick / 2, (shore - FORECOURT) / 2])
    // Blade piers under the deck, each sunk well below the bed.
    for (let z = FORECOURT + 6; z < shore - 3; z += 9) {
      prism(k, [level(0, anchorY(g, 0, z, 3), z, 1, 1), level(0, -thick, z, 0.9, 0.9)], 3.3, 0.55, {
        c: 0.1, paint: { c: k.C.body, gloss: 0.05, course: 1 },
      })
    }
    ramp(k, shore, 1, half)
  } else {
    ramp(k, FORECOURT, 1, Math.min(halfWidth, 7))
  }

  if (k.detail === 2) return
  const up: V3 = [0, 1, 0]
  const inlay: Paint = { c: mixc(k.C.pale, k.C.inlay, 0.4), gloss: 0.4 }
  for (const dir of [-1, 1] as const) {
    const cx = dir * PLATE_X, mark = dir < 0 ? MARK_PLATE_BACK : MARK_PLATE_FORWARD
    const ring: V3[] = []
    for (let i = 0; i <= 6; i++) {
      const a = (i / 6) * Math.PI * 2
      ring.push([cx + Math.cos(a) * PLATE_RADIUS, 0.03, PLATE_Z + Math.sin(a) * PLATE_RADIUS])
    }
    ribbon(k, ring, up, 0.16, inlay, mark)
    // A chevron pointing the way this plate steps.
    if (k.detail === 0) ribbon(k, [[cx - dir * 0.4, 0.03, PLATE_Z - 0.85], [cx + dir * 0.5, 0.03, PLATE_Z], [cx - dir * 0.4, 0.03, PLATE_Z + 0.85]], up, 0.16, inlay, mark)
  }
}

/** 0: two battered basalt legs and a lintel, the arch stone set between them. Returns the hole's depth. */
function trilithon(k: Kit, world: ArchWorld, recipes: readonly RecipeId[]): Built {
  const inner = 8.2, legX = 2.7, legZ = 3.1, taper = 0.86, head = 12.2, T = 2
  const stone: Paint = { c: k.C.body, gloss: 0.06, course: 1 }
  for (const side of [-1, 1] as const) {
    const x0 = side * (inner + legX), x1 = side * (inner + legX * taper)
    const deep = anchorY(k.ground, x0, 0, 3.2)
    // The inner face stays plumb against the arch stone; the other three batter in.
    prism(k, [level(x0, deep, 0, 1, 1), level(x0, 0, 0, 1, 1), level(x1, head, 0, taper, taper)], legX, legZ, { c: 0.38, paint: stone })
    k.box([x0, head / 2, 0], [legX, head / 2, legZ])
  }
  const reach = inner + legX * 2 + 1.5, lz = 3.3, ly = 2.1
  prism(k, [across(-reach, head + ly, 0, 0.82), across(-reach + 1.2, head + ly, 0), across(reach - 1.2, head + ly, 0), across(reach, head + ly, 0, 0.82)], lz, ly, {
    c: 0.45, g: 0.05, paint: stone, capStart: true, capEnd: true,
  })
  k.box([0, head + ly, 0], [reach, ly, lz])
  // The arch stone fills the square between legs and lintel and is let a hand into each.
  const deep = anchorY(k.ground, 0, 0, 9)
  const e = inner + 0.1
  pierced(k, { T, deep, stone: { c: mixc(k.C.body, k.C.obsidian, 0.5), gloss: 0.3 }, outline: [[-e, deep - 1], [e, deep - 1], [e, head + 0.1], [-e, head + 0.1]] })
  pierceColliders(k, e, e, head, T)
  for (const side of [1, -1] as const) {
    glyphRow(k, recipes, head + 1.25, side * lz, side, 1.15, 17)
    plate(k, world.designation, 0, head + 3.02, side * lz, side, 8.4, 0.95)
  }
  footing(k, world, 16.5, 7)
  return { depth: T * 2, ledges: [head + ly * 2, 0, head, head] }
}

/** 1: a slim arched door frame between two leaning obelisks, and a keystone floating between their tips. */
function obelisks(k: Kit, world: ArchWorld, recipes: readonly RecipeId[]): Built {
  const T = 1.5, lean = 0.16, foot = 9.2, tall = 28, webTop = 13.2
  const inner = (y: number): number => foot - lean * Math.max(0, y)
  const half = (y: number): number => 2.4 - (1.4 * clamp(y, 0, tall)) / tall
  const glass: Paint = { c: mixc(k.C.body, k.C.obsidian, 0.6), gloss: 0.42 }
  const block: Paint = { c: k.C.body, gloss: 0.06, course: 1 }
  const sockTop = 1.3, sockIn = 8, sockX = 3.5, sockZ = 3.6
  const left = Math.ceil(recipes.length / 2)
  for (const side of [-1, 1] as const) {
    const cx = (y: number): number => side * (inner(y) + half(y))
    const deep = anchorY(k.ground, cx(0), 0, 3.4)
    prism(k, [level(cx(0), deep, 0, half(0), half(0)), level(cx(0), 0, 0, half(0), half(0)), level(cx(tall), tall, 0, half(tall), half(tall)), level(side * (inner(tall) + 0.6), tall + 3, 0, 0.03, 0.03)], 1, 1, {
      c: 0.07, g: 0.035, glow: side < 0 ? 1 : -1, glowFrom: 1, paint: glass,
    })
    // A box along the obelisk's own axis, leaning with it.
    const turn = side * Math.atan2(Math.abs(cx(0)) - Math.abs(cx(tall)), tall)
    k.box([(cx(0) + cx(tall)) / 2, tall / 2, 0], [1.7, tall / 2 + 0.1, 1.7], [0, 0, Math.sin(turn / 2), Math.cos(turn / 2)])
    // The socket it rises from, let into the door frame's foot.
    const sx = side * (sockIn + sockX)
    prism(k, [level(sx, anchorY(k.ground, sx, 0, 3.6), 0, 1, 1), level(sx, sockTop, 0, 1, 1)], sockX, sockZ, { c: 0.18, paint: block, capEnd: true })
    k.box([sx, sockTop / 2, 0], [sockX, sockTop / 2, sockZ])
    for (const face of [1, -1] as const) {
      plate(k, world.designation, sx, 0.7, face * sockZ, face, 5.6, 0.72)
      // The sign: a column of glyphs down the obelisk's face, the first half of the list on the
      // left obelisk as it is seen, the rest on the right. Each sits on the leaning, tapering face.
      const onLeft = side * face < 0
      const list = recipes.map((recipe, index) => ({ recipe, index })).filter(e => (e.index < left) === onLeft)
      list.forEach((e, row) => {
        const yc = 16.5 - row * 2.5
        const at: Place = (x, y, lift) => [cx(yc + y) + face * x, yc + y, face * (half(yc + y) + lift)]
        glyph(k, e.recipe, e.index, 1.25, at, [0, 0.05, face * 0.9987])
      })
    }
  }
  // The door is cut through a web of stone that spans from obelisk to obelisk and is let a hand
  // into each, so the pair and the doorway are one piece.
  const deep = anchorY(k.ground, 0, 0, 9)
  const low = deep - 1, e = 0.25
  pierced(k, { T, deep, stone: block, outline: [[-(inner(0) + e - lean * low), low], [inner(0) + e - lean * low, low], [inner(webTop) + e, webTop], [-(inner(webTop) + e), webTop]] })
  pierceColliders(k, 8.4, 8.4, webTop, T)
  // The keystone: a spindle of the same glass, pointed at both ends, resting on nothing.
  const ky = tall + 1.6
  prism(k, [across(-3.4, ky, 0, 0.04), across(0, ky, 0), across(3.4, ky, 0, 0.04)], 1.1, 1.6, { c: 0.16, g: 0.05, glow: 1, paint: glass })
  k.box([0, ky, 0], [1.8, 0.9, 0.7])
  footing(k, world, 16, 7)
  return { depth: T * 2, ledges: [webTop, 0, sockTop, sockTop] }
}

/** 2: one slab standing off true, the doorway cut plumb through it. */
function slab(k: Kit, world: ArchWorld, recipes: readonly RecipeId[]): Built {
  const T = 1.7
  const deep = Math.min(anchorY(k.ground, -11, 0, 5), anchorY(k.ground, 9.5, 0, 3))
  // The outline is the door's own box turned about five degrees: a broad left pier, a slim
  // right one, and a top that falls to the right. Both sides lean the same way.
  const tilt = 0.0875, low = deep - 1
  const outline: P2[] = [[-16 + tilt * low, low], [10.78 + tilt * low, low], [12.2, 16.2], [-14.4, 18.4]]
  pierced(k, { T, deep, outline, stone: { c: k.C.body, gloss: 0.06, course: 1 } })
  // Boxes inside the stone on every side: a little shy of the leaning edges, never proud of them.
  pierceColliders(k, 14.6, 10.8, 16, T)
  for (const side of [1, -1] as const) {
    glyphRow(k, recipes, H + 1.45, side * T, side, 1.0, 13)
    // Under the high shoulder of the slab on both faces.
    plate(k, world.designation, -1.5, H + 3.5, side * T, side, 8.4, 0.95)
  }
  footing(k, world, 17.5, 6)
  // The top edge falls to the right: 18.4 at x = -14.4, 16.2 at x = 12.2.
  const fall = (16.2 - 18.4) / (12.2 + 14.4)
  return { depth: T * 2, ledges: [18.4 + fall * 14.4, fall, -100, -100] }
}

const LOOKS = [trilithon, obelisks, slab] as const

/** The hole's edge, y from the opening's centre, from the left jamb's foot over the crown to the right's. */
function holeOutline(): P2[] {
  const out: P2[] = [[-HW, -H / 2]]
  for (let i = 0; i <= 48; i++) {
    const a = Math.PI - (i / 48) * Math.PI
    out.push([HW * Math.cos(a), SPRING - H / 2 + HW * Math.sin(a)])
  }
  out.push([HW, -H / 2])
  return out
}

/**
 * Build a look for a world: three detail levels, its colliders, plates and the opening. Pure:
 * the same look and world give the same arch on every client.
 */
export function buildArchShape(look: ArchLook, world: ArchWorld): ArchShape {
  const base = monumentColours(world.look)
  // A dark dressed basalt, not black: light enough that its faces part in sun and shade.
  const C: Colours = { ...base, body: mixc(base.body, base.paving, 0.55), rim: mixc(base.rim, base.paving, 0.5) }
  const drop = Math.max(0, world.groundDrop ?? 0.6)
  const ground: GroundFn = world.ground ?? (() => -drop)
  const recipes = world.destinations ?? DEFAULT_ARCH_DESTINATIONS
  const design = LOOKS[look] ?? LOOKS[0]
  const lift = H / 2
  let depth = 0
  let ledges: readonly [number, number, number, number] = [-100, 0, -100, -100]
  let colliders: MonumentCollider[] = []
  let top = 0
  const lods = ([0, 1, 2] as const).map((detail): ArchLodMesh => {
    const k = new Kit(detail, C, ground)
    const made = design(k, world, recipes)
    if (detail === 0) {
      depth = made.depth
      ledges = [made.ledges[0] - lift, made.ledges[1], made.ledges[2] - lift, made.ledges[3] - lift]
      colliders = k.colliders.map(col => ({ ...col, p: [col.p[0], col.p[1] - lift, col.p[2]] as V3 }))
      top = k.b.top - lift
    }
    const { stone } = k.b.meshes(1)
    // Height above the ground under each vertex, while y is still measured from the opening's foot.
    const bed = new Float32Array(stone.position.length / 3)
    for (let v = 0; v < bed.length; v++) bed[v] = stone.position[v * 3 + 1] - ground(stone.position[v * 3], stone.position[v * 3 + 2])
    // Built with y from the opening's foot; the arch's frame has its origin at the opening's centre.
    for (let i = 1; i < stone.position.length; i += 3) stone.position[i] -= lift
    return { ...stone, mark: new Float32Array(k.mark), bed }
  }) as [ArchLodMesh, ArchLodMesh, ArchLodMesh]
  return {
    lods,
    triangles: [lods[0].index.length / 3, lods[1].index.length / 3, lods[2].index.length / 3],
    colliders,
    plates: [
      { dir: -1, centre: [-PLATE_X, -lift, PLATE_Z], radius: PLATE_RADIUS },
      { dir: 1, centre: [PLATE_X, -lift, PLATE_Z], radius: PLATE_RADIUS },
    ],
    aperture: {
      centre: [0, 0, 0], right: [1, 0, 0], up: [0, 1, 0], n: [0, 0, 1],
      width: ARCH_OPENING_WIDTH, height: ARCH_OPENING_HEIGHT, depth,
      outline: holeOutline(),
    },
    top,
    glyphCount: recipes.length,
    ledges,
  }
}

/** The accent a world's seams and lit glyph glow with, linear RGB. */
export function archAccent(worldLook: number): RGB {
  return monumentColours(worldLook).inlay
}
