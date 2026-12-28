/**
 * World arch (#993). The twisting stone shares its moving frame with the Alpine
 * Oculus. A round seat inside the sweep catches the edge of the other world's
 * picture at z = 0. The wrap winds round the seat without entering the opening.
 * Local x is the driver's right, y up and z towards the approach. Build from
 * deck height and shift to the opening's bounding centre on export.
 */
import type { RecipeId } from '../../../shared/recipes'
import {
  type Colours, type Frame, type GroundFn, type MonumentCollider, type Paint, type Profile, type RGB, type V3,
  BAR_CHAMFERS, ShapeBuilder, add, anchorY, bar, clamp, cross, level, mixc, monumentColours, mul, oculusFrame, rgb, sub,
} from '../terrain/monumentShapes'
import {
  ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_DECK_HALF_WIDTH, ARCH_RAMP_SLOPE,
  ARCH_OPENING_HEIGHT, ARCH_OPENING_WIDTH, ARCH_TERRACE_TREAD, ARCH_RING_RADIUS, ARCH_RING_CENTRE,
  ARCH_RING_CENTRE_Y, ARCH_SILL_HALF_WIDTH, archOpeningOutlineTop, archRampRun, archShore, archTerraceLifts, type ArchLook, type ArchStepPlate,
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
  /** The footing stands in liquid: the deck runs on at both ends as a causeway to the shore. */
  readonly wet?: boolean
  /** Length of each causeway when `wet` and no `ground` is given to find the shore with, metres. */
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
  /** Fitted hulls around the band and seat, boxes for level stone and straight runs, welded ramps on slopes. */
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

const H = ARCH_OPENING_HEIGHT
/** The deck and ramp sizes are contract.ts's, shared with the site search (archLayout.ts). */
const FORECOURT = ARCH_DECK_FRONT
/** Where the floor plates lie on the forecourt. */
const PLATE_X = 5.2
const PLATE_Z = 10
const PLATE_RADIUS = 2
export const PLATE_STROKE_WIDTH = 0.16

/** The upper arc is shared with the far view and crossing. */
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
  c: number
  paint: Paint
  cap?: Paint
  capEnd?: boolean
}

/** The cradles and causeway lose their corner bevels at long range. */
function prism(k: Kit, frames: readonly Frame[], ha: number, hb: number, o: PrismOptions): void {
  const { c, paint } = o
  const profile: Profile = k.detail === 2 ? [[-ha, -hb], [ha, -hb], [ha, hb], [-ha, hb]] : [
    [-ha + c, -hb], [ha - c, -hb], [ha, -hb + c], [ha, hb - c],
    [ha - c, hb], [-ha + c, hb], [-ha, hb - c], [-ha, -hb + c],
  ]
  const bevel: Paint = { c: paint.c, gloss: 0.6, course: SURF_ARRIS }
  k.b.sweep(frames, profile, edge => {
    if (edge < 0) return o.cap ?? paint
    return k.detail !== 2 && edge % 2 === 1 ? bevel : paint
  }, { capEnd: o.capEnd === true })
  k.seal()
}

/** A frame for a deck or ramp running along z: a is x, b is up. */
const along = (y: number, z: number): Frame => ({ o: [0, y, z], u: [1, 0, 0], v: [0, 1, 0] })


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

/** A quiet row inset in the cradle, read from the approach. */
function glyphRow(k: Kit, recipes: readonly RecipeId[], cy: number, z: number, side: 1 | -1, size: number, span: number, cx: number): void {
  const pitch = Math.min(size * 1.5, span / Math.max(1, recipes.length))
  recipes.forEach((recipe, i) => {
    const x = (i - (recipes.length - 1) / 2) * pitch
    glyph(k, recipe, i, Math.min(size, pitch * 0.73), onFace(cx + side * x, cy, z, side), [0, 0, side])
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

/** Keep the centre line's run. Where the land falls sideways, turn just the exposed part of the
 * foot down. Check between corners too, in case a crease in the ground crosses a panel. */
function rampFoot(g: GroundFn, half: number, z: number, end: number): number[] {
  const panels = 8, width = 2 * half / panels
  const drops = Array<number>(panels + 1).fill(0)
  for (let i = 0; i < panels; i++) {
    const x = half - i * width
    const drop = (t: number) => Math.max(0, end - g(x - t * width, z) + 0.15)
    const a = drop(0), b = drop(1)
    let sag = 0
    for (let j = 1; j < 16; j++) sag = Math.max(sag, drop(j / 16) - a - (b - a) * j / 16)
    drops[i] = Math.max(drops[i], a + sag)
    drops[i + 1] = Math.max(drops[i + 1], b + sag)
  }
  return drops
}

/** A ramp from the deck at z0 down (or up) to the ground, `dir` +1 to the front, -1 to the back. */
function ramp(k: Kit, z0: number, dir: 1 | -1, halfWidth: number): void {
  const g = k.ground
  const { length, end: yEnd } = archRampRun(out => g(0, z0 + dir * out))
  const z1 = z0 + dir * length
  const deep = Math.min(anchorY(g, 0, z0, halfWidth), anchorY(g, 0, z1, halfWidth))
  // The frames ride a metre under the ramp's top so the section holds its own origin.
  // Flanks battered out as they go down, so the ramp comes out of the ground as a bank and not a box.
  const spread = 0.6 * (1 - deep)
  const section: Profile = [[-halfWidth - spread, deep], [halfWidth + spread, deep], [halfWidth, 1], [-halfWidth, 1]]
  const paint: Paint = { c: k.C.body, gloss: 0.26, course: 1 }
  const drops = rampFoot(g, halfWidth, z1, yEnd), fall = Math.max(...drops)
  if (fall > 0) {
    // Take the bend out of the existing run, never past the cleared ground. A deeper corner
    // starts turning down sooner. The buried end needs no cap or projecting skirt.
    const toe = Math.max(4, fall / ARCH_RAMP_SLOPE)
    const frames = [along(-1, z0)]
    if (toe < length) frames.push(along(yEnd * (1 - toe / length) - 1, z1 - dir * toe))
    frames.push(along(yEnd - 1, z1))
    const profile = (foot: boolean): Profile => {
      const base = foot ? halfWidth : halfWidth + spread
      const bottom = Math.min(deep, -fall)
      return [[-base, bottom], [base, bottom], ...drops.map((drop, i): P2 =>
        [halfWidth * (1 - 2 * i / (drops.length - 1)), foot ? 1 - drop : 1])]
    }
    const first = k.b.idx.length, top = profile(false), foot = profile(true)
    k.b.sweep(frames, top, () => paint, { sectionAt: i => i === frames.length - 1 ? foot : top })
    k.seal()
    // One solid from the same triangles. Rapier smooths the shared edges under the wheels.
    if (k.detail === 0) k.b.solidMesh(first)
    return
  }
  // The top is already buried. Keep the flared base inside that same width at the end.
  const foot: Profile = [[-halfWidth, deep], [halfWidth, deep], [halfWidth, 1], [-halfWidth, 1]]
  k.b.sweep([along(-1, z0), along(yEnd - 1, z1)], section, () => paint, { sectionAt: i => i ? foot : section, capEnd: true })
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
 * What every look stands on: the plinth with its forecourt, the ramps (on a wet site, each at the
 * end of a causeway to the shore), and the two floor plates.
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
  // ground within the same 45 m. A wet footing does not step: its causeways carry the ways off it.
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

  const half = Math.min(halfWidth, 7)
  for (const [dir, edge] of [[-1, back], [1, FORECOURT]] as const) {
    if (!world.wet) { ramp(k, dir * edge, dir, half); continue }
    // Run level until the ground comes up to within a metre of the deck: that is the shore. As wide as
    // a ramp: whoever arrives a little off the middle, with seven metres of deck to put it right, stays dry.
    const shore = world.ground ? archShore(edge, out => g(0, dir * out)) : edge + (world.causewayLength ?? 40)
    const thick = 1.1, mid = dir * (edge + shore) / 2
    prism(k, [along(-thick / 2, dir * edge), along(-thick / 2, dir * shore)], half, thick / 2, {
      c: 0.08, paint: deck, capEnd: true,
    })
    k.box([0, -thick / 2, mid], [half, thick / 2, (shore - edge) / 2])
    // Blade piers under the deck, each sunk well below the bed.
    for (let out = edge + 6; out < shore - 3; out += 9) {
      prism(k, [level(0, anchorY(g, 0, dir * out, 3), dir * out, 1, 1), level(0, -thick, dir * out, 0.9, 0.9)], half - 1.2, 0.55, {
        c: 0.06, paint: { c: k.C.body, gloss: 0.3, course: 1 },
      })
    }
    ramp(k, dir * shore, dir, half)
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
    ribbon(k, ring, up, PLATE_STROKE_WIDTH, inlay, mark)
    // A chevron pointing the way this plate steps.
    if (k.detail === 0) ribbon(k, [[cx - dir * 0.4, 0.03, PLATE_Z - 0.85], [cx + dir * 0.5, 0.03, PLATE_Z], [cx - dir * 0.4, 0.03, PLATE_Z + 0.85]], up, PLATE_STROKE_WIDTH, inlay, mark)
  }
  return steps - 1
}

/** The line of the deck cuts a chord out of the bottom of the disc. */
function holeOutline(): P2[] {
  const end = Math.acos(-ARCH_RING_CENTRE / ARCH_RING_RADIUS)
  return Array.from({ length: 97 }, (_, i): P2 => {
    const a = end * (i / 48 - 1)
    return [ARCH_RING_RADIUS * Math.sin(a), ARCH_RING_CENTRE_Y + ARCH_RING_RADIUS * Math.cos(a)]
  })
}

export const CRADLE_BEVEL_HEIGHT = 0.34

/** A short pair of stone shoes, with the world's mark set into the driver's left one. */
function cradles(k: Kit, world: ArchWorld, recipes: readonly RecipeId[], half: number): number {
  const top = 2.1
  const inner = Math.sqrt(ARCH_RING_RADIUS ** 2 - (ARCH_RING_CENTRE - top) ** 2) + 0.15
  const outer = Math.min(ARCH_DECK_HALF_WIDTH - 0.35, ARCH_SILL_HALF_WIDTH + 6.8)
  const cx = (outer + inner) / 2, w = (outer - inner) / 2
  const depth = half * 1.32 + 0.65
  for (const side of [-1, 1] as const) {
    const x = side * cx, deep = anchorY(k.ground, x, 0, depth)
    const frames = [level(x, deep, 0, 1, 1), level(x, top - CRADLE_BEVEL_HEIGHT, 0, 1, 1), level(x, top, 0, 0.86, 0.89)]
    prism(k, frames, w, depth, {
      c: 0.15, paint: { c: k.C.body, gloss: 0.32, course: 1 },
      cap: { c: k.C.rim, gloss: 0.52 }, capEnd: true,
    })
    k.box([x, (top + deep) / 2, 0], [w, (top - deep) / 2, depth])
    const front = side === 1 ? -1 : 1
    glyphRow(k, recipes, 1.27, front * depth, front, 0.55, 2 * w - 0.46, x)
    plate(k, world.designation, x, 0.59, front * depth, front, 2 * w - 0.65, 0.44)
  }
  return top
}

// Every look keeps the view and wheel clearance identical. Change how much
// basalt winds around the rim, the direction of the twist and how it is cut.
const RINGS = [
  // Oculus. The broad uninterrupted faces and two frost lines of Alpine.
  { turns: 1, half: 1.45, width: 1.45, bevel: 0.464, hair: 0.08, polish: 0.36, split: 0 },
  // Eclipse. Two turns in the opposite direction, with the light sunk into a channel.
  { turns: -2, half: 1.72, width: 1.36, bevel: 0.42, hair: 0.075, polish: 0.55, split: 0 },
  // Helix. The band parts into two rails. After three half turns each rail
  // returns as the other one, and sky shows between them.
  { turns: 3, half: 0.63, width: 1.18, bevel: 0.2, hair: 0.064, polish: 0.48, split: 1 },
] as const

/** Take a little stone off either side of the hairline. The mouth of the
 * groove is bevelled and its floor is recessed behind the polished shoulders. */
function fluted(half: number, width: number, bevel: number, hair: number): Profile {
  const face: Profile = [
    [-half + bevel, -width], [half - bevel, -width], [half, -width + bevel],
    [half, -0.32], [half - 0.09, -0.2], [half - 0.18, -hair],
    [half - 0.18, hair], [half - 0.09, 0.2], [half, 0.32], [half, width - bevel],
  ]
  return [...face, ...face.map(([x, z]) => [-x, -z] as const)]
}

/** From beyond half a kilometre the seat and the winding band merge into
 * one silhouette. Keep a bright winding thread on both faces, even there. */
function distantRing(k: Kit, look: ArchLook, orbit: number, basalt: Paint, frost: Paint): void {
  const { turns, half, split, width, bevel } = RINGS[look]
  const n = 24
  const buried = Math.acos(ARCH_RING_CENTRE / ARCH_RING_RADIUS) * 0.86
  const arc = 2 * (Math.PI - buried)
  const inner = ARCH_RING_RADIUS / Math.cos(arc / (2 * n))
  const profiles: Profile[] = []
  const frames = Array.from({ length: n + 1 }, (_, i) => {
    const s = (buried + arc * i / n) / (2 * Math.PI)
    const a = s * Math.PI * turns, c = Math.abs(Math.cos(a)), t = Math.abs(Math.sin(a))
    const outer = orbit + c * (half + split) + t * width - bevel * Math.min(c, t)
    const r = (outer - inner) / 2, line = (r - 0.46) * Math.cos(a), h = 0.39
    profiles.push([
      [-r, -1.5], [-line - h, -1.5], [-line + h, -1.5], [r, -1.5],
      [r, 1.5], [line + h, 1.5], [line - h, 1.5], [-r, 1.5],
    ])
    return oculusFrame(s, inner + r, ARCH_RING_CENTRE, 0, 0)
  })
  k.b.sweep(frames, profiles[0], e => e === 1 || e === 5 ? frost : basalt,
    { sectionAt: i => profiles[i], smoothAlong: true })
  k.seal()
}

/** The frame is shared with the Alpine Oculus, including the winding inlay. */
function ring(k: Kit, world: ArchWorld, recipes: readonly RecipeId[], look: ArchLook): Built {
  const { turns, half, width, bevel, hair, polish, split } = RINGS[look]
  const count = k.detail === 0 ? 132 : split ? 40 : 56
  const frames = (radius: number, twists: number) => Array.from({ length: count + 1 },
    (_, i) => oculusFrame(i / count, radius, ARCH_RING_CENTRE, twists, 0))
  const flutes = look === 1 && k.detail === 0
  // The farthest corner after chamfering sets the orbit for every detail level.
  const reach = Math.max(Math.hypot(half + split, width - bevel), Math.hypot(half + split - bevel, width))
  const orbit = ARCH_RING_RADIUS + reach + 0.24
  const t = 1.5
  const basalt: Paint = { c: mixc(k.C.body, k.C.obsidian, look === 1 ? 0.58 : 0.36), gloss: polish }
  const glass: Paint = { c: k.C.obsidian, gloss: 0.85, course: SURF_ARRIS }
  const metal: Paint = { c: k.C.rim, gloss: 0.72, course: SURF_ARRIS }
  // The material lays the inlay over this basalt down to the bevel on each shoe.
  const frost: Paint = { c: basalt.c, glow: [0.92, 1.38, 1.7][k.detail], gloss: 0.4 }
  if (k.detail === 2) {
    distantRing(k, look, orbit, basalt, frost)
  } else {
    const band = frames(orbit, turns)
    // At the middle distance a sixteen-centimetre line would fall between pixels.
    const strip = k.detail === 0 ? hair : 0.19
    const profile = flutes ? fluted(half, width, bevel, strip) : bar(half, width, bevel, strip)
    for (const offset of split ? [-split, split] : [0]) {
      const path = offset ? band.map(f => ({ ...f, o: add(f.o, mul(f.u, offset)) })) : band
      k.b.sweep(path, profile, edge => {
        if (flutes) {
          const e = edge % 10
          if (e === 5) return frost
          if (e === 3 || e === 7) return metal
          return e === 0 || e === 2 || e === 8 ? basalt : glass
        }
        if (edge === 3 || edge === 9) {
          const outer = !offset || (offset > 0) === (edge === 3)
          return outer ? frost : glass
        }
        return BAR_CHAMFERS.has(edge) ? glass : basalt
      }, { smoothAlong: true })
      if (k.detail === 0) k.b.hulls(path, profile, -reach, 2)
    }
    k.seal()

    // At z=0 the sheet can overshoot into this solid lip. Use tangent segments:
    // a chord between points on the circle would cut into the view at its midpoint.
    const inner = ARCH_RING_RADIUS / Math.cos((k.detail === 0 ? 2 : 1) * Math.PI / count)
    const lip: Profile = k.detail === 0
      ? [[-0.5, -t + 0.16], [-0.34, -t], [0.5, -0.5], [0.5, 0.5], [-0.34, t], [-0.5, t - 0.16]]
      : [[-0.5, -t], [0.5, -0.5], [0.5, 0.5], [-0.5, t]]
    const cut: Paint = { c: k.C.obsidian, gloss: 0.78, course: SURF_REVEAL }
    const edge: Paint = { c: k.C.rim, gloss: 0.63 }
    const liner = frames(inner + 0.5, 0)
    k.b.sweep(liner, lip, e => {
      if (e === lip.length - 1) return cut
      return k.detail === 0 && (e === 0 || e === 4) ? edge : glass
    }, { smoothAlong: true })
    k.seal()
    if (k.detail === 0) {
      // One hull per two segments, as on the landmark. The seat is tangent
      // across that full span, so the hulls cannot shave the opening.
      k.b.hulls(liner, lip, -reach, 2)
    }
  }
  const top = k.b.top
  const foot = cradles(k, world, recipes, Math.max(width, half + split))
  const terraces = footing(k, world, ARCH_DECK_HALF_WIDTH, ARCH_DECK_BACK)
  if (k.detail === 0) k.colliders.push(...k.b.fitted)
  return { depth: t * 2, terraces, ledges: [top, 0, foot, -100] }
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

  const lift = H / 2
  let depth = 0
  let terraces = 0
  let ledges: readonly [number, number, number, number] = [-100, 0, -100, -100]
  let colliders: MonumentCollider[] = []
  let top = 0
  const lods = ([0, 1, 2] as const).map((detail): ArchLodMesh => {
    const k = new Kit(detail, C, ground)
    k.plateOn = world.plate !== false
    const made = ring(k, world, recipes, look)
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
