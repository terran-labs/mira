import { range, type ArchPrimitive, type SpaceBasePlan } from './grammar'

export type DistrictStyle = SpaceBasePlan['archetype'] | 'arrival-court'

/** Build landmarks out of the turning lane; each satellite still has a full circuit around its centre. */
export function addDistrictLandmark(
  out: ArchPrimitive[],
  style: DistrictStyle,
  [x, y, z]: readonly [number, number, number],
  yaw: number,
  next: () => number,
  plan: SpaceBasePlan,
  verge = false,
): void {
  if (verge) {
    // The crescent ends in a broad turning court. Keep the centre open for a U-turn.
    const sx = x - Math.sin(yaw) * 10, sz = z + Math.cos(yaw) * 10
    if (style === 'oasis-colonnade-bridge') {
      out.push({
        kind: 'girih-rosette', x: sx, y: y + 0.01, z: sz,
        radius: 5.6, points: 12, orientation: 'horizontal', yaw, glowCenter: true,
      })
    } else {
      out.push({
        kind: 'girih-rosette', x, y: y + 0.01, z,
        radius: 5.0, points: 8, orientation: 'horizontal', yaw, glowCenter: true,
      })
    }
    return
  }

  switch (style) {
    case 'mire-spire-atrium': {
      // The three ribs fan out from the wetland conservatory, then lean toward the same light.
      const forward = yaw + range(next, -0.24, 0.24)
      for (const [turn, height, sweep, width] of [[-0.73, 23, 6.5, 9.3], [0.08, 38, 8.2, 8.8], [1.12, 30, 7.8, 9.5]]) {
        out.push({
          kind: 'arch', x, y, z, yaw: forward + turn, halfSpan: width,
          height: height * range(next, 0.94, 1.06), thickness: 1.05, sweep, glowSpine: true,
        })
      }
      out.push({
        kind: 'dome', x, y, z, radius: 6.8, subdivisions: 2, haloRing: true,
        biosphere: {
          seed: plan.seed ^ 0xf08e51, terraces: 3, ferns: 19, succulents: 4,
          blossoms: 11, butterflies: 20, mistColor: plan.palette.mist,
        },
      })
      break
    }
    case 'spiral-skydeck': {
      // Slim leaning masts make a silhouette legible against the alpine skyline.
      const bearing = yaw + 0.58
      const dx = Math.cos(bearing), dz = Math.sin(bearing)
      for (const [step, height, lean, rings] of [[-5.4, 23, -2.1, 2], [0, 37, 2.5, 4], [5.1, 29, 4.3, 3]]) {
        out.push({
          kind: 'spire', x: x + dx * step, y, z: z + dz * step,
          baseRadius: 1.45, height: height * range(next, 0.94, 1.06),
          fins: 4, haloRings: rings, leanX: dx * lean, leanZ: dz * lean,
        })
      }
      break
    }
    case 'celestial-onion-citadel':
      out.push({
        kind: 'onion-dome', x, y, z, yaw,
        radius: 9.8, drumHeight: 5.8, domeHeight: range(next, 14, 18),
        ribs: 28, swell: 1.20, finialHeight: 4.4,
        domeRole: 'shell', ribRole: 'accent', glowClerestory: true,
      })
      break
    case 'oasis-colonnade-bridge':
      out.push({ kind: 'oasis-pool', x, y: y + 0.015, z, radius: 7, sides: 12, fountain: true })
      for (const offset of [-2.8, 2.8]) {
        out.push({
          kind: 'ogee-arch', x: x + Math.cos(yaw) * offset, y, z: z + Math.sin(yaw) * offset,
          yaw, halfSpan: 7.6, height: range(next, 10, 13),
          frameWidth: 0.8, depth: 1.5, lantern: true, horseshoe: true,
        })
      }
      break
    case 'pavilion-hangar':
      out.push({
        kind: 'room', x, y, z, yaw, halfWidth: 5.2, length: 14, ceilingHeight: 6.5,
        portalHalfWidth: 4.7, portalHeight: 5.2, wallThickness: 0.7, skylight: true, ribCount: 8,
      })
      break
    case 'star-pavilion-biosphere': {
      // A broad star inlay surrounds a hot, dry conservatory on a stepped ceramic drum.
      out.push({
        kind: 'deck', x, y: y + 0.55, z, radius: 10.55, thickness: 0.62, sides: 32,
        glowRim: true, yaw,
      })
      out.push({
        kind: 'girih-rosette', x, y: y + 0.012, z, radius: 13.9, points: 12,
        orientation: 'horizontal', yaw: yaw + Math.PI / 12, glowCenter: false,
      })
      out.push({
        kind: 'dome', x, y: y + 0.55, z, radius: 10.45, subdivisions: 3, haloRing: true,
        biosphere: {
          seed: plan.seed ^ 0x57a6b1, terraces: 2, ferns: 6, succulents: 22,
          blossoms: 14, butterflies: 15, mistColor: plan.palette.mist,
        },
      })
      break
    }
    case 'arrival-court':
    case 'geodesic-overpass': {
      const radius = range(next, 8.1, 10.2)
      out.push({
        kind: 'dome', x, y, z, radius, subdivisions: 3, haloRing: true,
        biosphere: {
          seed: plan.seed ^ Math.floor(next() * 0x7fffffff),
          terraces: 3, ferns: 12, succulents: 10, blossoms: 10, butterflies: 18,
          mistColor: plan.palette.mist,
        },
      })
      break
    }
  }
}
