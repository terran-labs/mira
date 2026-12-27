import * as THREE from 'three/webgpu'
import { Camp, cos, PI, sin, V } from './objects/surface'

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
export const HARP_MALLET_REST = { at: new V(.25, .66, .28), along: new V(1, 0, 0) }

const shaft = .03
const red = 0xb63c32, gold = 0xe09b40, spruce = 0x227681
const cord = 0xc69d70, cream = 0xffe6af, cedar = 0x945638
const cuffs = [red, gold, spruce, gold, red]
const tint = (hex: number, light = 1) => new THREE.Color(hex).multiplyScalar(light)
const index = (u: number, n: number) => Math.round(u * n)

// Ordered round the section, so the camp's shared panel builder can close each end.
const square = [[1, 1], [-1, 1], [-1, -1], [1, -1]]
const bevel = [[1, .7], [.79, 1], [-.79, 1], [-1, .7], [-1, -.7], [-.79, -1], [.79, -1], [1, -.7]]
const bladeEdge = [[1, 0], [.97, .75], [.81, 1], [0, 1], [-.81, 1], [-.97, .75],
  [-1, 0], [-.97, -.75], [-.81, -1], [0, -1], [.81, -1], [.97, -.75]]

/** A thin fork in the ice. Both branches stay within the broad face. */
function fissure(c: Camp, i: number, side: number) {
  const top = HARP_TOPS[i]
  const y = HARP_STRIKES[i].y - .22 + .095 * sin(i * 3.7 + side)
  const sign = i % 2 ? side : -side
  const stroke = (line: number[][]) => {
    c.frame.panel(1, line.length - 1, (u, v) => {
      const [x, h, width] = line[index(v, line.length - 1)]
      return new V(top.x + sign * x + side * (u - .5) * width, y + h, side * (face(y + h, top.y) + .0008))
    }, (_, v) => tint(0xd2f4f6, .52 + .42 * sin(PI * v)))
  }
  stroke([[-.065, -.078, .0008], [-.038, -.038, .0037], [.004, -.015, .003],
    [.01, .014, .0025], [.067, .063, .0007]])
  if (side < 0) stroke([[.004, -.015, .0028], [.035, -.011, .0018], [.052, .008, .0007]])
}

function ice(c: Camp) {
  const ids: number[] = [], uv: number[] = []
  const section = [square, bevel, bladeEdge][c.detail]
  for (const [i, top] of HARP_TOPS.entries()) {
    const strike = HARP_STRIKES[i], start = c.frame.vertexCount
    const cut = [1, -.7, .52, .28, -.94][i]
    // Height, half width, sideways drift, rise across the chipped crown and thickness scale.
    const rings = [
      [HARP_SIZE.rail, .15, 0, 0, 1],
      [.66, .144, 0, 0, 1],
      [(.66 + strike.y) / 2, .134 + .005 * cos(i * 3), .008 * sin(i * 4), 0, 1],
      [strike.y, .122 + .004 * sin(i), 0, 0, 1],
      [top.y - .16, .113, -.009 * cut, .032 * cut, 1],
      [top.y - .074, .105, -.004 * cut, .036 * cut, .95],
      [top.y - .025, .088, .009 * cut, .019 * cut, .78],
      [top.y, .046, .028 * cut, 0, .43],
    ]
    const rows = c.detail === 2 ? rings : c.detail === 1
      ? [rings[0], rings[3], rings[5], rings[7]]
      : [rings[0], [top.y, .092, 0, 0, 1]]
    const last = rows.length - 1
    c.frame.panel(section.length, last, (u, v) => {
      const [x, z] = section[index(u, section.length)]
      const [y, width, drift, rise, depth] = rows[index(v, last)]
      return new V(top.x + drift + x * width, y + rise * x, -z * face(y, top.y) * depth)
    }, (u, v) => {
      const [x, z] = section[index(u, section.length)]
      const edge = Math.abs(x) > .9 && c.detail > 0
      const light = .78 + .18 * v + .08 * sin(i * 2 + x * 2 + v * 8 + z)
      return tint(v === 1 ? 0xd5f7fa : edge ? 0x96d2dd : 0x5896af, light)
    }, true)
    if (c.detail === 2) {
      fissure(c, i, -1)
      if (!c.mobile && i % 2 === 0) fissure(c, i, 1)
    }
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
    for (const side of [-1, 1]) {
      c.frame.panel(1, 1, (u, v) => new V(x + side * (u - .5) * .33, .38 + .28 * v, side * .063),
        (_, v) => tint(v ? dye : cord))
    }
    return
  }

  // Three raised coils below the wool. Alternate a sunlit ridge and a dark
  // groove, with the last tuck crossing the turns on the front and back.
  const groove = 0x89512f
  const rings = [
    [.376, .158, .059, groove], [.394, .17, .07, cord],
    [.41, .158, .059, groove], [.426, .17, .07, cord],
    [.442, .158, .059, groove], [.458, .17, .07, cord],
    [.474, .159, .061, groove], [.486, .17, .075, dye],
    [.646, .17, .075, dye], [.66, .157, .059, cream],
  ]
  const close = c.detail === 2
  const rows = close ? rings : [rings[0], rings[5], rings[7], rings[8]]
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
    c.frame.panel(1, 1, (u, v) => new V(x + side * (.094 + .032 * u - .045 * v),
      .384 + .094 * v, side * .071), u => tint(u ? cord : cream))
    for (const offset of [-.088, 0, .088]) diamond(c, side, x + offset, .566, .075, .038, .049, dye)
    diamond(c, side, x, .275, .17, .053, .033, cedar)
  }
}

/** The shaft rests across two scooped wooden ears. The hand lifts the grip
 * vertically, clear of both ears, with the ball outside the second one. */
function rests(c: Camp) {
  const { y, z } = HARP_MALLET_REST.at
  // Section in Y,Z. Both slopes stay below the underside of the shaft.
  const rim = [
    [.23, .145], [.31, .126], [y - .005, z - .066], [y + .002, z - .045],
    [y - .024, z - .026], [y - shaft, z], [y - .024, z + .026],
    [y + .002, z + .045], [y - .01, z + .064], [.39, .261],
  ]
  const outline = c.detail === 2 ? rim : rim.filter((_, i) => i !== 2 && i !== 8)
  for (const x of [.435, .575]) {
    c.frame.panel(outline.length, 1, (u, v) => {
      const [h, d] = outline[index(u, outline.length)]
      return new V(x + (v - .5) * .048, h, d)
    }, u => tint(cedar, .79 + .36 * sin(PI * u)), true)
  }
}

function sled(c: Camp) {
  // A broad rail rolls up at either end like the runners at the hearth.
  // Across, height, bend, half thickness and half depth.
  const end = [
    [1.04, HARP_SIZE.rail - .105, 0, .105, .17],
    [1.15, .293, .37, .098, .165], [1.229, .35, .77, .09, .155],
    [1.289, .433, 1.13, .079, .142], [1.316, .518, 1.33, .071, .137],
    [1.337, .607, 1.49, .063, .13], [1.34, .64, PI / 2, .038, .099],
  ]
  const tip = c.detail === 2 ? end : [end[0], end[2], end[6]]
  const rail = [...tip.slice().reverse().map(([x, y, a, h, d]) => [-x, y, -a, h, d]), ...tip]
  const section = c.detail === 0 ? square : bevel
  c.frame.panel(section.length, rail.length - 1, (u, v) => {
    const [a, b] = section[index(u, section.length)]
    const [x, y, bend, height, depth] = rail[index(v, rail.length - 1)]
    return new V(x - a * height * sin(bend), y + a * height * cos(bend), b * depth)
  }, (u, v) => {
    const [a] = section[index(u, section.length)]
    return tint(a > .9 ? 0xc67c46 : cedar, .82 + .21 * a + .08 * cos(4 * PI * v))
  }, true)

  const foot = c.detail === 2 ? bevel : square
  for (const side of [-1, 1]) {
    c.frame.panel(foot.length, c.detail === 2 ? 2 : 1, (u, v) => {
      const [a, b] = foot[index(u, foot.length)]
      return new V(side * (1.105 - .052 * v) + a * (.136 - .013 * v),
        -.06 + .29 * v, -b * (.38 - .15 * v))
    }, (_, v) => tint(cedar, .68 + .25 * v), true)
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
    [.09, .045, red], [.112, .043, gold], [.135, shaft, cedar], [.393, shaft, cedar],
  ] : [[-.14, .041, red], [.11, .041, red], [.135, shaft, cedar], [.393, shaft, cedar]])
  // The red binding follows a latitude of the felt rather than a second shell.
  lathe(close ? 10 : 6, close ? [
    [-.098, .02, cord], [-.08, .06, cream], [-.06, .08, cream],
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
