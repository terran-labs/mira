/** Details in the Tropic whale's continuous skin. All dimensions are in
 * metres on the neutral adult, before posing or scaling for age. */
import * as THREE from 'three/webgpu'
import { color, mix, smooth, type Paint } from '../../worldFauna/sculpt'

const { abs, acos, cos, exp, PI, sin, sqrt } = Math
const { lerp, clamp } = THREE.MathUtils
const bell = (t: number) => exp(-t * t)
const slate = color(0x233e56), blue = color(0x52798a), ivory = color(0xf4e3c5)
const lip = color(0x47343b), pearl = color(0xb8c9c7), rim = color(0x233441)

export const eye = {
  x: 9.64, y: -.16, z: 2.479, radius: .295, inset: .203,
  upper: .06, lower: .09,
  outward: new THREE.Vector3(.228, -.138, 1).normalize(),
}
// The globe's centre in the right half of the head. Mirror across the cheek.
const centre = new THREE.Vector3(eye.x, eye.y, eye.z).addScaledVector(eye.outward, -eye.inset)

// The lower lid rises slightly at the corners. Keep the last samples
// apart where the lids meet so the cheek remains a continuous surface.
function opening(dx: number) {
  return sqrt(Math.max(.29 ** 2, 1 - (dx / .119) ** 2))
}

function lidDistance(dx: number, dy: number) {
  const arc = opening(dx)
  return dy > 0 ? dy - eye.upper * arc : -dy - eye.lower * arc ** 1.16
}

// Two shallow creases run out from each corner along the body.
function creases(dx: number, dy: number) {
  const x = abs(dx)
  const length = smooth(x, .085, .16) * (1 - smooth(x, .19, .435))
  const top = .052 + .16 * (x - .16)
  const low = -.039 - .083 * (x - .16)
  return length * (bell((dy - top) / .028) + .63 * bell((dy - low) / .022))
}

function mouth(x: number) {
  return -.76 + .165 * (1 - smooth(x, 9.22, 14)) + .065 * (1 - smooth(x, 9.26, 10.48))
}

// Place samples on both rolls of the lip and against the cornea. Each row
// continues across the cheek, then fans back out onto the ordinary flank.
export function latitude(angle: number, around: number, x: number, y: number, height: number) {
  if (x < 5.7 || around < 20) return angle
  const sign = angle > PI ? -1 : 1
  const step = 2 * PI / around
  const theta = sign > 0 ? angle : 2 * PI - angle
  const near = around >= 48
  const row = near ? 23 : 10
  const index = Math.round(theta / step)
  const d = index - row
  const latitudeOf = (h: number) => acos(clamp((h - y) / height, -.96, .96))
  const jaw = latitudeOf(mouth(x))
  const span = d < 0 ? jaw : PI - jaw
  const count = d < 0 ? row : around / 2 - row
  const tight = near ? 2 : 1
  const edge = Math.min((near ? .092 : .074) / height, tight * span / count)
  const distance = abs(d) < tight ? edge * .26 * abs(d) : lerp(edge, span, (abs(d) - tight) / (count - tight))
  let target = jaw + Math.sign(d) * distance

  // Keep the grooves on the same meridians from the throat to the chest.
  // Moving them with the lip used to put alternating peaks on the outline.
  const throat = near ? 4 : 2
  if (d >= throat) target = theta
  else if (d > tight) target = lerp(jaw + edge, (row + throat) * step, (d - tight) / (throat - tight))

  const dx = x - eye.x
  // Spread the rows over the whole nape. Pulling them into the socket
  // over a single middle span turned the triangles above the eye inside out.
  const spanToEye = near ? (dx < 0 ? 2.25 : 1.52) : dx < 0 ? eye.x - 5.7 : 2.85
  if (d < -tight && abs(dx) < spanToEye) {
    const arc = opening(dx)
    const lo = -eye.lower * arc ** 1.16, hi = eye.upper * arc
    const lids = near ? [
      -.23, lo - .064, lo - .032, lo - .009, lo + .012, 0,
      hi - .012, hi + .009, hi + .035, hi + .068, hi + .137, .375,
    ] : [lo - .059, lo + .016, 0, hi - .016, hi + .059, .65]
    const last = row - tight - lids.length
    const socket = index < last ? latitudeOf(eye.y + lids[lids.length - 1]) * index / last
      : latitudeOf(eye.y + lids[-d - tight - 1])
    target = lerp(target, socket, 1 - smooth(abs(dx), .34, spanToEye))
  }
  let placed = lerp(theta, target, smooth(x, d < -tight ? 5.7 : 8.05, 9.14))
  // Behind the mouth the middle skin has just one row between the lip
  // and the first pleat. Take it across the cheek like the near skin's
  // intervening row, then bring it in for the roll of the lower lip.
  if (!near && d === 1) {
    const cheek = lerp(jaw + edge, (row + throat) * step, .4)
    placed = lerp(placed, cheek, smooth(x, 7.34, 8.12) * (1 - smooth(x, 9.04, 9.53)))
  }
  return sign * placed
}

export function blinkWeight(x: number, y: number) {
  const dx = abs(x - eye.x)
  return (1 - smooth(dx, .197, .346)) * (1 - smooth(abs(y - eye.y), .15, .31))
}

// At the aperture the cheek tucks just behind the wet globe. Follow the
// globe for the rolled edge only, leaving the brow a much longer curve.
function socket(p: THREE.Vector3, dx: number, dy: number) {
  const d = lidDistance(dx, dy)
  const mound = .077 * bell(dx / .472) * bell((dy - .046) / .257)
  const brow = .037 * bell(dx / .37) * bell((dy - .204 + .43 * dx * dx) / .112)
  const base = abs(p.z) + mound + brow - .013 * creases(dx, dy)
  const round = eye.radius ** 2 - (p.x - centre.x) ** 2 - (p.y - centre.y) ** 2
  // Past the exposed cap, continue along its tangent. Clamping the
  // square root at zero extended a flat shelf all the way to the lip.
  const cap = .15
  const globe = centre.z + (round > cap * cap ? sqrt(round) : (round + cap * cap) / (2 * cap))
  // Leave clearance over the entire ball, including below the bottom
  // fold when the lid follows a visitor. Round off the join to the cheek.
  const rim = globe + .044
  const blend = Math.max(0, .062 - abs(rim - base))
  const cheek = Math.max(rim, base) + blend * blend / (.062 * 4)
  // Lay a heavy upper fold over the iris and turn up a finer lower lip.
  // Let the crease close the aperture at the canthi, clear of the globe.
  const upper = dy > 0
  const edge = -.025 + .051 * smooth(d, -.015, .017)
  const lid = upper ? .044 * bell((d - .044) / .037) : .011 * bell((d - .023) / .019)
  const end = 1 - smooth(abs(dx), .097, .134)
  const follow = (1 - smooth(d, .01, .059)) * end
  p.z = Math.sign(p.z) * (lerp(cheek, globe + edge, follow) + lid * end)
}

// Five valleys run along fixed meridians. Cut them into the throat so the ridges between
// them follow the original silhouette, even where the chin is narrow.
function pleat(x: number, top: number) {
  if (top > -.59 || x < -2.7 || x > 13.76) return 0
  const fade = smooth(x, -2.7, 1.8) * (1 - smooth(x, 12.6, 13.76)) * smooth(-top, .59, .75)
  const valley = .5 + .5 * cos(16 * acos(-top))
  return fade * valley * valley
}

export const CROWN = 9.83

// One soft rise in the hide, higher in front of the paired slits.
// The long rear slope returns to the nape without a rim.
export function guard(x: number, z: number) {
  const u = x - (CROWN + .27)
  return .122 * bell(u / (u < 0 ? .86 : .51)) * bell(z / .72)
}

export function contour(p: THREE.Vector3, top: number, side: number, level: number) {
  const ridge = (p.x + 6.24) / 1.04
  if (top > 0) p.y += .51 * top ** 17 * exp(-ridge * ridge)
  if (top > .6 && p.x > 6) p.y += guard(p.x, p.z) * smooth(top, .6, .92)
  // Ease the two changes of slope where the narrow neck joins the
  // forehead and the chest. Keep the mouth and the nape where they are.
  const keel = .055 * bell((p.x - 10.53) / .83) - .091 * bell((p.x - 7.84) / 1.17)
  p.y += keel * smooth(-top, .31, .9)
  const fold = (level === 2 ? .008 : .041) * pleat(p.x, top)
  p.y -= top * fold
  p.z -= side * fold
  // Carry the muscle of the shoulder out onto the leading edge of the hand.
  const shoulder = bell((p.x - 5.67) / 1.98) * bell((p.y + 1.03) / 1.12)
  p.z += side * .282 * shoulder

  if (p.x < 8.5) return
  const dx = p.x - eye.x, dy = p.y - eye.y
  if (abs(dx) < 1.5 && abs(dy) < 1.15) socket(p, dx, dy)
  const d = p.y - mouth(p.x)
  const roll = .058 * bell((d + .082) / .074) + .033 * bell((d - .067) / .056)
  const crease = .034 * bell(d / .027)
  const smile = smooth(p.x, 9.25, 9.53) * (1 - smooth(p.x, 13.65, 14))
  const dimple = .025 * bell((p.x - 9.32) / .118) * bell(d / .079)
  p.z += side * (smile * (roll - (level === 2 ? 0 : crease)) - dimple)
}

export function skin(seed: number): Paint {
  const phase = 2 * PI * seed
  return (p, top, side) => {
    const { x, y, z } = p
    const band = .038 * sin(.88 * x + .41 * z + phase) + .014 * sin(2 * x + z)
    const throat = smooth(x, 5, 12)
    const chine = mix(blue, slate, smooth(top + band, -.27, .84))
    const coast = top + band - .27 * throat
    const coat = mix(ivory, chine, smooth(coast, -.69, -.34))
    const eddy = sin(x * 1.9 + z * 2 + phase) * cos(y * 3.2 + sin(x + z))
    const cloud = cos(x * 3.2 - y * 2.1 + eddy) * sin(3.4 * z + eddy * 2)
    // Let broad, unequal patches trail along the spine. Leave only
    // the lengthwise pleats on the underside of the jaw.
    const bend = sin(.86 * x + phase + .57 * sin(2.7 * y + z))
    const patch = sin(4.8 * y + bend + .83 * x + .67 * z) + .53 * cos(2.1 * x - 3 * z + .85 * bend)
    const blotch = .064 * patch + .041 * eddy + .019 * cloud
    coat.multiplyScalar(1 + blotch * smooth(top, -.63, -.14) - .34 * pleat(x, top))

    // Pale healed tracks across the shoulder and behind the cheek.
    const scar = x - (3.6 + 1.7 * seed) - top * 1.4 + .14 * cos(top * 5)
    const healed = bell(scar / .19) + .6 * bell((scar + .46) / .14)
    const trace = bell((y - .42 + .22 * (x - 9.1)) / .13) * bell((x - 9.19) / .35)
    coat.lerp(pearl, (side > 0 ? .36 : .17) * healed * bell((top - .45) / .26) + .045 * trace)

    const dx = x - eye.x, dy = y - eye.y
    if (abs(dx) < .52 && abs(dy) < .32) {
      const d = lidDistance(dx, dy)
      const edge = 1 - smooth(abs(dx), .097, .134)
      coat.lerp(rim, edge * (dy > 0 ? .86 : .55) * bell(d / .021))
      coat.multiplyScalar(1 - .31 * creases(dx, dy))
      coat.lerp(pearl, .11 * edge * bell((d - (dy > 0 ? .048 : .024)) / .018))
    }
    const smile = smooth(x, 9.31, 9.56) * (1 - smooth(x, 13.96, 14))
    return coat.lerp(lip, .56 * smile * bell((p.y - mouth(x)) / .024))
  }
}
