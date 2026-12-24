/**
 * Tropic whale (#1089). The neutral shape measures 28 m from nose to tail
 * fork, the same two landmarks used to measure a whale shark. The fluke
 * tips sweep behind the fork. Stand and world supply their own sea batch.
 */
import * as THREE from 'three/webgpu'
import { tropicWhaleLength } from '../../../../../shared/faunaParams'
import { color, joint, mix, randomStream, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { strokePhase, swimArm, swimBody, swimSpine, swimWave, type Fin } from '../swimBody'

const ADULT = 28
// Spread the bend over a long nape. The first link and the skull stay
// aligned so the eye and jaw travel with the cheek, even at full rise.
const NECK = [0, .15, .215, .24, .23, .165]
const slate = color(0x213b53), blue = color(0x52798a), ivory = color(0xf4e3c5)
const mantle: Paint = (p, top) => {
  const chine = mix(blue, slate, smooth(top, -.27, .84))
  const throat = smooth(p.x, 5, 12)
  return mix(ivory, chine, smooth(top, -.69 + .27 * throat, -.34 + .25 * throat))
}
const blade: Paint = (_, top) => mix(ivory, slate, smooth(top, -.84, .07))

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
    [7.34, -.047, 2.256, 3.045], [8.12, -.008, 2.135, 2.89], [8.94, .088, 2.216, 2.67],
    [9.83, .175, 2.353, 2.46], [10.45, .202, 2.395, 2.355], [11.04, .146, 2.302, 2.277],
    [11.57, .018, 2.072, 2.18], [11.94, -.214, 1.77, 2.074], [12.18, -.518, 1.376, 1.968],
    [12.38, -.752, 1.066, 1.856], [12.62, -.808, .957, 1.736], [13.02, -.742, .91, 1.513],
    [13.42, -.681, .804, 1.19], [13.73, -.68, .652, .836], [13.94, -.68, .344, .401],
    [14, -.68, .047, .077],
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
  joint(body.spine[0], 'Eye', 9.45 - body.stations[0], -.39, -2.51)
  const chest = body.spine[4], stock = body.spine[body.spine.length - 1]
  const hands = [-1, 1].map(s => ({ s, ...swimArm(chest, 0, -1.01, s * 2.9, -3.67, -2.26, s * 3.68) }))
  const flukes = [-1, 1].map(s => ({ s, ...swimArm(stock, 0, .06, s * .46, -.32, -.17, s * 2.42) }))
  function pectoral({ s, arm, tip }: typeof hands[number]): Fin {
    return {
      from: 17, to: 21, angle: s * 1.94, spread: .29, arm, tip, paint: blade,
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
    return {
      from: 1, to: 5, angle: s * Math.PI / 2, spread: .57, arm, tip, paint: blade,
      sections: [
        [-12.87, .06, s * .42, 1.05, .245], [-13.202, .045, s * .96, 1.6, .301],
        [-13.227, .025, s * 1.46, 1.746, .277], [-13.236, -.04, s * 2.1, 1.585, .245],
        [-13.219, -.095, s * 2.88, 1.217, .216], [-13.47, -.11, s * 3.62, .958, .174],
        [-13.96, -.035, s * 4.29, .771, .14], [-14.59, .139, s * 4.86, .483, .098],
        [-15.075, .318, s * 5.223, .249, .06], [-15.38, .412, s * 5.4, 0, 0],
      ],
    }
  }
  const ridge: Fin = {
    from: 9, to: 11, angle: 0, spread: .19, paint: () => slate.clone(),
    sections: [
      [-6.25, 1.62, 0, 1.04, .251], [-6.06, 1.895, 0, .746, .145],
      [-6.135, 2.038, 0, .466, .099], [-6.28, 2.164, 0, .228, .067],
      [-6.392, 2.21, 0, 0, 0],
    ],
  }
  // No coat shader changes. The UV channels remain free for future markings.
  swimBody(ctx, body, sections(brow), mantle, [...hands.map(pectoral), ...flukes.map(fluke), ridge], {
    detail: [ctx.mobile ? [32, 2, 13] : [36, 3, 15], [24, 1, 9], [12, 1, 5]],
  })

  return {
    root, length,
    pose(seconds: number, _visitor?: THREE.Vector3, rise = 0) {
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
      for (const { s, arm, tip } of hands) {
        arm.rotation.x = s * .16 * Math.sin(cycle + s * .56)
        tip.rotation.x = s * .24 * Math.sin(cycle + s * .56 - .75)
      }
      for (const { s, tip } of flukes) tip.rotation.x = s * .18 * effort * Math.sin(beat - 4.2)
    },
  }
}
