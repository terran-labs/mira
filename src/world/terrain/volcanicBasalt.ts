import * as THREE from 'three/webgpu'
import { attribute, color, float, mix, normalView, normalWorldGeometry, positionView, positionWorld, smoothstep, vec3 } from 'three/tsl'
import { wrapDelta } from '../../../shared/wrap'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { fastFractalNoise3, fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { outdoorMinimum } from './alpineCliffs/surface'
import { BASALT_BASE, BASALT_GRADE, basaltColumns, DRUMS } from './basaltColumns'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { hash2, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { LOOK_KALRAITH } from './regionalGeology'
import { ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { shadeAt } from './seamShift'
import type { OutcropRecipe, TerrainOutcropping } from './TerrainOutcroppings'
import { useAdaptiveRoughEnvironment } from './vegBlend'

function clearSite(data: TerrainData, x: number, z: number, radius: number, sites: TerrainOutcropping[]) {
  const near = (p: { x: number; z: number }, margin: number) =>
    Math.hypot(wrapDelta(x, p.x, data.size), wrapDelta(z, p.z, data.size)) < radius + margin
  if (sites.some(p => near(p, p.radius + 42)) || data.layout.spawns.some(p => near(p, 65))) return false
  if (data.lava.lake && near(data.lava.lake, data.lava.lake.radius + 4)) return false
  if (data.lava.pools.some(p => near(p, p.radius + 4))) return false
  for (const river of data.lava.rivers) {
    const limit = radius + river.width + 4
    if (distanceToPolylineCapped(river.points, false, x, z, limit) < limit) return false
  }
  for (const road of data.roads) {
    const limit = radius + Math.max(ROAD_SHOULDER, road.width / 2) + 6
    if (distanceToPolylineCapped(road.points, road.closed, x, z, limit) < limit) return false
  }
  return !((data.monument && near(data.monument, data.monument.radius + 16))
    || data.arches?.some(p => near(p, p.halfSpan + p.pierRadius + 10))
    || data.architectures?.some(p => near(p, p.radius * p.scale + 10))
    || data.spaceBases?.some(p => near(p, Math.max(p.footprintRadius, p.gradeRadius ?? 0) + 12))
    || data.caves?.some(p => near(p, p.clearRadius + 8)) || nearCavern(data, x, z, radius + 12))
}

function enabled(data: TerrainData) {
  return data.settings.look === LOOK_KALRAITH && (data.settings.volcanicBasalt ?? 0) > 0
}

// Keep room for a near colonnade even with the entire planet visible on a phone.
const MAX_SITES = 21

function plant(data: TerrainData, sampler: HeightSampler) {
  const sites: TerrainOutcropping[] = []
  if (!enabled(data)) return sites
  const seed = subSeed(data.seed, 884)
  const normal = { x: 0, y: 1, z: 0 }
  for (let i = 0; i < 6400 && sites.length < MAX_SITES; i++) {
    const unit = (stream: number) => hash2(i, stream, seed) / 0x100000000
    const x = (unit(1) - 0.5) * data.size, z = (unit(2) - 0.5) * data.size
    const y = sampler.heightAndNormalAt(x, z, normal)
    if (y < 15 || normal.y < 0.74 || normal.y > 0.91) continue
    const yaw = Math.atan2(normal.x, normal.z)
    const sx = 2.1 + unit(3) * 1.65, sz = sx * (0.91 + unit(4) * 0.18)
    const grade = Math.hypot(normal.x, normal.z) / normal.y
    const sy = grade * sz / BASALT_GRADE
    const radius = 5.7 * Math.max(sx, sz)
    if (!clearSite(data, x, z, radius, sites)) continue
    // Match the slope with the vertical scale. Reject hung drums and exposed
    // skirts on concave ground instead of levelling the player's terrain.
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const ground = (u: number, v: number) => sampler.heightAt(x + c * u * sx + s * v * sz,
      z - s * u * sx + c * v * sz)
    if (DRUMS.some(d => Math.abs(ground(d.x, d.z) - y + d.z * grade * sz) > 0.28 * sy)) continue
    let footMinY = y, footMaxY = y
    for (const u of [-4.6, -2.3, 0, 2.3, 4.6]) {
      for (const v of [-2.9, 0, 2.5]) {
        const bed = ground(u, v)
        footMinY = Math.min(footMinY, bed)
        footMaxY = Math.max(footMaxY, bed)
      }
    }
    const skirtBottomY = y + BASALT_BASE * sy
    if (footMinY < Math.max(2, skirtBottomY + sy) || footMaxY > y + 4 * sy) continue
    sites.push({ x, y, z, sx, sy, sz, radius, yaw, pitch: 0, roll: 0, archetype: 0,
      solid: true, footMinY, footMaxY, skirtBottomY, topY: y + sy * 10 })
  }
  return sites
}

function createMaterial(mobile: boolean) {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.86 })
  material.name = 'Weathered columnar basalt'
  if (mobile) material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.86)
  const p = shadeAt(positionWorld)
  const streaks = fastNoise3(p.mul(vec3(0.57, 0.083, 0.57)))
  const grain = fastFractalNoise3(p.mul(1.7), mobile ? 1 : 3, 2.24, 0.56).toVar()
  const oxide = smoothstep(0.1, 0.61, streaks.add(grain.mul(0.32)).add(normalWorldGeometry.y.mul(0.31)))
  const stone = mix(color(0x4a4850), color(0x8e6953), oxide)
    .mul(attribute('basaltTone', 'float')).mul(grain.mul(0.47).add(1))
  material.colorNode = skipInNormalsPrePass(stone, vec3(0.5))
  material.emissiveNode = skipInNormalsPrePass(outdoorMinimum(normalView).floor, vec3(0))
  // Shallow pitting in the same field as the exposed grain.
  const h = grain.mul(0.026).mul(float(1).sub(smoothstep(45, 135, positionView.length())))
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const a = dy.cross(normalView), b = normalView.cross(dx)
  const det = dx.dot(a)
  const slope = a.mul(h.dFdx()).add(b.mul(h.dFdy())).mul(det.sign())
  material.normalNode = normalView.mul(det.abs().max(1e-8)).sub(slope).normalize()
  applyCurve(material)
  return { material }
}

export const VOLCANIC_OUTCROP_RECIPE: OutcropRecipe = {
  id: 'volcanic-basalt',
  buttresses: 'single',
  groupName: 'volcanic-basalt-outcroppings',
  meshPrefix: 'basalt-colonnade',
  matches: enabled,
  plant,
  buildGeometry: basaltColumns,
  createMaterial,
}
