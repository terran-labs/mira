/** A unit whale shark, nose at +0.5 Z and tail fork at -0.5. Every level
 * keeps a single closed skin. Fins grow from holes in the body rings and
 * share the rim's positions, normals and joint weights with the trunk.
 * sharkSurf stores length, signed angle in turns from the back, part
 * (body, fin, tail) and span. Negative span shades the gills and palate. */
import * as THREE from 'three/webgpu'
import { drain, type SliceStep } from '../../../core/sliced'
import { smooth } from '../../creatures/worldFauna/sculpt'
import { grip, type Shares } from '../../creatures/worldFauna/skin'
import { sharkRig, stations, type SharkRig } from './rig'

export const SHARK_LOD_TRIANGLE_BUDGET = [2600, 700, 140] as const

// The same fin roots, fork and jaw landmarks survive the loss of rings.
export const SHARK_LODS = [
  { segments: 20, rows: [
    0, .003, .011, .029, .038, .045, .052, .060, .073, .094, .132,
    .16, .168, .176, .184, .192, .20, .208, .216, .224, .232, .24,
    .265, .294, .326, .36, .401, .443, .492, .53, .573, .60, .633, .66,
    .686, .714, .759, .8, .849, .89, .927, .95, .977, 1,
  ] },
  { segments: 12, rows: [0, .014, .045, .13, .196, .24, .29, .326, .401, .53, .60, .66, .714, .82, .927, 1] },
  { segments: 6, rows: [0, .045, .24, .326, .401, .53, .66, .714, .927, 1] },
]

/** Body half-width and half-height (fractions of length) at `a` along it, 0 nose to 1 tail fork. */
export function bodySection(a: number, build = 0): { w: number; h: number; lift: number } {
  // Builds: 0 true to life, 1 long and elegant, 2 heavy.
  const headW = build === 1 ? 0.092 : build === 2 ? 0.165 : 0.125
  const bodyH = build === 1 ? 0.052 : build === 2 ? 0.086 : 0.07
  const nose = Math.min(1, a / 0.045)
  const round = Math.sqrt(Math.max(0, nose * (2 - nose)))
  // Width: the broad head carries right back to the gills, then the body tapers to a slim peduncle.
  const taper = a < 0.3 ? 1 : a < 0.86 ? 1 - 0.83 * smooth01((a - 0.3) / 0.56) : 0.17 - 0.12 * smooth01((a - 0.86) / 0.14)
  const w = headW * round * taper * (1 + 0.08 * bump(a, 0.28, 0.14))
  // Height: low and flat at the head, rising to the dorsal hump, falling away to the tail.
  const rise = 0.55 + 0.45 * smooth01(a / 0.38)
  const fall = a < 0.45 ? 1 : a < 0.86 ? 1 - 0.7 * smooth01((a - 0.45) / 0.41) : 0.3 - 0.18 * smooth01((a - 0.86) / 0.14)
  const h = bodyH * round * rise * fall
  // The back rises over the hump while the belly stays flatter.
  const lift = 0.25 * h * smooth01(a / 0.4) * (1 - smooth01((a - 0.6) / 0.3))
  return { w, h, lift }
}

function smooth01(x: number): number {
  const u = Math.min(1, Math.max(0, x))
  return u * u * (3 - 2 * u)
}
function bump(x: number, c: number, r: number): number {
  const d = (x - c) / r
  return Math.exp(-d * d)
}


type Section = (span: number, chord: number, side: number) => [number, number, number]
interface Opening {
  start: number
  end: number
  low: number
  width: number
  point: Section
  fin: number
  steps: number
  angle: number
}

const { abs, sin, cos, sqrt, PI, min, max } = Math
const tau = 2 * PI

/** Generate in small pieces so the entry cover can yield between rings. */
export function* sharkSteps(level: number, build: number, rig: SharkRig): Generator<SliceStep, THREE.BufferGeometry> {
  const { bones, spine, jaw, fins, gills } = rig
  const { segments: n, rows } = SHARK_LODS[level]
  const p: number[] = [], uv: number[] = [], ix: number[] = []
  const joints: number[] = [], weights: number[] = []
  const ids = new Map<number, number>()
  const holes: Opening[] = []

  function hole(a: number, b: number, angle: number, spans: number[], point: Section, fin: number) {
    const start = rows.indexOf(a), end = rows.indexOf(b)
    // On a six-sided ring the two fins must stop short of the belly seam.
    const narrow = level === 2 && fin < 2
    const low = narrow ? Math.floor(angle * n) : Math.round(angle * n) - 1
    holes.push({ start, end, low, width: narrow ? 1 : 2, point, fin, steps: spans[level], angle })
  }

  for (const [side, s] of [-1, 1].entries()) {
    hole(.24, .326, s < 0 ? .30 : .70, [8, 3, 1], (t, f, r) => {
      const chord = .046 * (1 - t ** 1.58) * (1 + (level === 0 ? .59 : 0) * t ** 3)
      return [s * (.164 + .116 * t) + .004 * r, -.014 - .051 * t - .011 * t * t + s * .013 * r,
        .283 + .143 * t ** 1.58 + f * chord]
    }, side)
  }
  function vertical(a: number, b: number, angle: number, spans: number[], s: number, rootY: number,
    span: number, sweep: number, half: number, depth: number, tail = false) {
    hole(a, b, angle, spans, (t, f, r) => {
      const centre = (a + b) / 2 + sweep * t ** (tail ? 1.42 : 1.65)
      const round = level === 0 ? (tail ? .65 : .93) : 0
      const extent = half * (1 - t ** (tail ? 1.21 : 1.64)) * (1 + round * t ** 3)
      return [-s * r * depth, s * (rootY + span * t), centre + f * extent]
    }, tail ? 3 : 2)
  }
  vertical(.401, .53, 0, [7, 3, 1], 1, .093, .095, .08, .064, .014)
  vertical(.66, .714, 0, [4, 2, 1], 1, .049, .041, .031, .027, .008)
  vertical(level === 2 ? .53 : .60, .66, .5, [4, 2, 1], -1, .039, .038, .032, .026, .007)
  vertical(.927, 1, 0, [7, 3, 1], 1, .001, .232, .151, .044, .012, true)
  vertical(.927, 1, .5, [6, 3, 1], -1, .001, .132, .117, .044, .012, true)

  const shares: Shares = new Map()
  // Only the centre at the back of the mouth follows both jaws. The
  // vertex directly above it on the rim is on the midline too.
  const throat = -2
  function add(bone: THREE.Group, weight: number) {
    if (weight > 0) shares.set(bone, weight + (shares.get(bone) ?? 0))
  }
  function put(x: number, y: number, a: number, v: number, part: number, span: number, fin = -1, station = a) {
    const id = p.length / 3
    p.push(x, y, .5 - a)
    uv.push(station, v, part, span)
    shares.clear()
    let limb = 0
    if (fin === 0 || fin === 1) {
      limb = smooth(span, 0, .45)
      const t = smooth(span, .36, .94)
      add(fins[fin].arm, limb * (1 - t))
      add(fins[fin].tip, limb * t)
    } else if (part === 0 && station < .27) {
      // Fade the jaw around the lip rather than at a fixed width. The
      // narrow and broad builds then open without pulling the eyes down.
      const open = level === 0
        ? smooth(abs(v), .226 + .058 * smooth(station, 0, .035), .431 - .045 * smooth(station, 0, .045))
        : smooth(abs(v), .231 + .052 * smooth(station, 0, .035), .369 + .014 * smooth(station, 0, .045))
      const lower = (span === throat ? .52 : open) * (1 - smooth(station, .066, .239))
      const g = smooth(station, .158, .19) * (1 - smooth(station, .229, .256)) * smooth(abs(x), .063, .117) * (1 - lower)
      add(jaw, lower)
      add(gills[x > 0 ? 1 : 0], g)
      limb = lower + g
    }
    // Cubic splines across the four nearest stations. Points beyond the
    // last joint stay with the tail, even when it flicks during a greeting.
    let first = 0
    while (first < stations.length - 2 && stations[first + 1] < station) first++
    const t = THREE.MathUtils.clamp((station - stations[first]) / (stations[first + 1] - stations[first]), 0, 1)
    const left = (1 - t) ** 3 / 6, right = t ** 3 / 6
    const share = [left, 2 / 3 - t * t + 3 * right, 2 / 3 - (1 - t) ** 2 + 3 * left, right]
    for (let k = 0; k < 4; k++) add(spine[min(spine.length - 1, max(0, first + k - 1))], (1 - limb) * share[k])
    grip(shares, bones, joints, weights)
    return id
  }

  function id(i: number, j: number): number {
    j = (j + n) % n
    const key = i * n + j
    const existing = ids.get(key)
    if (existing !== undefined) return existing
    const a = rows[i], muzzle = 1 - smooth(a, 0, .066)
    const section = bodySection(a + .014 * muzzle, build)
    let v = j / n
    if (n === 6 && (a === .24 || a === .326)) v = [0, .205, .328, .5, .672, .795][j]
    if (n > 6 && j > 0 && j !== n / 2) {
      const o = v - (v < .5 ? .25 : .75)
      v -= .37 * o * bump(o, 0, .09) * bump(a, .057, .03)
    }
    for (const h of holes) {
      if (n === 6 || h.fin === 3 || i < h.start || i > h.end) continue
      const across = (j - h.low + n) % n - 1
      if (abs(across) > 1) continue
      // Taper the opening at both ends. A broad square root makes a
      // visible step where the front of the dorsal grows out of the back.
      const fore = 2 * (a - rows[h.start]) / (rows[h.end] - rows[h.start]) - 1
      const spread = h.fin < 2 ? .031 : .043
      v = (1 + h.angle + across * spread * sqrt(1 - .72 * fore ** 2)) % 1
    }
    const sx = -sin(tau * v), sy = cos(tau * v), circ = min(v, 1 - v)
    const ridge = 1 + .066 * (bump(circ, 0, .02) + bump(circ, .075, .02) + bump(circ, .145, .02) +
      bump(circ, .215, .02)) * smooth(a, .115, .24) * (1 - smooth(a, .74, .89))
    const flat = 1 - .36 * (1 - smooth(a, 0, .24)) * abs(sy)
    const y = (sy * section.h * ridge * flat + section.lift) * (1 - .9 * Math.exp(-a / .006))
      - .005 * muzzle + .0018 * sx * sx * muzzle
    const gill = a < .16 || a > .24 ? 0 : sin((a - .16) * PI / .016) ** 2 * smooth(.77 - abs(sy), 0, .53)
    const orbit = bump(a, .045, .009) * bump(circ, .245, .028)
    const x = sx * (section.w * ridge - .0018 * gill + .00052 * orbit) * (1 - .5 * smooth(a, .81, .986))
    const sweep = (level === 2 ? .01 : .021) * muzzle * sx * sx + .008 * sy * sy * bump(a, .205, .055)
    // Let the cheeks turn back behind the broad leading edge of the mouth.
    const cheek = .009 * sx ** 6 * (1 - smooth(a, 0, .064))
    const index = put(x, y, a + sweep + cheek, v > .5 ? v - 1 : v, 0, -.46 * gill, -1, a)
    ids.set(key, index)
    return index
  }

  for (let i = 0; i < rows.length - 1; i++) {
    for (let j = 0; j < n; j++) {
      if (holes.some(h => i >= h.start && i < h.end && (j - h.low + n) % n < h.width)) continue
      const a = id(i, j), b = id(i + 1, j), c = id(i, j + 1), d = id(i + 1, j + 1)
      ix.push(a, b, c, c, b, d)
    }
    if (i % 6 === 5) yield
  }

  const last = rows.length - 1
  const tip = put(0, 0, 1.004, 0, 0, 0)
  const lip = put(0, level === 2 ? -.005 : -.004, level === 2 ? 0 : .062, 0, 0, throat)
  const ring: number[] = []
  for (let j = 0; j < n; j++) {
    const at = id(0, j)
    ring.push(level === 0 ? put(p[3 * at] * .89, p[3 * at + 1], .512 - p[3 * at + 2], uv[4 * at + 1], 0, -1) : at)
  }
  for (let j = 0; j < n; j++) {
    ix.push(tip, id(last, j + 1), id(last, j))
    const a = ring[j], b = ring[(j + 1) % n]
    if (level === 0) ix.push(a, id(0, j), id(0, j + 1), a, id(0, j + 1), b)
    ix.push(lip, a, b)
  }

  for (const { start, end, low, width, fin, point, steps, angle } of holes) {
    let prev: number[] = []
    for (let i = start; i < end; i++) prev.push(id(i, low))
    for (let j = 0; j < width; j++) prev.push(id(end, low + j))
    for (let i = end; i > start; i--) prev.push(id(i, low + width))
    for (let j = width; j > 0; j--) prev.push(id(start, low + j))
    const count = prev.length
    function section(t: number, k: number) {
      const phi = ((k - (end - start) * .5) / count - .25) * tau
      const [x, y, a] = point(t, cos(phi), sin(phi) * sqrt(max(0, 1 - t)) * (1 - .30 * cos(phi)))
      const v = fin === 3 ? .205 + 1.25 * y : fin === 2 ? (angle === 0 ? .225 * t : .5 + .1 * t)
        : (fin === 0 ? 1 : -1) * (.30 + .22 * t)
      return put(x, y, a, v, fin === 3 ? 2 : 1, t, fin)
    }
    for (let i = 1; i < steps; i++) {
      const span = level === 0 ? 1 - (1 - i / steps) ** 1.33 : i / steps
      const curr = Array.from({ length: count }, (_, k) => section(span, k))
      for (let k = 0; k < count; k++) {
        const j = (k + 1) % count
        ix.push(prev[k], prev[j], curr[k], prev[j], curr[j], curr[k])
      }
      prev = curr
    }
    const endId = section(1, 0)
    for (let k = 0; k < count; k++) ix.push(prev[k], prev[(k + 1) % count], endId)
    yield
  }

  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(p, 3))
  g.setAttribute('sharkSurf', new THREE.Float32BufferAttribute(uv, 4))
  g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
  g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(joints, 4))
  g.setIndex(ix)
  g.computeVertexNormals()
  if (level === 2) {
    // The large faces at the fork otherwise drown out its narrow trailing
    // faces. Blend unit face normals with the area weighted ones, and aim
    // the swept pectoral tips down their span.
    const normal = g.attributes.normal
    const refs = Array.from({ length: p.length / 3 }, () => new THREE.Vector3())
    const tri = new THREE.Triangle(), face = new THREE.Vector3(), area = new THREE.Vector3()
    for (let i = 0; i < ix.length; i += 3) {
      tri.a.fromArray(p, ix[i] * 3)
      tri.b.fromArray(p, ix[i + 1] * 3)
      tri.c.fromArray(p, ix[i + 2] * 3)
      tri.getNormal(face)
      for (let j = i; j < i + 3; j++) refs[ix[j]].add(face)
    }
    for (let i = 0; i < refs.length; i++) {
      const a = uv[i * 4], r = abs(uv[i * 4 + 1])
      const v = refs[i].normalize().lerp(area.fromBufferAttribute(normal, i), a > .92 ? .18 : .7).normalize()
      if (i === lip) v.set(0, 0, 1)
      if (uv[4 * i + 2] === 1 && r > .515 && a < .49) v.set(Math.sign(p[3 * i]) * .55, -.26, -1).normalize()
      if (a === .326 && r < .4 && r > .15) { v.z -= .56; v.normalize() }
      normal.setXYZ(i, v.x, v.y, v.z)
    }
  }
  return g
}

export function buildSharkGeometry(level: number, build = 0): THREE.BufferGeometry {
  return drain(sharkSteps(level, build, sharkRig()))
}

export function triangleCount(geo: THREE.BufferGeometry): number {
  return (geo.index ? geo.index.count : (geo.getAttribute('position') as THREE.BufferAttribute).count) / 3
}
