/**
 * Kalraith's featured space base: the Shard Crown (#542).
 *
 * Nine blades of black volcanic glass stand in a ring and lean outward with one shared sideways
 * sweep, like a splash frozen in the act. The tallest stand at the back and the shortest beside
 * the lookout, so the crown reads as broken open on one side from any bearing. Inside it: a
 * ground plaza round a small conservatory (the heart), a raised ring gallery reached by two arc
 * ramps, and one skybridge out through the gap to a lookout deck.
 *
 * The gallery, its ramps and their landings follow the Mire atrium's proven geometry. Blades
 * stand outside the gallery's outer rail and outside every ramp, and lean away from the lanes.
 */
import {
  type ArchPalette,
  type ArchPrimitive,
  type DeckSpec,
  type RampSpec,
  type SpaceBasePlan,
  archRng,
  buildLandingArcRampPoints,
  isClearOfDrivables,
  range,
} from './grammar'

/** Black glass, basalt decks and a rose seam, from Kalraith's obsidian provinces (#690). */
const SHARD_CROWN_PALETTE: Partial<ArchPalette> = {
  label: 'Kalraith Shard Crown',
  shell: '#4a4258',
  deck: '#8f8a9c',
  trim: '#16131f',
  glow: '#ff5a96',
  accent: '#c9783c',
  glass: '#9a8cff',
  mist: '#ffb0d0',
}

const BLADES = 9
const TAU = Math.PI * 2

function angleDist(a: number, b: number): number {
  return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)))
}

function distToSegment(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az
  const l2 = dx * dx + dz * dz
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2)) : 0
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz))
}

export function buildShardCrown(seed: number, base: ArchPalette): SpaceBasePlan {
  const palette: ArchPalette = { ...base, ...SHARD_CROWN_PALETTE }
  const next = archRng((seed | 0) ^ 0x5c4a7d21)
  const primitives: ArchPrimitive[] = []

  const plazaR = range(next, 24, 27)
  const galleryY = range(next, 7.4, 8.6)
  const outerR = plazaR + range(next, 6.5, 8.5)
  const innerR = outerR - range(next, 9.6, 10.8)
  const chirality = next() < 0.5 ? 1 : -1
  const baseYaw = range(next, 0, TAU)

  primitives.push({
    kind: 'plinth', x: 0, y: 0.35, z: 0,
    topRadius: plazaR + 2.5, bottomRadius: plazaR + 10.5, depth: 9.0, sides: 24,
  })
  primitives.push({
    kind: 'deck', x: 0, y: 0.35, z: 0, radius: plazaR, sides: 24, thickness: 0.7, glowRim: true,
  })

  // The lookout leaves through the open side of the crown. Both ramps climb the same way round,
  // half a turn apart, so neither crosses the other; the gap sits just short of the second landing,
  // which leaves the first ramp's toe and its approach a long way clear of the bridge.
  const gapA = baseYaw
  const rampArc = 1.2
  const joinA = [gapA - chirality * (Math.PI - 0.6), gapA + chirality * 0.6]
  const sweep = [chirality, chirality]
  const gallery: DeckSpec = {
    kind: 'deck', x: 0, y: galleryY, z: 0,
    radius: outerR, innerRadius: innerR,
    sides: 28, thickness: 1.15, columns: 8, glowRim: true,
    guardRails: true, railHeight: 1.05,
    railOpenings: [
      { angle: joinA[0] + sweep[0] * 0.06, halfArc: 0.34 },
      { angle: joinA[1] + sweep[1] * 0.06, halfArc: 0.34 },
      { angle: gapA, halfArc: 0.24 },
    ],
  }
  primitives.push(gallery)

  const rampR = outerR + 6.0
  for (let i = 0; i < 2; i++) {
    primitives.push({
      kind: 'ramp',
      points: buildLandingArcRampPoints({
        cx: 0, cz: 0,
        rStart: rampR + 6.0,
        rClear: outerR + 5.6,
        rLand: outerR - 0.6,
        yStart: 0.15,
        yEnd: galleryY + 0.02,
        aStart: joinA[i] + sweep[i] * rampArc,
        aEnd: joinA[i],
        steps: 18,
      }),
      halfWidth: 4.8, thickness: 0.9, curbHeight: 0.4, supportEvery: 4,
      glowRails: true, guardRails: true,
    })
  }

  // The lookout: a railed deck beyond the crown, level with the gallery.
  const lookoutR = range(next, 10.5, 12.0)
  const lookoutDist = outerR + lookoutR + range(next, 17, 20)
  const gx = Math.cos(gapA), gz = Math.sin(gapA)
  primitives.push({
    kind: 'skybridge',
    from: [gx * (outerR - 0.35), galleryY + 0.015, gz * (outerR - 0.35)],
    to: [gx * (lookoutDist - lookoutR + 0.35), galleryY + 0.015, gz * (lookoutDist - lookoutR + 0.35)],
    halfWidth: 4.6, thickness: 1.0, pylons: 2, guardRails: true, glowRails: true,
  })
  primitives.push({
    kind: 'deck', x: gx * lookoutDist, y: galleryY, z: gz * lookoutDist,
    radius: lookoutR, sides: 16, thickness: 1.15, columns: 5, glowRim: true,
    guardRails: true, railOpenings: [{ angle: gapA + Math.PI, halfArc: 0.44 }],
  })

  // The heart: a small sealed conservatory at the centre of the plaza.
  const heartR = range(next, 8.2, 9.4)
  primitives.push({
    kind: 'dome', x: 0, y: 0.45, z: 0, radius: heartR, subdivisions: 2, haloRing: true,
    biosphere: {
      seed: ((seed ^ 0x3d71) ^ Math.floor(next() * 0x7fffffff)) >>> 0,
      terraces: 2, ferns: 8, succulents: 12, blossoms: 9, butterflies: 16, mistColor: palette.mist,
    },
  })

  // Each ramp's toe leads out across open ground. Keep a district avenue's width clear along it.
  const exits = primitives
    .filter((p): p is RampSpec => p.kind === 'ramp')
    .map(p => {
      const [toe, up] = p.points
      const dx = toe[0] - up[0], dz = toe[2] - up[2]
      const l = Math.hypot(dx, dz) || 1
      return [toe[0], toe[2], toe[0] + dx / l * 40, toe[2] + dz / l * 40] as const
    })

  // Blades stand beyond the ramps' outer shoulders, from one side of the gap round to the other.
  const ringR = rampR + 6.0 + 4.8 + range(next, 5.5, 7.5)
  const gapHalf = 0.62
  const placed: [number, number][] = []
  let reach = lookoutDist + lookoutR + 3
  for (let i = 0; i < BLADES; i++) {
    const u = (i + 0.5) / BLADES
    const width = range(next, 7.0, 10.5)
    const depth = width * range(next, 0.30, 0.38)
    // Tallest opposite the gap, falling away to both sides of it.
    const back = Math.sin(u * Math.PI)
    const height = 30 + 40 * back ** 1.4 + range(next, -4, 6)
    const outward = Math.tan(range(next, 0.20, 0.27))
    const sideways = chirality * Math.tan(range(next, 0.17, 0.25))
    const want = gapA + gapHalf + u * (TAU - 2 * gapHalf) + range(next, -0.07, 0.07)
    const r = ringR + range(next, -1.5, 2.5)
    const clearance = width * 0.5 + 3.5
    let spot: { a: number; x: number; z: number } | undefined
    for (let k = 0; k <= 30 && !spot; k++) {
      for (const sign of k === 0 ? [1] : [1, -1]) {
        const a = want + sign * k * 0.045
        const x = Math.cos(a) * r, z = Math.sin(a) * r
        if (angleDist(a, gapA) >= gapHalf - 0.08 &&
          exits.every(([ax, az, bx, bz]) => distToSegment(x, z, ax, az, bx, bz) >= clearance + 5.8) &&
          placed.every(([px, pz]) => Math.hypot(x - px, z - pz) >= width + 4) &&
          isClearOfDrivables(x, z, clearance, primitives)) {
          spot = { a, x, z }
          break
        }
      }
    }
    if (!spot) continue
    placed.push([spot.x, spot.z])
    const ca = Math.cos(spot.a), sa = Math.sin(spot.a)
    primitives.push({
      kind: 'shard', x: spot.x, y: 0, z: spot.z, yaw: spot.a + sideways * 0.6,
      width, depth, height,
      leanX: height * (ca * outward - sa * sideways),
      leanZ: height * (sa * outward + ca * sideways),
    })
    reach = Math.max(reach, r + width * 0.5 + 2)
  }

  const entryA = joinA[0] + sweep[0] * rampArc
  return {
    archetype: 'shard-crown',
    title: 'E · Shard Crown',
    subtitle: 'Nine leaning blades of black glass round a ring gallery, a lookout and a conservatory heart',
    seed,
    palette,
    primitives,
    footprintRadius: Math.ceil(reach),
    scaleVehiclePose: {
      x: Math.cos(entryA + sweep[0] * 0.2) * (rampR + 15),
      y: 0,
      z: Math.sin(entryA + sweep[0] * 0.2) * (rampR + 15),
      yaw: -entryA - Math.PI * 0.5,
    },
  }
}
