/**
 * npx tsx tools/dev/world-arch/ramp-foot.ts [recipe:seed ...]
 * With no arguments, build 40 planets per public world and one flooded coast. Run that on Nexus.
 * Measure the actual last edges of the three meshes, including the ground between vertices.
 */
import { registerHooks } from 'node:module'
import '../../../shared/previewParams'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import '../../../src/world/water/params'
import { LOBBY_ORBIT_HIDDEN, PLANETS } from '../../../src/world/planetRecipes'
import { archWorldSea, archWorldSettings, asPlayed } from '../../../src/world/arch/archGround'
import { archGroundOf, archSite, archSillY } from '../../../src/world/arch/archLayout'
import { ARCH_DECK_BACK, ARCH_DECK_FRONT, ARCH_OPENING_HEIGHT, archRampRun, archShore } from '../../../src/world/arch/contract'
import { generateTerrain } from '../../../src/world/terrain/generate'

// The sign uses lobby glyphs. Their stylesheet has no work here.
registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: 'export {}', shortCircuit: true } : next(url, context) })
const { buildArchShape } = await import('../../../src/world/arch/archShapes')

const { bankDepths, loosePatches, rampCorners, slopeGround, hollowGround } = await import('../../../tests/world/archRampSlope')
const asked = process.argv.slice(2)
if (!asked.length || asked.includes('slope')) {
  for (const ground of [slopeGround, hollowGround]) for (const corner of rampCorners(ground)) {
    console.log(ground.name, corner)
    const { stone, seen, upright } = corner
    if (!(corner.depth >= 0 && stone <= 0 && upright === 0 && Math.abs(seen - stone) < 0.001)) process.exitCode = 1
  }
}
if (asked.length === 1 && asked[0] === 'slope') process.exit()
const cases = asked.length ? asked : PLANETS.filter(p => !LOBBY_ORBIT_HIDDEN.has(p.id)).flatMap(({ id }) =>
  Array.from({ length: 40 }, (_, i) => id + ':' + (i ? canonicalSeed(id + ':' + i) : canonicalSeed(id))))
if (!asked.length) cases.push('archipelago:8526:flood')
const banks: number[] = [], exposed = new Set<string>()
const patches: number[] = [], loose = new Set<string>()
const before: number[] = [], after: number[] = []
for (const name of cases) {
  if (name === 'slope') continue
  const [recipe, number, flood] = name.split(':')
  const world = { recipe, seed: Number(number), ...(flood && { spaceBases: 0 }) }
  const settings = archWorldSettings(world), data = asPlayed(generateTerrain(world.seed, settings))
  const land = archGroundOf(data, flood ? { level: 30, frozen: false } : archWorldSea(world))
  const site = archSite(land, recipe, world.seed), { p, n } = site.pose
  if (flood && !site.wet) throw Error('The flooded coast must exercise both causeways')
  const ground = (x: number, z: number) => land.heightAt(p[0] + x * n[2] + z * n[0], p[2] - x * n[0] + z * n[2]) - archSillY(site)
  const shape = buildArchShape(0, { look: settings.look, designation: 'MIRA', wet: site.wet, ground })
  for (const dir of [1, -1]) {
    const edge = dir > 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK
    const start = site.wet ? archShore(edge, d => ground(0, dir * d)) : edge
    const run = archRampRun(d => ground(0, dir * (start + d))), z = dir * (start + run.length)
    const depths = bankDepths(shape, ground, dir * start, z)
    const peaks = loosePatches(shape, ground, dir * start, z)
    patches.push(...peaks)
    if (peaks.length) { loose.add(name); process.exitCode = 1 }
    banks.push(...depths)
    if (Math.min(...depths) < 0) { exposed.add(name); process.exitCode = 1 }
    let old = -Infinity, now = -Infinity
    for (const { position: v, index } of shape.lods) {
      let span = 0
      for (let k = 0; k < index.length; k++) {
        const a = index[k] * 3, b = index[k % 3 === 2 ? k - 2 : k + 1] * 3
        if (Math.abs(v[a + 2] - z) > 0.0001 || Math.abs(v[b + 2] - z) > 0.0001) continue
        const dx = v[b] - v[a]
        const count = Math.max(1, Math.ceil(Math.abs(dx) * 50))
        for (let i = 0; i <= count; i++) {
          const x = v[a] + dx * i / count, y = v[a + 1] + (v[b + 1] - v[a + 1]) * i / count + ARCH_OPENING_HEIGHT / 2
          now = Math.max(now, y - ground(x, z))
        }
        // Count the driving surface alone. A bottom or cap cannot stand in for a missing top.
        const c = index[k % 3 === 0 ? k + 2 : k - 1] * 3
        if (dir * (z - v[c + 2]) > 0.001 && dx * dir > 0) span += Math.abs(dx)
      }
      if (span < 13.999) throw Error(name + ' missing ramp end at ' + z)
    }
    for (let i = -350; i <= 350; i++) old = Math.max(old, run.end - ground(i / 50, z))
    before.push(Math.max(0, old))
    after.push(Math.max(0, now))
    console.log(name, dir > 0 ? 'front' : 'back', old.toFixed(3), now.toFixed(3), 'm', shape.triangles, 'bank depths', depths.map(d => d.toFixed(3)),
      'loose patches', peaks.length, 'worst', Math.max(0, ...peaks).toFixed(3), 'm')
    if (!(now <= 0.05)) process.exitCode = 1
  }
}
for (const [label, heights] of Object.entries({ before, after })) {
  heights.sort((a, b) => a - b)
  const m = heights.length / 2
  console.log(label, heights.length, 'ends, proud in metres, median', (heights[m - 1] + heights[m]) / 2, 'worst', heights.at(-1))
}
console.log('Banks exposed', banks.filter(d => d < 0).length, 'of', banks.length, 'on', exposed.size, 'worlds, least depth', Math.min(...banks), 'm')
console.log('Loose patches', patches.length, 'on', loose.size, 'worlds, worst height', Math.max(0, ...patches), 'm')
