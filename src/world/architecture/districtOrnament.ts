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
    case 'spiral-skydeck':
      // Sweeping ribs cradle the light well while drivers circle the outside.
      for (let i = 0; i < 3; i++) {
        const bearing = yaw + i * Math.PI * 2 / 3
        out.push({
          kind: 'arch', x, y, z, yaw: bearing, halfSpan: 7.2,
          height: style === 'spiral-skydeck' ? 12 + i * 6 : range(next, 23, 34),
          thickness: 1.2, sweep: style === 'spiral-skydeck' ? 2.5 + i * 1.3 : 5.5,
          glowSpine: true,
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
    case 'arrival-court':
    case 'star-pavilion-biosphere':
    case 'geodesic-overpass': {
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
