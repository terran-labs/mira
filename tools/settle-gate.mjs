#!/usr/bin/env node
/**
 * Wait until an address serves a frozen build everywhere we can see (tools/release.sh `settle`).
 * Cloudflare's edges switch deployments over minutes, and a page can get one build's HTML and the
 * other's missing files.
 *
 *   node tools/settle-gate.mjs <url> <frozen dir> <log> [--feed] [--frozen [--new-only]]
 *
 * The entry check (tools/check-public-build.mjs: /build.json, the page, its entry assets and,
 * with --feed, the Updates feed) must pass five times in a row, about 6 s apart; any failure
 * starts the count again. Without --frozen that is all, as it always was (rollbacks use this).
 *
 * With --frozen (#723), five entry passes in a row are followed by one pass of the full frozen
 * check (tools/frozen-versions.mjs settle-pass): the versioned page, every file of the new release
 * as its page asks for it (Referer-routed build.json included), its /v/<version>/build.json, the
 * version index and every archived page, byte for byte. Release 3452 failed because the entry
 * check had converged while those were still answered by the previous deployment.
 *  - Clean: settled.
 *  - Only the new release's own routes missing or answered by another generation: the count
 *    starts again and the gate waits on the same deployment.
 *  - Anything else: the gate fails at once. Waiting cannot mend it.
 * Two named deadlines bound the whole wait; running out fails the gate, and release.sh fails the
 * release and rolls back:
 *  - DEADLINE_MS, 180 s: the entry-only settle (rollbacks), as it always was.
 *  - FROZEN_DEADLINE_MS, 300 s: a settle with --frozen. The last release that passed needed about
 *    125 s for its entry settle alone, and each frozen pass adds about 8.5 s of requests plus the
 *    6 s gap and five more entry passes after a stale one, so 180 s would fail healthy deploys
 *    that converge a little late. Every frozen mismatch is logged with its route,
 * HTTP status, build id, version marking, CF-Ray and time. After the gate, release.sh still runs
 * the full frozen check once more with no tolerance at all.
 *
 * Exit 0 when settled, 1 when not. MIRA_SETTLE_INTERVAL_MS and MIRA_SETTLE_DEADLINE_MS exist for
 * the tool tests; a release never sets them.
 */
import { spawn } from 'node:child_process'
import { appendFileSync, realpathSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const TOOLS = dirname(fileURLToPath(import.meta.url))

/** Passes of the entry check in a row before the full frozen check is tried. */
export const ENTRY_PASSES = 5
export const INTERVAL_MS = 6000
/** The entry-only settle's deadline. */
export const DEADLINE_MS = 180_000
/** The deadline of a settle that also waits for the full frozen check (see above). */
export const FROZEN_DEADLINE_MS = 300_000

/**
 * The gate's loop, with its checks and clock passed in so it can be tested.
 * @param {{
 *   entry: () => Promise<boolean>,
 *   frozen?: () => Promise<'pass' | 'retry' | 'fail'>,
 *   passes?: number, intervalMs?: number, deadlineMs?: number,
 *   now?: () => number, sleep?: (ms: number) => Promise<void>, log?: (line: string) => void,
 * }} options
 * @returns {Promise<{ ok: boolean, reason: string, entryRuns: number, frozenRuns: number, ms: number }>}
 */
export async function settleGate({ entry, frozen, passes = ENTRY_PASSES, intervalMs = INTERVAL_MS, deadlineMs = frozen ? FROZEN_DEADLINE_MS : DEADLINE_MS, now = Date.now, sleep = (ms) => new Promise((done) => setTimeout(done, ms)), log = () => {} }) {
  const start = now()
  let streak = 0, entryRuns = 0, frozenRuns = 0
  const done = (ok, reason) => ({ ok, reason, entryRuns, frozenRuns, ms: now() - start })
  for (;;) {
    entryRuns++
    streak = (await entry()) ? streak + 1 : 0
    // As before: the deadline is checked after every entry pass, before anything else.
    if (now() - start >= deadlineMs) return done(false, `timed out after ${Math.round(deadlineMs / 1000)} s (${streak} entry pass(es) in a row, ${frozenRuns} frozen pass(es) tried)`)
    if (streak >= passes) {
      if (!frozen) return done(true, `${passes} entry passes in a row`)
      frozenRuns++
      const verdict = await frozen()
      if (verdict === 'pass') return done(true, `${passes} entry passes in a row and the full frozen check, frozen pass ${frozenRuns}`)
      if (verdict !== 'retry') return done(false, `the full frozen check failed in a way waiting cannot mend (frozen pass ${frozenRuns})`)
      log(`SETTLE: frozen pass ${frozenRuns} found the edge still mixing generations; starting the count again`)
      streak = 0
      if (now() - start >= deadlineMs) return done(false, `timed out after ${Math.round(deadlineMs / 1000)} s with the edge still mixing generations (${frozenRuns} frozen pass(es) tried)`)
    }
    await sleep(intervalMs)
  }
}

/** Run a tool, appending everything it prints to `log`; resolves with its exit code. */
function run(args, log) {
  return new Promise((done) => {
    const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const out = []
    child.stdout.on('data', (d) => out.push(d))
    child.stderr.on('data', (d) => out.push(d))
    child.on('close', (code) => { appendFileSync(log, Buffer.concat(out)); done(code ?? 1) })
    child.on('error', (error) => { appendFileSync(log, `settle-gate: ${error.message}\n`); done(1) })
  })
}

async function main(argv) {
  const [url, copy, log] = argv
  if (!url || !copy || !log) { console.error('Usage: node tools/settle-gate.mjs <url> <frozen dir> <log> [--feed] [--frozen [--new-only]]'); return 2 }
  const feed = argv.includes('--feed') ? ['--feed'] : []
  const newOnly = argv.includes('--new-only') ? ['--new-only'] : []
  const write = (line) => appendFileSync(log, `${line}\n`)
  const entry = async () => (await run([resolve(TOOLS, 'check-public-build.mjs'), url, copy, ...feed], log)) === 0
  const frozen = argv.includes('--frozen') ? async () => {
    const code = await run([resolve(TOOLS, 'frozen-versions.mjs'), 'settle-pass', url, copy, ...newOnly], log)
    return code === 0 ? 'pass' : code === 75 ? 'retry' : 'fail'
  } : undefined
  const intervalMs = Number(process.env.MIRA_SETTLE_INTERVAL_MS) || INTERVAL_MS
  const deadlineMs = Number(process.env.MIRA_SETTLE_DEADLINE_MS) || (frozen ? FROZEN_DEADLINE_MS : DEADLINE_MS)
  const result = await settleGate({ entry, frozen, intervalMs, deadlineMs, log: write })
  write(`${result.ok ? 'SETTLED' : 'NOT SETTLED'}: ${url} ${result.reason}, ${(result.ms / 1000).toFixed(1)} s, ${result.entryRuns} entry pass(es)`)
  return result.ok ? 0 : 1
}

// realpath: run through a symlinked path (/tmp is one on macOS), a plain comparison is false and
// the gate would exit 0 having checked nothing.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code }, (error) => { console.error(`settle-gate: ${error.message}`); process.exitCode = 1 })
}
