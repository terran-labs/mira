// The living-documents tool (tools/living-docs.mjs) reads src/core/quality.ts as text, because
// it runs under plain node. This test imports the module and checks that the tables the text
// parse writes into docs/PERFORMANCE-STANDARDS.md say what the code holds. The bug it catches:
// a constant rewritten in a shape the parser does not read, so the standard prints a stale or
// wrong number while `living-docs.mjs check` passes.
import { readFileSync } from 'node:fs'
import { beforeAll, describe, expect, it } from 'vitest'
import { axisTable, levelsTable, lodTransitionTable, mobileLevelsTable, mobilePresetsTable, phoneSceneTable, presetsTable, PRESET_ROWS, releaseChecksTable, testLimitsTable } from '../../tools/living-docs.mjs'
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

  it('mobile levels: one row per phone level with its budget', () => {
    const rows = cells(mobileLevelsTable(source))
    expect(rows).toHaveLength(MOBILE_LEVELS.length)
    MOBILE_LEVELS.forEach((level, i) => {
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

  it('mobile presets: each overridden phone row matches presetCell for the mobile profile', () => {
    const rows = cells(mobilePresetsTable(source, PRESET_ROWS))
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      const id = row[0].slice(1, -1)
      for (let level = 0; level < 6; level++) {
        const value = presetCell(id, level as 0 | 1 | 2 | 3 | 4 | 5, 'mobile')
        expect(row[level + 1], `${id} mobile level ${level}`).toBe(value === undefined ? 'default' : String(value))
      }
    }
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

// docs/TEST-STANDARD.md (issue 1103). The bug it catches: the standard a release operator reads
// names a limit, a required check or a browser the release tools no longer use, so a machine that
// cannot run a check looks able to (24 December 2026: the list of core browser checks named no
// browser, and eight of its ten scripts start WebKit).
describe('the generated test standard tables match the release tools', () => {
  const file = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8')
  const tiers = file('tools/release-tiers.mjs')
  // The tier runner is plain JavaScript with no types of its own: load it by a computed path and
  // say here which of its exports the tables are checked against.
  let runner: {
    TIER_TIMEOUT_DEFAULTS: { branch: number; beta: number; production: number }
    MIN_PRODUCTION_TIMEOUT_S: number
    CAVE_REPORT_TIMEOUT_S: number
    REQUIRED_BETA_CHECKS: readonly string[]
    REQUIRED_PRODUCTION_CHECKS: readonly string[]
  }
  beforeAll(async () => { runner = await import(/* @vite-ignore */ new URL('../../tools/release-tiers.mjs', import.meta.url).href) })

  it('limits: each tier limit is the one the tier runner holds', () => {
    const rows = cells(testLimitsTable(file('vite.config.ts'), tiers))
    const seconds = (label: string) => Number(rows.find(row => row[0].startsWith(label))![1])
    expect(seconds('Branch tier')).toBe(runner.TIER_TIMEOUT_DEFAULTS.branch)
    expect(seconds('Beta tier')).toBe(runner.TIER_TIMEOUT_DEFAULTS.beta)
    expect(seconds('Production tier')).toBe(runner.TIER_TIMEOUT_DEFAULTS.production)
    expect(seconds('Shortest limit')).toBe(runner.MIN_PRODUCTION_TIMEOUT_S)
    expect(seconds('Cave drive report')).toBe(runner.CAVE_REPORT_TIMEOUT_S)
    expect(seconds('One test')).toBeGreaterThan(0)
  })

  it('checks: every required check has a row, and every core browser check names a browser', () => {
    const core: string[] = JSON.parse(file('ops/browser-core.json'))
    const rows = cells(releaseChecksTable(tiers, core, file))
    expect(rows.filter(row => row[0] === 'Beta').map(row => row[1])).toEqual(runner.REQUIRED_BETA_CHECKS.map(name => `\`${name}\``))
    expect(rows.filter(row => row[1] === '`browser-core`').map(row => row[2])).toEqual(core.map(name => `\`tests/ui/${name}.mjs\``))
    expect(rows.filter(row => row[0] === 'Production' && row[1] !== '`browser-core`').map(row => row[1]))
      .toEqual(runner.REQUIRED_PRODUCTION_CHECKS.filter(name => name !== 'browser-core').map(name => `\`${name}\``))
    for (const row of rows.filter(row => row[0] === 'Production')) expect(row[3], row[2]).toMatch(/Chrome|WebKit|Firefox/)
  })
})
