import * as THREE from 'three/webgpu'
import { attribute, color, float, mix, normalView, positionView, positionWorld, smoothstep, vec3 } from 'three/tsl'
import { wrapDelta } from '../../../shared/wrap'
import { skipInNormalsPrePass } from '../../core/prePassSkip'
import { fastFractalNoise3, fastNoise3 } from '../../core/shaderF16'
import { applyCurve } from '../curve'
import { outdoorMinimum } from './alpineCliffs/surface'
import { buildBasaltSite, MAX_SITES } from './basaltColumns'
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

/** Trace the face in both directions, correcting the next station back to
 * the starting contour. Reject ridges too short to expose a whole flow. */
function scarp(sampler: HeightSampler, x: number, z: number) {
  const h = (u: number, v: number) => sampler.heightAt(u, v)
  const dx = h(x - 4, z) - h(x + 4, z), dz = h(x, z - 4) - h(x, z + 4)
  const grade = Math.hypot(dx, dz) / 8
  if (grade < 1.19) return
  const u = dx / (8 * grade), v = dz / (8 * grade), y = h(x, z)
  if (y < 10 || h(x - 4 * u, z - 4 * v) - h(x + 4 * u, z + 4 * v) < 9.6) return
  for (const side of [-1, 1]) {
    let a = x, b = z
    for (let j = 0; j < 4; j++) {
      a += 4 * v * side
      b -= 4 * u * side
      const step = (h(a, b) - y) / grade
      if (Math.abs(step) > 2.4) return
      a += u * step
      b += v * step
      if (Math.abs(h(a, b) - y) > 1.2 || h(a - 4 * u, b - 4 * v) - h(a + 4 * u, b + 4 * v) < 8) return
    }
  }
  return { u, v, y }
}

function plant(data: TerrainData, sampler: HeightSampler) {
  const sites: TerrainOutcropping[] = []
  if (!enabled(data)) return sites
  const seed = subSeed(data.seed, 884)
  const normal = { x: 0, y: 1, z: 0 }
  const h = (x: number, z: number) => sampler.heightAt(x, z)
  // Survey ten separate scarps before ranking them. A high wall seen from
  // a nearby road beats one hidden behind a ridge on the far side.
  const ranks: number[] = []
  for (let i = 0; i < 16000 && sites.length < 10; i++) {
    const unit = (stream: number) => hash2(i, stream, seed) / 0x100000000
    const a = (unit(1) - 0.5) * data.size, b = (unit(2) - 0.5) * data.size
    const face = scarp(sampler, a, b)
    if (!face) continue
    const { u, v } = face
    for (let d = 6; d <= 38; d += 2) {
      const x = a + u * d, z = b + v * d
      const y = sampler.heightAndNormalAt(x, z, normal)
      if (y < 3) break
      if (face.y - y < 6) continue
      if (normal.y < 0.9) continue
      if (h(x - 5 * u, z - 5 * v) - y < 2.3) break
      const radius = 13
      if (!clearSite(data, x, z, radius, sites)) break
      let footMinY = y, footMaxY = y
      for (let along = -10; along <= 10; along += 2) {
        for (let down = -4; down <= 6; down += 2) {
          const bed = h(x + v * along + u * down, z - u * along + v * down)
          footMinY = Math.min(footMinY, bed)
          footMaxY = Math.max(footMaxY, bed)
        }
      }
      if (footMinY < 1) break
      const relief = h(x - 7 * u, z - 7 * v) - y
      if (relief < 4) break
      let view = 0
      for (const road of data.roads) {
        for (const p of road.points) {
          const dx = wrapDelta(p.x, x, data.size), dz = wrapDelta(p.z, z, data.size)
          const distance = Math.hypot(dx, dz)
          const facing = (dx * u + dz * v) / distance
          if (distance > 400 || facing < 0.3) continue
          const score = facing * (1 - distance / 400)
          if (score <= view) continue
          const eye = h(p.x, p.z) + 1.55, target = y + Math.min(7, relief * 0.6)
          let clear = true
          for (let m = 5; m < distance; m += 5) {
            const t = m / distance
            if (h(x + t * dx, z + t * dz) >= target + t * (eye - target)) {
              clear = false
              break
            }
          }
          if (clear) view = score
        }
      }
      ranks.push(relief + view * 10)
      sites.push({ x, y, z, sx: 1, sy: 1, sz: 1, radius, yaw: Math.atan2(u, v),
        pitch: 0, roll: 0, archetype: 0, solid: true, footMinY, footMaxY,
        skirtBottomY: footMinY - 2, topY: Math.max(footMaxY, y + 25) })
      break
    }
  }
  return sites.map((site, i) => ({ site, rank: ranks[i] }))
    .sort((a, b) => b.rank - a.rank).slice(0, MAX_SITES).map(p => p.site)
}

function createMaterial(mobile: boolean) {
  const material = new THREE.MeshStandardNodeMaterial({ roughness: 0.86 })
  material.name = 'Columnar basalt and fallen drums'
  if (mobile) material.userData.leanFog = 'fx'
  useAdaptiveRoughEnvironment(material, 0.86)
  const joint = attribute('basaltStone', 'vec3')
  const p = shadeAt(positionWorld)
  const streaks = fastNoise3(p.mul(vec3(1.6, 0.092, 1.6))).toVar()
  const grain = fastFractalNoise3(p.mul(3.25), mobile ? 1 : 2, 2.24, 0.56).toVar()
  const basalt = mix(color(0x242022), color(paletteFor(LOOK_KALRAITH).rockDark).mul(0.49),
    grain.mul(0.22).add(streaks.mul(0.24)).add(0.48).clamp())
  const mineral = streaks.mul(0.13).add(grain.mul(0.11)).add(1)
  const dark = smoothstep(45, 170, positionView.length()).mul(-0.5).add(1)
  const rock = basalt.mul(joint.x).mul(mineral).mul(dark)
  // Match the host soil just above the cut. Keep a charcoal centre on low rubble.
  const band = joint.z.mul(0.68).add(0.035)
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
  meshPrefix: 'basalt-flow',
  matches: enabled,
  plant,
  // The shared cache owns only the material. All vertices depend on the terrain.
  buildGeometry: () => new THREE.BufferGeometry(),
  buildSite: buildBasaltSite,
  createMaterial,
}
