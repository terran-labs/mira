#!/usr/bin/env node
/**
 * Living documents: standards that must stay true as the game changes (docs/living-docs.json).
 *
 *   node tools/living-docs.mjs sync     rewrite every generated block from the code it mirrors
 *   node tools/living-docs.mjs check    exit 1 if a generated block is out of date or a document
 *                                       is missing its review line (run by tools/living-docs.test.mjs)
 *   node tools/living-docs.mjs report   list, per document, the watched files that changed since
 *                                       the document was last edited (advice, never a failure)
 *
 * Numbers that live in code are copied into the documents by `sync`, between markers, so nobody
 * keeps them in step by hand. Numbers that were measured carry their date and source in the
 * text; `report` says when the code under them has moved on.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = path => readFileSync(join(ROOT, path), 'utf8')

export function registry(root = ROOT) {
  return JSON.parse(readFileSync(join(root, 'docs/living-docs.json'), 'utf8')).documents
}

/** The graphics level table, from LEVELS in src/core/quality.ts. */
export function levelsTable(source) {
  const body = /export const LEVELS[^=]*=\s*\[([\s\S]*?)\n\]/.exec(source)?.[1]
  if (!body) throw new Error('LEVELS not found in src/core/quality.ts')
  const rows = [...body.matchAll(/\{([^}]*)\}/g)].map(([, fields]) =>
    Object.fromEntries([...fields.matchAll(/(\w+):\s*('[^']*'|[\w.]+)/g)].map(([, key, value]) => [key, value.replace(/'/g, '')])))
  if (rows.length !== 6) throw new Error(`Expected six graphics levels, found ${rows.length}`)
  const head = '| Level | Start pixel ratio | Target fps | Particles | Shadows | Draw distance (m) | Detail scale | Post chain |\n|---|---|---|---|---|---|---|---|'
  return [head, ...rows.map((r, i) =>
    `| ${i} ${r.name} | ${r.pixelRatio} | ${r.targetFps} | ${r.particles} | ${r.shadows} | ${r.drawDistance} | ${r.detail} | ${r.postTier} |`)].join('\n')
}

/** Chosen rows of PRESET_TABLE in src/core/quality.ts, one value per graphics level. */
export function presetsTable(source, ids) {
  const head = '| Setting | Minimal | Low | Medium | High | Ultra | Cinematic |\n|---|---|---|---|---|---|---|'
  const rows = ids.map(id => {
    const cells = new RegExp(`'${id.replace(/\./g, '\\.')}':\\s*\\[([^\\]]*)\\]`).exec(source)?.[1]
    if (!cells) throw new Error(`${id} not found in PRESET_TABLE`)
    const values = cells.split(',').map(cell => cell.trim()).map(cell => cell === 'D' ? 'default' : cell)
    if (values.length !== 6) throw new Error(`${id} does not have six values`)
    return `| \`${id}\` | ${values.join(' | ')} |`
  })
  return [head, ...rows].join('\n')
}

const GENERATORS = {
  levels: () => levelsTable(read('src/core/quality.ts')),
  presets: () => presetsTable(read('src/core/quality.ts'), ['vehicle.detailNear', 'lava.particleBudget', 'water.seabedLife', 'water.rippleSize']),
}

/** Replace each `<!-- generated:name -->` block in the text with its generator's output. */
export function fill(text, generators = GENERATORS) {
  return text.replace(/(<!-- generated:(\w+)[^>]*-->\n)[\s\S]*?(\n<!-- \/generated:\2 -->)/g, (whole, open, name, close) => {
    if (!generators[name]) throw new Error(`No generator named ${name}`)
    return open + generators[name]() + close
  })
}

/** Problems that fail the check: a stale generated block, a declared block missing, no review line. */
export function problems(root = ROOT) {
  const found = []
  for (const entry of registry(root)) {
    let text
    try { text = readFileSync(join(root, entry.path), 'utf8') } catch { found.push(`${entry.path}: listed in docs/living-docs.json but missing`); continue }
    if (fill(text) !== text) found.push(`${entry.path}: a generated block is out of date. Run: node tools/living-docs.mjs sync`)
    for (const name of entry.generated ?? []) {
      if (!text.includes(`<!-- generated:${name}`)) found.push(`${entry.path}: the generated block "${name}" is declared but not in the document`)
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
