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
  outward: new THREE.Vector3(.228, -.138, 1).normalize(),
}
// The globe's centre in the right half of the head. Mirror across the cheek.
const centre = new THREE.Vector3(eye.x, eye.y, eye.z).addScaledVector(eye.outward, -eye.inset)

function opening(dx: number) {
  return Math.max(.18, Math.max(0, 1 - (dx / .179) ** 2) ** .76)
}

function mouth(x: number) {
  return -.76 + .165 * (1 - smooth(x, 9.22, 14)) + .065 * (1 - smooth(x, 9.26, 10.48))
}

// Place samples on both rolls of the lip and against the cornea. Each row
// continues across the cheek, then fans back out onto the ordinary flank.
export function latitude(angle: number, around: number, x: number, y: number, height: number) {
  if (x < 8.05 || around < 20) return angle
  const sign = angle > PI ? -1 : 1
  const step = 2 * PI / around
  const theta = sign > 0 ? angle : 2 * PI - angle
  const near = around >= 48
  const row = near ? around / 2 - 8 : Math.round(.29 * around)
  const index = Math.round(theta / step)
  const d = index - row
  const latitudeOf = (h: number) => acos(clamp((h - y) / height, -.96, .96))
  const jaw = latitudeOf(mouth(x))
  const span = d < 0 ? jaw : PI - jaw
  const count = d < 0 ? row : around / 2 - row
  const tight = Math.min(near ? 2 : 1, count - 1)
  const edge = Math.min((near ? .076 : .045) / height, tight * span / count)
  const distance = abs(d) < tight ? edge * .26 * abs(d) : lerp(edge, span, (abs(d) - tight) / (count - tight))
  let target = jaw + Math.sign(d) * distance
  const dx = x - eye.x
  if (near && d < -2 && abs(dx) < 1.08) {
    const arc = opening(dx)
    const lo = -.121 * arc, hi = .119 * arc
    const lids = [
      -.224, lo - .066, lo - .028, lo - .008, lo + .012, 0,
      hi - .012, hi + .009, hi + .035, hi + .061, hi + .082, hi + .125, .342,
    ]
    const socket = d < -15 ? latitudeOf(eye.y + .342) * index / (row - 15)
      : latitudeOf(eye.y + lids[-d - 3])
    target = lerp(target, socket, 1 - smooth(abs(dx), .43, 1.08))
  }
  return sign * lerp(theta, target, smooth(x, 8.05, 9.14))
}

export function blinkWeight(x: number, y: number) {
  const dx = abs(x - eye.x)
  return (1 - smooth(dx, .197, .346)) * (1 - smooth(abs(y - eye.y), .15, .31))
}

// At the aperture the cheek tucks just behind the wet globe. Follow the
// globe for the rolled edge only, leaving the brow a much longer curve.
function socket(p: THREE.Vector3, dx: number, dy: number) {
  const d = abs(dy) - opening(dx) * (dy > 0 ? .119 : .121)
  const mound = .077 * bell(dx / .472) * bell((dy - .046) / .257)
  const brow = .037 * bell(dx / .37) * bell((dy - .204 + .43 * dx * dx) / .112)
  const fold = .018 * bell((d - .06) / .02) * bell(dx / .251)
  const base = abs(p.z) + mound + brow - fold
  const round = eye.radius ** 2 - (p.x - centre.x) ** 2 - (p.y - centre.y) ** 2
  const globe = centre.z + sqrt(Math.max(0, round))
  // Leave clearance over the entire ball, including below the bottom
  // fold when the lid follows a visitor. Round off the join to the cheek.
  const rim = globe + .031
  const blend = Math.max(0, .062 - abs(rim - base))
  const cheek = Math.max(rim, base) + blend * blend / (.062 * 4)
  const edge = -.027 + .051 * smooth(d, -.02, .014)
  const follow = (1 - smooth(d, .01, .061)) * (1 - smooth(abs(dx), .144, .195))
  const wrinkle = smooth(-dx, .135, .22) * (1 - smooth(-dx, .27, .51))
  const a = dy + .08 + .13 * dx
  const folds = bell(a / .021) + .74 * bell((a + .087) / .025)
  p.z = Math.sign(p.z) * (lerp(cheek, globe + edge, follow) - .013 * wrinkle * folds)
}

// Let the channels fan out over the throat and disappear behind the hands.
function pleat(x: number, top: number) {
  if (top > -.5 || x < -2 || x > 13.72) return 0
  const fade = smooth(x, -2, 4.3) * (1 - smooth(x, 12.7, 13.72)) * smooth(-top, .5, .82)
  return fade * cos(acos(-top) * (16 + 1.6 * smooth(x, 4, 11)))
}

export function contour(p: THREE.Vector3, top: number, side: number, level: number) {
  const ridge = (p.x + 6.24) / 1.04
  if (top > 0) p.y += .51 * top ** 17 * exp(-ridge * ridge)
  const fold = .059 * pleat(p.x, top)
  p.y -= top * fold
  p.z -= side * fold
  // Carry the muscle of the shoulder out onto the leading edge of the hand.
  const shoulder = bell((p.x - 5.74) / 1.65) * bell((p.y + .884) / .96)
  p.z += side * .225 * shoulder

  if (p.x < 8.5) return
  const dx = p.x - eye.x, dy = p.y - eye.y
  if (abs(dx) < 1.1 && abs(dy) < .84) socket(p, dx, dy)
  const d = p.y - mouth(p.x)
  const roll = .034 * bell((d + .066) / .065) + .018 * bell((d - .048) / .051)
  const crease = .019 * bell(d / .019)
  const smile = smooth(p.x, 9.25, 9.53) * (1 - smooth(p.x, 13.65, 14))
  const dimple = .025 * bell((p.x - 9.32) / .118) * bell(d / .079)
  p.z += side * (smile * (roll - (level ? 0 : crease)) - dimple)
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
    const grain = sin(x * 143 + 59 * z) * sin(y * 127 + phase + 43 * x)
    coat.multiplyScalar(1 + .072 * eddy + .044 * cloud + .036 * grain - .105 * pleat(x, top))

    // Pale healed tracks across the shoulder and behind the cheek.
    const scar = x - (3.6 + 1.7 * seed) - top * 1.4 + .14 * cos(top * 5)
    const healed = bell(scar / .19) + .6 * bell((scar + .46) / .14)
    const trace = bell((y - .27 - .36 * (x - 9.1) ** 2) / .064) * bell((x - 9.19) / .32)
    coat.lerp(pearl, (side > 0 ? .36 : .17) * healed * bell((top - .45) / .26) + .19 * trace)

    const dx = x - eye.x, dy = y - eye.y
    if (abs(dx) < .32 && abs(dy) < .27) {
      const d = abs(dy) - opening(dx) * (dy > 0 ? .119 : .121)
      const edge = 1 - smooth(abs(dx), .147, .219)
      coat.lerp(rim, edge * (.71 * bell(d / .024) + .21 * bell(dy / .012)))
      coat.multiplyScalar(1 - .19 * edge * bell((d - .061) / .022))
    }
    const smile = smooth(x, 9.31, 9.56) * (1 - smooth(x, 13.96, 14))
    return coat.lerp(lip, .82 * smile * bell((p.y - mouth(x)) / .012))
  }
}
