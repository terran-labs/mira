/**
 * Tropic whale (#1089). The neutral shape measures 28 m from nose to tail
 * fork, the same two landmarks used to measure a whale shark. The fluke
 * tips sweep behind the fork. Stand and world supply their own sea batch.
 */
import * as THREE from 'three/webgpu'
import { tropicWhaleLength } from '../../../../../shared/faunaParams'
import { color, mix, randomStream, smooth, type Coat, type Paint } from '../../worldFauna/sculpt'
import { strokePhase, swimArm, swimBody, swimSpine, swimWave, type Fin } from '../swimBody'

const ADULT = 28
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
    [-14, .04, .026, .065], [-13.93, .04, .115, .32], [-13.6, .05, .212, .56],
    [-13.1, .07, .283, .64], [-12.43, .08, .344, .56], [-11.78, .07, .455, .47],
    [-11.1, .05, .59, .435], [-10, .02, .82, .53], [-8.8, .02, 1.07, .69],
    [-7.4, .07, 1.38, .955], [-6.2, .14, 1.71, 1.27], [-5.2, .18, 1.96, 1.53],
    [-4.1, .135, 2.135, 1.82], [-2.7, .07, 2.405, 2.15], [-1, .02, 2.665, 2.49],
    [.9, -.03, 2.895, 2.79], [2.55, -.075, 3.055, 2.985], [3.9, -.12, 3.135, 3.105],
    [4.8, -.136, 3.155, 3.15], [5.7, -.14, 3.151, 3.175], [6.58, -.14, 3.09, 3.16],
    [7.34, -.12, 3.07, 3.14], [8.12, -.016, 3.13, 3.12], [8.94, .158, 3.236, 3.09],
    [9.83, .346, 3.325, 3.015], [10.58, .445, 3.252, 2.903], [11.31, .436, 3.08, 2.743],
    [11.95, .36, 2.813, 2.527], [12.57, .204, 2.455, 2.24], [13.03, .015, 2.056, 1.94],
    [13.38, -.219, 1.604, 1.61], [13.62, -.425, 1.136, 1.254], [13.81, -.539, .789, .91],
    [13.95, -.575, .412, .483], [14, -.581, .083, .096],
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
  const body = swimSpine(root, [8.12, 7.34, 6.58, 5.7, 4, 2.2, .35, -1.5, -3.4, -5.3, -7.2, -9, -10.6, -11.8, -12.9], 3)
  const chest = body.spine[body.shoulder], stock = body.spine[body.spine.length - 1]
  const hands = [-1, 1].map(s => ({ s, ...swimArm(chest, 0, -1.19, s * 2.9, -2.9, -1.36, s * 3.21) }))
  const flukes = [-1, 1].map(s => ({ s, ...swimArm(stock, 0, .06, s * .48, -.28, -.17, s * 2.95) }))
  function pectoral({ s, arm, tip }: typeof hands[number]): Fin {
    return {
      from: 17, to: 21, angle: s * 1.94, spread: .29, arm, tip, paint: blade,
      sections: [
        [5.67, -1.23, s * 2.9, 1.68, .84], [5.54, -1.44, s * 3.37, 1.52, .57],
        [5.13, -1.76, s * 3.98, 1.42, .45], [4.48, -2.07, s * 4.72, 1.49, .37],
        [3.55, -2.38, s * 5.54, 1.64, .31], [2.42, -2.77, s * 6.31, 1.67, .27],
        [1.33, -3.19, s * 6.97, 1.57, .224], [.19, -3.53, s * 7.6, 1.26, .176],
        [-.82, -3.67, s * 8.06, .81, .127], [-1.47, -3.61, s * 8.31, .42, .079],
        [-1.82, -3.55, s * 8.43, 0, 0],
      ],
    }
  }
  function fluke({ s, arm, tip }: typeof flukes[number]): Fin {
    return {
      from: 1, to: 5, angle: s * Math.PI / 2, spread: .57, arm, tip, paint: blade,
      sections: [
        [-12.87, .06, s * .5, 1.05, .26], [-12.92, .05, s * .94, 1.31, .3],
        [-12.98, .025, s * 1.48, 1.405, .285], [-13.11, -.04, s * 2.32, 1.36, .247],
        [-13.32, -.095, s * 3.15, 1.245, .219], [-13.66, -.11, s * 4.03, 1.057, .181],
        [-14.13, -.035, s * 4.87, .814, .139], [-14.66, .15, s * 5.51, .55, .092],
        [-15.15, .4, s * 5.97, .28, .059], [-15.46, .59, s * 6.18, 0, 0],
      ],
    }
  }
  // No coat shader changes. The UV channels remain free for future markings.
  swimBody(ctx, body, sections(brow), mantle, [...hands.map(pectoral), ...flukes.map(fluke)], {
    detail: [ctx.mobile ? [32, 2, 13] : [36, 3, 16], [24, 1, 9], [12, 1, 5]],
  })

  return {
    root, length,
    pose(seconds: number, _visitor?: THREE.Vector3) {
      const beat = strokePhase(seconds, 1 / 7.2, offset)
      const cycle = strokePhase(seconds, 1 / 21.6, offset)
      const effort = .07 + .72 * smooth(Math.cos(cycle), -.65, .48)
      swimWave(body, beat, effort, 0, 0, 0, 0)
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
