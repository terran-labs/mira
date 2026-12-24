/**
 * The Field guide's outlines (issue #885): every animal's silhouette, generated.
 *
 * No image files: each outline is a handful of ellipses, limbs and polygons in one colour,
 * drawn as inline SVG in the card's own ink. A page not yet earned shows the same outline
 * soft and dim (field-guide.css); an earned one shows it crisp.
 *
 * All outlines share one box, 100 by 64, with the ground at y = 58 and the animal facing
 * right. Overlapping shapes in one colour read as one body, so a new outline is a few lines:
 * `E` an ellipse, `L` a limb with round ends, `P` a filled polygon, `S` a curved stroke, and
 * `mirror` for the left half of something seen from above.
 */

export const SILHOUETTE_VIEWBOX = '0 0 100 64'

/** Ellipse: centre, radii, and a turn in degrees about its centre. */
const E = (cx: number, cy: number, rx: number, ry: number, turn = 0): string =>
  `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="${ry}"${turn ? ` transform="rotate(${turn} ${cx} ${cy})"` : ''}/>`
/** Limb: a line of the given width with round ends. */
const L = (x1: number, y1: number, x2: number, y2: number, width: number): string =>
  `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke-width="${width}"/>`
/** Filled polygon with softly rounded corners. */
const P = (points: string): string => `<polygon points="${points}" stroke-width="1.6"/>`
/** Curved stroke. */
const S = (d: string, width: number): string => `<path d="${d}" fill="none" stroke-width="${width}"/>`
/** Filled path. */
const F = (d: string): string => `<path d="${d}" stroke-width="1.2"/>`
/** The same shapes again, flipped left to right about the middle of the box. */
const mirror = (shapes: string): string => `${shapes}<g transform="translate(100 0) scale(-1 1)">${shapes}</g>`

/** Four legs under a body: x of each at the hip and at the foot, from hind to fore. */
function legs(hipY: number, width: number, pairs: readonly [number, number][]): string {
  let out = ''
  for (const [hip, foot] of pairs) out += L(hip, hipY, foot, 57, width)
  return out
}

/** A bird seen from below, wings spread: one wing's outline, a tail, and the body between. */
function soaring(wing: string, tail: string, head = 4): string {
  return mirror(P(wing)) + P(tail) + E(50, 32, 5, 12) + E(50, 18, head * 0.85, head)
}

const SHAPES: Record<string, string> = {
  deer: E(47, 31, 20, 8.5) + legs(34, 3, [[31, 30], [37, 39], [58, 57], [63, 65]])
    + L(63, 27, 71, 14, 6) + E(75, 12, 6, 3.6, 12) + L(70, 10, 66, 2, 3.4) + L(73, 9, 73, 1, 3.2) + E(27, 27, 3, 2.2),
  elk: E(46, 31, 22, 10) + legs(35, 3.4, [[29, 28], [36, 38], [58, 57], [64, 66]])
    + L(63, 27, 72, 15, 8.5) + E(77, 13, 6.5, 4, 14) + E(25, 27, 3, 2.4)
    + S('M73 10 Q70 0 58 2 M71 6 Q76 0 82 2 M68 3 L64 -1 M63 2 L60 -1', 1.8),
  bear: E(46, 35, 24, 13) + legs(42, 7.5, [[28, 28], [38, 39], [58, 58], [66, 67]])
    + E(74, 31, 9, 8) + E(84, 34, 4.5, 3.4) + E(72, 23, 2.8, 2.8) + E(78, 23, 2.6, 2.6),
  rabbit: E(45, 45, 15, 10) + E(62, 37, 7.5, 6.5) + L(61, 32, 58, 18, 3.8) + L(65, 32, 66, 18, 3.8)
    + E(30, 46, 4.2, 4.2) + L(38, 55, 52, 56, 4) + L(58, 46, 60, 56, 3),
  chipmunk: E(48, 45, 13, 8) + E(63, 41, 6.5, 5.2) + E(61, 35, 2.2, 2.2) + S('M37 46 Q24 44 27 30 Q29 22 36 22', 6)
    + L(42, 51, 40, 57, 3) + L(57, 50, 59, 57, 2.6),
  beaver: E(50, 43, 19, 10.5) + E(71, 43, 7.5, 6.2) + E(70, 36, 2, 2) + E(24, 53, 12, 3.4, -6)
    + L(40, 51, 38, 57, 4.4) + L(60, 51, 62, 57, 4),
  otter: E(48, 43, 24, 6.2, -6) + E(74, 36, 6.4, 4.8) + E(71, 31.6, 1.8, 1.8) + S('M26 46 Q14 50 6 56', 4.6)
    + L(34, 47, 33, 57, 3.6) + L(62, 44, 64, 57, 3.6),
  turtle: F('M28 49 Q50 20 72 49 Z') + E(78, 45, 5.4, 3.6) + L(36, 49, 32, 56, 5) + L(64, 49, 68, 56, 5) + L(28, 48, 21, 51, 2.4),
  tortoise: F('M24 48 Q46 10 68 48 Z') + L(67, 42, 79, 29, 5.4) + E(83, 27, 5.4, 4.2) + L(33, 47, 31, 57, 7) + L(59, 47, 61, 57, 7),
  loon: E(46, 44, 23, 8) + L(64, 40, 71, 27, 6.4) + E(74, 25, 6, 4.4) + P('79,23 91,26 79,28') + P('23,42 10,39 22,48')
    + S('M4 54 Q28 50 50 54 Q74 58 96 54', 1.4),
  eagle: soaring('46,26 22,20 6,14 3,19 6,22 3,25 7,28 5,32 12,33 28,36 46,38', '45,42 55,42 59,56 41,56'),
  hawk: soaring('46,26 26,20 12,18 9,23 12,26 10,30 16,33 30,37 46,38', '45,42 55,42 63,54 37,54'),
  falcon: soaring('46,27 30,22 16,26 4,38 20,33 32,36 46,37', '46,42 54,42 55,58 45,58', 3.6),
  raven: soaring('46,26 24,21 9,17 6,22 9,25 7,29 13,32 28,36 46,38', '45,42 55,42 56,52 50,59 44,52', 4.4) + P('48,15 52,15 50,8'),
  glasswing: mirror(P('47,27 30,18 6,12 18,26 30,34 38,46 47,40')) + E(50, 33, 3.6, 10) + L(50, 24, 50, 9, 3)
    + P('48.6,10 51.4,10 50,1') + L(50, 20, 50, 28, 4.4),
  moth: mirror(P('49,25 30,8 13,10 10,26 30,34 49,33') + P('49,33 30,36 24,50 38,54 49,44') + S('M51 19 Q58 10 64 9', 1.2))
    + E(50, 32, 3.4, 13),
  dolphin: F('M8 36 Q40 14 72 28 L90 27 L79 35 Q52 47 24 40 L8 50 L13 39 Z') + P('44,22 54,8 58,24') + P('58,38 60,51 68,38'),
  narwhal: F('M9 27 Q20 36 32 28 Q44 21 60 25 Q72 28 72 36 Q70 44 54 46 Q26 48 9 31 Z') + P('12,30 1,17 5,17 13,24 21,18 24,20') + P('52,44 45,56 61,46')
    + L(70, 33, 97, 24, 1.8),
  seaTurtle: E(46, 34, 21, 13) + E(73, 32, 6.4, 5) + P('56,26 72,6 80,10 66,30') + P('56,44 66,60 73,56 62,40')
    + P('30,26 16,18 20,26 34,30') + P('30,42 16,52 24,52 36,44'),
  octopus: E(50, 21, 13, 15)
    + S('M42 32 Q30 40 20 34 Q13 30 12 38 M46 34 Q38 48 26 50 Q20 51 20 57 M50 35 Q48 48 40 58 M52 35 Q56 50 64 57 '
      + 'M56 34 Q64 46 76 48 Q82 49 82 56 M58 32 Q70 38 80 32 Q87 28 89 36', 4),
  puffer: E(50, 33, 19, 17) + P('32,33 15,22 17,33 15,44') + P('44,17 53,7 58,18') + P('44,49 53,59 58,48') + E(70, 36, 3.4, 2.6),
  ray: F('M50 9 Q70 22 90 33 Q70 42 50 48 Q30 42 10 33 Q30 22 50 9 Z') + L(50, 46, 50, 62, 2.2),
  grazer: E(44, 34, 28, 11.5) + E(75, 38, 9.5, 8.6) + P('18,33 4,22 9,34 4,46') + P('58,43 54,56 66,48'),
  walker: E(45, 41, 20, 6) + E(70, 39, 8.4, 6.2) + L(66, 34, 59, 24, 2.2) + L(69, 33, 66, 22, 2.2) + L(72, 33, 73, 22, 2.2)
    + P('27,36 7,40 27,46') + L(35, 45, 31, 56, 3) + L(58, 45, 62, 56, 3),
  hopper: E(46, 45, 26, 6.2, -7) + E(71, 41, 8.4, 7.2) + E(71, 33, 3.2, 3.2) + P('42,39 47,19 59,36')
    + L(63, 48, 57, 57, 4) + P('22,44 8,42 20,52'),
  shell: E(45, 32, 21, 21) + E(68, 39, 8, 9.4) + L(72, 43, 87, 46, 2) + L(72, 45, 85, 52, 2) + L(70, 47, 80, 57, 2) + L(73, 41, 86, 40, 2),
  penguin: E(50, 37, 10.5, 18) + E(51, 15, 6.2, 6.2) + P('56,13 65,16 56,18') + L(43, 28, 36, 44, 4.4)
    + L(46, 55, 41, 57, 3) + L(54, 55, 59, 57, 3),
  seal: E(45, 47, 30, 9, -3) + E(77, 39, 7.4, 6.2) + P('58,51 62,59 71,57') + P('17,46 4,39 9,50 4,56'),
  fox: E(48, 36, 16, 7.4) + legs(40, 2.8, [[36, 35], [41, 42], [57, 57], [61, 63]]) + E(68, 29, 6.4, 5.2) + P('73,28 82,31 73,33')
    + P('63,25 64,15 68,24') + P('68,25 71,16 73,26') + E(24, 38, 11, 5, 18),
  fennec: E(48, 39, 14, 6.4) + legs(42, 2.4, [[38, 37], [42, 43], [56, 56], [59, 61]]) + E(66, 33, 5.6, 4.6) + P('70,32 78,35 70,37')
    + P('60,31 56,10 67,28') + P('66,29 71,9 73,30') + E(27, 41, 10, 4.2, 16),
  jerboa: E(48, 36, 10, 8) + E(61, 30, 6, 5) + P('58,26 56,12 63,25') + P('62,26 66,13 67,27')
    + L(46, 41, 39, 50, 3.2) + L(39, 50, 50, 57, 2.6) + L(56, 40, 59, 47, 2) + S('M39 37 Q24 40 12 28', 1.8) + E(11, 26, 4.4, 2.6, -30),
  prairieDog: E(50, 39, 9.4, 16) + E(50, 18, 7.2, 6.4) + E(46, 12.4, 1.8, 1.8) + E(54, 12.4, 1.8, 1.8)
    + L(55, 32, 61, 39, 3.2) + L(45, 32, 39, 39, 3.2) + L(44, 53, 33, 57, 3.2) + L(46, 55, 42, 57, 3) + L(54, 55, 58, 57, 3),
  owl: E(50, 31, 10.4, 13.4) + E(50, 15, 9.4, 8.2) + L(46, 42, 45, 57, 2.2) + L(54, 42, 55, 57, 2.2) + L(45, 57, 41, 57, 2) + L(55, 57, 59, 57, 2),
  frog: E(48, 43, 14, 8, -14) + E(62, 37, 8.4, 6.2) + E(62, 30, 3.2, 3.2) + S('M41 47 L29 40 L34 55 L46 56', 4)
    + L(58, 45, 60, 56, 3) + L(60, 56, 65, 56, 2.4),
  capybara: E(46, 37, 24, 13) + legs(45, 5.4, [[30, 30], [38, 39], [58, 58], [64, 65]]) + F('M64 26 Q72 20 84 23 Q90 26 89 34 Q88 40 78 41 Q68 42 64 36 Z')
    + E(70, 21.6, 2.4, 2.4),
  heron: E(44, 36, 15, 7, -16) + S('M55 31 Q70 27 61 17 Q55 9 65 8', 4) + E(67, 8, 4.2, 3) + P('70,6 86,9 70,10.4')
    + L(42, 41, 42, 58, 1.8) + L(49, 41, 52, 58, 1.8) + P('32,38 18,46 30,44'),
  emberling: E(46, 34, 14, 8, -10) + L(56, 29, 62, 15, 5) + E(65, 13, 5.2, 4.2) + P('69,11.4 77,13.4 69,15.4')
    + L(43, 40, 41, 50, 2.6) + L(41, 50, 45, 57, 2.2) + L(50, 40, 51, 50, 2.6) + L(51, 50, 55, 57, 2.2) + P('34,30 12,24 14,30 33,38'),
  tumbler: F('M27 48 Q48 16 70 46 Z') + E(73, 46, 7, 4.6, 12) + P('66,40 68,32 72,41') + S('M29 46 Q18 50 12 56', 3.6)
    + L(38, 48, 37, 57, 4.4) + L(60, 48, 61, 57, 4.4),
  skimmer: F('M50 31 Q30 20 6 22 Q24 27 44 38 L56 38 Q76 27 94 22 Q70 20 50 31 Z') + E(50, 35, 9, 4.4) + P('46,38 54,38 50,50')
    + S('M10 58 Q50 54 90 58', 1.2),
  crab: E(50, 38, 18, 10)
    + mirror(L(64, 32, 76, 24, 4) + E(81, 20, 6.2, 5, -30) + L(64, 42, 80, 46, 2.6) + L(62, 45, 76, 54, 2.6) + L(58, 47, 68, 57, 2.6)
      + L(55, 29, 56, 21, 1.6) + E(56, 20, 1.8, 1.8)),
  // An animal with no written page: a round, friendly nobody-in-particular.
  unknown: E(48, 40, 18, 12) + E(66, 32, 8, 7) + E(63, 25, 2.4, 3) + E(69, 25, 2.4, 3) + L(40, 50, 39, 57, 4) + L(56, 50, 57, 57, 4),
}

/** Names of every outline, for tests and tools. */
export const SILHOUETTE_SHAPES: readonly string[] = Object.keys(SHAPES)

/** The inline SVG for an outline; an unknown name draws the plain one. Decorative: hidden from readers. */
export function silhouetteSvg(shape: string): string {
  const body = SHAPES[shape] ?? SHAPES.unknown
  return `<svg class="fg-outline" viewBox="${SILHOUETTE_VIEWBOX}" aria-hidden="true" focusable="false">`
    + `<g fill="currentColor" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`
}
