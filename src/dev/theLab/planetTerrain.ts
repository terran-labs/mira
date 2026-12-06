import {
  generateTerrain,
  shapePass,
  SPAWN_LEVEL,
  SPAWN_FLAT_RADIUS,
  type TerrainData,
} from '../../world/terrain/generate'
import { lavaPass, lavaSurfaceAt } from '../../world/terrain/lava'
import { smoothstep } from '../../world/terrain/noise'
import { roadsPass } from '../../world/terrain/roads'
import type { TerrainSettings } from '../../world/terrain/settings'
import { makeSculpture, type Archetype, type Sculpture } from './volcanoArchetypes'

export interface Study extends Sculpture {
  kind: Archetype | 'stock'
  seed: number
  roads: boolean
  settings: TerrainSettings
}

/** Keep the actual recipe's island and the arrival pad. Replace only the central massif
 * before the road pass samples and grades its route. The baseline uses the game's passes. */
export function studyTerrain(base: TerrainData, study: Study) {
  const data = {
    ...base,
    layout: { ...base.layout },
    heights: base.heights.slice(),
    volcanic: base.volcanic.slice(),
    roadDist: base.roadDist.slice(),
    roads: [],
    lava: { lake: null, rivers: [], pools: [] },
  } as TerrainData
  const { size, resolution: n, cell } = data
  const vent = data.layout.volcano
  const sculpt = study.kind === 'stock' ? null : makeSculpture(study.kind, study.seed, study)
  const molten = new Float32Array(n * n)
  const liquid = new Float32Array(n * n)
  if (sculpt) {
    const radius = Math.min(vent.radius * 1.3, data.layout.islandRadius * 0.82)
    for (let iz = 0; iz < n; iz++)
      for (let ix = 0; ix < n; ix++) {
        const x = ix * cell - size / 2,
          z = iz * cell - size / 2
        const u = (x - vent.x) / radius,
          v = (z - vent.z) / radius
        const r = Math.hypot(u, v)
        if (r >= 1.46) continue
        let mix = smoothstep(1.46, 1.05, r)
        for (const pad of data.layout.spawns)
          mix *= smoothstep(SPAWN_FLAT_RADIUS, 82, Math.hypot(x - pad.x, z - pad.z))
        const sample = sculpt(u, v),
          i = iz * n + ix
        data.heights[i] += mix * (SPAWN_LEVEL + sample.height * vent.height - data.heights[i])
        data.volcanic[i] += mix * (smoothstep(1.19, 0.49, r) - data.volcanic[i])
        molten[i] = sample.molten * mix
        liquid[i] =
          sample.lakeLevel === undefined
            ? data.heights[i] + 1.1
            : SPAWN_LEVEL + sample.lakeLevel * vent.height
      }
  }
  if (study.roads) roadsPass.run(data)
  if (!sculpt) lavaPass.run(data)
  for (let i = 0; i < liquid.length; i++) {
    const x = (i % n) * cell - size / 2,
      z = Math.floor(i / n) * cell - size / 2
    if (sculpt) {
      molten[i] *= smoothstep(4, 12, data.roadDist[i])
      if (liquid[i] < data.heights[i]) molten[i] = 0
    } else {
      const level = lavaSurfaceAt(data.lava, x, z, -10000)
      liquid[i] = Math.max(data.heights[i] + 0.4, level)
      molten[i] = Number(level >= data.heights[i] - 0.5)
    }
  }
  return { data, molten, liquid }
}
export function studyBase(s: Study) {
  return generateTerrain(s.seed, s.settings, { resolution: 385, passes: [shapePass] })
}
