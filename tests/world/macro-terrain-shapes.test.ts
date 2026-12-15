import { expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { rimRadius } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { KIND_VOLCANIC } from '../../src/world/terrain/settings'

it.each(PLANETS)('$id has finite terrain and a drivable route out of its summit lake', recipe => {
  const defaults = settingsForRecipe(recipe)
  const classic = { ...defaults, massifStyle: 0 }
  for (const settings of [{ ...classic, macroShapes: 0 }, { ...classic, macroShapes: 1 }, defaults]) {
    const { macroShapes } = settings
    const start = performance.now()
    const data = sharedTerrain(1, settings)
    const elapsed = Math.round(performance.now() - start)
    const sampler = new HeightSampler(data)
    const v = data.layout.volcano
    const grades = []
    let wallAngleSum = 0
    let wallSamples = 0
    for (let sector = 0; sector < 72; sector++) {
      const a = sector * Math.PI / 36
      let peak = 0
      const along = (r: number) => sampler.heightAt(v.x + Math.cos(a) * r, v.z + Math.sin(a) * r)
      for (let r = v.calderaRadius * 0.25; r < rimRadius(v); r += 2) {
        const rise = (along(r + 2) - along(r)) / 2
        peak = Math.max(peak, rise)
        if (r <= v.calderaRadius) {
          wallAngleSum += Math.atan(Math.abs(rise)) * 180 / Math.PI
          wallSamples++
        }
      }
      grades.push(Math.atan(peak) * 180 / Math.PI)
    }
    const best = Math.min(...grades)
    const mean = grades.reduce((sum, grade) => sum + grade, 0) / grades.length
    const outlet = data.lava.rivers.find(river => river.overflow)
    if (macroShapes && !data.layout.massif) {
      const n = data.resolution
      const gridIndex = (p: number) => Math.round((p + data.size / 2) / data.cell)
      const reach = Math.ceil(rimRadius(v) / data.cell)
      const cx = gridIndex(v.x), cz = gridIndex(v.z)
      for (let dz = -reach; dz <= reach; dz++) for (let dx = -reach; dx <= reach; dx++) {
        if (dx * dx + dz * dz > reach * reach) continue
        const i = (cz + dz) * n + cx + dx, h = data.heights
        const prominence = h[i] - Math.max(h[i - 1], h[i + 1], h[i - n], h[i + n])
        expect(prominence).toBeLessThan(data.cell)
      }
    }
    let cut = 0
    for (const p of outlet?.points ?? []) {
      const dx = p.x - v.x, dz = p.z - v.z
      const radius = Math.hypot(dx, dz)
      if (radius < v.calderaRadius || radius > rimRadius(v)) continue
      const offset = 16 / radius
      const banks = [1, -1].map(sign => sampler.heightAt(p.x + sign * dz * offset, p.z - sign * dx * offset))
      cut = Math.max(cut, Math.max(...banks) - sampler.heightAt(p.x, p.z))
    }
    console.log(recipe.id, macroShapes, 'ms', elapsed, 'exit/mean peak/max/mean wall/cut',
      ...[best, mean, Math.max(...grades), wallAngleSum / wallSamples, outlet ? cut : NaN].map(value => value.toFixed(2)))
    expect(data.heights.every(Number.isFinite)).toBe(true)
    for (const pad of data.layout.spawns) {
      expect(sampler.normalAt(pad.x, pad.z, { x: 0, y: 0, z: 0 }).y).toBeGreaterThan(0.99)
    }
    const features = [data.roads, data.architectures, data.monument, data.caves, data.lava]
    JSON.stringify(features, (_, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw Error('Non-finite terrain placement')
      return value
    })
    if (macroShapes && data.lava.lake && settings.kind !== KIND_VOLCANIC) {
      expect(best).toBeLessThanOrEqual(25)
      if (!data.layout.massif) expect(cut).toBeLessThanOrEqual(6)
    }
  }
})
