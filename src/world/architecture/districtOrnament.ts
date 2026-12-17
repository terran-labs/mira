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
    case 'mire-spire-atrium':
      // Three leaning ribs cradle the light well like the upper lobes of a Mire fern.
      for (let i = 0; i < 3; i++) {
        const bearing = yaw + i * Math.PI * 2 / 3
        const dx = Math.cos(bearing), dz = Math.sin(bearing)
        out.push({
          kind: 'spire', x: x + dx * 5.5, y, z: z + dz * 5.5,
          baseRadius: 1.65, height: range(next, 23, 38), fins: 4, haloRings: 3,
          leanX: -dx * range(next, 4, 7), leanZ: -dz * range(next, 4, 7),
        })
      }
      break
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
      for (const sign of [-1, 1]) {
        const dx = Math.cos(yaw) * sign, dz = Math.sin(yaw) * sign
        out.push({
          kind: 'minaret', x: x + dx * 6.8, y, z: z + dz * 6.8,
          baseRadius: 1.15, height: range(next, 14, 22), flutes: 12, balconies: 2,
          haloRings: 3, finialHeight: 2.4,
        })
      }
      break
    case 'pavilion-hangar':
      out.push({
        kind: 'room', x, y, z, yaw, halfWidth: 5.2, length: 14, ceilingHeight: 6.5,
        portalHalfWidth: 4.7, portalHeight: 5.2, wallThickness: 0.7, skylight: true, ribCount: 8,
      })
      break
    case 'arrival-court':
    case 'star-pavilion-biosphere':
    case 'geodesic-overpass':
    case 'spiral-skydeck': {
      const radius = style === 'star-pavilion-biosphere' ? 10.8 : range(next, 8.1, 10.2)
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
