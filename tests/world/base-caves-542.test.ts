/** Caves keep off what a base stands on and the ground it moved, and keep their places in the open country between its parts (#542). */
import { expect, it } from 'vitest'
import { wrapDistance } from '../../shared/wrap'
import { clearOfBase } from '../../src/world/architecture/baseFootprint'
import { applyPlanet } from '../../src/world/planets'
import { defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

it('knows all the ground its grading moved, and no cave opens in it or under a part', () => {
  applyPlanet('badlands', 3, { fresh: true })
  let before = new Float32Array(0), after = before
  const passes = defaultPasses(), at = passes.findIndex(p => p.name === 'spaceBases')
  passes.splice(at + 1, 0, { name: 'after', run: data => { after = data.heights.slice() } })
  passes.splice(at, 0, { name: 'before', run: data => { before = data.heights.slice() } })
  const data = generateTerrain(3, currentTerrainSettings(), { passes }), base = data.spaceBases![0], n = data.resolution
  let moved = 0, unknown = 0
  for (let i = 0; i < after.length; i++) {
    // The last row and column repeat the first, and are copied from them wherever a base stands.
    if (after[i] === before[i] || i % n === n - 1 || i >= n * (n - 1)) continue
    moved++
    if (clearOfBase(base, (i % n) * data.cell - data.size / 2, Math.floor(i / n) * data.cell - data.size / 2, 0, data.size)) unknown++
  }
  expect(moved).toBeGreaterThan(200)
  expect(unknown, 'ground the base moved and did not list').toBe(0)
  const caves = data.caverns ?? [], circle = Math.max(base.gradeRadius ?? 0, base.footprintRadius)
  // The searches ask for 50 m at points up to 6 m either side of the mouth.
  for (const c of caves) expect(clearOfBase(base, c.x, c.z, 40, data.size), `${c.kind} at ${c.x}, ${c.z}`).toBe(true)
  expect(caves.some(c => wrapDistance(c.x, c.z, base.x, base.z, data.size) < circle + 40), 'a cave on the open hillside of the district').toBe(true)
})
