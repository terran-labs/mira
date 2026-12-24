/**
 * No fins on the Alpine range (#1009, alpineGeo/finCap.ts). The bug: #830's frames of seed 894493 showed a
 * flat blade at (-448, -856), three cells wide and 35 m over the ground two cells out on both sides, and the
 * cavern, trough and road-bank passes leave one-cell needles 40 to 160 m tall. What must stay true:
 *  - outside reserved ground no cell stands more than FIN_CAP.slope times the distance over both cells one
 *    or two cells away on either side, along x, z or a diagonal (no blade, no needle);
 *  - the cap only lowers, and leaves walls seen edge on, ordinary arêtes, reserved ground and the horn as
 *    they were, so the world's highest point does not move.
 */
import { describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { alpineFinCapPass, capFins, finExcess, finKeep, FIN_CAP, type FinCapGrid } from '../../src/world/terrain/alpineGeo/finCap'

const N = 65, CELL = 4, SPAN = N - 1
const T60 = Math.tan(60 * Math.PI / 180), T80 = Math.tan(80 * Math.PI / 180)

/**
 * Flat ground with a needle, a blade, a mesa walled at 80° on its west side and 60° on the rest, a 60° arête
 * with sloped ends, and a kept needle. The mesa and arête are each a minimum of planes, so no cell of them
 * stands over the ground on two sides at more than 60°: the cap must leave them exactly as they are.
 */
function features(): { grid: FinCapGrid; keep: Uint8Array } {
  const heights = new Float32Array(N * N)
  const y = (i: number, j: number): number => {
    if (i === 8 && j === 8) return 30
    if (j >= 39 && j <= 41 && i >= 4 && i <= 24) return j === 40 ? 35 : 20
    if (i >= 36 && i <= 60 && j >= 4 && j <= 24) return Math.max(0, Math.min(60, (i - 35) * CELL * T80, (60 - i) * CELL * T60, (j - 3) * CELL * T60, (25 - j) * CELL * T60))
    if (i >= 40 && i <= 56 && j >= 36 && j <= 60) return Math.max(0, Math.min(40 - Math.abs(i - 48) * CELL * T60, (j - 35) * CELL * T60, (61 - j) * CELL * T60))
    if (i === 24 && j === 56) return 30
    return 0
  }
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) heights[j * N + i] = y(i % SPAN, j % SPAN)
  const keep = new Uint8Array(N * N)
  keep[56 * N + 24] = 1
  return { grid: { resolution: N, cell: CELL, heights }, keep }
}

describe('Alpine fin cap (#1009)', () => {
  it('lowers needles and blades, and leaves walls, arêtes and reserved ground', () => {
    const { grid, keep } = features()
    const before = grid.heights.slice()
    capFins(grid, keep)
    const h = grid.heights
    for (let k = 0; k < h.length; k++) expect(h[k], 'never raised').toBeLessThanOrEqual(before[k])
    for (let j = 0; j < SPAN; j++) for (let i = 0; i < SPAN; i++) {
      if (!keep[j * N + i]) expect(finExcess(grid, i, j), `cell (${i}, ${j}) within the rule`).toBeLessThanOrEqual(1e-3)
    }
    expect(h[8 * N + 8], 'the needle').toBeLessThanOrEqual(FIN_CAP.slope * CELL + 1e-3)
    expect(h[40 * N + 14], 'the blade').toBeLessThan(35)
    for (let j = 4; j <= 24; j++) for (let i = 36; i <= 60; i++) expect(h[j * N + i], `mesa (${i}, ${j})`).toBe(before[j * N + i])
    for (let j = 36; j <= 60; j++) for (let i = 40; i <= 56; i++) expect(h[j * N + i], `arête (${i}, ${j})`).toBe(before[j * N + i])
    expect(h[56 * N + 24], 'the kept needle').toBe(30)
    for (let j = 0; j < N; j++) expect(h[j * N + SPAN]).toBe(h[j * N])
    for (let i = 0; i < N; i++) expect(h[SPAN * N + i]).toBe(h[i])
  })

  it('leaves no fin on a fresh Alpine world (seed 894493, the #830 blade)', () => {
    const passes = defaultPasses()
    expect(passes.indexOf(alpineFinCapPass), 'the cap runs last of the ground passes, before the forest')
      .toBe(passes.findIndex(p => p.name === 'forest') - 1)
    const seed = 894493
    applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
    // One generation: every pass but the cap, then the cap on that ground. The forest writes no heights.
    const capped = generateTerrain(seed, currentTerrainSettings(), { passes: passes.filter(p => p !== alpineFinCapPass) })
    const raw = capped.heights.slice()
    alpineFinCapPass.run(capped)
    const n = capped.resolution, span = n - 1, keep = finKeep(capped)
    let lowered = 0
    for (let k = 0; k < n * n; k++) {
      if (capped.heights[k] > raw[k]) throw new Error(`cell ${k} raised from ${raw[k]} to ${capped.heights[k]}`)
      if (capped.heights[k] < raw[k]) {
        lowered++
        if (keep[k]) throw new Error(`kept cell ${k} lowered`)
      }
    }
    expect(lowered, 'the raw world has fins to cap').toBeGreaterThan(0)
    let top = -Infinity, topRaw = -Infinity
    for (let k = 0; k < n * n; k++) { if (capped.heights[k] > top) top = capped.heights[k]; if (raw[k] > topRaw) topRaw = raw[k] }
    expect(top, 'the horn keeps its crags: the highest point does not move').toBe(topRaw)
    const blade = Math.round((-856 + capped.size / 2) / capped.cell) * n + Math.round((-448 + capped.size / 2) / capped.cell)
    expect(capped.heights[blade], 'the #830 blade at (-448, -856) is lowered').toBeLessThan(raw[blade])
    let worst = 0, at = ''
    for (let j = 0; j < span; j++) for (let i = 0; i < span; i++) {
      if (keep[j * n + i]) continue
      const over = finExcess(capped, i, j)
      if (over > worst) { worst = over; at = `${i * capped.cell - capped.size / 2}, ${j * capped.cell - capped.size / 2}` }
    }
    expect(worst, `worst cell over the rule at (${at})`).toBeLessThanOrEqual(1e-3)
  })
})
