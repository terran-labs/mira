// node --test tools/living-docs.test.mjs
// The bug this catches: a standard that agents follow quotes a budget the game no longer uses.
// tests/core/living-docs-quality.test.ts (vitest) checks the text parse against the real module.
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { axisTable, fill, levelsTable, mobileLevelsTable, mobilePresetsTable, presetsTable, problems, PRODUCTION_CHECK_TOOLS, releaseChecksTable, testLimitsTable } from './living-docs.mjs'
import { BROWSER_CORE_TIMEOUT_S, CAVE_REPORT_TIMEOUT_S, MIN_PRODUCTION_TIMEOUT_S, REQUIRED_BETA_CHECKS, REQUIRED_PRODUCTION_CHECKS, SWEEPS_TIMEOUT_S, TIER_TIMEOUT_DEFAULTS } from './release-tiers.mjs'

// The tier runner's own source: the generators read it as text, the tests compare with its exports.
const tiersSource = readFileSync(new URL('./release-tiers.mjs', import.meta.url), 'utf8')

test('the living documents are in step with the code they quote', () => {
  assert.deepEqual(problems(), [])
})

test('the level table is read from the LEVELS literal', () => {
  const level = (name, ratio, bots) => `  { name: '${name}', pixelRatio: ${ratio}, targetFps: 60, shadows: 1, shading: 1, particles: 960, bots: ${bots}, drawDistance: 1400, detail: 0.75, postTier: 'lite' },`
  const source = `export const LEVELS: readonly LevelBudget[] = [\n${['A', 'B', 'C', 'D', 'E', 'F'].map((n, i) => level(n, 1 + i / 4, i === 5 ? 'MAX_WORLD_BOTS' : 4)).join('\n')}\n]`
  const table = levelsTable(source)
  assert.match(table, /\| 0 A \| 1 \| 60 \| 960 \| 1 \| 4 \| 1400 \| 0\.75 \| lite \|/)
  assert.match(table, /\| 5 F \| 2\.25 \| 60 \| 960 \| 1 \| all \|/)
  assert.throws(() => levelsTable('export const LEVELS = [\n  { name: \'Only\' },\n]'), /six graphics levels/)
  assert.throws(() => levelsTable(`export const LEVELS = [\n${Array(6).fill("  { name: 'X', pixelRatio: 1 },").join('\n')}\n]`), /has no targetFps/)
})

test('the phone level table and override rows are read from MOBILE_LEVELS and MOBILE_PRESET_OVERRIDES', () => {
  const level = (name, ratio, bots, tier = 'lite') => `  { name: '${name}', pixelRatio: ${ratio}, targetFps: 60, shadows: 1, shading: 2, particles: 720, bots: ${bots}, drawDistance: 1200, detail: 0.75, postTier: '${tier}' },`
  const ratios = [0.8, 0.85, 0.9, 1.25, 1.25, 1.35]
  const source = [
    `export const MOBILE_LEVELS: readonly LevelBudget[] = [\n${['A', 'B', 'C', 'D', 'E', 'F'].map((n, i) => level(n, ratios[i], i === 5 ? 'MAX_WORLD_BOTS' : 4, i === 4 ? 'lite' : 'full')).join('\n')}\n]`,
    "const PRESET_TABLE = {\n  'post.clouds': [0, 0, 0, D, D, D],\n  'gfx.fogBanks': [0, 1, 2, 2, 2, 2],\n}",
    "const MOBILE_PRESET_OVERRIDES = {\n  'post.clouds': [0, 0, 0, 0, D, D],\n}",
  ].join('\n')
  const levels = mobileLevelsTable(source)
  assert.match(levels, /\| 4 E \| 1\.25 \| 60 \| 720 \| 1 \| 4 \| 1200 \| 0\.75 \| lite \|/)
  assert.match(levels, /\| 5 F \| 1\.35 \| 60 \| 720 \| 1 \| all \|/)
  const overrides = mobilePresetsTable(source, ['post.clouds', 'gfx.fogBanks'])
  assert.match(overrides, /\| `post\.clouds` \| 0 \| 0 \| 0 \| 0 \| default \| default \|/)
  assert.ok(!overrides.includes('gfx.fogBanks'))
  assert.throws(() => mobilePresetsTable('const PRESET_TABLE = {}', ['post.clouds']), /MOBILE_PRESET_OVERRIDES not found/)
})

test('preset rows name the parameter default plainly and follow a named row', () => {
  const source = `const highOn: PresetRow = [0, 0, 0, D, D, D]\nconst T = {\n  'a.b': [0, 0, 1, D, D, D],\n  'post.x': highOn,\n  'post.y': nowhere,\n}`
  assert.match(presetsTable(source, ['a.b']), /\| `a\.b` \| 0 \| 0 \| 1 \| default \| default \| default \|/)
  assert.match(presetsTable(source, ['post.x']), /\| `post\.x` \| 0 \| 0 \| 0 \| default \| default \| default \|/)
  assert.throws(() => presetsTable(source, ['post.y']), /not an array literal/)
  assert.throws(() => presetsTable('', ['a.b']), /not found/)
})

test('the axis table reads the cap, scale and thermal constants', () => {
  const source = [
    "export function defaultFrameCap(deviceClass: DeviceClass = deviceClassSync()): number { return deviceClass === 'desktop' ? 0 : 60 }",
    'export const FRAME_CAP_CHOICES = [30, 60, 90, 0] as const',
    "export function defaultMaxPixelRatio(deviceClass: DeviceClass = deviceClassSync()): number { return deviceClass === 'desktop' ? 2 : 1.5 }",
    'export const RESOLUTION_LADDER = [2, 1.5, 1.25, 1, 0.85, 0.7, 0.6] as const',
    'export const GOVERNOR = {\n  warmupMs: 5000,\n  thermalHoldAt: 2,\n  thermalDropAt: 3,\n}',
  ].join('\n')
  const table = axisTable(source)
  assert.match(table, /\| Frame-rate cap by default \(Hz\) \| 60 \| display maximum \|/)
  assert.match(table, /\| Frame-rate cap choices \(Hz\) \| 30, 60, 90, display maximum \| same \|/)
  assert.match(table, /\| Highest automatic render scale \(pixel ratio\) \| 1\.5 \| 2 \|/)
  assert.match(table, /\| Resolution axis \(pixel ratios, richest first\) \| 2, 1\.5, 1\.25, 1, 0\.85, 0\.7, 0\.6 \|/)
  assert.match(table, /stops level climbs \| 2 \|/)
  assert.match(table, /drops a level \| 3 \|/)
  assert.throws(() => axisTable(source.replace("? 0 : 60", '? zero : sixty')), /defaultFrameCap/)
})

test('only the text between markers is replaced, and an empty block is filled', () => {
  const text = 'before\n<!-- generated:x (do not edit) -->\nold\n<!-- /generated:x -->\nafter\n'
  assert.equal(fill(text, { x: () => 'new' }), 'before\n<!-- generated:x (do not edit) -->\nnew\n<!-- /generated:x -->\nafter\n')
  // A block just opened has no body yet; it must still be written, not skipped in silence.
  assert.equal(fill('<!-- generated:x -->\n<!-- /generated:x -->', { x: () => 'new' }), '<!-- generated:x -->\nnew\n<!-- /generated:x -->')
  assert.throws(() => fill(text, {}), /No generator/)
})

test('the limits table reads the test timeout and the tier limits, and fails loudly when one is reshaped', () => {
  const config = 'export default defineConfig({ test: {\n    testTimeout: 60_000,\n    hookTimeout: 30_000,\n  } })'
  const table = testLimitsTable(config, tiersSource)
  assert.match(table, /\| One test \| 60 \|/)
  assert.match(table, /\| One setup or teardown hook \| 30 \|/)
  // What the table prints for the tiers is what the tier runner holds.
  assert.match(table, new RegExp(`\\| Branch tier, whole job \\| ${TIER_TIMEOUT_DEFAULTS.branch} \\|`))
  assert.match(table, new RegExp(`\\| Beta tier, whole job \\| ${TIER_TIMEOUT_DEFAULTS.beta} \\|`))
  assert.match(table, new RegExp(`\\| Production tier, whole job \\| ${TIER_TIMEOUT_DEFAULTS.production} \\|`))
  assert.match(table, new RegExp(`accepts \\| ${MIN_PRODUCTION_TIMEOUT_S} \\|`))
  assert.match(table, new RegExp(`at the beta cut \\| ${BROWSER_CORE_TIMEOUT_S} \\|`))
  assert.match(table, new RegExp(`Long sweeps [^|]*\\| ${SWEEPS_TIMEOUT_S} \\|`))
  assert.match(table, new RegExp(`Cave drive report \\(a report, never a verdict\\) \\| ${CAVE_REPORT_TIMEOUT_S} \\|`))
  assert.throws(() => testLimitsTable('export default {}', tiersSource), /testTimeout not found/)
  assert.throws(() => testLimitsTable(config, tiersSource.replace('MIN_PRODUCTION_TIMEOUT_S = ', 'MIN_PRODUCTION_TIMEOUT_S: number = Number(')), /MIN_PRODUCTION_TIMEOUT_S not found/)
})

test('the release checks table names every required check and the browsers its script starts', () => {
  const scripts = {
    'tests/ui/one.mjs': "import { chromium } from 'playwright-core'\nconst b = await chromium.launch({ channel: 'chrome' })",
    'tests/ui/two.mjs': "import { webkit, devices } from 'playwright-core'\nconst b = await webkit.launch()",
    // Launched through a variable that holds one engine or the other.
    'tests/ui/three.mjs': "import { chromium, webkit } from 'playwright-core'\nfor (const engine of [chromium, webkit]) await engine.launch()",
  }
  const scriptOf = path => scripts[path] ?? "import { chromium } from 'playwright-core'\nawait chromium.launch()"
  const table = releaseChecksTable(tiersSource, ['one', 'two', 'three'], scriptOf)
  assert.match(table, /\| Production \| `browser-core` \| `tests\/ui\/one\.mjs` \| Chrome \|/)
  assert.match(table, /\| Production \| `browser-core` \| `tests\/ui\/two\.mjs` \| WebKit \|/)
  assert.match(table, /\| Production \| `browser-core` \| `tests\/ui\/three\.mjs` \| Chrome and WebKit \|/)
  for (const name of REQUIRED_BETA_CHECKS) assert.ok(table.includes(`| Beta | \`${name}\` |`), name)
  // Every required production check has a row and a script; a new check without one fails here.
  for (const name of REQUIRED_PRODUCTION_CHECKS) assert.ok(table.includes(`| Production | \`${name}\` |`), name)
  assert.deepEqual(Object.keys(PRODUCTION_CHECK_TOOLS).sort(), REQUIRED_PRODUCTION_CHECKS.filter(name => name !== 'browser-core').sort())
  assert.throws(() => releaseChecksTable(tiersSource, ['one'], () => 'no browser here'), /launches no browser/)
})

test('the shared launcher names Chrome by default and an unused import launches nothing', () => {
  const helper = "import { launchCoreBrowser } from '../../tools/lib/core-browser.mjs'"
  const table = source => releaseChecksTable(tiersSource, ['touch'], () => source)
  assert.match(table(`${helper}\nawait launchCoreBrowser()`), /touch\.mjs` \| Chrome \|/)
  assert.throws(() => table(helper), /launches no browser/)
})
