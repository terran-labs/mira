import * as THREE from 'three/webgpu'
import { attribute, color, float, mix, normalView, positionView, positionWorld, smoothstep, vec3 } from 'three/tsl'
import { wrapDelta } from '../../../shared/wrap'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { fastFractalNoise3, fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { outdoorMinimum } from './alpineCliffs/surface'
import { BASALT_GRADE, buildBasaltSite, MAX_SITES } from './basaltColumns'
import { nearCavern } from './caves/cavernLayout'
import type { TerrainData } from './generate'
import { hash2, subSeed } from './noise'
import { paletteFor } from './palettes'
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

function plant(data: TerrainData, sampler: HeightSampler) {
  const sites: TerrainOutcropping[] = []
  if (!enabled(data)) return sites
  const seed = subSeed(data.seed, 884)
  const normal = { x: 0, y: 1, z: 0 }
  for (let i = 0; i < 10000 && sites.length < MAX_SITES; i++) {
    const unit = (stream: number) => hash2(i, stream, seed) / 0x100000000
    const x = (unit(1) - 0.5) * data.size, z = (unit(2) - 0.5) * data.size
    const y = sampler.heightAndNormalAt(x, z, normal)
    if (y < 18 || normal.y < 0.73 || normal.y > 0.905) continue
    // A small strike across the contour sinks the left flank. The grade,
    // strike and aspect ratio determine the exposed length and depth.
    const yaw = Math.atan2(normal.x, normal.z) - (0.035 + unit(8) * 0.145)
    const sx = 2.1 + unit(3) * 1.1, sz = sx * (0.78 + unit(4) * 0.34)
    const grade = Math.hypot(normal.x, normal.z) / normal.y
    const sy = grade * sz / BASALT_GRADE
    const radius = 12 * Math.max(sx, sz)
    if (!clearSite(data, x, z, radius, sites)) continue
    // Match the slope with the vertical scale. Reject hung drums and exposed
    // skirts on concave ground instead of levelling the player's terrain.
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const ground = (u: number, v: number) => sampler.heightAt(x + c * u * sx + s * v * sz,
      z - s * u * sx + c * v * sz)
    // Keep the placement probes stable as the talus itself varies by site.
    const strike = unit(5) < 0.28 ? unit(6) * 0.071 : 0
    const root = y - 0.22 * sy
    if ([{ x: -3.1, z: 3.19 }, { x: -1.98, z: 3.98 }].some(d => {
      const centre = root - d.z * grade * sz + d.x * sx * Math.sin(strike) + 0.12 * sy
      const exposed = centre - ground(d.x, d.z)
      return exposed > 0.26 * sy || exposed < -0.52 * sy
    })) continue
    let footMinY = y, footMaxY = y
    for (const u of [-10.8, -7.2, -3.6, 0, 3.6, 7.2, 10.8]) {
      for (const v of [-4.5, -1.5, 1.5, 4.9]) {
        const bed = ground(u, v)
        footMinY = Math.min(footMinY, bed)
        footMaxY = Math.max(footMaxY, bed)
      }
    }
    const skirtBottomY = root - 7 * sy - Math.abs(strike) * radius
    if (footMinY < Math.max(2, skirtBottomY + 2 * sy)) continue
    if (ground(-9, 0) < y || ground(0, -4) < y + 1.7 * sy) continue
    sites.push({ x, y: root, z, sx, sy, sz, radius, yaw, pitch: 0, roll: 0, archetype: 0,
      solid: true, footMinY, footMaxY, skirtBottomY: Math.min(skirtBottomY, root - 10 * sy), topY: Math.max(footMaxY + 2, y + sy * 11) })
  }
  return sites
}

function createMaterial(mobile: boolean) {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.86 })
  material.name = 'Weathered columnar basalt'
  if (mobile) material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.86)
  const joint = attribute('basaltStone', 'vec3')
  const p = shadeAt(positionWorld)
  const streaks = fastNoise3(p.mul(vec3(1.6, 0.092, 1.6))).toVar()
  const grain = fastFractalNoise3(p.mul(3.25), mobile ? 1 : 2, 2.24, 0.56).toVar()
  const basalt = mix(color(0x060b13), color(0x1a2b3b),
    grain.mul(0.22).add(streaks.mul(0.24)).add(0.48).clamp())
  const hairline = smoothstep(0.008, 0.044, streaks.add(grain.mul(0.09)).abs()).mul(0.3).add(0.7)
  const seam = attribute('basaltSeam', 'vec2')
  const shade = smoothstep(1.62, 1.97, seam.dot(seam)).mul(-0.52).add(1)
  const dark = smoothstep(45, 170, positionView.length()).mul(-0.5).add(1)
  const rock = basalt.mul(joint.x).mul(hairline).mul(shade).mul(dark)
  // Match the host soil just above the cut. Keep a charcoal centre on low rubble.
  const band = joint.z.mul(-0.39).add(0.55)
  const contact = smoothstep(0, band, joint.y.add(grain.mul(0.08))).oneMinus()
  const soil = color(paletteFor(LOOK_KALRAITH).groundDark).mul(streaks.mul(0.19).add(0.55))
  const stone = mix(rock, soil, contact.mul(0.72))
  material.colorNode = skipInNormalsPrePass(stone, vec3(0.5))
  material.emissiveNode = skipInNormalsPrePass(outdoorMinimum(normalView).floor, vec3(0))
  // Shallow pitting in the same field as the exposed grain.
  const h = grain.mul(0.0038).add(streaks.mul(0.006))
    .mul(float(1).sub(smoothstep(25, 90, positionView.length())))
  const dx = positionView.dFdx(), dy = positionView.dFdy()
  const face = normalView.normalize()
  const a = dy.cross(face), b = face.cross(dx)
  const det = dx.dot(a)
  const slope = a.mul(h.dFdx()).add(b.mul(h.dFdy())).mul(det.sign())
  material.normalNode = face.mul(det.abs().max(1e-8)).sub(slope).normalize()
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
  // The shared cache owns only the material. All vertices depend on the terrain.
  buildGeometry: () => new THREE.BufferGeometry(),
  buildSite: buildBasaltSite,
  createMaterial,
}
