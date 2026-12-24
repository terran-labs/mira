/**
 * World arch (#993): the monolith's three looks as plain arrays.
 *
 * A doorway standing in the open: stone around clear air, wide and tall enough to drive or fly
 * through (`ARCH_OPENING_WIDTH` by `ARCH_OPENING_HEIGHT`), with the other world seen in the
 * frame. Nothing here fills the opening; `aperture` only says where it is.
 *
 * - 0, basalt trilithon: two battered legs and a lintel, a seam of light down each inner jamb.
 * - 1, obelisk pair: two tall obelisks leaning toward each other, and a lintel stone that floats
 *   between them at the head of the door, touching neither.
 * - 2, canted slab: one great slab standing a few degrees off true, the doorway cut plumb
 *   through it and its cut faces polished.
 *
 * Every look carries the same sign over the door (a quiet row of world glyphs, one lit by the
 * material) and a designation plate, stands on a plinth with a forecourt and ramps to the
 * ground, and has two floor plates flanking the approach. On a wet site the forecourt runs on as
 * a causeway to the shore.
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
  ShapeBuilder, anchorY, bar, clamp, cross, level, mitred, mixc, monumentColours, sub,
} from '../terrain/monumentShapes'
import { ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, type ArchLook, type ArchStepPlate } from './contract'
import { DEFAULT_ARCH_DESTINATIONS, type Stroke, glyphStrokes, textStrokes } from './archGlyphs'

/** What a look needs to know of the world it stands on. */
export interface ArchWorld {
  /** The world's `terrain.look` (0..9): its stone tint, accent and weathering. */
  readonly look: number
  /** The line on the plate, as `archDesignation` makes it. */
  readonly designation: string
  /** The worlds on the sign, in order; every recipe when absent. `setDestinationIndex` indexes this. */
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
  index: Uint32Array
}

/** Where the clear opening is, in the arch's frame. The far view is drawn here by another part. */
export interface ArchAperture {
  readonly centre: V3
  readonly right: V3
  readonly up: V3
  readonly n: V3
  /** The contract's clear rectangle. */
  readonly width: number
  readonly height: number
  /**
   * The edge of the clear air in the opening's plane as (right, up) points from its centre,
   * counter-clockwise seen from the front. The rectangle for looks 0 and 2; for look 1 the
   * jambs lean, so it is a little wider at the foot than at the head.
   */
  readonly outline: readonly (readonly [number, number])[]
}

export interface ArchShape {
  /** LOD0 near, LOD1, LOD2: three separate builds, never one mesh thinned. */
  readonly lods: readonly [ArchLodMesh, ArchLodMesh, ArchLodMesh]
  readonly triangles: readonly [number, number, number]
  /** Boxes for the legs, lintel, plinth, ramps and causeway. The opening holds none. */
  readonly colliders: MonumentCollider[]
  readonly plates: readonly [ArchStepPlate, ArchStepPlate]
  readonly aperture: ArchAperture
  /** Top of the stone above the opening's centre, metres. */
  readonly top: number
  /** How many glyphs the sign carries. */
  readonly glyphCount: number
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

const HW = ARCH_OPENING_WIDTH / 2
const H = ARCH_OPENING_HEIGHT
/** How far the level forecourt runs out in front of the opening, metres. */
const FORECOURT = 15
/** Where the floor plates lie on the forecourt. */
const PLATE_X = 5.2
const PLATE_Z = 10
const PLATE_RADIUS = 2
/** The steepest a ramp is laid: about 11 degrees, well inside what every vehicle climbs. */
const RAMP_SLOPE = 0.2

type Detail = 0 | 1 | 2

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
  const chamfer: Paint = { c: mixc(o.paint.c, k.C.pale, 0.1), gloss: Math.max(0.3, o.paint.gloss ?? 0) }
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

/** Lay strokes on a plane: `at` carries a stroke's (x, y), already scaled, to the arch's frame. */
function lay(k: Kit, strokes: readonly Stroke[], size: number, at: (x: number, y: number) => V3, n: V3, paint: Paint, mark: number): void {
  for (const stroke of strokes) {
    ribbon(k, stroke.pts.map(p => at(p[0] * size, p[1] * size)), n, stroke.w * size, paint, mark)
  }
}

/** A point on an upright face at z, looking out along `side` (+1 the front, -1 the back). */
const onFace = (cx: number, cy: number, z: number, side: 1 | -1, lift: number) =>
  (x: number, y: number): V3 => [cx + side * x, cy + y, z + side * lift]

/**
 * The sign over the door: one glyph a world in a level row, read left to right from the side
 * that faces it. The near level draws each glyph's strokes, the middle level one block a glyph
 * (so the lit one still shows), the far level nothing.
 */
function glyphRow(k: Kit, recipes: readonly RecipeId[], cx: number, cy: number, z: number, side: 1 | -1, size: number, pitch: number): void {
  if (k.detail === 2) return
  const n: V3 = [0, 0, side]
  const paint: Paint = { c: mixc(k.C.pale, k.C.inlay, 0.35), gloss: 0.45 }
  recipes.forEach((recipe, i) => {
    const x = (i - (recipes.length - 1) / 2) * pitch
    if (k.detail === 0) lay(k, glyphStrokes(recipe), size, onFace(cx + side * x, cy, z, side, 0.035), n, paint, MARK_GLYPH + i)
    else ribbon(k, [onFace(cx + side * x, cy, z, side, 0.07)(-0.12 * size, 0), onFace(cx + side * x, cy, z, side, 0.07)(0.12 * size, 0)], n, size * 0.5, paint, MARK_GLYPH + i)
  })
}

/** The designation plate: a polished inlaid panel with the world's line cut into it. */
function plate(k: Kit, text: string, cx: number, cy: number, z: number, side: 1 | -1, w: number, h: number): void {
  if (k.detail === 2) return
  const n: V3 = [0, 0, side]
  const panel = onFace(cx, cy, z, side, k.detail === 0 ? 0.03 : 0.06)
  ribbon(k, [panel(-(w - h) / 2, 0), panel((w - h) / 2, 0)], n, h, { c: k.C.obsidian, gloss: 0.85 }, MARK_STONE)
  if (k.detail !== 0) return
  const { strokes, width } = textStrokes(text)
  if (width <= 0) return
  const size = Math.min(h * 0.62, (w * 0.88) / width)
  lay(k, strokes, size, onFace(cx, cy, z, side, 0.055), n, { c: k.C.pale, gloss: 0.5 }, MARK_LETTER)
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
  prism(k, [level(0, deep, zc, 1, 1), level(0, 0, zc, 1, 1)], halfWidth, hz, {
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

const RECT: readonly (readonly [number, number])[] = [[-HW, 0], [HW, 0], [HW, H], [-HW, H]]

/** 0: two battered basalt legs and a lintel. Returns the opening's edge, y from its foot. */
function trilithon(k: Kit, world: ArchWorld, recipes: readonly RecipeId[]): readonly (readonly [number, number])[] {
  const legX = 2.7, legZ = 3.1, top = 0.86
  const stone: Paint = { c: k.C.body, gloss: 0.06, course: 1 }
  const dressed: Paint = { c: mixc(k.C.body, k.C.obsidian, 0.5), gloss: 0.5 }
  for (const side of [-1, 1] as const) {
    const x0 = side * (HW + legX), x1 = side * (HW + legX * top)
    const deep = anchorY(k.ground, x0, 0, 3.2)
    // The inner jamb stays plumb at the opening's edge; the other three faces batter in.
    prism(k, [level(x0, deep, 0, 1, 1), level(x0, 0, 0, 1, 1), level(x1, H, 0, top, top)], legX, legZ, {
      c: 0.22, g: 0.07, glow: side < 0 ? 1 : -1, glowFrom: 1, paint: stone,
      face: face => (face === (side < 0 ? 1 : 3) ? dressed : undefined),
    })
    k.box([x0, H / 2, 0], [legX, H / 2, legZ])
  }
  const reach = HW + legX * 2 + 1.5, lz = 3.3, ly = 2.1
  prism(k, [across(-reach, H + ly, 0, 0.82), across(-reach + 1.2, H + ly, 0), across(reach - 1.2, H + ly, 0), across(reach, H + ly, 0, 0.82)], lz, ly, {
    c: 0.3, g: 0.05, paint: stone, capStart: true, capEnd: true,
  })
  k.box([0, H + ly, 0], [reach, ly, lz])
  for (const side of [1, -1] as const) {
    glyphRow(k, recipes, 0, H + 1.25, side * lz, side, 1.15, 1.75)
    plate(k, world.designation, 0, H + 3.02, side * lz, side, 8.4, 0.95)
  }
  footing(k, world, 15, 7)
  return RECT
}

/** 1: two leaning obelisks and a lintel stone floating between them. */
function obelisks(k: Kit, world: ArchWorld, recipes: readonly RecipeId[]): readonly (readonly [number, number])[] {
  const lean = 0.07, foot = HW + H * lean
  const inner = (y: number): number => foot - lean * Math.max(0, y)
  const half = (y: number): number => 2.4 - (1.3 * clamp(y, 0, 24)) / 24
  const glass: Paint = { c: mixc(k.C.body, k.C.obsidian, 0.6), gloss: 0.42 }
  const block: Paint = { c: k.C.body, gloss: 0.06, course: 1 }
  const sockTop = 1.3, sockX = 3.3, sockZ = 3.6
  for (const side of [-1, 1] as const) {
    const cx = (y: number): number => side * (inner(y) + half(y))
    const deep = anchorY(k.ground, cx(0), 0, 3.4)
    const frame = (y: number, s = half(y)): Frame => level(cx(y), y, 0, s, s)
    prism(k, [level(cx(0), deep, 0, half(0), half(0)), frame(0), frame(24), level(side * (inner(24) + 0.5), 26.6, 0, 0.03, 0.03)], 1, 1, {
      c: 0.07, g: 0.035, glow: side < 0 ? 1 : -1, glowFrom: 1, paint: glass,
    })
    // A box along the obelisk's own axis, leaning with it.
    const tilt = Math.atan2(Math.abs(cx(0)) - Math.abs(cx(24)), 24)
    const turn = side * tilt
    k.box([(cx(0) + cx(24)) / 2, 12, 0], [1.75, 12.1, 1.75], [0, 0, Math.sin(turn / 2), Math.cos(turn / 2)])
    // The socket it rises from, its inner face on the opening's edge.
    const sx = side * (HW + sockX)
    prism(k, [level(sx, anchorY(k.ground, sx, 0, 3.6), 0, 1, 1), level(sx, sockTop, 0, 1, 1)], sockX, sockZ, {
      c: 0.18, paint: block, capEnd: true,
    })
    k.box([sx, sockTop / 2, 0], [sockX, sockTop / 2, sockZ])
    for (const face of [1, -1] as const) plate(k, world.designation, sx, 0.7, face * sockZ, face, 5.6, 0.72)
  }
  // The lintel stone: it stops short of both obelisks and rests on nothing.
  const reach = 6.45, lz = 1.5, ly = 1.2, cy = H + ly
  prism(k, [across(-reach, cy, 0, 0.7), across(-reach + 0.85, cy, 0), across(reach - 0.85, cy, 0), across(reach, cy, 0, 0.7)], lz, ly, {
    c: 0.22, g: 0.04, paint: glass, capStart: true, capEnd: true, cap: { c: k.C.inlay, glow: 0.8, gloss: 0.3 },
  })
  k.box([0, cy, 0], [reach, ly, lz])
  for (const side of [1, -1] as const) glyphRow(k, recipes, 0, cy, side * lz, side, 0.95, 1.2)
  footing(k, world, 15, 7)
  return [[-HW, 0], [HW, 0], [HW, sockTop], [inner(sockTop), sockTop], [inner(H), H], [-inner(H), H], [-inner(sockTop), sockTop], [-HW, sockTop]]
}

/** 2: one slab standing off true, the doorway cut plumb through it. */
function slab(k: Kit, world: ArchWorld, recipes: readonly RecipeId[]): readonly (readonly [number, number])[] {
  const T = 1.7, path = HW + 1, head = H + 1
  // How far the stone reaches outside the path at each frame: the outline is the opening's
  // rectangle turned about five degrees, so the left pier is broad and the right one slim.
  const reach = [8, 8, 6.4, 4.2, 2.78, 2.78]
  const deep = Math.min(anchorY(k.ground, -path - 4, 0, 5), anchorY(k.ground, path + 1.4, 0, 3))
  const frames = mitred([[-path, deep, 0], [-path, 0, 0], [-path, head, 0], [path, head, 0], [path, 0, 0], [path, deep, 0]], [0, 0, 1])
  const stone: Paint = { c: k.C.body, gloss: 0.06, course: 1 }
  const cut: Paint = { c: k.C.obsidian, gloss: 0.9 }
  const seam: Paint = { c: k.C.inlay, glow: 1, gloss: 0.3 }
  const arris: Paint = { c: mixc(k.C.body, k.C.pale, 0.12), gloss: 0.35 }
  const far = k.detail === 2
  const c = 0.34, c2 = 0.2, g = 0.07
  // The section's +a side faces the opening: a = 1 is the cut face, a = -reach the outside.
  const section = (o: number): Profile => far
    ? [[1, -T], [1, T], [-o, T], [-o, -T]]
    : [[1 - c, -T], [1, -T + c], [1, -g], [1, g], [1, T - c], [1 - c, T], [-o + c2, T], [-o, T - c2], [-o, -T + c2], [-o + c2, -T]]
  const paints: readonly Paint[] = far ? [cut, stone, stone, stone] : [arris, cut, seam, cut, arris, stone, arris, stone, arris, stone]
  k.b.sweep(frames, section(reach[0]), (edge, _t, seg) => {
    const p = paints[edge] ?? stone
    // No seam below the sill.
    return p === seam && (seg === 0 || seg === 4) ? cut : p
  }, { sectionAt: i => section(reach[i] ?? reach[0]) })
  k.seal()
  k.box([-11.4, H / 2, 0], [4.4, H / 2, T])
  k.box([9.2, H / 2, 0], [2.2, H / 2, T])
  k.box([0, H + 3, 0], [13, 3, T])
  for (const side of [1, -1] as const) {
    glyphRow(k, recipes, 0, H + 1.35, side * T, side, 1.0, 1.3)
    // Under the high shoulder of the slab on both faces.
    plate(k, world.designation, -1.5, H + 3.4, side * T, side, 8.4, 0.95)
  }
  footing(k, world, 17.5, 6)
  return RECT
}

const LOOKS = [trilithon, obelisks, slab] as const

/**
 * Build a look for a world: three detail levels, its colliders, plates and the opening. Pure:
 * the same look and world give the same arch on every client.
 */
export function buildArchShape(look: ArchLook, world: ArchWorld): ArchShape {
  const C = monumentColours(world.look)
  const drop = Math.max(0, world.groundDrop ?? 0.6)
  const ground: GroundFn = world.ground ?? (() => -drop)
  const recipes = world.destinations ?? DEFAULT_ARCH_DESTINATIONS
  const design = LOOKS[look] ?? LOOKS[0]
  const lift = H / 2
  let outline: readonly (readonly [number, number])[] = RECT
  let colliders: MonumentCollider[] = []
  let top = 0
  const lods = ([0, 1, 2] as const).map((detail): ArchLodMesh => {
    const k = new Kit(detail, C, ground)
    const edge = design(k, world, recipes)
    if (detail === 0) {
      outline = edge
      colliders = k.colliders.map(col => ({ ...col, p: [col.p[0], col.p[1] - lift, col.p[2]] as V3 }))
      top = k.b.top - lift
    }
    const { stone } = k.b.meshes(1)
    // Built with y from the opening's foot; the arch's frame has its origin at the opening's centre.
    for (let i = 1; i < stone.position.length; i += 3) stone.position[i] -= lift
    return { ...stone, mark: new Float32Array(k.mark) }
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
      width: ARCH_OPENING_WIDTH, height: ARCH_OPENING_HEIGHT,
      outline: outline.map(p => [p[0], p[1] - lift] as const),
    },
    top,
    glyphCount: recipes.length,
  }
}

/** The stone's tint and the accent its seams and lit glyph glow with, linear RGB, for the material. */
export function archAccent(worldLook: number): RGB {
  return monumentColours(worldLook).inlay
}
