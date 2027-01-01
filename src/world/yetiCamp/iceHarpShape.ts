import * as THREE from 'three/webgpu'
import { ash, bark, Camp, cord, cos, PI, sin, V } from './objects/surface'

/** Metres from the middle of the sled at ice level. The musician is on +Z.
 * A blade's local UV origin is the point touched by the felt, not its centre. */
export const HARP_SIZE = { width: 2.8, depth: .76, rail: .38 } as const
export const HARP_TOPS: readonly THREE.Vector3[] = [1.68, 1.83, 1.96, 2.09, 2.22]
  .map((y, i) => new V((i - 2) * .5, y, 0))

/** Distance from the centre plane to either broad face of the cut slab. */
function face(y: number, top: number) {
  return .05 - .022 * (y - HARP_SIZE.rail) / (top - HARP_SIZE.rail)
}

export const HARP_STRIKES: readonly THREE.Vector3[] = HARP_TOPS.map(({ x, y }, i) => {
  const strike = 1.3 + .02 * i
  return new V(x, strike, face(strike, y))
})

export const MALLET_GRIP = new V()
export const MALLET_HEAD = new V(.48, 0, 0)
export const HARP_MALLET_REST = { at: new V(.72, .79, .28), along: new V(1, 0, 0) }

const shaft = .03
const red = 0x983c23, gold = 0xb36a31, spruce = 0x216571
const cream = 0xffe6af, rope = cord.getHex(), wood = bark.getHex()
const driftwood = (wear: number, light = 1) => bark.clone().lerp(ash, wear).multiplyScalar(light)
const cuffs = [red, gold, spruce, gold, red]
const tint = (hex: number, light = 1) => new THREE.Color(hex).multiplyScalar(light)
const index = (u: number, n: number) => Math.round(u * n)

// Ordered round the section, so the camp's shared panel builder can close each end.
const square = [[1, 1], [-1, 1], [-1, -1], [1, -1]]
const bevel = [[1, .7], [.79, 1], [-.79, 1], [-1, .7], [-1, -.7], [-.79, -1], [.79, -1], [1, -.7]]
const bladeEdge = [[1, 0], [.97, .68], [.79, 1], [0, 1], [-.79, 1], [-.97, .68],
  [-1, 0], [-.97, -.68], [-.79, -1], [0, -1], [.79, -1], [.97, -.68]]
const middleEdge = bladeEdge.filter(([x]) => Math.abs(x) !== .97)

// The shoulders start this far below the crown on the two sides. The thin
// edge catches the sky farther down the blade than the thick, cloudy edge.
const cuts = [
  { left: .085, right: .286, lean: -.063, bow: .032, belly: .142, thin: 1 },
  { left: .418, right: .123, lean: .043, bow: -.022, belly: .129, thin: -1 },
  { left: .164, right: .18, lean: -.009, bow: .012, belly: .166, thin: 1 },
  { left: .09, right: .488, lean: -.05, bow: .032, belly: .128, thin: -1 },
  { left: .295, right: .103, lean: .066, bow: -.05, belly: .135, thin: 1 },
]

function ice(c: Camp) {
  const ids: number[] = [], uv: number[] = []
  const section = [square, middleEdge, bladeEdge][c.detail]
  for (const [i, top] of HARP_TOPS.entries()) {
    const strike = HARP_STRIKES[i], start = c.frame.vertexCount
    const { left, right, lean, bow, belly, thin } = cuts[i]
    // Heights at either edge, half width, centre and remaining thickness.
    const level = (y: number, width: number, centre = 0) => [y, y, width, centre, 1]
    const shoulder = (fraction: number, width: number, drift: number, thickness: number) =>
      [top.y - left * fraction, top.y - right * fraction, width, lean * drift, thickness]
    const foot = level(HARP_SIZE.rail, .15)
    const hit = level(strike.y, .122 + .008 * cos(i * 3))
    const crown = shoulder(0, .045 + .013 * cos(i * 2), .76, .36)
    const rows = c.detail === 2 ? [
      foot, level(.66, .144), level(i === 4 ? .83 : .94, belly, bow),
      ...(Math.abs(bow) > .03 ? [level(1.09, (belly + .13) / 2, bow * .74)] : []), hit,
      shoulder(1, .119, -.12, 1), shoulder(.5, .106, .18, .94),
      shoulder(.135, .083, .65, .65), crown,
    ] : c.detail === 1 ? [
      foot, hit, shoulder(.7, .114, .06, .94), crown,
    ] : [foot, level(top.y, .091, lean * .35)]
    const last = rows.length - 1
    c.frame.panel(section.length, last, (u, v) => {
      const [x, z] = section[index(u, section.length)]
      const [lo, hi, width, drift, depth] = rows[index(v, last)]
      const y = THREE.MathUtils.lerp(lo, hi, .5 + .5 * x)
      // Retain the exact face at the centre of the blow. The narrow edge
      // melts to a sliver on just one side of each of the five cuts.
      const taper = c.detail ? 1 - .82 * Math.max(0, thin * x) ** 3 : 1
      return new V(top.x + drift + x * width, y, -z * face(y, top.y) * depth * taper)
    }, (u, v) => {
      const [x] = section[index(u, section.length)]
      const [lo, hi] = rows[index(v, last)]
      const y = THREE.MathUtils.lerp(lo, hi, .5 + .5 * x)
      const h = (y - HARP_SIZE.rail) / (top.y - HARP_SIZE.rail)
      // At a distance the whole face spans two rows. Use the mean blues
      // of the slab there so that the pale lip cannot wash out the face.
      const body = tint(0x154753).lerp(tint(0x89d4de), h)
      if (!c.detail) return body.lerp(tint(0xbdeaf5), .09 + .065 * h + .035 * x * thin)
      const edge = Math.abs(x) ** 4 * (x * thin > 0 ? .93 : .42)
      const lip = THREE.MathUtils.smoothstep(h, .89, 1)
      return body.lerp(tint(0xd6f6fb), edge + (1 - edge) * lip * .91)
    }, true)
    for (let j = start; j < c.frame.vertexCount; j++) ids.push(i)
  }
  const geometry = c.frame.geometry()
  const p = geometry.getAttribute('position')
  for (const [j, i] of ids.entries()) {
    const strike = HARP_STRIKES[i]
    uv.push(p.getX(j) - strike.x, p.getY(j) - strike.y)
  }
  geometry.setAttribute('blade', new THREE.Float32BufferAttribute(ids, 1))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  return geometry
}

/** Diamond inlays on the two long faces, mirrored around the sled. */
function diamond(c: Camp, side: number, x: number, y: number, depth: number, w: number, h: number, inner: number) {
  const tile = (scale: number, z: number, colour: number) => {
    c.frame.panel(1, 1, (u, v) => new V(x + side * w * scale * (u + v - 1),
      y + h * scale * (v - u), side * z), () => tint(colour))
  }
  tile(1, depth + .001, cream)
  if (c.detail === 2) tile(.39, depth + .002, inner)
}

function binding(c: Camp, i: number) {
  const { x } = HARP_TOPS[i], dye = cuffs[i]
  if (c.detail === 0) {
    // The far cuff has its own two faces. Stop the dye at the same seam as
    // the raised wool and darken the bottom instead of mixing straw into it.
    for (const side of [-1, 1]) {
      c.frame.panel(1, 1, (u, v) => new V(x + side * (u - .5) * .33, .38 + .28 * v, side * .075),
        (_, v) => tint(dye, .54 + .46 * v))
    }
    return
  }

  // Paired sinew coils with a crossed tuck on either side of the blade.
  const groove = 0x89512f
  const rings = [
    [.376, .158, .059, groove], [.399, .17, .07, rope],
    [.424, .158, .059, groove], [.454, .17, .07, rope],
    [.474, .159, .061, groove], [.486, .17, .075, dye],
    [.646, .17, .075, dye], [.66, .157, .059, cream],
  ]
  const close = c.detail === 2
  const rows = close ? rings : [rings[0], rings[3], rings[5], rings[6]]
  const section = close ? bevel : square
  c.frame.panel(section.length, rows.length - 1, (u, v) => {
    const [a, b] = section[index(u, section.length)]
    const [y, width, depth] = rows[index(v, rows.length - 1)]
    return new V(x + a * width, y, -b * depth)
  }, (u, v) => tint(rows[index(v, rows.length - 1)][3], .94 + .14 * cos(4 * PI * u)), true)

  if (!close) {
    diamond(c, -1, x, .566, .075, .046, .05, dye)
    return
  }
  for (const side of [-1, 1]) {
    for (const dir of [-1, 1]) c.frame.panel(1, 1, (u, v) =>
      new V(x + dir * (.116 + .031 * u - .25 * v), .39 + .094 * v, side * (.073 + .002 * dir)),
    u => tint(u ? rope : cream))
    for (const offset of [-.088, 0, .088]) diamond(c, side, x + offset, .566, .075, .038, .049, dye)
    diamond(c, side, x, .275, .17, .053, .033, wood)
  }
}

/** The shaft rests across two scooped wooden ears. The hand lifts the grip
 * vertically, clear of both ears, with the ball outside the second one. */
function rests(c: Camp) {
  const { x, y, z } = HARP_MALLET_REST.at
  // Section in Y,Z. Both slopes stay below the underside of the shaft.
  const rim = [
    [.23, .145], [.31, .126], [y - .005, z - .066], [y + .002, z - .045],
    [y - .024, z - .026], [y - shaft, z], [y - .024, z + .026],
    [y + .002, z + .045], [y - .01, z + .064], [.39, .261],
  ]
  // Share the same notch profile on both sides, with fewer samples on the straight flanks.
  const outline = rim.filter((_, i) => i !== 2 && i !== 8 && (c.detail === 2 || (i !== 4 && i !== 6)))
  for (const side of [-1, 1]) for (const offset of [.185, .325]) {
    c.frame.panel(outline.length, 1, (u, v) => {
      const [h, d] = outline[index(u, outline.length)]
      return new V(side * (x + offset) + (v - .5) * .048, h, d)
    }, u => driftwood(.4, .79 + .36 * sin(PI * u)), true)
  }
}

function sled(c: Camp) {
  // A broad rail rolls up at either end like the runners at the hearth.
  // Across, height, bend, half thickness and half depth.
  const end = [
    [1.04, HARP_SIZE.rail - .105, 0, .105, .17],
    [1.15, .293, .37, .098, .165], [1.229, .35, .77, .09, .155],
    [1.284, .433, 1.13, .079, .142], [1.313, .535, 1.33, .071, .137],
    // Matched antler sockets on the upturned runners. The tips curl
    // back towards the outer blades, clear of the player's hands.
    [1.321, .61, 1.49, .069, .122], [1.323, .655, 1.53, .076, .125],
    [1.324, .688, 1.56, .068, .105], [1.33, .93, 1.57, .06, .082],
    [1.315, 1.13, 1.73, .049, .058], [1.275, 1.3, 1.94, .032, .041],
    [1.209, 1.418, 2.2, .009, .015],
  ]
  const tip = c.detail === 2 ? end : c.detail ? [end[0], end[2], end[6], end[8], end[11]] : [end[0], end[2], end[6]]
  const rail = [...tip.slice().reverse().map(([x, y, a, h, d]) => [-x, y, -a, h, d]), ...tip]
  const section = c.detail === 2 ? bevel : square
  c.frame.panel(section.length, rail.length - 1, (u, v) => {
    const [a, b] = section[index(u, section.length)]
    const [x, y, bend, height, depth] = rail[index(v, rail.length - 1)]
    return new V(x - a * height * sin(bend), y + a * height * cos(bend), b * depth)
  }, (u, v) => {
    const [a] = section[index(u, section.length)]
    const y = rail[index(v, rail.length - 1)][1]
    if (y > .67) return tint(cream, .46 + .37 * y + .15 * a)
    if (y > .6) return tint(y > .63 ? rope : spruce, 1 + .17 * a)
    return driftwood(.27 + .25 * a, .86 + .29 * a + .08 * cos(4 * PI * v))
  }, true)

  const foot = c.detail === 2 ? bevel : square
  for (const side of [-1, 1]) {
    c.frame.panel(foot.length, c.detail === 2 ? 2 : 1, (u, v) => {
      const [a, b] = foot[index(u, foot.length)]
      return new V(side * (1.105 - .052 * v) + a * (.136 - .013 * v),
        -.06 + .29 * v, -b * (.38 - .15 * v))
    }, (_, v) => driftwood(.64 - .25 * v, .77 + .23 * v), true)
  }
  for (let i = 0; i < HARP_TOPS.length; i++) binding(c, i)
  if (c.detail > 0) rests(c)
  return c.frame.geometry()
}

function beater(c: Camp) {
  if (c.detail === 0) return c.frame.geometry()
  const close = c.detail === 2
  const lathe = (sides: number, rings: number[][], centre = 0) => {
    c.frame.panel(sides, rings.length - 1, (u, v) => {
      const [x, r] = rings[index(v, rings.length - 1)]
      return new V(centre + x, r * cos(2 * PI * u), r * sin(2 * PI * u))
    }, (u, v) => tint(rings[index(v, rings.length - 1)][2], .91 + .09 * cos(2 * PI * u)), true)
  }
  lathe(close ? 8 : 4, close ? [
    [-.14, .03, red], [-.127, .044, red], [-.115, .045, cream], [-.104, .045, red],
    [.09, .045, red], [.112, .043, gold], [.135, shaft, wood], [.393, shaft, wood],
  ] : [[-.14, .041, red], [.11, .041, red], [.135, shaft, wood], [.393, shaft, wood]])
  // The red binding follows a latitude of the felt rather than a second shell.
  lathe(close ? 9 : 5, close ? [
    [-.098, .02, rope], [-.08, .06, cream], [-.06, .08, cream],
    [-.05, .087, red], [-.04, .092, cream], [0, .1, cream],
    [.05, .087, cream], [.085, .053, cream], [.1, .009, cream],
  ] : [[-.097, .026, red], [-.039, .092, cream], [.035, .094, cream], [.1, .017, cream]], MALLET_HEAD.x)
  return c.frame.geometry()
}

/** One indexed draw for each part. The caller owns the materials and the
 * meshes. All the coloured yarn, rope and inlay share the camp timber draw. */
export function iceHarpShape(detail: 0 | 1 | 2, mobile: boolean) {
  const part = () => new Camp(() => 0, detail, mobile, 0)
  return { cradle: sled(part()), blades: ice(part()), mallet: beater(part()) }
}
