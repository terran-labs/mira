/**
 * World arch (#993): the monolith's three looks as plain arrays.
 *
 * A doorway standing in the open, tall enough to be a landmark across a valley: one made thing
 * (dark, dense, sharp edged, in large exact panels) around clear air, wide and tall enough to drive or fly
 * through, with the other world seen in the frame. Nothing here fills the opening; `aperture`
 * only says where it is. Every look cuts the same hole, the outline the far view is drawn to
 * (`archOpeningTop`: straight jambs, then a half circle to the crown), through stone at least
 * three metres deep, so the flat far view standing in the middle of that depth is never seen
 * edge on.
 *
 * - 0, trilithon: two slender legs and a lintel, 35.2 m to the top, and between them a tall
 *   recessed panel with the doorway cut through its foot and the sign over the door.
 * - 1, obelisk pair: an arched door frame standing between two obelisks that lean over it, 39 m
 *   to their tips, and a keystone floating between the tips, held by nothing.
 * - 2, slab: one slab 3.8 m thick, plumb on both sides, its top cut on a rake from 40 m down to
 *   33.5 m, the doorway cut through it off centre and its cut face polished.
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
  ShapeBuilder, anchorY, bar, clamp, cross, level, mixc, monumentColours, rgb, sub,
} from '../terrain/monumentShapes'
import {
  ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_RAMP_MAX_LENGTH, ARCH_RAMP_SLOPE,
  ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, ARCH_TERRACE_TREAD, archOpeningOutlineTop, archTerraceLifts, type ArchLook, type ArchStepPlate,
} from './contract'
import { DEFAULT_ARCH_DESTINATIONS, type Stroke, biomeColour, glyphStrokes, textStrokes } from './archGlyphs'

/** What a look needs to know of the world it stands on. */
export interface ArchWorld {
  /** The world's `terrain.look` (0..9): its stone tint, accent and weathering. */
  readonly look: number
  /** The line on the plate, as `archDesignation` makes it. */
  readonly designation: string
  /** False leaves the designation plate off. It is small type set low or to one side: the sign is the headline. */
  readonly plate?: boolean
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
  /** How many steps the footing stands on below its deck: 0 on ground within `ARCH_TERRACE_WALL` of the deck. */
  readonly terraces: number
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
/** A sharp edge's narrow chamfer carries this in its `surf` course channel; 1 there is a panelled face. */
export const SURF_ARRIS = -1
/** Dark polished throat, lit by the line where the two worlds meet. */
export const SURF_REVEAL = -2

const HW = ARCH_OPENING_WIDTH / 2
const H = ARCH_OPENING_HEIGHT
/** Where the jambs end and the half circle springs, metres above the opening's foot. */
const SPRING = H - HW
/** The deck and ramp sizes are contract.ts's, shared with the site search (archLayout.ts). */
const FORECOURT = ARCH_DECK_FRONT
/** Where the floor plates lie on the forecourt. */
const PLATE_X = 5.2
const PLATE_Z = 10
const PLATE_RADIUS = 2
const RAMP_SLOPE = ARCH_RAMP_SLOPE

/**
 * Height of the hole's top edge above the opening's centre at `x` metres from the centre line:
 * the far view's `farOpeningTop` (farMesh.ts), kept equal to it. The join should leave one.
 */
export function archOpeningTop(x: number): number {
  return archOpeningOutlineTop(x)
}

type Detail = 0 | 1 | 2
/** What a look hands back: the hole's depth, and its ledges with y from the opening's foot. */
interface Built { depth: number; ledges: readonly [number, number, number, number]; terraces: number }
type P2 = readonly [number, number]

class Kit {
  readonly b = new ShapeBuilder()
  readonly mark: number[] = []
  readonly colliders: MonumentCollider[] = []
  /** Whether the designation plate is drawn (`ArchWorld.plate`). */
  plateOn = true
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
  const profile: Profile = plain ? [[-ha, -hb], [ha, -hb], [ha, hb], [-ha, hb]] : bar(ha, hb, o.c ?? 0.08, o.g ?? 0.06)
  const faces: readonly number[] = plain ? PLAIN_FACE : BAR_FACE
  // A sharp edge: the face's own colour, a little brighter in its sheen so it draws as a crisp line.
  const chamfer: Paint = { c: o.paint.c, gloss: Math.max(0.6, (o.paint.gloss ?? 0) + 0.2), course: SURF_ARRIS }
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
  // A chord between points on the circle would shave the opening at its midpoint.
  // Put each corner at the intersection of adjacent tangents instead. The first
  // tangent continues the jamb and the one at the crown is level at every LOD.
  const cornerRadius = 1 + HW / Math.cos(Math.PI / (2 * steps))
  const angles: number[] = [0, Math.PI]
  for (let i = 0; i < steps; i++) angles.push(((i + 0.5) / steps) * Math.PI)
  const jambY = [deep, 0]
  // A frame through every corner of the outline, so the corner is a vertex and not a chord.
  for (const [vx, vy] of o.outline ?? []) {
    if (vy > SPRING + 0.05) {
      const a = Math.atan2(vy - SPRING, vx)
      if (angles.every(b => Math.abs(a - b) > 1e-5)) angles.push(a)
    } else if (vy > deep + 0.05 && jambY.every(y => Math.abs(y - vy) > 0.05)) jambY.push(vy)
  }
  angles.sort((a, b) => b - a)
  jambY.sort((a, b) => a - b)
  const frames: Frame[] = []
  const zAxis: V3 = [0, 0, 1]
  for (const y of jambY) frames.push({ o: [-R, y, 0], u: [1, 0, 0], v: zAxis })
  for (const a of angles) {
    const r = a === 0 || a === Math.PI ? R : cornerRadius
    frames.push({ o: [r * Math.cos(a), SPRING + r * Math.sin(a), 0], u: [-Math.cos(a), -Math.sin(a), 0], v: zAxis })
  }
  for (let i = jambY.length - 1; i >= 0; i--) frames.push({ o: [R, jambY[i], 0], u: [-1, 0, 0], v: zAxis })
  const reach = frames.map(f => (o.outline ? Math.max(0.15, castOut(o.outline, f.o[0], f.o[1], -f.u[0], -f.u[1])) : (o.band ?? 0.2)))

  // Work outward from the centre seam. The dark throat opens into a bright bevel, a
  // recessed fillet and a broad metal lip. Both faces have the same section so the
  // aperture keeps its full width in either direction. The middle mesh drops the fillet.
  const cut: Paint = { c: k.C.obsidian, gloss: 0.84, course: SURF_REVEAL }
  const seam: Paint = { c: k.C.inlay, glow: 0.8, gloss: 0.3 }
  const lip: Paint = { c: k.C.rim, gloss: 0.72, course: SURF_ARRIS }
  const arris: Paint = { c: stone.c, gloss: 0.6, course: SURF_ARRIS }
  const far = k.detail === 2
  const c = 0.68, g = 0.055
  const half: Profile = k.detail === 0
    ? [[1, g], [1, T - 0.46], [0.86, T - 0.27], [0.76, T - 0.27],
      [0.7, T - 0.36], [0.6, T - 0.36], [0.48, T - 0.08], [1 - c, T]]
    : [[1, g], [1, T - 0.46], [1 - c, T]]
  const finish = k.detail === 0 ? [cut, lip, lip, cut, cut, lip, arris] : [cut, lip]
  const back = Array.from(half, ([a, b]) => [a, -b] as const).reverse()
  const section = (out: number): Profile => {
    const c2 = Math.min(0.08, out * 0.4)
    return far
      ? [[1, -T], [1, T], [-out, T], [-out, -T]]
      : [...back, ...half, [-out + c2, T], [-out, T - c2], [-out, -T + c2], [-out + c2, -T]]
  }
  const paints = far ? [cut, stone, stone, stone] : [...finish.slice().reverse(), seam, ...finish, stone, arris, stone, arris, stone]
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
 * and, when the stone goes on above the crown, tiers up to `top`. `left` and `right` say how far
 * the stone reaches from the centre line either side at a height, so the boxes follow a leaning
 * edge; each box takes the lesser reach of its span and so stays inside the stone.
 */
function pierceColliders(k: Kit, left: (y: number) => number, right: (y: number) => number, top: number, T: number): void {
  const bands = [0, 25, 50, 70, 90].map(d => (d * Math.PI) / 180)
  for (const side of [-1, 1] as const) {
    const reach = side < 0 ? left : right
    const pier = Math.min(reach(0), reach(SPRING))
    k.box([side * (HW + pier) / 2, SPRING / 2, 0], [(pier - HW) / 2, SPRING / 2, T])
    for (let i = 0; i + 1 < bands.length; i++) {
      const inner = HW * Math.cos(bands[i]), y0 = SPRING + HW * Math.sin(bands[i]), y1 = SPRING + HW * Math.sin(bands[i + 1])
      const outer = Math.min(reach(y0), reach(y1))
      if (outer - inner < 0.05) continue
      k.box([side * (inner + outer) / 2, (y0 + y1) / 2, 0], [(outer - inner) / 2, (y1 - y0) / 2, T])
    }
  }
  const tiers = Math.ceil((top - H - 0.05) / 7)
  for (let i = 0; i < tiers; i++) {
    const y0 = H + ((top - H) * i) / tiers, y1 = H + ((top - H) * (i + 1)) / tiers
    const l = Math.min(left(y0), left(y1)), r = Math.min(right(y0), right(y1))
    k.box([(r - l) / 2, (y0 + y1) / 2, 0], [(l + r) / 2, (y1 - y0) / 2, T])
  }
}

/** One flat quad through four corners given in order round it, wound to face `n`. */
function quad(k: Kit, corners: readonly [V3, V3, V3, V3], n: V3, paint: Paint, mark: number): void {
  const b = k.b
  const base = b.pos.length / 3
  for (const p of corners) {
    b.pos.push(p[0], p[1], p[2])
    b.nor.push(n[0], n[1], n[2])
    b.col.push(paint.c[0], paint.c[1], paint.c[2])
    b.surf.push(paint.glow ?? 0, paint.gloss ?? 0, paint.course ?? 0)
  }
  const g = cross(sub(corners[1], corners[0]), sub(corners[2], corners[0]))
  if (g[0] * n[0] + g[1] * n[1] + g[2] * n[2] >= 0) b.idx.push(base, base + 1, base + 2, base, base + 2, base + 3)
  else b.idx.push(base, base + 2, base + 1, base, base + 3, base + 2)
  k.seal(mark)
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

/** How deep a glyph's tile is sunk in the face, metres: more than the material's `relief`, so a raised tile shows no gap. */
const TILE_SUNK = 0.2

/**
 * One glyph of the sign. The near level draws its strokes, the middle level one block (so the
 * lit one still shows from far off), the far level nothing.
 *
 * The lit glyph reads by day through relief, not only light: its tile is a shallow box sunk
 * flush in the face, and the material slides the lit one out of the face along z (its `relief`
 * uniform, by the same `destination` that lights it). Every tile is built with its sides, so a
 * step moves vertices in the shader and builds nothing.
 */
function glyph(k: Kit, recipe: RecipeId, index: number, size: number, at: Place, n: V3): void {
  if (k.detail === 2) return
  // Unlit, a mark is dull metal a shade off the face it lies flush in; the material brightens the lit one.
  const paint: Paint = { c: mixc(k.C.body, k.C.pale, 0.35), gloss: 0.4 }
  // The tile is the destination biome's own colour. The material shows a tenth of it while the
  // tile is unlit and all of it, with its light, when lit: the lit tile leads with the biome.
  const hue = biomeColour(recipe)
  const tile: Paint = { c: hue, gloss: 0.5 }
  const mark = MARK_TILE + index
  const tileLift = k.detail === 0 ? 0.015 : 0.06
  const h = size * 0.63
  quad(k, [at(-h, -h, tileLift), at(h, -h, tileLift), at(h, h, tileLift), at(-h, h, tileLift)], n, tile, mark)
  if (k.detail === 0) {
    // The tile's four sides, hidden in the face until it is lit: bright metal, so the raised edge catches the day.
    const edge: Paint = { c: mixc(hue, k.C.pale, 0.35), gloss: 0.7 }
    const o = at(0, 0, 0)
    for (const [ax, ay] of [[1, 0], [0, 1], [-1, 0], [0, -1]] as const) {
      const out = sub(at(ax, ay, 0), o)
      // The side's two ends: along y for a side facing x, along x for one facing y.
      const e0 = at(ax * h - ay * h, ay * h - ax * h, tileLift), e1 = at(ax * h + ay * h, ay * h + ax * h, tileLift)
      const s0 = at(ax * h - ay * h, ay * h - ax * h, -TILE_SUNK), s1 = at(ax * h + ay * h, ay * h + ax * h, -TILE_SUNK)
      quad(k, [e0, e1, s1, s0], out, edge, mark)
    }
    lay(k, glyphStrokes(recipe), size, at, 0.04, n, paint, MARK_GLYPH + index)
  } else ribbon(k, [at(-0.12 * size, 0, 0.09), at(0.12 * size, 0, 0.09)], n, size * 0.5, paint, MARK_GLYPH + index)
}

/** The sign over the door: a level row, read left to right from the side that faces it. */
function glyphRow(k: Kit, recipes: readonly RecipeId[], cy: number, z: number, side: 1 | -1, size: number, span: number): void {
  const pitch = Math.min(size * 1.5, span / Math.max(1, recipes.length))
  recipes.forEach((recipe, i) => {
    const x = (i - (recipes.length - 1) / 2) * pitch
    glyph(k, recipe, i, Math.min(size, pitch * 0.73), onFace(side * x, cy, z, side), [0, 0, side])
  })
}

/** The designation plate: a polished inlaid panel with the world's line cut into it. */
function plate(k: Kit, text: string, cx: number, cy: number, z: number, side: 1 | -1, w: number, h: number): void {
  if (k.detail === 2 || !k.plateOn) return
  const n: V3 = [0, 0, side]
  const at = onFace(cx, cy, z, side)
  const lift = k.detail === 0 ? 0.03 : 0.06
  ribbon(k, [at(-(w - h) / 2, 0, lift), at((w - h) / 2, 0, lift)], n, h, { c: k.C.obsidian, gloss: 0.85 }, MARK_STONE)
  if (k.detail !== 0) return
  const { strokes, width } = textStrokes(text)
  if (width <= 0) return
  const size = Math.min(h * 0.62, (w * 0.88) / width)
  // Five centimetres proud of the panel: at 60 m a smaller step fought it for depth.
  lay(k, strokes, size, at, lift + 0.05, n, { c: k.C.pale, gloss: 0.5 }, MARK_LETTER)
}

/** A ramp from the deck at z0 down (or up) to the ground, `dir` +1 to the front, -1 to the back. */
function ramp(k: Kit, z0: number, dir: 1 | -1, halfWidth: number): void {
  const g = k.ground
  let length = 5, yEnd = 0
  for (let i = 0; i < 4; i++) {
    yEnd = g(0, z0 + dir * length) - 0.35
    length = clamp(Math.abs(yEnd) / RAMP_SLOPE, 5, ARCH_RAMP_MAX_LENGTH)
  }
  yEnd = g(0, z0 + dir * length) - 0.35
  const z1 = z0 + dir * length
  const deep = Math.min(anchorY(g, 0, z0, halfWidth), anchorY(g, 0, z1, halfWidth))
  // The frames ride a metre under the ramp's top so the section holds its own origin.
  // Flanks battered out as they go down, so the ramp comes out of the ground as a bank and not a box.
  const spread = 0.6 * (1 - deep)
  const section: Profile = [[-halfWidth - spread, deep], [halfWidth + spread, deep], [halfWidth, 1], [-halfWidth, 1]]
  const paint: Paint = { c: k.C.body, gloss: 0.26, course: 1 }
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
function footing(k: Kit, world: ArchWorld, halfWidth: number, back: number): number {
  const g = k.ground
  const zc = (FORECOURT - back) / 2, hz = (FORECOURT + back) / 2
  const deep = anchorY(g, 0, zc, Math.max(halfWidth, hz) + 10)
  // The deck is the arch's own material, panelled like its faces: one made thing from foot to top.
  const deck: Paint = { c: k.C.body, gloss: 0.26, course: 1 }
  // Battered: the plinth spreads as it goes down, so it sits in the ground like a footing and not a box on it.
  const wall: Paint = { c: k.C.body, gloss: 0.3, course: 1 }
  // The terrace rule. No wall of the footing stands more than ARCH_TERRACE_WALL (4 m) clear of
  // what is below it. Where the ground falls further than that under the deck's edge, the footing
  // steps: n = ceil(fall / 4) equal lifts, each lower terrace ARCH_TERRACE_TREAD (4 m) wider all
  // round than the one above, so a 6 m fall is the deck on one terrace, two 3 m walls. The ramps
  // still leave from the deck's own edge at the same slope and pass over the terraces (a terrace
  // top is always further below the deck than the ramp has fallen by its edge), so they meet the
  // ground within the same 45 m. A wet footing does not step: its causeway carries the way out.
  let fall = 0
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2, c = Math.cos(a), s2 = Math.sin(a)
    // Round the deck's edge: the rectangle's own outline, not a circle.
    const m = 1 / Math.max(Math.abs(c), Math.abs(s2))
    fall = Math.max(fall, -g(c * m * halfWidth, zc + s2 * m * hz))
  }
  const steps = archTerraceLifts(fall, !!world.wet)
  for (let i = 0; i < steps; i++) {
    const top = (-fall * i) / steps, hw = halfWidth + ARCH_TERRACE_TREAD * i, hl = hz + ARCH_TERRACE_TREAD * i
    // A projecting coping catches the low sun. The dark course below it is visible even
    // on a tall terrace, where only the lowest course takes the colour of the soil.
    const wallAt = (y: number, offset: number) => level(0, y, zc, 1 + offset / hw, 1 + offset / hl)
    const base = wallAt(deep, 0.15 * (top - deep))
    const cap = wallAt(top, 0)
    const courses = k.detail === 2 ? [base, cap] : [
      base, wallAt(top - 0.55, 0.08), wallAt(top - 0.47, 0),
      wallAt(top - 0.34, 0), wallAt(top - 0.26, 0.1), wallAt(top - 0.1, 0.1), cap,
    ]
    const shadow: Paint = { c: k.C.obsidian, gloss: 0.2 }
    const bevel: Paint = { c: k.C.rim, gloss: 0.6, course: SURF_ARRIS }
    const paints = [wall, shadow, shadow, bevel, wall, bevel]
    k.b.sweep(courses, [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]],
      (edge, _t, s) => edge < 0 ? deck : paints[s], { capEnd: true })
    k.seal()
    k.box([0, (deep + top) / 2, zc], [hw, (top - deep) / 2, hl])
  }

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
      c: 0.08, paint: { c: k.C.body, gloss: 0.3, course: 1 }, face: face => (face === 2 ? deck : undefined), capEnd: true,
    })
    k.box([0, -thick / 2, (FORECOURT + shore) / 2], [half, thick / 2, (shore - FORECOURT) / 2])
    // Blade piers under the deck, each sunk well below the bed.
    for (let z = FORECOURT + 6; z < shore - 3; z += 9) {
      prism(k, [level(0, anchorY(g, 0, z, 3), z, 1, 1), level(0, -thick, z, 0.9, 0.9)], 3.3, 0.55, {
        c: 0.06, paint: { c: k.C.body, gloss: 0.3, course: 1 },
      })
    }
    ramp(k, shore, 1, half)
  } else {
    ramp(k, FORECOURT, 1, Math.min(halfWidth, 7))
  }

  if (k.detail === 2) return steps - 1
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
  return steps - 1
}

/**
 * 0: two slender legs and a thin oversailing lintel, 35.2 m to the top, with a tall recessed panel between them:
 * the doorway is cut through the panel's foot and the sign is over the door.
 */
function trilithon(k: Kit, world: ArchWorld, recipes: readonly RecipeId[]): Built {
  const inner = 8.2, legX = 2.2, legZ = 3.1, taper = 0.8, head = 33, T = 2
  const stone: Paint = { c: k.C.body, gloss: 0.35, course: 1 }
  for (const side of [-1, 1] as const) {
    const x0 = side * (inner + legX), x1 = side * (inner + legX * taper)
    const deep = anchorY(k.ground, x0, 0, 3.2)
    // The inner face stays plumb against the panel; the other three batter in.
    const frames = [level(x0, deep, 0, 1, 1), level(x0, 0, 0, 1, 1), level(x1, head, 0, taper, taper)]
    if (k.detail === 2) prism(k, frames, legX, legZ, { paint: stone })
    else {
      // A sunlit arris and a deep vertical chase along each pier. A bronze spine
      // stands out of its shadow but stays behind the plane of the stone.
      const face: Profile = [
        [-legX + 0.18, -legZ], [-0.58, -legZ], [-0.41, -legZ + 0.29],
        [-0.17, -legZ + 0.29], [-0.11, -legZ + 0.09], [0.11, -legZ + 0.09],
        [0.17, -legZ + 0.29], [0.41, -legZ + 0.29], [0.58, -legZ],
        [legX - 0.18, -legZ], [legX, -legZ + 0.18], [legX, legZ - 0.18],
      ]
      const metal: Paint = { c: k.C.rim, gloss: 0.68, course: SURF_ARRIS }
      const shade: Paint = { c: k.C.obsidian, gloss: 0.32 }
      const faces = [stone, metal, shade, shade, metal, shade, shade, metal, stone, metal, stone, metal]
      k.b.sweep(frames, [...face, ...face.map(([x, z]) => [-x, -z] as const)], edge => faces[edge % face.length])
      k.seal()
    }
    // Three boxes up the leg, each the size of the leg at its own top, so none is proud of the batter.
    for (let i = 0; i < 3; i++) {
      const y0 = (head * i) / 3, y1 = (head * (i + 1)) / 3
      const s = 1 - ((1 - taper) * y1) / head
      k.box([side * (inner + legX * s), (y0 + y1) / 2, 0], [legX * s, (y1 - y0) / 2, legZ * s])
    }
  }
  // A thin lintel that oversails the legs by three metres, with a slot of sky under it between
  // the legs: the thick short cap read as a tabletop on a gatehouse.
  const reach = inner + legX * 2 + 3, lz = 3.3, ly = 1.1, gap = 1.4
  prism(k, [across(-reach, head + ly, 0, 0.82), across(-reach + 1.2, head + ly, 0), across(reach - 1.2, head + ly, 0), across(reach, head + ly, 0, 0.82)], lz, ly, {
    c: 0.14, g: 0.05, paint: stone, capStart: true, capEnd: true,
  })
  k.box([0, head + ly, 0], [reach, ly, lz])
  // The panel stands in the tall space between the legs, let a hand into each, and stops short of the lintel.
  const deep = anchorY(k.ground, 0, 0, 9)
  const e = inner + 0.1
  pierced(k, { T, deep, stone: { c: mixc(k.C.body, k.C.obsidian, 0.4), gloss: 0.45, course: 1 }, outline: [[-e, deep - 1], [e, deep - 1], [e, head - gap], [-e, head - gap]] })
  pierceColliders(k, () => e, () => e, head - gap, T)
  for (const side of [1, -1] as const) {
    // Over the door, on the panel, in the shelter of the legs.
    glyphRow(k, recipes, H + 2.3, side * T, side, 1.1, 14)
    plate(k, world.designation, 0, H + 1.15, side * T, side, 6.4, 0.8)
  }
  const terraces = footing(k, world, ARCH_DECK_HALF_WIDTH, ARCH_DECK_BACK)
  return { terraces, depth: T * 2, ledges: [head + ly * 2, 0, head - gap, head] }
}

/** 1: a shallow curved hood between two blades, with a keystone hanging clear of their tips. */
function obelisks(k: Kit, world: ArchWorld, recipes: readonly RecipeId[]): Built {
  const T = 1.65, lean = 0.115, foot = 9.6, tall = 36, webTop = H + 3.35
  const inner = (y: number): number => foot - lean * Math.max(0, y)
  const half = (y: number): number => 2.4 - (1.4 * clamp(y, 0, tall)) / tall
  const glass: Paint = { c: mixc(k.C.body, k.C.obsidian, 0.5), gloss: 0.5, course: 1 }
  const block: Paint = { c: k.C.body, gloss: 0.35, course: 1 }
  const sockTop = 1.3, sockIn = 8, sockX = 3.5, sockZ = 3.6
  const bronze: Paint = { c: k.C.rim, gloss: 0.68 }
  for (const side of [-1, 1] as const) {
    const cx = (y: number): number => side * (inner(y) + half(y))
    const deep = anchorY(k.ground, cx(0), 0, 3.4)
    prism(k, [level(cx(0), deep, 0, half(0), half(0)), level(cx(0), 0, 0, half(0), half(0)), level(cx(tall), tall, 0, half(tall), half(tall)), level(side * (inner(tall) + 0.6), tall + 3, 0, 0.03, 0.03)], 1, 1, {
      c: 0.12, g: 0.025, glow: side < 0 ? 1 : -1, glowFrom: 1, paint: glass, capEnd: true,
      face: f => f === (side < 0 ? 1 : 3) ? bronze : undefined,
    })
    // Lean the boxes with the spine, including the last three metres of the taper.
    const turn = side * Math.atan2(Math.abs(cx(0)) - Math.abs(cx(tall)), tall)
    for (let i = 0; i < 6; i++) {
      const y0 = (tall * i) / 6, y1 = (tall * (i + 1)) / 6
      k.box([(cx(y0) + cx(y1)) / 2, (y0 + y1) / 2, 0], [half(y1), (y1 - y0) / (2 * Math.cos(turn)), half(y1)], [0, 0, Math.sin(turn / 2), Math.cos(turn / 2)])
    }
    for (let i = 0; i < 3; i++) {
      const r = [0.62, 0.32, 0.1][i]
      k.box([cx(tall) - side * 0.4 * (i + 0.5) / 3, tall + i + 0.5, 0], [r, 0.5, r])
    }
    // The socket it rises from, let into the door frame's foot.
    const sx = side * (sockIn + sockX)
    prism(k, [level(sx, anchorY(k.ground, sx, 0, 3.6), 0, 1, 1), level(sx, sockTop, 0, 1, 1)], sockX, sockZ, { c: 0.08, paint: block, capEnd: true })
    k.box([sx, sockTop / 2, 0], [sockX, sockTop / 2, sockZ])
  }
  // The door is cut through a web that spans from obelisk to obelisk and is let a hand into
  // each, so the pair and the doorway are one piece.
  const deep = anchorY(k.ground, 0, 0, 9)
  const low = deep - 1, e = 0.25
  pierced(k, { T, deep, stone: block, outline: [[-(inner(0) + e - lean * low), low], [inner(0) + e - lean * low, low], [inner(webTop) + e, webTop], [-(inner(webTop) + e), webTop]] })
  const web = (y: number): number => inner(y) + e
  pierceColliders(k, web, web, webTop, T)
  for (const face of [1, -1] as const) {
    glyphRow(k, recipes, H + 2.3, face * T, face, 1.1, 13)
    plate(k, world.designation, 0, H + 1.15, face * T, face, 6.4, 0.8)
  }
  // Bow the roof across the opening. The lower edge interlocks with the web.
  // A returned bronze lip shelters the world marks on either side.
  const span = web(webTop), rise = 1.9, n = [24, 12, 6][k.detail]
  const roof = (t: number) => 0.45 + rise * (1 - t * t)
  const frames = Array.from({ length: n + 1 }, (_, i) => across(span * (2 * i / n - 1), webTop, 0))
  const profile = (i: number): Profile => {
    const h = roof(2 * i / n - 1), d = T + 0.3
    return k.detail === 2 ? [[-d, -0.1], [d, -0.1], [d, h], [-d, h]] : [
      [-T, -0.15], [T, -0.15], [d, 0.03], [d, 0.16], [T, 0.26],
      [T, h - 0.1], [T - 0.12, h], [-T + 0.12, h], [-T, h - 0.1],
      [-T, 0.26], [-d, 0.16], [-d, 0.03],
    ]
  }
  k.b.sweep(frames, profile(0), edge => k.detail !== 2 && (edge === 2 || edge === 10) ? bronze : block,
    { sectionAt: profile, smoothAlong: true, capStart: true, capEnd: true })
  k.seal()
  for (let i = 0; i < 6; i++) {
    const h = roof(Math.max(Math.abs(i - 3), Math.abs(i - 2)) / 3)
    k.box([(i - 2.5) * span / 3, webTop + h / 2, 0], [span / 6, h / 2, T])
  }
  // The keystone: a spindle of the same glass, pointed at both ends, resting on nothing.
  const ky = tall + 0.9
  // Large enough to read between the tips from 150 m down the approach.
  prism(k, [across(-4.6, ky, 0, 0.04), across(0, ky, 0), across(4.6, ky, 0, 0.04)], 1.4, 2.1, {
    c: 0.1, g: 0.05, glow: 1, paint: glass, capStart: true, capEnd: true,
    face: face => face === 0 ? bronze : undefined,
  })
  for (let i = -2; i <= 2; i++) {
    const scale = 1 - (Math.abs(i) + 0.5) * 1.6 / 4.6
    k.box([i * 1.6, ky, 0], [0.8, 2.1 * scale, 1.4 * scale])
  }
  const terraces = footing(k, world, ARCH_DECK_HALF_WIDTH, ARCH_DECK_BACK)
  return { terraces, depth: T * 2, ledges: [webTop, 0, sockTop, sockTop] }
}

/**
 * 2: one slab, plumb on both sides, the doorway cut through it off centre (a broad pier on the
 * left, a slim one on the right) and its top cut on a clear rake from 40 m down to 33.5 m. Nothing
 * about it leans: an earlier five degree cant read as a slab set down crooked, not as a cut.
 */
function slab(k: Kit, world: ArchWorld, recipes: readonly RecipeId[]): Built {
  const T = 1.9
  const deep = Math.min(anchorY(k.ground, -11, 0, 5), anchorY(k.ground, 9.5, 0, 3))
  const low = deep - 1
  const xl = -13.5, xr = 10.5, topLeft = 40, topRight = 33.5
  const outline: P2[] = [[xl, low], [xr, low], [xr, topRight], [xl, topLeft]]
  pierced(k, { T, deep, outline, stone: { c: k.C.body, gloss: 0.35, course: 1 } })
  // Boxes a hand inside the slab on every side, never proud of it.
  pierceColliders(k, () => -xl - 0.1, () => xr - 0.1, topRight, T)
  // Fill the wedge below the raked roof.
  const fall = (topRight - topLeft) / (xr - xl)
  // One rotated box follows the slope so the roof presents no steps to a wheel.
  const angle = Math.atan(fall), half = 0.25
  k.box([(xl + xr) / 2 + Math.sin(angle) * half, (topLeft + topRight) / 2 - Math.cos(angle) * half, 0],
    [(xr - xl) / (2 * Math.cos(angle)) - 0.15, half, T], [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)])
  for (let i = 0; i < 6; i++) {
    const y0 = topRight + ((topLeft - topRight) * i) / 6, y1 = topRight + ((topLeft - topRight) * (i + 1)) / 6
    const x1 = xl + (y1 - topLeft) / fall
    if (x1 - xl > 0.4) k.box([(xl + x1) / 2, (y0 + y1) / 2, 0], [(x1 - xl) / 2 - 0.1, (y1 - y0) / 2, T])
  }
  for (const side of [1, -1] as const) {
    glyphRow(k, recipes, H + 2.3, side * T, side, 1.1, 13)
    plate(k, world.designation, 0, H + 1.15, side * T, side, 6.4, 0.8)
    if (k.detail === 2) continue
    // One long folded inlay ties the cut roof to the broad pier. It returns down
    // the left side, stopping in the stone before it meets the damp course.
    const x = xl + 1, z = side * (T + 0.045), y = topLeft + fall - 1.3
    const fold: V3[] = [[x, 1.2, z], [x, y, z], [xr - 0.8, topRight - fall * 0.8 - 1.3, z]]
    ribbon(k, fold, [0, 0, side], 0.52, { c: k.C.obsidian, gloss: 0.3 }, MARK_STONE)
    const lip = fold.map(([x, y, z]): V3 => [x, y, z + side * 0.04])
    ribbon(k, lip, [0, 0, side], 0.19, { c: k.C.rim, gloss: 0.7 }, MARK_STONE)
  }
  const terraces = footing(k, world, ARCH_DECK_HALF_WIDTH, ARCH_DECK_BACK)
  return { terraces, depth: T * 2, ledges: [topLeft - fall * xl, fall, -100, -100] }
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
  // Alpine pairs blue-black slate with a warm bronze cut. Leave its rain marks
  // visible against the slate, without lifting the whole face towards grey.
  const dark = mixc(base.body, base.paving, 0.3)
  const value = 0.2126 * dark[0] + 0.7152 * dark[1] + 0.0722 * dark[2]
  const body = world.look === 2 ? rgb(0x405356) : mixc(dark, base.paving, clamp((0.06 - value) / 0.06, 0, 1) * 0.45)
  const trim = world.look === 2 ? 0xb48754 : world.look === 1 ? 0xd89b52 : world.look === 4 ? 0x9ab5c2 : 0x94897a
  const C: Colours = { ...base, body, rim: mixc(rgb(trim), base.rim, 0.28) }
  const drop = Math.max(0, world.groundDrop ?? 0.6)
  const ground: GroundFn = world.ground ?? (() => -drop)
  const recipes = world.destinations ?? DEFAULT_ARCH_DESTINATIONS
  const design = LOOKS[look] ?? LOOKS[0]
  const lift = H / 2
  let depth = 0
  let terraces = 0
  let ledges: readonly [number, number, number, number] = [-100, 0, -100, -100]
  let colliders: MonumentCollider[] = []
  let top = 0
  const lods = ([0, 1, 2] as const).map((detail): ArchLodMesh => {
    const k = new Kit(detail, C, ground)
    k.plateOn = world.plate !== false
    const made = design(k, world, recipes)
    if (detail === 0) {
      depth = made.depth
      terraces = made.terraces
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
    terraces,
  }
}

/** The accent a world's seams and lit glyph glow with, linear RGB. */
export function archAccent(worldLook: number): RGB {
  return monumentColours(worldLook).inlay
}
