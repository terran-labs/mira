// The living-documents tool (tools/living-docs.mjs) reads src/core/quality.ts as text, because
// it runs under plain node. This test imports the module and checks that the tables the text
// parse writes into docs/PERFORMANCE-STANDARDS.md say what the code holds. The bug it catches:
// a constant rewritten in a shape the parser does not read, so the standard prints a stale or
// wrong number while `living-docs.mjs check` passes.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { axisTable, levelsTable, lodTransitionTable, phoneSceneTable, presetsTable, PRESET_ROWS } from '../../tools/living-docs.mjs'
import { defaultFrameCap, defaultMaxPixelRatio, FRAME_CAP_CHOICES, GOVERNOR, LEVELS, MOBILE_LEVELS, presetCell, presetTaauScale, RESOLUTION_LADDER } from '../../src/core/quality'
import { MAX_WORLD_BOTS } from '../../shared/params'
import { lodFadeSeconds, lodHysteresis } from '../../src/world/lod/lodTransitions'

const source = readFileSync(new URL('../../src/core/quality.ts', import.meta.url), 'utf8')
const cells = (table: string) => table.split('\n').slice(2).map(row => row.split('|').slice(1, -1).map(cell => cell.trim()))

describe('the generated performance tables match src/core/quality.ts', () => {
  it('levels: one row per level with its budget', () => {
    const rows = cells(levelsTable(source))
    expect(rows).toHaveLength(LEVELS.length)
    LEVELS.forEach((level, i) => {
      const bots = level.bots === MAX_WORLD_BOTS ? 'all' : String(level.bots)
      expect(rows[i]).toEqual([`${i} ${level.name}`, String(level.pixelRatio), String(level.targetFps), String(level.particles), String(level.shadows), bots, String(level.drawDistance), String(level.detail), level.postTier])
    })
  })

  it('presets: each quoted row is the value the level sets, or the parameter default', () => {
    const rows = cells(presetsTable(source, PRESET_ROWS))
    PRESET_ROWS.forEach((id, i) => {
      expect(rows[i][0]).toBe(`\`${id}\``)
      for (let level = 0; level < 6; level++) {
        const value = presetCell(id, level as 0 | 1 | 2 | 3 | 4 | 5)
        expect(rows[i][level + 1]).toBe(value === undefined ? 'default' : String(value))
      }
    })
  })

  it('phone scene: each level draws its own row, upscaled unless it has a native temporal pass', () => {
    const rows = cells(phoneSceneTable(source))
    MOBILE_LEVELS.forEach((level, i) => {
      const at = i as 0 | 1 | 2 | 3 | 4 | 5, effects = level.postTier === 'lite' || level.postTier === 'full'
      const upscales = presetCell('post.on', at, 'mobile') === true && presetCell('post.temporal', at, 'mobile') !== true && (effects || presetCell('post.upscaleAlone', at, 'mobile') === true)
      expect(rows[i].slice(0, 3)).toEqual([`${i} ${level.name}`, String(level.pixelRatio), String(upscales ? presetTaauScale(at, 'mobile') : 1)])
    })
  })

  it('level transitions: the fade and margin the game uses', () => {
    const [fade, margin] = cells(lodTransitionTable(readFileSync(new URL('../../src/world/lod/lodTransitions.ts', import.meta.url), 'utf8')))
    expect(parseFloat(fade[1])).toBe(lodFadeSeconds.def.default)
    expect(parseFloat(margin[1])).toBeCloseTo(100 * Number(lodHysteresis.def.default), 6)
  })

  it('axis: the cap, render scale and thermal constants', () => {
    const table = axisTable(source), hz = (v: number) => (v === 0 ? 'display maximum' : String(v))
    expect(table).toContain(`| Frame-rate cap by default (Hz) | ${hz(defaultFrameCap('phone'))} | ${hz(defaultFrameCap('desktop'))} |`)
    expect(table).toContain(`| Frame-rate cap choices (Hz) | ${FRAME_CAP_CHOICES.map(hz).join(', ')} |`)
    expect(table).toContain(`| Highest automatic render scale (pixel ratio) | ${defaultMaxPixelRatio('phone')} | ${defaultMaxPixelRatio('desktop')} |`)
    expect(table).toContain(`| Resolution axis (pixel ratios, richest first) | ${RESOLUTION_LADDER.join(', ')} |`)
    expect(table).toContain(`stops level climbs | ${GOVERNOR.thermalHoldAt} |`)
    expect(table).toContain(`drops a level | ${GOVERNOR.thermalDropAt} |`)
  })
})
