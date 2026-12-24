/**
 * World arch (#993): the marks inlaid on the monolith, as vector strokes.
 *
 * Two sets, both plain polylines with no font file and no image:
 * - the world glyphs, read out of the lobby's own biome marks (`src/ui/galaxy/biomeGlyphs.ts`) so
 *   the sign over the door shows the same shape the lobby shows for that world;
 * - a stroke alphabet on a 4 by 6 grid for the designation plate (a world's name and a number,
 *   as on the owner's reference).
 *
 * No renderer imports: `archShapes.ts` lays these on a face as flat ribbons, and tests read them.
 */
import type { RecipeId } from '../../../shared/recipes'
import { biomeGlyph } from '../../ui/galaxy/biomeGlyphs'
import { PLANETS } from '../planetRecipes'

/** One open or closed polyline. Points are in the unit square, centred: x right, y up, -0.5..0.5. */
export interface Stroke {
  readonly pts: readonly (readonly [number, number])[]
  /** Stroke width as a share of the glyph's size. */
  readonly w: number
}

/** The lobby draws its marks 1.65 units wide in a 24 unit box. */
const VIEW = 24
const BASE_WIDTH = 1.65

type P2 = [number, number]

const TOKEN = /([MmLlHhVvCcAaZz])|(-?(?:\d*\.\d+|\d+\.?))/g
const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, A: 7, Z: 0 }

/** An elliptical arc from `a` to `b` in SVG's endpoint form, as points after `a`. */
function arcPoints(a: P2, rx: number, ry: number, turnDeg: number, large: boolean, sweep: boolean, b: P2): P2[] {
  if (rx === 0 || ry === 0 || (a[0] === b[0] && a[1] === b[1])) return [b]
  const phi = (turnDeg * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi)
  const dx = (a[0] - b[0]) / 2, dy = (a[1] - b[1]) / 2
  const x1 = cp * dx + sp * dy, y1 = -sp * dx + cp * dy
  rx = Math.abs(rx); ry = Math.abs(ry)
  const lam = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry)
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s }
  const num = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, num / den))
  const cx1 = (k * rx * y1) / ry, cy1 = (-k * ry * x1) / rx
  const cx = cp * cx1 - sp * cy1 + (a[0] + b[0]) / 2, cy = sp * cx1 + cp * cy1 + (a[1] + b[1]) / 2
  const t0 = Math.atan2((y1 - cy1) / ry, (x1 - cx1) / rx)
  let dt = Math.atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - t0
  if (sweep && dt < 0) dt += Math.PI * 2
  if (!sweep && dt > 0) dt -= Math.PI * 2
  const steps = Math.max(2, Math.ceil(Math.abs(dt) / (Math.PI / 7)))
  const out: P2[] = []
  for (let i = 1; i < steps; i++) {
    const t = t0 + (dt * i) / steps, ex = rx * Math.cos(t), ey = ry * Math.sin(t)
    out.push([cx + cp * ex - sp * ey, cy + sp * ex + cp * ey])
  }
  out.push(b)
  return out
}

/** The polylines of an SVG path that uses M, L, H, V, C, A and Z (either case). */
function pathPolylines(d: string): P2[][] {
  const tokens: (string | number)[] = []
  for (const m of d.matchAll(TOKEN)) tokens.push(m[1] ?? Number(m[2]))
  const lines: P2[][] = []
  let line: P2[] = []
  let cur: P2 = [0, 0], start: P2 = [0, 0]
  let cmd = '', i = 0
  const flush = (): void => { if (line.length > 1) lines.push(line); line = [] }
  while (i < tokens.length) {
    const t = tokens[i]
    if (typeof t === 'string') { cmd = t; i++ }
    const upper = cmd.toUpperCase(), rel = cmd !== upper, need = ARGS[upper]
    if (need === undefined) break
    if (upper === 'Z') {
      if (line.length > 1) line.push([start[0], start[1]])
      flush()
      cur = [start[0], start[1]]
      cmd = ''
      continue
    }
    const a: number[] = []
    for (let k = 0; k < need; k++) {
      const v = tokens[i + k]
      if (typeof v !== 'number') return lines
      a.push(v)
    }
    i += need
    const ox = rel ? cur[0] : 0, oy = rel ? cur[1] : 0
    if (upper === 'M') {
      flush()
      cur = [a[0] + ox, a[1] + oy]
      start = [cur[0], cur[1]]
      line.push([cur[0], cur[1]])
      // Further pairs after a move are lines.
      cmd = rel ? 'l' : 'L'
      continue
    }
    if (line.length === 0) line.push([cur[0], cur[1]])
    if (upper === 'L') cur = [a[0] + ox, a[1] + oy]
    else if (upper === 'H') cur = [a[0] + ox, cur[1]]
    else if (upper === 'V') cur = [cur[0], a[0] + oy]
    else if (upper === 'C') {
      const p0 = cur, p1: P2 = [a[0] + ox, a[1] + oy], p2: P2 = [a[2] + ox, a[3] + oy], p3: P2 = [a[4] + ox, a[5] + oy]
      for (let s = 1; s < 6; s++) {
        const u = s / 6, v = 1 - u
        const b0 = v * v * v, b1 = 3 * v * v * u, b2 = 3 * v * u * u, b3 = u * u * u
        line.push([b0 * p0[0] + b1 * p1[0] + b2 * p2[0] + b3 * p3[0], b0 * p0[1] + b1 * p1[1] + b2 * p2[1] + b3 * p3[1]])
      }
      cur = p3
    } else {
      const end: P2 = [a[5] + ox, a[6] + oy]
      const pts = arcPoints(cur, a[0], a[1], a[2], a[3] !== 0, a[4] !== 0, end)
      for (let s = 0; s < pts.length - 1; s++) line.push(pts[s])
      cur = end
    }
    line.push([cur[0], cur[1]])
  }
  flush()
  return lines
}

function ellipsePolyline(cx: number, cy: number, rx: number, ry: number, turnDeg: number, steps: number): P2[] {
  const phi = (turnDeg * Math.PI) / 180, cp = Math.cos(phi), sp = Math.sin(phi)
  const out: P2[] = []
  for (let k = 0; k <= steps; k++) {
    const t = (k / steps) * Math.PI * 2, ex = rx * Math.cos(t), ey = ry * Math.sin(t)
    out.push([cx + cp * ex - sp * ey, cy + sp * ex + cp * ey])
  }
  return out
}

const ELEMENT = /<(path|circle|ellipse)\s([^>]*?)\/?>/g
const ATTR = /([\w-]+)="([^"]*)"/g

/** Strokes for a piece of the lobby's decorative SVG markup: paths, circles and turned ellipses. */
export function strokesFromSvg(markup: string): Stroke[] {
  const out: Stroke[] = []
  const unit = (p: P2): [number, number] => [(p[0] - VIEW / 2) / VIEW, (VIEW / 2 - p[1]) / VIEW]
  for (const el of markup.matchAll(ELEMENT)) {
    const attr: Record<string, string> = {}
    for (const a of el[2].matchAll(ATTR)) attr[a[1]] = a[2]
    const n = (key: string): number => Number(attr[key] ?? 0)
    const w = (attr['stroke-width'] ? Number(attr['stroke-width']) : BASE_WIDTH) / VIEW
    let lines: P2[][]
    if (el[1] === 'path') lines = pathPolylines(attr.d ?? '')
    else if (el[1] === 'circle') lines = [ellipsePolyline(n('cx'), n('cy'), n('r'), n('r'), 0, 16)]
    else {
      const turn = /rotate\((-?[\d.]+)/.exec(attr.transform ?? '')
      lines = [ellipsePolyline(n('cx'), n('cy'), n('rx'), n('ry'), turn ? Number(turn[1]) : 0, 12)]
    }
    for (const line of lines) {
      const pts = line.map(unit).filter(p => Number.isFinite(p[0]) && Number.isFinite(p[1]))
      if (pts.length > 1) out.push({ pts, w })
    }
  }
  return out
}

const glyphCache = new Map<RecipeId, Stroke[]>()

/** A world's glyph as strokes, the same shape the lobby draws for it. */
export function glyphStrokes(recipe: RecipeId): readonly Stroke[] {
  let strokes = glyphCache.get(recipe)
  if (!strokes) {
    strokes = strokesFromSvg(biomeGlyph(recipe))
    glyphCache.set(recipe, strokes)
  }
  return strokes
}

/**
 * The worlds an arch's sign lists when it is given no list of its own: Fire, Desert, Alpine,
 * Tropic, Glacial, Moon and Mire (the lead's list for #993, 24 December 2026).
 */
export const DEFAULT_ARCH_DESTINATIONS: readonly RecipeId[] = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'moon', 'swamp']

/**
 * The plate's alphabet. Each letter is polylines on a grid 4 wide and 6 tall, written as two
 * digit points (column then row, row 0 at the foot) with a space between points and a comma
 * between polylines. Straight cuts only, as a mason or a machine would letter stone.
 */
const ROUND = '10 01 05 16 36 45 41 30 10'
const LETTERS: Record<string, string> = {
  A: '00 04 26 44 40,02 42',
  B: '00 06 36 45 44 33 03,33 42 41 30 00',
  C: '46 16 05 01 10 40',
  D: '00 06 26 44 42 20 00',
  E: '46 06 00 40,03 33',
  F: '46 06 00,03 33',
  G: '46 16 05 01 10 40 43 23',
  H: '00 06,40 46,03 43',
  I: '20 26,10 30,16 36',
  J: '46 41 30 10 01',
  K: '00 06,46 03 40',
  L: '06 00 40',
  M: '00 06 23 46 40',
  N: '00 06 40 46',
  O: ROUND,
  P: '00 06 36 45 44 33 03',
  Q: `${ROUND},22 40`,
  R: '00 06 36 45 44 33 03,23 40',
  S: '46 16 05 04 13 33 42 41 30 00',
  T: '06 46,26 20',
  U: '06 01 10 30 41 46',
  V: '06 20 46',
  W: '06 10 23 30 46',
  X: '00 46,06 40',
  Y: '06 23 46,23 20',
  Z: '06 46 00 40',
  0: `${ROUND},12 34`,
  1: '15 26 20,10 30',
  2: '05 16 36 45 44 00 40',
  3: '06 46 24 34 43 41 30 10 01',
  4: '30 36 02 42',
  5: '46 06 03 33 42 41 30 00',
  6: '46 16 05 01 10 30 41 42 33 03',
  7: '06 46 10',
  8: '13 04 05 16 36 45 44 33 13 02 01 10 30 41 42 33',
  9: '00 30 41 45 36 16 05 04 13 43',
  '-': '13 33',
}

/** Letter pitch as a share of the letter height: a 4 wide letter and its gap on a 6 tall grid. */
const PITCH = 5.5 / 6
/** Stroke width as a share of the letter height. */
const LETTER_WIDTH = 0.155

/**
 * A line of text as strokes: letters one unit tall, the line centred on the origin. Returns the
 * strokes and the line's width in the same units. A character the alphabet lacks is a space.
 */
export function textStrokes(text: string): { strokes: Stroke[]; width: number } {
  const chars = [...text.toUpperCase()]
  const width = Math.max(0, chars.length * PITCH - (PITCH - 4 / 6))
  const strokes: Stroke[] = []
  chars.forEach((ch, index) => {
    const def = LETTERS[ch]
    if (!def) return
    const x0 = index * PITCH - width / 2
    for (const line of def.split(',')) {
      const pts = line.split(' ').map((p): [number, number] => [x0 + Number(p[0]) / 6, Number(p[1]) / 6 - 0.5])
      strokes.push({ pts, w: LETTER_WIDTH })
    }
  })
  return { strokes, width }
}

function mix32(n: number): number {
  let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

/**
 * The line a world's arch carries on its plate: the world's name and a four digit number off its
 * seed, as "VELMORA-0417". Only what the plate's alphabet can cut is kept.
 */
export function archDesignation(worldName: string, seed: number): string {
  const name = worldName.toUpperCase().replace(/[^A-Z0-9 ]/g, '').trim().slice(0, 14) || 'WORLD'
  return `${name}-${String(mix32(seed | 0) % 10000).padStart(4, '0')}`
}

const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4))

/**
 * A biome's own colour, linear RGB: the land swatch of its planet card (`planetRecipes.ts`), the
 * same number the lobby's cards colour that world with. The lit tile on the sign carries it, so
 * the sign leads with the coloured biome and its icon as the cards do (#1031). No palette is
 * kept here. A recipe with no card is a neutral grey.
 */
export function biomeColour(recipe: RecipeId): [number, number, number] {
  const hex = PLANETS.find(p => p.id === recipe)?.swatch[0] ?? 0x8c8c8e
  return [srgbToLinear(((hex >> 16) & 255) / 255), srgbToLinear(((hex >> 8) & 255) / 255), srgbToLinear((hex & 255) / 255)]
}
