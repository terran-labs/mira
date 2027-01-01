/** #1992 measurements only. node --import tsx tools/fire-country-study.ts 151831 397952 */
import { applyPlanet } from '../src/world/planets'
import { snapSeaLevel } from '../src/world/seaLevel'
import { currentTerrainSettings } from '../src/world/terrain/settings'
import { generateTerrain, terrainChecksum, type TerrainData } from '../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../src/world/terrain/sampler'
import { materializationPointOf } from '../src/world/terrain/spawn'
import { makeCountry, reserves, fanHeight, type Mix } from '../src/world/terrain/fireCountryStudy'
import { permitsRoot } from '../src/world/terrain/surface'
import { writeFileSync } from 'node:fs'

const round = (n: number) => Math.round(n * 100) / 100
const mixNames: Mix[] = ['forest', 'garden', 'swell']

// Count candidate takeoffs on two survey axes, both ways. Each
// traverse is 20 m from its neighbour. Require 12 m of approach, a dry
// rising lip, falling ground beyond it and room to land within 32 m.
// This is a geometric comparison, not a simulated lap or a jump test.
function launches(d: TerrainData) {
  let launches = 0
  const { cell, resolution: n, heights: h } = d, m = n - 1
  for (const step of [1, n, -1, -n]) {
    const across = Math.abs(step) === 1 ? n : 1
    for (let j = 2; j < m; j += 5) {
      for (let i = 9; i < m - 9; i++) {
        const k = j * across + i * Math.abs(step)
        if (h[k] < 3 || h[k] < h[k + step] || h[k] <= h[k - step]) continue
        const rise = (h[k] - h[k - 2 * step]) / (2 * cell)
        if (rise < .24 || rise > .78 || h[k - 3 * step] > h[k - step] || h[k - 3 * step] < 1) continue
        if (h[k + step * 2] > h[k] - .8 || h[k + step * 7] < 1) continue
        launches++
        i += 3
      }
    }
  }
  return launches
}

function inspect(d: TerrainData, base: TerrainData) {
  const { size, cell, resolution: n, fireSoil: map, heights } = d
  const sampler = new HeightSampler(d), m = n - 1
  const { x: px, z: pz, heading } = materializationPointOf(sampler)
  let dry = 0, changed = 0, covered = 0, roots = 0, visible = Infinity, forward = Infinity, drawn = 0, closest = Infinity
  let steep = 0, maxUp = 0, maxDown = 0, shifted = 0, caveMoved = 0, bad = 0, mismatch = 0
  const { free } = reserves(d)
  const mask = new Uint8Array(n * n), seen = new Uint8Array(n * n)
  for (let j = 0; j < m; j++) for (let i = 0; i < m; i++) {
    const k = j * n + i, y = heights[k], delta = y - base.heights[k]
    if (!Number.isFinite(y) || (map && !(map[k] >= 0 && map[k] <= 1))) bad++
    if (i === 0 || j === 0) {
      const o = i === 0 ? k + m : k + m * n
      if (y !== heights[o] || map?.[k] !== map?.[o]) mismatch++
    }
    if (delta) {
      if (free[k] === 0 || d.roadDist[k] <= 10.5) shifted++
      const x = i * cell - size / 2, z = j * cell - size / 2
      for (const c of d.caverns ?? []) {
        if (Math.hypot(x - c.centreX, z - c.centreZ) < c.clearRadius + 26 + 3 * cell) caveMoved++
      }
      changed++
      maxUp = Math.max(maxUp, delta)
      maxDown = Math.min(maxDown, delta)
    }
    if (y <= 0) continue
    dry++
    if (Math.hypot(heights[k + 1] - y, heights[k + n] - y) > .8 * cell) steep++
    if (!map || map[k] < .5) continue
    covered++
    // Compare only vertices whose soil reads through the slope fade.
    const x = i * cell - size / 2, z = j * cell - size / 2
    const ax = (heights[k + 1] - heights[i ? k - 1 : k + m - 1]) / (2 * cell)
    const az = (heights[k + n] - heights[j ? k - n : k + (m - 1) * n]) / (2 * cell)
    const slope = 1 - 1 / Math.sqrt(1 + ax * ax + az * az)
    const u = Math.max(0, Math.min(1, (slope - .27) / .19))
    if (map[k] * (1 - u * u * (3 - 2 * u)) < .5) continue
    mask[k] = 1
    drawn++
    if (permitsRoot(sampler, x, z)) roots++
    const dx = x - px - size * Math.round((x - px) / size), dz = z - pz - size * Math.round((z - pz) / size)
    const r = Math.hypot(dx, dz)
    closest = Math.min(closest, r)
    if (r > 250 || r > forward || r < 8) continue
    let clear = true
    const eye = sampler.heightAt(px, pz) + 1.8
    for (let l = 4; l < r - 2; l += 2) if (sampler.heightAt(px + dx * l / r, pz + dz * l / r) > eye + (y - eye) * l / r + .15) { clear = false; break }
    if (!clear) continue
    visible = Math.min(visible, r)
    if ((-Math.sin(heading) * dx - Math.cos(heading) * dz) / r > .72) forward = r
  }
  const islands: number[] = []
  for (let k = 0; k < n * m; k++) {
    if (!mask[k] || seen[k]) continue
    const list = [k]
    seen[k] = 1
    for (let p = 0; p < list.length; p++) {
      const a = list[p], x = a % n, z = Math.floor(a / n)
      for (const b of [a + (x === m - 1 ? 1 - m : 1), a + (x ? -1 : m - 1),
        a + n * (z === m - 1 ? 1 - m : 1), a + n * (z ? -1 : m - 1)]) {
        if (mask[b] && !seen[b]) { seen[b] = 1; list.push(b) }
      }
    }
    islands.push(list.length)
  }
  const pct = (a: number) => round(100 * a / dry)
  return { checksum: terrainChecksum(d), dry, changed, soil: pct(covered), drawn: pct(drawn), rootSlope: pct(roots), visible: round(visible), forward: round(forward), steep: pct(steep),
    up: round(maxUp), down: round(maxDown), shifted, caveMoved, bad, mismatch, launchPerKm2: round(launches(d) * 1e6 / (dry * cell * cell)),
    nearest: round(closest), sections: islands.length, hectareSections: islands.filter(v => v * cell * cell >= 10000).length,
    largestHa: round(Math.max(0, ...islands) * cell * cell / 10000),
    firstFive: islands.sort((a, b) => b - a).slice(0, 5).map(v => round(100 * v / drawn)), start: [round(px), round(pz), round(heading)] }
}
for (const seed of process.argv.slice(2).map(Number)) {
  applyPlanet('volcanic', seed)
  snapSeaLevel()
  const base = generateTerrain(seed, currentTerrainSettings())
  sealSeam(base)
  console.log(seed, 'base', JSON.stringify(inspect(base, base)))
  for (const mix of mixNames) {
    const d = { ...base, heights: base.heights.slice() }
    const start = performance.now()
    const sites = makeCountry(d, mix)
    const ms = round(performance.now() - start)
    const report = inspect(d, base)
    console.log(seed, mix, JSON.stringify({ ms, forms: Object.fromEntries(['bench', 'valley', 'ring', 'fan'].map(f => [f, sites.filter(s => s.form === f).length])), ...report }))
    if (process.env.STUDY_MAP) {
      writeFileSync(process.env.STUDY_MAP + '/' + seed + '-' + mix + '.json', JSON.stringify({ sites, report }))
      for (let j = 0; j < 512; j += 12) {
        let line = ''
        for (let i = 0; i < 512; i += 6) {
          const k = j * 513 + i
          line += d.heights[k] <= 0 ? ' ' : d.fireSoil![k] > .5 ? 'O' : d.heights[k] > 65 ? '^' : '.'
        }
        console.log(line)
      }
    }
  }
}
console.log('Fan profile, degrees at 20, 10 and 5 m', [20, 10, 5].map(d => round(Math.atan((fanHeight(d - .01) - fanHeight(d + .01)) / .02) * 180 / Math.PI)))
