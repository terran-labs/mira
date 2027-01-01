/**
 * Trade Wind Harbour, Tropic's own base (#542): a dry beach court, and a crescent causeway that
 * leaves the sand on one side of it, swings out over the lagoon and comes back on the other.
 *
 * Local frame: the court is the origin and +x points out to sea. Everything that touches the
 * ground (court, ramp toes, approach lanes) lies at x <= TOE_X; everything beyond is raised.
 */
import {
  DOME_LANE, archRng, paletteForLook, range,
  type ArchPrimitive, type BiosphereSpec, type RampSpec, type SpaceBasePlan,
} from './grammar'

export const HARBOUR_COURT_RADIUS = 20
/** Radius (m) of the level ground graded under the court. */
export const HARBOUR_PAD_RADIUS = 22
/** Where both ramps meet the sand. */
const TOE_X = 5
const DECK_Y = 7.5
const HALF_WIDTH = 4.8

type Point = [number, number, number]

/** The crescent's radius (m) before its size is scaled to the beach. */
export const HARBOUR_RADIUS = 60

export function buildTropicHarbour(seed: number, scale = 1): SpaceBasePlan {
  const next = archRng(seed ^ 0x7a1de)
  const palette = paletteForLook(3)
  const r = HARBOUR_RADIUS * scale * range(next, 0.96, 1.04)
  // The crescent is a half circle about (r, 0), joined to the beach by two straight climbs.
  const at = (angle: number, radius: number, y: number): Point =>
    [r + Math.cos(angle) * radius, y, Math.sin(angle) * radius]
  const garden = (salt: number, radius: number): BiosphereSpec => ({
    seed: (seed ^ salt) >>> 0, terraces: 3, ferns: Math.round(radius * 1.6), succulents: 7,
    blossoms: Math.round(radius * 1.2), butterflies: Math.round(radius * 2), mistColor: palette.mist,
  })
  const primitives: ArchPrimitive[] = [
    {
      kind: 'plinth', x: 0, y: 0.35, z: 0, sides: 32, depth: 7,
      topRadius: HARBOUR_COURT_RADIUS + 1.5, bottomRadius: HARBOUR_COURT_RADIUS + 5,
    },
    { kind: 'deck', x: 0, y: 0.35, z: 0, radius: HARBOUR_COURT_RADIUS, sides: 32, thickness: 0.65, glowRim: true },
  ]

  // Both roads end level on the head of the crescent, the point farthest out to sea.
  const headR = 14
  const headX = 2 * r
  const landAngle = 2 * Math.asin((headR - 0.8) / (2 * r))
  const podSide = next() < 0.5 ? -1 : 1
  const podAngle = podSide * range(next, 0.76, 0.86)
  const podDome = range(next, 6.6, 7.4), podR = podDome + 5
  const podDistance = r + HALF_WIDTH + 9 + podR
  for (const side of [-1, 1]) {
    const points: Point[] = []
    const climb = 10
    for (let i = 0; i < climb; i++) {
      const t = i / climb
      // Level off before the bend so its inside shoulder never folds on a slope.
      const u = Math.min(1, t / 0.9)
      const smooth = u * u * (3 - 2 * u)
      points.push([TOE_X + (r - TOE_X) * t, 0.15 + (DECK_Y - 0.15) * (0.7 * u + 0.3 * smooth), side * r])
    }
    const steps = Math.ceil(r * (Math.PI / 2 - landAngle) / 5)
    for (let i = 0; i <= steps; i++) {
      points.push(at(side * (Math.PI / 2 + (landAngle - Math.PI / 2) * i / steps), r, DECK_Y))
    }
    const mouth = at(podAngle, r + HALF_WIDTH - 0.1, 0)
    const road: RampSpec = {
      kind: 'ramp', points, halfWidth: HALF_WIDTH, thickness: 1, curbHeight: 0.4, supportEvery: 4,
      glowRails: true, guardRails: true,
      ...(side === podSide ? { railGaps: [{ x: mouth[0], z: mouth[2], radius: 6.8 }] } : {}),
    }
    primitives.push(road)
  }
  const arrive = at(landAngle, r, 0)
  const arriveAngle = Math.atan2(arrive[2], arrive[0] - headX)
  primitives.push({
    kind: 'deck', x: headX, y: DECK_Y, z: 0, radius: headR, sides: 28, thickness: 1.1, columns: 6,
    guardRails: true, glowRim: true,
    railOpenings: [
      { angle: arriveAngle, halfArc: 0.44 }, { angle: -arriveAngle, halfArc: 0.44 },
      { angle: Math.PI, halfArc: 0.40 },
    ],
  })

  // The garden dome stands in the middle of the lagoon, reached from the head.
  const domeR = 10, gardenR = domeR + 5
  primitives.push(
    {
      kind: 'skybridge', from: [headX - headR + 0.35, DECK_Y + 0.015, 0], to: [r + gardenR - 0.35, DECK_Y + 0.015, 0],
      halfWidth: 4.5, thickness: 1, pylons: r > 48 ? 1 : 0, guardRails: true, glowRails: true,
    },
    {
      kind: 'deck', x: r, y: DECK_Y, z: 0, radius: gardenR, sides: 28, thickness: 1.1, columns: 6,
      guardRails: true, glowRim: true, railOpenings: [{ angle: 0, halfArc: 0.42 }],
    },
    { kind: 'dome', x: r, y: DECK_Y + 0.1, z: 0, radius: gardenR - DOME_LANE, subdivisions: 3, haloRing: true, biosphere: garden(0x3a11, domeR) },
  )

  // A smaller dome hangs off the outside of one arm.
  const pod = at(podAngle, podDistance, DECK_Y)
  primitives.push(
    {
      kind: 'skybridge', from: at(podAngle, r + HALF_WIDTH - 0.6, DECK_Y + 0.015),
      to: at(podAngle, podDistance - podR + 0.35, DECK_Y + 0.015),
      halfWidth: 4.5, thickness: 1, pylons: 0, guardRails: true, glowRails: true,
    },
    {
      kind: 'deck', x: pod[0], y: DECK_Y, z: pod[2], radius: podR, sides: 24, thickness: 1.1, columns: 5,
      guardRails: true, glowRim: true, railOpenings: [{ angle: podAngle + Math.PI, halfArc: 0.46 }],
    },
    { kind: 'dome', x: pod[0], y: DECK_Y + 0.1, z: pod[2], radius: podR - DOME_LANE, subdivisions: 2, haloRing: true, biosphere: garden(0x6b2f, podDome) },
  )

  // Three sails on the arm away from the small dome, tallest at the head. They share one
  // wind, and shrink with the crescent so a small ring is not crowded.
  const wind = -podSide * range(next, 1.86, 1.98)
  for (const [turn, fullHeight, fullReach] of [[0.45, 72, 27], [0.86, 54, 21], [1.23, 40, 16]]) {
    const height = fullHeight * scale, reach = fullReach * scale
    const foot = at(-podSide * turn, r + HALF_WIDTH + 6, 0)
    primitives.push({
      kind: 'sail', x: foot[0], y: 0, z: foot[2], heading: wind, height, reach,
      mastRadius: height * 0.019, foot: DECK_Y + 7, belly: reach * 0.2, rake: height * 0.11,
    })
  }

  return {
    archetype: 'tropic-harbour',
    title: 'Trade Wind Harbour',
    subtitle: 'Three sails over a lagoon, a beach court and a crescent causeway',
    seed, palette, primitives,
    // The small dome's deck reaches farther from the court than the head of the crescent does.
    footprintRadius: Math.ceil(Math.max(headX + headR + 4, Math.hypot(pod[0], pod[2]) + podR)),
    scaleVehiclePose: { x: -HARBOUR_COURT_RADIUS - 10, y: 0, z: 0, yaw: Math.PI / 2 },
  }
}
