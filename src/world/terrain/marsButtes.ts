import * as THREE from 'three/webgpu'
import {
  attribute, color, float, mix, normalView, normalWorldGeometry, positionLocal, positionView,
  positionWorld, smoothstep, vec3,
} from 'three/tsl'
import { wrapDelta } from '../../../shared/wrap'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { fastFractalNoise3, fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { outdoorMinimum } from './alpineCliffs/surface'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { MARS_SITE_LIMIT, MARS_SKIRT, marsBeds } from './marsBeds'
import { LOOK_MARS, MARS_COLORS, MARS_WIND } from './marsRegolith'
import { hash2, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { structuralOccupancy } from './sceneryOccupancy'
import { shadeAt } from './seamShift'
import type { OutcropRecipe, TerrainOutcropping } from './TerrainOutcroppings'
import { useAdaptiveRoughEnvironment } from './vegBlend'

function enabled(data: TerrainData) {
  return Math.round(data.settings.look) === LOOK_MARS && (data.settings.marsButtes ?? 0) > 0
}

function plant(data: TerrainData, sampler: HeightSampler) {
  const sites: TerrainOutcropping[] = []
  if (!enabled(data)) return sites
  // Includes space bases, monuments, architecture, arches, insets and pads.
  const occupied = structuralOccupancy(data)
  const seed = subSeed(data.seed, 895)
  const normal = { x: 0, y: 1, z: 0 }
  const wind = -Math.atan2(MARS_WIND[1], MARS_WIND[0])
  for (let i = 0; i < 5000 && sites.length < MARS_SITE_LIMIT; i++) {
    const unit = (j: number) => hash2(i, j, seed) / 0x100000000
    const x = (unit(1) - 0.5) * data.size, z = (unit(2) - 0.5) * data.size
    const centre = sampler.heightAndNormalAt(x, z, normal)
    if (centre < 4 || normal.y < 0.94) continue
    // Vary the cap and the amount of bed left standing. The same rock on
    // more exposed flats erodes down to a narrow tail parallel to the dunes' wind.
    const kind = sites.length % 3
    const yardang = kind === 2
    const sx = [14, 22, 26][kind] + [9, 13, 15][kind] * unit(3)
    const sz = sx * ([0.8, 0.56, 0.16][kind] + unit(4) * [0.24, 0.26, 0.13][kind])
    const sy = [32, 19, 11][kind] + [23, 14, 8][kind] * unit(5)
    const dip = [0.05, -0.12, -0.74][kind] + (unit(6) - 0.5) * [0.17, 0.18, 0.22][kind]
    const yaw = yardang ? wind : unit(7) * 2 * Math.PI
    const radius = 1.46 * Math.max(sx, sz)
    const near = (p: { x: number; z: number }, margin: number) =>
      Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < radius + margin
    if (occupied.overlaps(x, z, radius, 10) || data.layout.spawns.some(p => near(p, 65))
        || sites.some(p => near(p, p.radius + 32)) || data.caves?.some(p => near(p, p.clearRadius + 10))
        || nearCavern(data, x, z, radius + 12)) continue
    if ((data.lava.lake && near(data.lava.lake, data.lava.lake.radius + 6))
        || data.lava.pools.some(p => near(p, p.radius + 6))
        || data.lava.rivers.some(r => distanceToPolylineCapped(r.points, false, x, z, radius + r.width + 6) < radius + r.width + 6)
        || data.roads.some(r => {
          const limit = radius + Math.max(ROAD_SHOULDER, r.width / 2) + 6
          return distanceToPolylineCapped(r.points, r.closed, x, z, limit) < limit
        })) continue

    // Survey the ground under both the standing wall and its apron. Reject
    // a bad seat instead of cutting a terrace or moving a road.
    const c = Math.cos(yaw), s = Math.sin(yaw)
    let footMinY = centre, footMaxY = centre
    for (let j = 0; j < 24; j++) {
      const a = j * Math.PI / 12
      for (const r of [0.65, 1.03, 1.39]) {
        const u = sx * r * Math.cos(a), v = sz * r * Math.sin(a)
        const h = sampler.heightAt(x + u * c + v * s, z + v * c - u * s)
        footMinY = Math.min(footMinY, h)
        footMaxY = Math.max(footMaxY, h)
      }
    }
    if (footMinY < 2 || footMaxY - footMinY > sy * 0.36) continue
    const y = Math.min(centre, footMinY + 0.025 * sy)
    sites.push({ x, y, z, sx, sy, sz, radius, yaw, pitch: 0, roll: 0,
      archetype: yardang ? 2 : kind === 1 ? 1 : 0, solid: true, footMinY, footMaxY,
      dipCorrection: sy * dip, ground: new THREE.Vector4(),
      skirtBottomY: y + MARS_SKIRT * sy, topY: y + sy * 1.22 })
  }
  return sites
}

function createMaterial(mobile: boolean) {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.84 })
  material.name = 'Mars iron beds and wind-cut basalt'
  if (mobile) material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.86)
  const bed = attribute('cliffCavity', 'vec3')
  const dip = attribute('cliffDip', 'vec2')
  material.positionNode = positionLocal.add(vec3(0, dip.x.mul(bed.y), 0))
  const tile = attribute('cliffTile', 'vec3')
  const p = shadeAt(positionWorld).sub(vec3(tile.x, 0, tile.y))
  const grain = fastFractalNoise3(p.mul(2.1), mobile ? 1 : 3, 2.13, 0.56).toVar()
  const wash = fastNoise3(p.mul(vec3(0.41, 0.07, 0.41))).toVar()
  // Long beds run through ribs and reappear on the opposite face. A thin
  // pale mineral seam weathers out between the iron beds and the harder cap.
  const h = p.y.add(wash.mul(0.17)).add(grain.mul(0.056))
  const strata = fastNoise3(vec3(p.x.mul(0.08), h.mul(0.87), p.z.mul(0.08))).toVar()
  const oxide = smoothstep(-0.54, 0.63, strata.add(wash.mul(0.43)).add(bed.z.mul(0.3)))
  const rock = mix(color(0x452d28), color(0xa45a39), oxide)
  const seam = smoothstep(0.53, 0.76, strata).mul(0.37)
  const banded = mix(rock, color(MARS_COLORS.sulfateVein), seam)
  const wind = normalWorldGeometry.x.mul(MARS_WIND[0]).add(normalWorldGeometry.z.mul(MARS_WIND[1]))
  const dust = smoothstep(0.38, 0.95, normalWorldGeometry.y.add(wind.mul(0.25)).add(wash.mul(0.31)))
  const stone = mix(banded, color(MARS_COLORS.dustMantle), dust.mul(0.68))
    .mul(bed.x).mul(grain.mul(0.55).add(1))
  material.colorNode = skipInNormalsPrePass(stone, vec3(0.5))
  material.emissiveNode = skipInNormalsPrePass(outdoorMinimum(normalView).floor, vec3(0))
  const relief = grain.mul(0.029).add(strata.mul(0.053)).mul(float(1).sub(smoothstep(45, 148, positionView.length())))
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const a = dy.cross(normalView), b = normalView.cross(dx)
  const det = dx.dot(a)
  const slope = a.mul(relief.dFdx()).add(b.mul(relief.dFdy())).mul(det.sign())
  material.normalNode = normalView.mul(det.abs().max(1e-8)).sub(slope).normalize()
  applyCurve(material)
  return { material }
}

export const MARS_OUTCROP_RECIPE: OutcropRecipe = {
  id: 'mars-buttes',
  groupName: 'mars-buttes',
  meshPrefix: 'mars-bed',
  buttresses: 'single',
  matches: enabled,
  plant,
  buildGeometry: marsBeds,
  createMaterial,
}
