/**
 * Tropic whale (#1089). The neutral shape measures 28 m from nose to tail
 * fork, the same two landmarks used to measure a whale shark. The fluke
 * tips sweep behind the fork. Stand and world supply their own sea batch.
 */
import * as THREE from 'three/webgpu'
import { tropicWhaleLength } from '../../../../../shared/faunaParams'
import { color, mix, randomStream, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { strokePhase, swimArm, swimBody, swimSpine, swimWave, type Fin } from '../swimBody'
import { whaleFace } from './tropicWhaleFace'

const ADULT = 28, CROWN = 9.83
// Spread the bend over a long nape. The first link and the skull stay
// aligned so the eye and jaw travel with the cheek, even at full rise.
const NECK = [0, .15, .215, .24, .23, .165]
const slate = color(0x233e56), blue = color(0x52798a), ivory = color(0xf4e3c5)
const lip = color(0x24212b), pearl = color(0xb8c9c7)
const { PI, abs, cos, exp } = Math
const { lerp } = THREE.MathUtils

function mouth(x: number) {
  return -.76 + .115 * (1 - smooth(x, 9.3, 14)) + .101 * (1 - smooth(x, 9.26, 9.99))
}

// Keep a pair of samples close to either side of the lip. Their spacing is
// in metres over the cheek and shrinks with the last few rings at the nose.
function latitude(angle: number, around: number, x: number, y: number, height: number) {
  if (x < 8.3 || around < 20) return angle
  const sign = angle > PI ? -1 : 1
  const step = 2 * PI / around
  const theta = sign > 0 ? angle : 2 * PI - angle
  const centre = Math.round(.285 * around)
  const delta = Math.round(theta / step) - centre
  const jaw = Math.acos(THREE.MathUtils.clamp((mouth(x) - y) / height, -.8, .8))
  const span = delta < 0 ? jaw : PI - jaw
  const count = delta < 0 ? centre : around / 2 - centre
  const edge = Math.min(.053 / height, span / count)
  const distance = delta === 0 ? 0 : lerp(edge, span, (abs(delta) - 1) / (count - 1))
  return sign * lerp(theta, jaw + Math.sign(delta) * distance, smooth(x, 8.3, 9.23))
}

// Fluted throat. The folds spread as the throat broadens, turn gently
// outwards over the chest and disappear before the leading edge of each hand.
function pleat(x: number, top: number) {
  if (top > -.54 || x < 1 || x > 13.65) return 0
  const fade = smooth(x, 1, 6.8) * (1 - smooth(x, 12.4, 13.65)) * smooth(-top, .54, .88)
  const angle = Math.acos(-top)
  return fade * (.5 + .5 * cos(angle * (21 + 2.4 * smooth(x, 4, 11)))) ** 2
}

function contour(p: THREE.Vector3, top: number, side: number, level: number) {
  // A rounded dorsal knuckle, continuous with the low ridge behind it.
  const ridge = (p.x + 6.24) / 1.04
  if (top > 0) p.y += .51 * top ** 17 * exp(-ridge * ridge)
  const fold = .041 * pleat(p.x, top)
  p.y -= top * fold
  p.z -= side * fold
  if (level !== 0) return
  const crease = smooth(p.x, 9.14, 9.54) * (1 - smooth(abs(p.y - mouth(p.x)), 0, .071))
  p.z *= 1 - .012 * crease
}

function skin(seed: number): Paint {
  const scar = 2.8 + 2.7 * seed
  return (p, top, side) => {
    const chine = mix(blue, slate, smooth(top, -.27, .84))
    const throat = smooth(p.x, 5, 12)
    const coat = mix(ivory, chine, smooth(top, -.69 + .27 * throat, -.34 + .25 * throat))
    coat.multiplyScalar(1 - .13 * pleat(p.x, top))
    const seam = abs(p.y - mouth(p.x))
    const smile = smooth(p.x, 9.16, 9.51) * (1 - smooth(seam, .008, .058))
    const trace = abs(p.x - scar - top * 1.4 + .14 * cos(top * 5))
    if (side > 0) coat.lerp(pearl, .42 * (1 - smooth(trace, 0, .29)) * smooth(top, .13, .35) * (1 - smooth(top, .52, .78)))
    return coat.lerp(lip, .94 * smile)
  }
}

const blade: Paint = (_, top) => mix(ivory, slate, smooth(top, -.84, .07))

function tailMark(phase: number): Paint {
  return (_, top, forward, reach) => {
    const fan = .32 * cos(reach * 13 + phase) + .12 * cos(reach * 31 + 2 * phase)
    const margin = smooth(reach, .1, .4) * (1 - smooth(reach, .78, .99))
    const pale = margin * smooth(-top, .07, .56) * smooth(forward + fan, -.85, -.36)
    return mix(slate, ivory, pale)
  }
}

function sections(brow: number): Parameters<typeof swimBody>[2] {
  // Tail stock, waist, chest, then the high forehead above a lower jaw.
  const rows: Parameters<typeof swimBody>[2] = [
    [-14, .02, .025, .034], [-13.96, .02, .099, .14], [-13.6, .035, .21, .38],
    [-13.1, .06, .274, .54], [-12.43, .07, .339, .53], [-11.78, .07, .438, .473],
    [-11.1, .054, .56, .447], [-10, .032, .733, .55], [-8.8, .024, .952, .713],
    [-7.4, .058, 1.264, .963], [-6.2, .094, 1.561, 1.27], [-5.2, .103, 1.785, 1.53],
    [-4.1, .077, 2.01, 1.82], [-2.7, .025, 2.265, 2.15], [-1, -.041, 2.483, 2.49],
    [.9, -.076, 2.609, 2.79], [2.55, -.078, 2.674, 2.985], [3.9, -.069, 2.719, 3.105],
    [4.8, -.063, 2.733, 3.15], [5.7, -.058, 2.654, 3.178], [6.58, -.052, 2.468, 3.146],
    [7.34, -.035, 2.369, 3.045], [8.12, .009, 2.298, 2.89], [8.94, .063, 2.327, 2.67],
    [CROWN, .133, 2.397, 2.46], [10.45, .126, 2.366, 2.355], [11.04, .039, 2.164, 2.277],
    [11.57, -.151, 1.88, 2.18], [11.94, -.335, 1.654, 2.074], [12.18, -.461, 1.476, 1.968],
    [12.38, -.534, 1.344, 1.856], [12.62, -.581, 1.21, 1.736], [13.02, -.604, 1.087, 1.513],
    [13.42, -.634, .98, 1.19], [13.73, -.683, .764, .836], [13.94, -.748, .394, .401],
    [14, -.76, .047, .077],
  ]
  // Vary the arch of the forehead without lifting the jaw with it.
  for (const row of rows) {
    const lift = brow * smooth(row[0], 7.34, 10.2) * (1 - smooth(row[0], 10.58, 13.38))
    row[1] += lift / 2
    row[2] += lift / 2
  }
  return rows
}

export function buildTropicWhale(ctx: Coat, seed = 1089) {
  const root = new THREE.Group()
  root.name = 'Tropic whale'
  const length = tropicWhaleLength.value
  root.scale.setScalar(length / ADULT)
  const random = randomStream(seed)
  const brow = (random() - .5) * .42
  const offset = random()
  const body = swimSpine(root, [
    9.1, 8.25, 7.4, 6.55, 5.7, 4.85, 4, 2.2, .35, -1.5, -3.4, -5.3, -7.2, -9, -10.6, -11.8, -12.9,
  ], NECK.length)
  const chest = body.spine[4], stock = body.spine[body.spine.length - 1]
  const hands = [-1, 1].map(s => ({ s, ...swimArm(chest, 0, -1.01, s * 2.9, -3.67, -2.26, s * 3.68) }))
  const flukes = [-1, 1].map(s => ({ s, ...swimArm(stock, 0, .06, s * .46, -.32, -.17, s * 2.42) }))
  function pectoral({ s, arm, tip }: typeof hands[number]): Fin {
    return {
      from: 17, to: 21, angle: s * 1.94, spread: .252, arm, tip, paint: blade,
      sections: [
        [5.67, -1.012, s * 2.9, 1.68, .746], [5.54, -1.214, s * 3.37, 1.52, .553],
        [5.13, -1.585, s * 3.98, 1.419, .429], [4.48, -2.065, s * 4.72, 1.492, .381],
        [3.55, -2.606, s * 5.54, 1.56, .319], [2.4, -3.106, s * 6.31, 1.36, .244],
        [1.65, -3.403, s * 6.77, 1.14, .191], [.91, -3.786, s * 7.19, 1.195, .207],
        [.19, -4.2, s * 7.6, 1.164, .177], [-.62, -4.464, s * 8.06, .774, .131],
        [-1.235, -4.478, s * 8.31, .418, .076], [-1.61, -4.437, s * 8.43, 0, 0],
      ],
    }
  }
  function fluke({ s, arm, tip }: typeof flukes[number]): Fin {
    const nick = .06 + .17 * random()
    return {
      from: 1, to: 6, angle: s * Math.PI / 2, spread: .214, arm, tip, paint: tailMark(random() * 2 * PI),
      sections: [
        [-12.55, .06, s * .42, 1.45, .153], [-12.813, .045, s * .859, 1.528, .238],
        [-13.12, .025, s * 1.35, 1.746, .277], [-13.236, -.04, s * 2.1, 1.585, .245],
        [-13.219, -.095, s * 2.88, 1.217, .216], [-13.296 + nick, -.107, s * 3.24, 1.087 - nick, .201],
        [-13.47, -.11, s * 3.62, .958, .174],
        [-13.96, -.035, s * 4.29, .771, .14], [-14.59, .139, s * 4.86, .483, .098],
        [-15.075, .318, s * 5.223, .249, .06], [-15.38, .412, s * 5.4, 0, 0],
      ],
    }
  }
  // The coat's UV channels stay free for future markings.
  const profile = sections(brow)
  swimBody(ctx, body, profile, skin(random()), [...hands.map(pectoral), ...flukes.map(fluke)], {
    latitude, contour,
    detail: [ctx.mobile ? [44, 2, 16] : [60, 3, 20], [28, 1, 9], [12, 1, 5]],
  })

  const forehead = profile.find(row => row[0] === CROWN)!
  const look = whaleFace(ctx, root, body.spine[0], body.stations[0], forehead, offset)

  return {
    root, length,
    pose(seconds: number, visitor?: THREE.Vector3, rise = 0) {
      const up = smooth(rise, 0, 1)
      const beat = strokePhase(seconds, 1 / 7.2, offset)
      const cycle = strokePhase(seconds, 1 / 21.6, offset)
      const cruise = .07 + .72 * smooth(Math.cos(cycle), -.65, .48)
      const effort = THREE.MathUtils.lerp(cruise, .22, up)
      swimWave(body, beat, effort, 0, 0, 0, 0)
      for (let i = 0; i < body.shoulder; i++)
        body.spine[i].rotation.z += NECK[i] * THREE.MathUtils.degToRad(52) * up
      // A turn takes about three seconds to travel from the brow to the flukes.
      const turn = strokePhase(seconds, 1 / 24, offset)
      const yaw = (i: number) => .22 * Math.sin(turn - .039 * (body.stations[0] - body.stations[i]))
      for (let i = 0; i < body.spine.length; i++) {
        if (i === body.shoulder) continue
        body.spine[i].rotation.y = yaw(i) - yaw(i < body.shoulder ? i + 1 : i - 1)
      }
      look(seconds, visitor, up)
      for (const { s, arm, tip } of hands) {
        arm.rotation.x = s * .16 * Math.sin(cycle + s * .56)
        tip.rotation.x = s * .24 * Math.sin(cycle + s * .56 - .75)
      }
      for (const { s, tip } of flukes) tip.rotation.x = s * .18 * effort * Math.sin(beat - 4.2)
    },
  }
}
