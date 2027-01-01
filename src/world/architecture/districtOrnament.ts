import { range, type ArchPrimitive, type SpaceBasePlan } from './grammar'

export type DistrictStyle = SpaceBasePlan['archetype'] | 'arrival-court'

/** Frame a long avenue with a freestanding gate whose piers stand well beyond the paving. */
export function addAvenueGateway(
  out: ArchPrimitive[],
  style: DistrictStyle,
  from: readonly [number, number, number],
  to: readonly [number, number, number],
  halfWidth: number,
  ground?: (x: number, z: number) => number,
): void {
  const dx = to[0] - from[0], dz = to[2] - from[2]
  const run = Math.hypot(dx, dz)
  if (run < 38) return
  const x = from[0] + dx * 0.54, z = from[2] + dz * 0.54
  const halfSpan = halfWidth + 4.2
  const sideX = -dz * halfSpan / run, sideZ = dx * halfSpan / run
  const y = Math.max(ground?.(x, z) ?? 0, ground?.(x + sideX, z + sideZ) ?? 0,
    ground?.(x - sideX, z - sideZ) ?? 0)
  const mire = style === 'mire-spire-atrium'
  const alpine = style === 'spiral-skydeck' || style === 'arrival-court'
  out.push({
    kind: 'arch', x, y, z, yaw: Math.atan2(-dx, -dz), halfSpan,
    height: mire ? 24 : alpine ? 21 : 18,
    sweep: mire ? 8.7 : alpine ? 5.8 : 3.4,
    thickness: mire ? 1.25 : 1.05, terrainFooting: true, glowSpine: true,
  })
}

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
      for (const [turn, height, sweep, width] of [[-0.73, 30, 6.5, 9.3], [0.08, 50, 8.2, 8.8], [1.12, 39, 7.8, 9.5]]) {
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
      for (const [step, height, lean, rings] of [[-5.4, 30, -2.1, 2], [0, 53, 2.5, 4], [5.1, 39, 4.3, 3]]) {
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
        radius: 9.8, drumHeight: 5.8, domeHeight: range(next, 19, 23),
        ribs: 28, swell: 1.20, finialHeight: 5.8,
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
      if (plan.palette.id === 'moon') {
        out.push({
          kind: 'dome', x, y, z, radius: 8, subdivisions: 2, haloRing: true,
          biosphere: {
            seed: plan.seed ^ 0x208c, terraces: 2, ferns: 9, succulents: 8, blossoms: 7,
            butterflies: 16, mistColor: plan.palette.mist,
          },
        })
        break
      }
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
    case 'ares-railhead': {
      // The launch rail in miniature: three hoops in a row, stepping up over a greenhouse.
      const radius = 8.4
      for (const [step, height] of [[-3.3, 12.5], [0, 16], [3.3, 20.5]]) {
        out.push({
          kind: 'arch', x: x + Math.sin(yaw) * step, y, z: z + Math.cos(yaw) * step, yaw,
          halfSpan: radius + 1.1, height, thickness: 0.9, sweep: 1.4, glowSpine: true, arcSegments: 48,
        })
      }
      out.push({
        kind: 'dome', x, y, z, radius, subdivisions: 3, haloRing: true,
        biosphere: {
          seed: plan.seed ^ 0x6d417273, terraces: 2, ferns: 8, succulents: 16, blossoms: 9, butterflies: 14,
          mistColor: plan.palette.mist,
        },
      })
      break
    }
    case 'shard-crown': {
      // Three smaller blades lean away from a low conservatory, echoing the crown. They keep the
      // crown's slender proportion (about one in ten): at 4 m wide and 15 to 27 m tall they read
      // as sawn planks. The lean per metre of height is unchanged, so they are no nearer the road
      // at vehicle height, and the narrower foot stands on less ground.
      const radius = range(next, 7.6, 8.8)
      for (const [turn, height] of [[0.9, 26], [2.6, 34], [4.4, 22]]) {
        const a = yaw + turn + range(next, -0.2, 0.2)
        const ca = Math.cos(a), sa = Math.sin(a)
        const width = range(next, 2.4, 2.9)
        out.push({
          kind: 'shard', x: x + ca * (radius + 1.6), y, z: z + sa * (radius + 1.6), yaw: a,
          width, depth: width * 0.34, height,
          leanX: height * (ca * 0.2 - sa * 0.14), leanZ: height * (sa * 0.2 + ca * 0.14),
        })
      }
      out.push({
        kind: 'dome', x, y, z, radius, subdivisions: 2, haloRing: true,
        biosphere: {
          seed: plan.seed ^ Math.floor(next() * 0x7fffffff),
          terraces: 2, ferns: 8, succulents: 12, blossoms: 9, butterflies: 14,
          mistColor: plan.palette.mist,
        },
      })
      break
    }
    case 'arrival-court':
    case 'geodesic-overpass': {
      const radius = range(next, 8.1, 10.2)
      if (style === 'geodesic-overpass') {
        // The two observatory ribs clear the dome and leave the entire outer driving ring open.
        for (const [turn, height, sweep] of [[0.48, 23, 2.1], [1.46, 31, -2.4]]) {
          out.push({
            kind: 'arch', x, y, z, yaw: yaw + turn,
            halfSpan: radius + 0.9, height, thickness: 0.9, sweep, glowSpine: true,
          })
        }
      }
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
