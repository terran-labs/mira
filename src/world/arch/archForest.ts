import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { coniferSpec } from '../terrain/conifers/coniferTree'
import { CONIFER_VARIANTS, plantedConiferVariant } from '../terrain/conifers/coniferVariants'
import { forestKindsPlanted, plantSpread, SPECIES, TREE_STRIDE } from '../terrain/forest'
import { FOOT_SINK } from '../terrain/forestWood'
import type { TerrainData } from '../terrain/generate'
import { hash2 } from '../terrain/noise'
import { inArchClearing, withoutArchPlants } from './archClearing'
import { APPROACH_EYE, archGroundOf, archSillY, planetFall, type ArchSea } from './archLayout'
import { ARCH_RING_CENTRE, ARCH_RING_OUTER_RADIUS, ARCH_RING_RADIUS, type ArchSite } from './contract'

// The made world is kept for one site. Remember its slots before cutting either forest.
const lanes = new WeakMap<TerrainData, Set<number> | undefined>()
export function archForest(data: TerrainData, site: ArchSite, sea: ArchSea) {
  const made = data.made ?? data
  if (!lanes.has(made)) lanes.set(made, sightLane(made, site, sea))
  return withoutArchPlants(site, data.trees, data.treeOriginalSlots, TREE_STRIDE, data.size, wrapCoord, plantSpread, lanes.get(made))
}

export function sightLane(data: TerrainData, site: ArchSite, sea: ArchSea) {
  if (!forestKindsPlanted(data)) return
  const g = archGroundOf(data, sea), { landing, size } = g, { p, n } = site.pose
  const eye = g.heightAt(landing.x, landing.z) + APPROACH_EYE, fall = planetFall(size)
  const radius = (ARCH_RING_RADIUS + ARCH_RING_OUTER_RADIUS) / 2
  const rays = Array.from({ length: 37 }, (_, i) => {
    const angle = (i - 18) * Math.PI / 36, across = Math.sin(angle) * radius
    const dx = wrapDelta(landing.x, p[0] + n[2] * across, size), dz = wrapDelta(landing.z, p[2] - n[0] * across, size)
    const length = Math.hypot(dx, dz), rise = archSillY(site) + ARCH_RING_CENTRE + Math.cos(angle) * radius - eye
    const y = (d: number) => eye + d * (rise / length + (d - length) * fall)
    return { x: dx / length, z: dz / length, length, y, hidden: false }
  })
  const cuts = new Set<number>(), t = data.trees, centre = rays[18]
  for (let row = 0; row * TREE_STRIDE < t.length; row++) {
    const i = row * TREE_STRIDE, species = t[i + 4], scale = t[i + 3], slot = data.treeOriginalSlots?.[row] ?? row
    const x = wrapDelta(landing.x, t[i], size), z = wrapDelta(landing.z, t[i + 2], size)
    if (Math.abs(x * centre.z - z * centre.x) > radius + 6 * scale) continue
    const kind = species === SPECIES.alpineFir ? 'fir' : species === SPECIES.alpineHemlock ? 'pine'
      : species === SPECIES.alpinePine ? 'sierraPine' : null
    if (!kind || inArchClearing(site, wrapCoord(t[i] - p[0], size), wrapCoord(t[i + 2] - p[2], size), plantSpread(species))) continue
    const hash = hash2(slot, 7, data.seed), girth = scale * (0.85 + 0.3 * ((hash >>> 8) & 255) / 255)
    const def = CONIFER_VARIANTS[plantedConiferVariant(kind, scale, hash >>> 20, t[i + 1])]
    const { form } = def
    if (form !== 'fir' && form !== 'old' && form !== 'young' && form !== 'hemlock' && form !== 'sierraPine') continue
    const spec = coniferSpec(form, def.stem, 6 / 1.15)
    for (const ray of rays) {
      const d = x * ray.x + z * ray.z
      if (d <= 0 || d >= ray.length) continue
      const h = ((ray.y(d) - t[i + 1]) / scale + FOOT_SINK[species]) / spec.height
      if (h < 0 || h >= 1) continue
      // Dense needles reach about 85% of the bough, estimated on Alpine 14 and 373048.
      const reach = h < spec.crownBase ? spec.stem.radius : 0.85 * spec.radius * spec.profile((h - spec.crownBase) / (1 - spec.crownBase))
      if (Math.abs(x * ray.z - z * ray.x) > reach * girth) continue
      ray.hidden = true
      cuts.add(slot)
      if (cuts.size > 8) return
    }
  }
  // Leave even a fully screened ring alone if a hill or base also hides some of its upper rim.
  if (rays.some(r => !r.hidden)) return
  for (const ray of rays) for (let d = 1; d < ray.length; d++) {
    const x = landing.x + d * ray.x, z = landing.z + d * ray.z, y = ray.y(d)
    if (Math.max(g.heightAt(x, z), g.liquidAt(x, z)) >= y) return
    let blocked = false
    g.buildingsAt(x, z, (bottom, top) => { if (bottom <= y && y <= top) blocked = true })
    if (blocked) return
  }
  return cuts
}
