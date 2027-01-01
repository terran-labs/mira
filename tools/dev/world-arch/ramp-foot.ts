/**
 * npx tsx tools/dev/world-arch/ramp-foot.ts [recipe:seed ...]
 * With no arguments, build 40 planets per public world and one flooded coast. Run that on Nexus.
 * Use --part 1/4 through --part 4/4 for independent runs. The first also checks the synthetic slopes.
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
import { RAMP_HALF, RAMP_PANELS, rampOnGrade, rampSections } from '../../../src/world/arch/archRamp'
import { generateTerrain } from '../../../src/world/terrain/generate'

// The sign uses lobby glyphs. Their stylesheet has no work here.
registerHooks({ load: (url, context, next) => url.endsWith('.css') ? { format: 'module', source: 'export {}', shortCircuit: true } : next(url, context) })
const { buildArchShape } = await import('../../../src/world/arch/archShapes')

const { bankDepths, loosePatches, rampCorners, slopeGround, hollowGround } = await import('../../../tests/world/archRampSlope')
const asked = process.argv.slice(2)
let part = 1, count = 1
if (asked.includes('--part')) {
  const match = asked.length === 2 && asked[0] === '--part' && /^([1-9]\d*)\/([1-9]\d*)$/.exec(asked[1])
  if (!match || Number(match[1]) > Number(match[2])) throw Error('Use --part i/n with 1 <= i <= n, without recipe names')
  part = Number(match[1])
  count = Number(match[2])
  asked.length = 0
}
const cases = asked.length ? asked : PLANETS.filter(p => !LOBBY_ORBIT_HIDDEN.has(p.id)).flatMap(({ id }) =>
  Array.from({ length: 40 }, (_, i) => id + ':' + (i ? canonicalSeed(id + ':' + i) : canonicalSeed(id))))
if (!asked.length) cases.push('archipelago:8526:flood')
if (count > cases.length) throw Error('More parts than worlds')
const worlds = cases.filter((_, i) => i % count === part - 1)
if (count > 1) console.log('Part', part + '/' + count, worlds.length, 'worlds')
if ((!asked.length && part === 1) || asked.includes('slope')) {
  // The road bridges a drop from a flush deck, or just brushes a narrow crest.
  // Either way it must keep its grade over the hollow.
  const drop = (d: number) => -Math.min(4, Math.max(0, d))
  const crest = (d: number) => {
    const h = [-1.65, -0.09, -1.65, -0.05]
    const t = Math.min(3, Math.max(0, (d + 0.875) / 2)), i = Math.min(2, Math.floor(t))
    return h[i] + (h[i + 1] - h[i]) * (t - i)
  }
  for (const profile of [drop, crest]) {
    const ground = (_x: number, z: number) => profile(z - ARCH_DECK_FRONT)
    const { length, end } = archRampRun(profile)
    const rows = rampSections(ground, RAMP_HALF, ARCH_DECK_FRONT, 1, length, end)
    const shape = buildArchShape(0, { look: 2, designation: 'MIRA', ground })
    const peaks = loosePatches(shape, ground, ARCH_DECK_FRONT, ARCH_DECK_FRONT + length)
    console.log(profile.name, 'run', length, 'foot', rows[2].top[RAMP_PANELS / 2], 'loose patches', peaks.length)
    if (rows[2].top[RAMP_PANELS / 2] !== end || peaks.length) process.exitCode = 1
  }
  for (const ground of [slopeGround, hollowGround]) for (const corner of rampCorners(ground)) {
    console.log(ground.name, corner)
    const { stone, seen, upright } = corner
    if (!(corner.depth >= 0 && stone <= 0 && upright === 0 && Math.abs(seen - stone) < 0.001)) process.exitCode = 1
  }
}
if (asked.length === 1 && asked[0] === 'slope') process.exit()
const banks: number[] = [], exposed = new Set<string>()
const patches: number[] = [], loose = new Set<string>()
const before: number[] = [], after: number[] = []
let changed = 0, deepest = -Infinity, where = ''
for (const name of worlds) {
  if (name === 'slope') continue
  const [recipe, number, flood] = name.split(':')
  const world = { recipe, seed: Number(number), ...(flood && { spaceBases: 0 }) }
  const settings = archWorldSettings(world), data = asPlayed(generateTerrain(world.seed, settings))
  const land = archGroundOf(data, flood ? { level: 30, frozen: false } : archWorldSea(world))
  const site = archSite(land, recipe, world.seed), { p, n } = site.pose
  if (recipe === 'ares') {
    data.worldArch = site
    const { finishRift } = await import('../../../src/world/riftTraffic/plan')
    finishRift(data, archWorldSea(world).level)
  }
  if (flood && !site.wet) throw Error('The flooded coast must exercise both causeways')
  const ground = (x: number, z: number) => land.heightAt(p[0] + x * n[2] + z * n[0], p[2] - x * n[0] + z * n[2]) - archSillY(site)
  const shape = buildArchShape(0, { look: settings.look, designation: 'MIRA', wet: site.wet, ground })
  for (const dir of [1, -1] as const) {
    const edge = dir > 0 ? ARCH_DECK_FRONT : ARCH_DECK_BACK
    const start = site.wet ? archShore(edge, d => ground(0, dir * d)) : edge
    const run = archRampRun(d => ground(0, dir * (start + d))), z = dir * (start + run.length)
    const depths = bankDepths(shape, ground, dir * start, z)
    const args = [ground, RAMP_HALF, dir * start, dir, run.length, run.end] as const
    const original = rampOnGrade(...args)[2], foot = rampSections(...args)[2]
    const fitted = foot.base !== original.base || foot.top.some((y, i) => y !== original.top[i])
    if (fitted) changed++
    let low = Infinity
    const peaks = loosePatches(shape, (x, z) => {
      const h = ground(x, z)
      low = Math.min(low, h)
      return h
    }, dir * start, z, (height, length) => {
      console.log('Road over a hollow', name, dir > 0 ? 'front' : 'back', 'height', height.toFixed(3), 'm, length', length.toFixed(3), 'm')
    })
    const depth = low - foot.base
    if (depth > deepest) {
      deepest = depth
      where = name + (dir > 0 ? ' front' : ' back')
    }
    if (fitted && depth > 1.00001) process.exitCode = 1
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
      'refitted', fitted, 'foot below lowest ground', depth.toFixed(3), 'm', 'loose patches', peaks.length, 'worst', Math.max(0, ...peaks).toFixed(3), 'm')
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
console.log('Ramps changed', changed, 'of', after.length, 'deepest foot including banks', deepest.toFixed(3), 'm below lowest ground at', where)
