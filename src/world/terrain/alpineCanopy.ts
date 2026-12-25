import { ALPINE_VALLEY_START } from './alpineValley'
import { alpineTurnout } from './alpineTurnout'
import type { TerrainData } from './generate'
import { fbm, pperlin, smoothstep } from './noise'
import { distanceToPolylineCapped } from './raster'
import { PAD_VEGETATION_CLEAR, ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { sierraLaunchClear } from './forestLayout'
import { sierraBasinFrame } from './glacialBasinFrame'

export const ALPINE_CANOPY_SPACING = 7
/** Maximum crown radius including the renderer's horizontal variation. */
export const ALPINE_CROWN_RADIUS = 6

export function alpineCanopyLine(data: TerrainData): number {
  const summit = data.layout.summitHeight
  return Math.min(summit * 0.32, summit * data.settings.snowLine - 10)
}

export function alpineCanopyHabitat(sampler: HeightSampler, x: number, y: number, z: number, seed: number, line: number) {
  const { x: startX, z: startZ } = ALPINE_VALLEY_START
  const vicinity = smoothstep(620, 290, Math.hypot(x - startX * 0.4, z - startZ * 0.4))
  // A northwest wind leaves lee pockets below higher ground and exposes convex ribs.
  const upwind = sampler.heightAt(x - 30, z - 23)
  const downwind = sampler.heightAt(x + 30, z + 23)
  const lee = smoothstep(-5, 16, upwind - y + 0.3 * (downwind - y))
  const localLine = line * (0.76 + 0.24 * lee)
  const alpine = smoothstep(localLine * 0.54, localLine, y)
  const stand = smoothstep(-0.38, 0.26, fbm(x * 0.019, z * 0.019, seed, 3) + lee * 0.24)
  return {
    chance: vicinity * stand * (0.52 + 0.48 * lee) * (1 - smoothstep(0.35, 1, alpine)),
    stunted: alpine > 0.48 - 0.18 * (1 - lee),
    growth: (1 - alpine * 0.46) * (0.78 + 0.32 * lee),
  }
}

export function alpineCanopyRoadClearance(roadWidth: number, radius: number): number {
  return Math.max(ROAD_SHOULDER, roadWidth * 0.5) + 5 + radius
}

export function alpineCanopyClear(data: TerrainData, x: number, z: number, radius: number, sierra = false): boolean {
  const ascent = data.alpineAscent
  const turnBuffer = radius + 5
  if (ascent) {
    const { crest, branches } = ascent
    if (Math.hypot(x - crest.x, z - crest.z) < crest.turnRadius + turnBuffer) return false
    for (const { turnaround } of branches) {
      if (Math.hypot(x - turnaround.x, z - turnaround.z) < turnaround.turnRadius + turnBuffer) return false
    }
  }

  if (sierra) {
    // The launch strip in the world's basin frame (#762): the identity at revision 0, memoised per world.
    if (!sierraLaunchClear(x, z, radius, sierraBasinFrame(data))) return false
  } else {
    // Keep the raised turnout and its downhill approach open across the full feathered apron.
    const dz = z - alpineTurnout.z
    if (dz > -55 - radius && dz < 27 + radius) {
      const offset = x - alpineTurnout.x - Math.min(dz, 0) * 0.38
      if (offset > -29 - radius * 1.1 && offset < 24 + radius * 1.1) return false
    }

    // Leave a foreground opening from the arrival point toward the mountain.
    const sx = x - ALPINE_VALLEY_START.x, sz = z - ALPINE_VALLEY_START.z
    if (sx * sx + sz * sz < (PAD_VEGETATION_CLEAR + radius) ** 2) return false
    const ahead = -sx * 0.895 - sz * 0.446
    const across = Math.abs(sx * 0.446 - sz * 0.895)
    if (ahead > -12 - radius && ahead < 50 + radius && across < 9 + ahead * 0.12 + radius) return false
  }

  // RoadDist is sampled on the terrain grid. Check the actual centre lines as well so a
  // wide road, sharp turn or a candidate between samples gets the full shoulder and crown buffer.
  for (const road of data.roads) {
    const clear = alpineCanopyRoadClearance(road.width, radius)
    if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return false
  }
  return true
}

export interface AlpineForestFloor {
  shelter: number
  root: number
  meadow: number
  soil: number
  dry: number
  /** 0..1 under the crowns of a redwood grove (#1044), whose floor is needle litter and ferns. Absent: 0. */
  grove?: number
}

/** Terrain context at a coarse cover sample. Seeded patches break up slope and elevation bands. */
export function alpineFloorTerrain(
  sampler: HeightSampler, x: number, z: number, bareRock: number, normalY: number, treeLine: number,
  stand: number, rootShade: number, out: AlpineForestFloor,
): void {
  const { seed, size } = sampler.data
  const y = sampler.heightAt(x, z)
  const periods = Math.max(1, Math.round(size / 48))
  const px = x * periods / size, pz = z * periods / size
  const patch = pperlin(px, pz, seed + 721, periods, periods)
  const grain = pperlin(px * 3, pz * 3, seed + 722, periods * 3, periods * 3)
  const shoulders = (sampler.heightAt(x + 12, z) + sampler.heightAt(x - 12, z)
    + sampler.heightAt(x, z + 12) + sampler.heightAt(x, z - 12)) * 0.25
  const convex = smoothstep(0.1, 3.3, y - shoulders)
  const granite = smoothstep(0.48, 0.89, bareRock + patch * 0.14 + grain * 0.10)
  const scree = 1 - smoothstep(0.78, 0.96, normalY)
  const high = smoothstep(treeLine * 0.64, treeLine * 1.12, y)
  out.soil = (1 - granite) * (1 - 0.82 * scree) * (1 - 0.66 * high)
  out.shelter = stand
  out.root = rootShade
  out.meadow = (1 - stand) * smoothstep(-0.30, 0.20, patch + grain * 0.28)
  // Exposed ribs favor dry straw. Sheltered bowls stay cooler even at the same altitude.
  out.dry = smoothstep(-0.22, 0.65, patch * 0.44 + grain * 0.24 + convex * 0.48 + granite * 0.23 - stand * 0.6)
}
