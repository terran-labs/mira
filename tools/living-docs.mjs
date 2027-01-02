#!/usr/bin/env node
/**
 * Living documents: standards that must stay true as the game changes (docs/living-docs.json).
 *
 *   node tools/living-docs.mjs sync     rewrite every generated block from the code it mirrors
 *   node tools/living-docs.mjs check    exit 1 if a generated block is out of date or a document
 *                                       is missing its review line (run by tools/living-docs.test.mjs
 *                                       and by tools/release.sh before anything is built)
 *   node tools/living-docs.mjs report   list, per document, the watched files that changed since
 *                                       the document was last edited (advice, never a failure)
 *
 * Numbers that live in code are copied into the documents by `sync`, between markers, so nobody
 * keeps them in step by hand. Numbers that were measured carry their date and source in the
 * text; `report` says when the code under them has moved on.
 *
 * The generators read src/core/quality.ts as text, not as a module (the tool runs under plain
 * node, with no TypeScript loader). tests/core/living-docs-quality.test.ts imports the module
 * and checks that what the text parse produced is what the code holds, so a change to how the
 * constants are written fails a test instead of printing a wrong table.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { limitsTable } from './build-size-check.mjs'
import { coreBrowserName } from './lib/core-browser.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = path => readFileSync(join(ROOT, path), 'utf8')

export function registry(root = ROOT) {
  return JSON.parse(readFileSync(join(root, 'docs/living-docs.json'), 'utf8')).documents
}

/** A `const NAME = [a, b, c]` literal in the source, as trimmed cell strings; null when absent. */
function arrayLiteral(source, name) {
  const cells = new RegExp(`(?:const|let)\\s+${name}\\b[^=]*=\\s*\\[([^\\]]*)\\]`).exec(source)?.[1]
  return cells == null ? null : cells.split(',').map(cell => cell.trim()).filter(Boolean)
}

function parseLevelsTable(source, constName, label) {
  const body = new RegExp(`export const ${constName}[^=]*=\\s*\\[([\\s\\S]*?)\\n\\]`).exec(source)?.[1]
  if (!body) throw new Error(`${constName} not found in src/core/quality.ts`)
  const rows = [...body.matchAll(/\{([^}]*)\}/g)].map(([, fields]) =>
    Object.fromEntries([...fields.matchAll(/(\w+):\s*('[^']*'|[\w.]+)/g)].map(([, key, value]) => [key, value.replace(/'/g, '')])))
  if (rows.length !== 6) throw new Error(`Expected six graphics levels in ${constName}, found ${rows.length}`)
  const columns = ['name', 'pixelRatio', 'targetFps', 'particles', 'shadows', 'bots', 'drawDistance', 'detail', 'postTier']
  for (const row of rows) for (const key of columns) if (!(key in row)) throw new Error(`Level ${row.name ?? '?'} has no ${key}; the ${constName} literal changed shape`)
  // MAX_WORLD_BOTS (shared/params.ts) is every bot the world allows; the table says so in words.
  const bots = value => value === 'MAX_WORLD_BOTS' ? 'all' : value
  const head = `| ${label} | Start pixel ratio | Target fps | Particles | Shadows | Bots | Draw distance (m) | Detail scale | Post chain |\n|---|---|---|---|---|---|---|---|---|`
  return [head, ...rows.map((r, i) =>
    `| ${i} ${r.name} | ${r.pixelRatio} | ${r.targetFps} | ${r.particles} | ${r.shadows} | ${bots(r.bots)} | ${r.drawDistance} | ${r.detail} | ${r.postTier} |`)].join('\n')
}

/** The desktop graphics level table, from LEVELS in src/core/quality.ts. */
export function levelsTable(source) { return parseLevelsTable(source, 'LEVELS', 'Level') }

/** The phone and tablet graphics level table, from MOBILE_LEVELS in src/core/quality.ts. */
export function mobileLevelsTable(source) { return parseLevelsTable(source, 'MOBILE_LEVELS', 'Phone level') }

function parsePresetRow(source, section, id) {
  const value = new RegExp(`'${id.replace(/\./g, '\\.')}':\\s*(\\[[^\\]]*\\]|\\w+)`).exec(section)?.[1]
  if (!value) return null
  const cells = value.startsWith('[') ? value.slice(1, -1).split(',').map(cell => cell.trim()) : arrayLiteral(source, value)
  if (!cells) throw new Error(`${id} refers to ${value}, which is not an array literal in the file`)
  const values = cells.map(cell => cell === 'D' ? 'default' : cell)
  if (values.length !== 6) throw new Error(`${id} does not have six values`)
  return values
}

/**
 * Chosen rows of PRESET_TABLE in src/core/quality.ts, one value per graphics level. A row may be
 * an array literal or the name of one declared above the table (`highOn`, `off4`); `D` is the
 * parameter's own default.
 */
export function presetsTable(source, ids) {
  const start = source.indexOf('const PRESET_TABLE')
  const end = source.indexOf('const MOBILE_PRESET_OVERRIDES')
  const section = start >= 0 ? source.slice(start, end > start ? end : undefined) : source
  const head = '| Setting | Minimal | Low | Medium | High | Cinematic | Ultra |\n|---|---|---|---|---|---|---|'
  const rows = ids.map(id => {
    const values = parsePresetRow(source, section, id)
    if (!values) throw new Error(`${id} not found in PRESET_TABLE`)
    return `| \`${id}\` | ${values.join(' | ')} |`
  })
  return [head, ...rows].join('\n')
}

/**
 * Rows of PRESET_ROWS that MOBILE_PRESET_OVERRIDES changes for phones and tablets.
 * Keys omitted from MOBILE_PRESET_OVERRIDES inherit their desktop PRESET_TABLE row unchanged.
 */
export function mobilePresetsTable(source, ids) {
  const start = source.indexOf('const MOBILE_PRESET_OVERRIDES')
  if (start < 0) throw new Error('MOBILE_PRESET_OVERRIDES not found in src/core/quality.ts')
  const end = source.indexOf('\n}', start)
  const section = source.slice(start, end > start ? end + 2 : undefined)
  const head = '| Setting (phone override) | Minimal | Low | Medium | High | Cinematic | Ultra |\n|---|---|---|---|---|---|---|'
  const rows = []
  for (const id of ids) {
    const values = parsePresetRow(source, section, id)
    if (values) rows.push(`| \`${id}\` | ${values.join(' | ')} |`)
  }
  if (!rows.length) throw new Error('No MOBILE_PRESET_OVERRIDES rows matched PRESET_ROWS')
  return [head, ...rows].join('\n')
}

/** `return deviceClass === 'desktop' ? a : b` from a one-line device-class function. */
function byDeviceClass(source, name) {
  const m = new RegExp(`export function ${name}\\([^)]*\\)[^{]*\\{\\s*return deviceClass === 'desktop' \\? ([\\d.]+) : ([\\d.]+)`).exec(source)
  if (!m) throw new Error(`${name} is not the one-line device-class function the table expects`)
  return { desktop: m[1], phone: m[2] }
}

/** The frame-rate cap, render-scale and thermal constants the governor applies, from src/core/quality.ts. */
export function axisTable(source) {
  const cap = byDeviceClass(source, 'defaultFrameCap'), ratio = byDeviceClass(source, 'defaultMaxPixelRatio')
  const choices = arrayLiteral(source, 'FRAME_CAP_CHOICES'), ladder = arrayLiteral(source, 'RESOLUTION_LADDER')
  if (!choices || !ladder) throw new Error('FRAME_CAP_CHOICES or RESOLUTION_LADDER not found in src/core/quality.ts')
  const governor = /export const GOVERNOR = \{([\s\S]*?)\n\}/.exec(source)?.[1]
  const thermal = key => { const v = new RegExp(`${key}:\\s*(\\d+)`).exec(governor ?? '')?.[1]; if (!v) throw new Error(`GOVERNOR.${key} not found`); return v }
  const hz = value => value === '0' ? 'display maximum' : value
  return [
    '| Control | Phones and tablets | Desktops | In code |',
    '|---|---|---|---|',
    `| Frame-rate cap by default (Hz) | ${hz(cap.phone)} | ${hz(cap.desktop)} | \`defaultFrameCap\`, \`gfx.frameCap\` |`,
    `| Frame-rate cap choices (Hz) | ${choices.map(hz).join(', ')} | same | \`FRAME_CAP_CHOICES\` |`,
    `| Highest automatic render scale (pixel ratio) | ${ratio.phone} | ${ratio.desktop} | \`defaultMaxPixelRatio\`, \`gfx.maxPixelRatio\` |`,
    `| Resolution axis (pixel ratios, richest first) | ${ladder.join(', ')} | same | \`RESOLUTION_LADDER\` |`,
    `| Host thermal status that stops level climbs | ${thermal('thermalHoldAt')} | not reported | \`GOVERNOR.thermalHoldAt\` |`,
    `| Host thermal status that drops a level | ${thermal('thermalDropAt')} | not reported | \`GOVERNOR.thermalDropAt\` |`,
  ].join('\n')
}

/**
 * What each phone level draws where it starts, from MOBILE_LEVELS and MOBILE_PRESET_OVERRIDES: the
 * canvas, the share of it the scene is drawn at before upscaling, and the scene's pixels beside Medium's.
 */
export function phoneSceneTable(source) {
  const body = /export const MOBILE_LEVELS[^=]*=\s*\[([\s\S]*?)\n\]/.exec(source)?.[1]
  const overrides = source.slice(source.indexOf('const MOBILE_PRESET_OVERRIDES'))
  const rows = [...(body ?? '').matchAll(/\{([^}]*)\}/g)].map(([, f]) => ({
    name: /name: '([^']*)'/.exec(f)?.[1], ratio: Number(/pixelRatio: ([\d.]+)/.exec(f)?.[1]), tier: /postTier: '(\w+)'/.exec(f)?.[1] }))
  if (rows.length !== 6 || rows.some(r => !r.name || !r.tier || !(r.ratio > 0))) throw new Error('MOBILE_LEVELS changed shape')
  const cells = id => {
    const found = new RegExp(`'${id.replace(/\./g, '\\.')}':\\s*\\[([^\\]]*)\\]`).exec(overrides)?.[1].split(',').map(c => c.trim())
    if (found?.length !== 6) throw new Error(`${id} does not have six values in MOBILE_PRESET_OVERRIDES`)
    return found
  }
  const scale = cells('post.taauScale'), alone = cells('post.upscaleAlone'), temporal = cells('post.temporal'), on = cells('post.on')
  const drawn = rows.map((r, i) => {
    const upscales = on[i] === 'true' && temporal[i] !== 'true' && (r.tier === 'lite' || r.tier === 'full' || (r.tier === 'base' && alone[i] === 'true'))
    const share = upscales ? Number(scale[i]) : 1
    if (!(share > 0)) throw new Error(`post.taauScale has no number for ${r.name}`)
    return { ...r, share, pixels: (r.ratio * share) ** 2 }
  })
  return ['| Phone level | Canvas pixel ratio | Scene drawn at, each way | Scene pixels beside Medium |', '|---|---|---|---|',
    ...drawn.map((r, i) => `| ${i} ${r.name} | ${r.ratio} | ${r.share} | ${(r.pixels / drawn[2].pixels).toFixed(2)} |`)].join('\n')
}

/** The hand-over every change of level uses, from src/world/lod/lodTransitions.ts. */
export function lodTransitionTable(source) {
  const value = id => {
    const found = new RegExp(`id: '${id.replace(/\./g, '\\.')}'[^}]*?default: ([\\d.]+)`).exec(source)?.[1]
    if (!found) throw new Error(`${id} not found in src/world/lod/lodTransitions.ts`)
    return found
  }
  return ['| Control | Default | Setting |', '|---|---|---|',
    `| Both levels drawn for | ${value('lod.fadeSeconds')} s | \`lod.fadeSeconds\` |`,
    `| Margin past a switch point | ${Number((100 * value('lod.hysteresis')).toFixed(1))}% of its distance | \`lod.hysteresis\` |`].join('\n')
}

export const PRESET_ROWS = ['terrain.clipmapSpacing', 'terrain.lodRadius', 'terrain.lodMaxStep', 'terrain.microDisplacementScale', 'terrain.cliffGeologyDetail', 'gfx.shadowQuality', 'light.plantShadowReach', 'gfx.vehicleShading', 'gfx.glassBlur', 'vehicle.detailNear', 'cyber.vapor', 'lava.particleBudget', 'thunder.chargeDetail', 'water.seabedLife', 'fauna.range', 'fauna.detail', 'fauna.residentNear', 'fauna.residentMid', 'water.mireNightGlow', 'bases.nightLights', 'water.rippleSize', 'water.riverStones', 'gfx.fogBanks', 'post.shafts', 'sky.limbShafts', 'post.clouds', 'post.cloudScale', 'post.cloudSteps', 'post.cloudLightTaps', 'post.cloudShape', 'post.cloudHighRes', 'post.cloudSun', 'post.cloudGround', 'weather.cloudShadows', 'post.underwaterFocus', 'post.underwaterFocusScale', 'post.volumetricFog', 'post.volumetricFogSteps', 'post.volumetricFogScale', 'post.froxelSlices', 'light.landShadow', 'sky.atmoRaySteps', 'sky.viewLut', 'sky.ionoLayers', 'sky.volcanicSteps', 'post.ao', 'post.contact', 'post.bloom', 'post.temporal', 'post.taauScale', 'post.gi']

/** A whole number constant, `NAME = 5400` or `name: 60_000`, from a source text. */
function numberIn(source, name, where) {
  const found = new RegExp(`\\b${name}\\s*[:=]\\s*([\\d_]+)`).exec(source)?.[1]
  if (!found) throw new Error(`${name} not found in ${where}`)
  return Number(found.replace(/_/g, ''))
}

/** The names in `NAME = Object.freeze([...])`, in order. */
function namesIn(source, name, where) {
  const body = new RegExp(`\\b${name}\\s*=\\s*Object\\.freeze\\(\\[([^\\]]*)\\]`).exec(source)?.[1]
  const names = [...(body ?? '').matchAll(/'([^']+)'/g)].map(([, n]) => n)
  if (!names.length) throw new Error(`${name} not found in ${where}`)
  return names
}

/**
 * The time limits a test run meets (docs/TEST-STANDARD.md), from vite.config.ts and
 * tools/release-tiers.mjs. Both are read as text, like the quality tables above.
 */
export function testLimitsTable(viteConfig, tiers) {
  const seconds = ms => ms / 1000
  const tier = name => numberIn(/TIER_TIMEOUT_DEFAULTS = Object\.freeze\(\{([^}]*)\}/.exec(tiers)?.[1] ?? '', name, 'TIER_TIMEOUT_DEFAULTS')
  return [
    '| Limit | Seconds | In code |',
    '|---|---:|---|',
    `| One test | ${seconds(numberIn(viteConfig, 'testTimeout', 'vite.config.ts'))} | \`testTimeout\`, \`vite.config.ts\` |`,
    `| One setup or teardown hook | ${seconds(numberIn(viteConfig, 'hookTimeout', 'vite.config.ts'))} | \`hookTimeout\`, \`vite.config.ts\` |`,
    `| Branch tier, whole job | ${tier('branch')} | \`TIER_TIMEOUT_DEFAULTS.branch\` |`,
    `| Beta tier, whole job | ${tier('beta')} | \`TIER_TIMEOUT_DEFAULTS.beta\` |`,
    `| Production tier, whole job | ${tier('production')} | \`TIER_TIMEOUT_DEFAULTS.production\` |`,
    `| Shortest limit the production tier accepts | ${numberIn(tiers, 'MIN_PRODUCTION_TIMEOUT_S', 'tools/release-tiers.mjs')} | \`MIN_PRODUCTION_TIMEOUT_S\` |`,
    `| Core browser checks, run at the beta cut | ${numberIn(tiers, 'BROWSER_CORE_TIMEOUT_S', 'tools/release-tiers.mjs')} | \`BROWSER_CORE_TIMEOUT_S\` |`,
    `| Long sweeps (a report, unless \`MIRA_SWEEPS_REQUIRED=1\`) | ${numberIn(tiers, 'SWEEPS_TIMEOUT_S', 'tools/release-tiers.mjs')} | \`SWEEPS_TIMEOUT_S\` |`,
    `| Cave drive report (a report, never a verdict) | ${numberIn(tiers, 'CAVE_REPORT_TIMEOUT_S', 'tools/release-tiers.mjs')} | \`CAVE_REPORT_TIMEOUT_S\` |`,
  ].join('\n')
}

/**
 * What each release tier requires and which browsers its checks start by default.
 */
export function releaseChecksTable(tiers, coreNames, scriptOf) {
  const engines = path => {
    const source = scriptOf(path)
    // Read the shared launcher's default even when the person syncing opted into WebKit.
    const shared = source.includes('tools/lib/core-browser.mjs') && /\blaunchCoreBrowser\s*\(/.test(source)
    const defaultEngine = coreBrowserName({}) === 'chrome' ? 'chromium' : 'webkit'
    // An engine passed through a variable must also be imported. A string like 'webkit'
    // in an opt-in condition or output label does not launch it.
    const found = ['chromium', 'webkit', 'firefox'].filter(engine =>
      (shared && engine === defaultEngine) || source.includes(`${engine}.launch(`) ||
      (source.includes('.launch(') && new RegExp(`import\\s*\\{[^}]*\\b${engine}\\b[^}]*\\}\\s*from\\s*['"]playwright(?:-core)?['"]`).test(source) &&
        (source.match(new RegExp(`\\b${engine}\\b`, 'g')) ?? []).length > 1))
    if (!found.length) throw new Error(`${path} launches no browser the table can name`)
    return found.map(engine => engine === 'chromium' ? 'Chrome' : engine === 'webkit' ? 'WebKit' : 'Firefox').join(' and ')
  }
  const tool = name => PRODUCTION_CHECK_TOOLS[name] ?? (() => { throw new Error(`No tool is named for the production check ${name}`) })()
  return [
    '| Tier | Required check | Runs | Browsers it starts |',
    '|---|---|---|---|',
    ...namesIn(tiers, 'REQUIRED_BETA_CHECKS', 'tools/release-tiers.mjs').map(name => `| Beta | \`${name}\` | | none |`),
    ...coreNames.map(name => `| Production | \`browser-core\` | \`tests/ui/${name}.mjs\` | ${engines(`tests/ui/${name}.mjs`)} |`),
    ...namesIn(tiers, 'REQUIRED_PRODUCTION_CHECKS', 'tools/release-tiers.mjs').filter(name => name !== 'browser-core')
      .map(name => `| Production | \`${name}\` | \`${tool(name)}\` | ${engines(tool(name))} |`),
  ].join('\n')
}

/** The script each required production check runs (tools/release-tiers.mjs, runProductionTier). */
export const PRODUCTION_CHECK_TOOLS = {
  'gl-error-probe': 'tools/gl-error-probe.mjs',
  'quality-frame-cost': 'tools/quality-frame-cost.mjs',
  'vehicle-switch-cost': 'tools/vehicle-switch-cost.mjs',
  'latency-smoke': 'tools/net-smoke.mjs',
  'runtime-assets': 'tools/runtime-assets-check.mjs',
  'reconnect-check': 'tools/reconnect-check.mjs',
}

const GENERATORS = {
  testLimits: () => testLimitsTable(read('vite.config.ts'), read('tools/release-tiers.mjs')),
  releaseChecks: () => releaseChecksTable(read('tools/release-tiers.mjs'), JSON.parse(read('ops/browser-core.json')), read),
  buildSize: () => limitsTable(),
  levels: () => levelsTable(read('src/core/quality.ts')),
  mobileLevels: () => mobileLevelsTable(read('src/core/quality.ts')),
  presets: () => presetsTable(read('src/core/quality.ts'), PRESET_ROWS),
  mobilePresets: () => mobilePresetsTable(read('src/core/quality.ts'), PRESET_ROWS),
  axis: () => axisTable(read('src/core/quality.ts')),
  phoneScene: () => phoneSceneTable(read('src/core/quality.ts')),
  lodTransition: () => lodTransitionTable(read('src/world/lod/lodTransitions.ts')),
  terrainRings: () => {
    const radii = arrayLiteral(read('shared/terrainLod.ts'), 'TERRAIN_LOD_RADII')
    if (!radii?.length || radii.some(r => !Number.isInteger(Number(r)))) throw new Error('Missing terrain radius ladder')
    return [
      '| Radius (cells) | Reach at 2 m spacing | Centre triangles | Triangles per surrounding ring |',
      '|---:|---:|---:|---:|',
      ...radii.map(r => `| ${r} | ${2 * r} m | ${8 * r * r} | ${6 * r * r} |`),
    ].join('\n')
  },
}

/** A whole `<!-- generated:name -->` ... `<!-- /generated:name -->` block, empty ones included. */
const BLOCK = /(<!-- generated:(\w+)[^>]*-->)[\s\S]*?(<!-- \/generated:\2 -->)/g

/** Replace each generated block in the text with its generator's output. */
export function fill(text, generators = GENERATORS) {
  return text.replace(BLOCK, (whole, open, name, close) => {
    if (!generators[name]) throw new Error(`No generator named ${name}`)
    return `${open}\n${generators[name]()}\n${close}`
  })
}

/** Problems that fail the check: a stale generated block, a declared block missing, no review line. */
export function problems(root = ROOT) {
  const found = []
  for (const entry of registry(root)) {
    let text
    try { text = readFileSync(join(root, entry.path), 'utf8') } catch { found.push(`${entry.path}: listed in docs/living-docs.json but missing`); continue }
    if (fill(text) !== text) found.push(`${entry.path}: a generated block is out of date. Run: node tools/living-docs.mjs sync`)
    const present = new Set([...text.matchAll(BLOCK)].map(([, , name]) => name))
    for (const name of entry.generated ?? []) {
      if (!present.has(name)) found.push(`${entry.path}: the generated block "${name}" is declared but has no complete <!-- generated:${name} --> ... <!-- /generated:${name} --> block`)
    }
    if (!/^Last reviewed: \d{4}-\d{2}-\d{2}/m.test(text)) found.push(`${entry.path}: no "Last reviewed: YYYY-MM-DD" line`)
  }
  return found
}

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
}

/** Per document: commits that touched its watched paths since the document itself last changed. */
export function drift() {
  return registry().map(entry => {
    const last = git('log', '-1', '--format=%H %cs', '--', entry.path)
    if (!last) return { path: entry.path, since: 'never committed', commits: [] }
    const [hash, day] = last.split(' ')
    const commits = entry.watches?.length
      ? git('log', '--format=%h %cs %s', `${hash}..HEAD`, '--', ...entry.watches).split('\n').filter(Boolean)
      : []
    return { path: entry.path, since: day, commits }
  })
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const command = process.argv[2]
  if (command === 'sync') {
    for (const entry of registry()) {
      const text = read(entry.path), next = fill(text)
      if (next !== text) { writeFileSync(join(ROOT, entry.path), next); console.log(`updated ${entry.path}`) }
    }
  } else if (command === 'check') {
    const found = problems()
    for (const line of found) console.error(line)
    console.log(found.length ? `LIVING DOCS: ${found.length} problem(s)` : 'LIVING DOCS OK')
    process.exit(found.length ? 1 : 0)
  } else if (command === 'report') {
    for (const { path, since, commits } of drift()) {
      console.log(`${path} (last edited ${since}): ${commits.length} change(s) to what it describes since then`)
      for (const line of commits.slice(0, 12)) console.log(`  ${line}`)
      if (commits.length > 12) console.log(`  and ${commits.length - 12} more`)
    }
  } else {
    console.error('Usage: node tools/living-docs.mjs sync | check | report')
    process.exit(2)
  }
}
