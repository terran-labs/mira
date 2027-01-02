/**
 * The first great cave, placed by hand for world 255104 (#1999). `s` runs from the toe of its mouth in one sink to the toe of its
 * mouth in the other, heights are metres from `low`, the lowest ground on its roof.
 *
 * A gallery comes into the hall of water high up, on a ledge with the whole hall in view; a ramp leads down along the wall, and
 * the ledge's edge is a launch for the brave. Past the still pool the glass passage leads into the hall of fire, in the same way
 * high up. A lava tube climbs out to the other sink, and a side gallery passes a chamber close under the land.
 */
import { type DeepHall, type DeepLedge, type DeepNode, type DeepPlan, type DeepPool, type DeepWay, hallFloor, smoothWay, vaultPlan } from './deepPlan'

const way = (name: string, kind: DeepWay['kind'], corners: [s: number, t: number, y: number, half: number, height: number, bank?: number][], more: Partial<DeepWay> = {}, closed = false): DeepWay =>
  ({ name, kind, nodes: smoothWay(corners.map(([s, t, y, half, height, bank]): DeepNode => ({ s, t, y, half, height, bank })), 4, closed), ...more })

/** Half the width of the fast round in each hall, metres, and how steeply it leans, outside up. */
const ROUND_HALF = 4.5, LEAN = 0.12

/** A round lies on its hall's own floor and only leans: a height of its own stood as a bank beside it. Taken as a mean over this many corners to each side, it has no hump at the foot of a slope. */
const EVEN = 4
function layRounds(ways: readonly DeepWay[], halls: readonly DeepHall[]): void {
  for (const w of ways) if (w.kind === 'lane') {
    const n = w.nodes.length - 1, hall = halls.find(h => h.vaults.some(v => vaultPlan(v, w.nodes[0].s, w.nodes[0].t) < 0))
    if (!hall) continue
    const y = w.nodes.map(p => hallFloor(hall, p.s, p.t))
    w.nodes.forEach((p, i) => { let sum = 0; for (let k = -EVEN; k <= EVEN; k++) sum += y[((i + k) % n + n) % n]; p.y = sum / (2 * EVEN + 1) })
  }
}

export function deepSystem(part: 'water' | 'whole' = 'whole'): DeepPlan {
  const ways: DeepWay[] = [
    way('gallery', 'tube', [[0, 0, -40, 8, 11], [26, -1, -40.2, 8, 11], [50, -10, -41.4, 7, 10, 0.06], [72, -24, -43, 7, 10, -0.06], [88, -33, -44.7, 7.5, 10.5], [104, -36.5, -46, 8, 11]]),
    way('ramp of water', 'ramp', [[109, -43, -46.05, 5, 9], [113, -50, -46.2, 5, 9], [120, -56, -47.05, 5, 9], [134, -61, -48.9, 5, 9], [152, -65, -51.3, 5, 9], [172, -67.5, -53.8, 5, 9], [192, -67.5, -56.3, 5, 9], [212, -67, -58.7, 5, 9], [218, -67, -59, 5, 9]], { right: 13 }),
    way('door of the still pool', 'tube', [[138, -17, -56.5, 7, 10], [135, -6, -56.1, 7, 10], [133, 4, -56, 7, 10], [129, 15, -56, 7, 10], [126, 25, -56, 7, 10]]),
    way('round of water', 'lane', [
      [136.5, -33, 0, ROUND_HALF, 9, LEAN], [139.7, -45, 0, ROUND_HALF, 9, LEAN], [148.4, -52.6, 0, ROUND_HALF, 9, LEAN], [160, -55.2, 0, ROUND_HALF, 9, LEAN], [184, -56.6, 0, ROUND_HALF, 9, LEAN], [209, -56.5, 0, ROUND_HALF, 9, LEAN], [221, -53.4, 0, ROUND_HALF, 9, LEAN],
      [229.4, -44.7, 0, ROUND_HALF, 9, LEAN], [232.5, -33, 0, ROUND_HALF, 9, LEAN], [229.4, -21.3, 0, ROUND_HALF, 9, LEAN], [221, -12.6, 0, ROUND_HALF, 9, LEAN], [205, -8, 0, ROUND_HALF, 9, LEAN], [184, -7.5, 0, ROUND_HALF, 9, LEAN], [160, -9.5, 0, ROUND_HALF, 9, LEAN], [148.4, -12.6, 0, ROUND_HALF, 9, LEAN], [139.7, -21.3, 0, ROUND_HALF, 9, LEAN],
    ], { soft: 7 }, true),
  ]
  const ledges: DeepLedge[] = [{ name: 'ledge of water', s: 115, t: -37, long: 12, wide: 15, y: -46, lean: { run: 18, grade: 0.12 } }]
  const halls: DeepHall[] = [{
    name: 'hall of water', floor: -62,
    vaults: [
      { s: 177, t: -36, long: 60, wide: 38, base: -62, top: -19, square: 2.6 },
      { s: 134, t: -38, long: 30, wide: 32, base: -62, top: -25, square: 2.6 },
      { s: 214, t: -38, long: 24, wide: 29, base: -62, top: -16, square: 2.3 },
      { s: 214, t: -69, long: 21, wide: 17, base: -62, top: -39, square: 2.4 },
      // The still pool's own grotto, behind the hall's wall: no straight line leads from it to the shaft, so it stays dark for what glows there.
      { s: 124, t: 34, long: 19, wide: 15, base: -62, top: -40, square: 2.4 },
      { s: 196, t: -5, long: 20, wide: 15, base: -62, top: -36, square: 2.2 },
    ],
    levels: [
      { s: 108, t: -24, long: 20, wide: 50, y: -56, edge: 46 },
      { s: 126, t: 25, long: 25, wide: 27, y: -56, edge: 34 },
      { s: 217, t: -79, long: 18, wide: 13, y: -59, edge: 14 },
    ],
    columns: [{ s: 163, t: -22, radius: 3.7 }, { s: 199, t: -19.5, radius: 4.1 }, { s: 217, t: -79.5, radius: 3.1 }],
  }]
  const pools: DeepPool[] = [
    { name: 'pool under the fall', liquid: 'water', s: 199.5, t: -38, dirS: 1, dirT: 0, long: 26.5, wide: 14, surface: -62.3, depth: 6, beach: 0.17, bank: 0.9 },
    // Its beach looks past the column beside it, not at it.
    { name: 'side pool', liquid: 'water', s: 183, t: -25.5, dirS: 0.8, dirT: 0.6, long: 11, wide: 7, surface: -62.3, depth: 1.6, beach: 0.17, bank: 0.35 },
    { name: 'still pool', liquid: 'water', s: 131, t: 36, dirS: 1, dirT: 0, long: 9.5, wide: 7.5, surface: -56.3, depth: 2.4, beach: 0.2, bank: 0.5 },
  ]
  const falls: DeepPlan['falls'] = [{ name: 'the great fall', liquid: 'water', s: 224, t: -38, dirS: 0, dirT: 1, width: 10, lip: -23, foot: -62.3, shelves: [-55, -52, -49], sill: 4.2 }]
  // Shore on the sunny side of the deep pool, between it and the round.
  const gardens: DeepPlan['gardens'] = [{ name: 'sky garden', s: 215, t: -22, long: 8, wide: 3.5 }]
  const shafts: DeepPlan['shafts'] = [{ s: 213, t: -38, radius: 8, flare: 4, from: -24 }]
  // The hall of fire lies behind this wall: its heat comes through by the door to it, and at the foot of the ledge. One dyke shows a driver the way in.
  const fissures: DeepPlan['fissures'] = [
    { name: 'dyke of the gallery', along: 's', box: [10, -40, 96, 20], beyond: [0.47, 1, 11], line: [[14, -38, 0.5], [24, -37.2, 0.8], [38, -38.6, 0.9], [52, -38, 0.9], [66, -40.4, 0.8], [80, -41, 0.7], [92, -42.6, 0.4]] },
    { name: 'fissure of the door', along: 's', box: [140, -9, 212, 16], line: [[147, -57.5, 1.6], [156, -55, 1.5], [166, -55.5, 1.3], [176, -52, 1.1], [187, -51.5, 0.9], [198, -48.5, 0.6], [206, -47.5, 0.3]] },
    { name: 'its upper branch', along: 's', box: [150, -9, 182, 16], line: [[158, -55, 1.1], [163, -51, 0.9], [171, -48, 0.7], [177, -43.5, 0.3]] },
    { name: 'its lower branch', along: 's', box: [170, -9, 200, 16], line: [[176, -52, 1], [184, -56, 0.8], [193, -58, 0.4]] },
    { name: 'foot of the ledge', along: 't', box: [122, -54, 133, -20], line: [[-50, -55.5, 0.5], [-44, -54, 1], [-37, -55, 1.2], [-30, -52.5, 0.9], [-25, -50.5, 0.3]] },
  ]
  if (part === 'water') layRounds(ways, halls)
  if (part === 'water') return { ways, ledges, halls, pools, falls, shafts, gardens, fissures }

  ways.push(
    // Its last bend hides the fall and the magma: a driver sees their glow on the glass, and then, out on the ledge, all of it at once.
    way('glass passage', 'tube', [[134, 0, -56, 7, 10], [119, 6, -56, 7, 10, -0.06], [98, 11, -55.6, 6.5, 10.5, -0.08], [78, 22, -55, 6.5, 11, -0.12], [70, 41, -55, 6.5, 11, -0.14], [79, 59, -55.8, 6.5, 11, -0.12], [98, 67, -56.6, 6.5, 10.5, -0.06], [118, 65.5, -57.3, 6.5, 10.5], [130, 66, -57.7, 6.5, 10.5], [140, 72.5, -58, 6.5, 10.5], [150, 79, -58, 6.5, 10.5], [162, 81.5, -58, 7, 10.5]]),
    way('ramp of fire', 'ramp', [[158, 89, -58, 5, 9], [164, 97, -58, 5, 9], [178, 101.5, -60, 5, 9], [198, 103, -62.8, 5, 9], [219, 102.5, -65.6, 5, 9], [237, 97.5, -68.2, 5, 9], [249, 87, -70.4, 5, 9], [256.5, 76.5, -72, 5, 9]], { left: 13 }),
    way('round of fire', 'lane', [
      // Level where cars come down from the ledge: its lean there steered them into the magma.
      [181, 62, 0, ROUND_HALF, 9, -LEAN], [187, 75, 0, ROUND_HALF, 9], [200, 81.5, 0, ROUND_HALF, 9], [218, 83.5, 0, ROUND_HALF, 9], [235, 81, 0, ROUND_HALF, 9], [245, 73, 0, ROUND_HALF, 9, -LEAN],
      [250.5, 61, 0, ROUND_HALF, 9, -LEAN], [250, 47, 0, ROUND_HALF, 9, -LEAN], [244, 35.5, 0, ROUND_HALF, 9, -LEAN], [231, 30.5, 0, ROUND_HALF, 9, -LEAN], [213, 31.5, 0, ROUND_HALF, 9, -LEAN], [198, 38, 0, ROUND_HALF, 9, -LEAN], [186.5, 48, 0, ROUND_HALF, 9, -LEAN],
    ], { soft: 7 }, true),
    way('lava tube up', 'tube', [[248, 40, -72, 10.5, 12], [262, 40, -71.5, 11, 12.5], [275, 40, -70.1, 10.5, 12], [291, 40.5, -67.7, 7, 10], [316, 48, -64.1, 6.5, 9.5, -0.06], [342, 44, -60.3, 6.5, 9.5, -0.1], [366, 26, -56.1, 6.5, 9.5, -0.06], [387, 7, -52.1, 6.5, 9.5, 0.06], [408, 0, -48.9, 7, 10], [428, 0, -46.1, 8, 11], [450, 0, -46, 8, 11]]),
    way('root gallery', 'tube', [[224, -72, -59, 6.5, 9], [248, -76, -56.6, 6.5, 9, 0.06], [276, -73, -52.8, 6, 9, 0.06], [304, -62, -48.6, 6.5, 10], [322, -58, -46.6, 6.5, 10], [344, -42, -46.8, 6, 9, 0.06], [358, -18, -50.2, 6, 9, 0.06], [368, 6, -53.7, 6, 9], [374, 17, -54.5, 6, 9]]),
    way('door of the animals', 'tube', [[257, 64, -72, 3.2, 6], [268, 68, -72, 3.2, 6], [279, 70, -72, 3.2, 6]]),
  )
  ledges.push({ name: 'ledge of fire', s: 158, t: 80, long: 11, wide: 13, y: -58 })
  halls.push({
    name: 'hall of fire', floor: -72,
    vaults: [
      { s: 208, t: 65, long: 54, wide: 42, base: -72, top: -33, square: 2.6 },
      { s: 179, t: 68, long: 29, wide: 43, base: -72, top: -37, square: 2.6 },
      { s: 236, t: 62, long: 27, wide: 32, base: -72, top: -30, square: 2.3 },
      { s: 212, t: 100, long: 34, wide: 13, base: -72, top: -50, square: 2.3 },
    ],
    levels: [{ s: 158, t: 66, long: 14, wide: 50, y: -68.5, edge: 32 }],
    columns: [{ s: 195, t: 55, radius: 2.6 }],
  }, {
    name: 'chamber of roots', floor: -46.6, vaults: [{ s: 318, t: -58, long: 16, wide: 13, base: -46.6, top: -14, square: 2.3 }], levels: [], columns: [],
  }, {
    name: "animals' hall", floor: -72, vaults: [{ s: 286.5, t: 70, long: 10, wide: 8, base: -72, top: -65.5, square: 2.8 }], levels: [], columns: [],
  })
  pools.push({ name: 'magma pool', liquid: 'lava', s: 231, t: 53.4, dirS: 0, dirT: 1, long: 15, wide: 11, surface: -72.3, depth: 1.2, beach: 0.15, bank: 0.3 })
  falls.push({ name: 'the lava fall', liquid: 'lava', s: 239, t: 57, dirS: 0, dirT: 1, width: 7, lip: -40, foot: -72.3 })
  // Over the narrow end of the magma and on into the lava tube: a car too fast for the hall has the whole tube to slow down in.
  const spurs: DeepPlan['spurs'] = [{ name: 'magma jump', s: 226, t: 40, dirS: 1, dirT: 0, half: 3, lip: -69.8, rise: 2.2, grade: 0.22, even: 8, clear: 60, land: 45 }]
  layRounds(ways, halls)
  return { ways, ledges, halls, pools, falls, shafts, gardens, spurs, fissures, exit: 450 }
}
