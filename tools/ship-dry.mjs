#!/usr/bin/env node
/**
 * Whether tools/ship.sh runs its pre-deploy dry run for a beta (#706, the coordinator's decision of
 * 15 December 2026).
 *
 * A beta's dry run is a full local release.sh --dry-run: a build, the room server and the smoke
 * tests, before anything is deployed. The staging deploy that follows has its own rollback and
 * acceptance checks, so the dry run earns its few minutes only when the beta could break the
 * multiplayer room: when anything under server/, src/net/ or shared/ (the protocol and the params
 * the room validates), or the Workers config, has changed since the previous beta's commit.
 *
 * MIRA_SHIP_DRY=1 forces the dry run on and MIRA_SHIP_DRY=0 forces it off. When the previous beta
 * or the changed files cannot be read, it runs: a missing answer is never a reason to skip a check.
 *
 *   node tools/ship-dry.mjs      prints one line, "DRY RUN DECISION: run|skip (why)", exit 0
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Paths whose change since the previous beta means the room could break: the dry run runs. */
export const ROOM_PATHS = Object.freeze(['server/', 'src/net/', 'shared/', 'wrangler.toml', 'wrangler.staging.toml'])

/** True when `file` (a repository path) is one of ROOM_PATHS or inside one. */
export const touchesRoom = (file) => ROOM_PATHS.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p))

/**
 * @param {{ force?: string, previous?: string | null, changed?: string[] | null }} input
 *   force: MIRA_SHIP_DRY as set ('1', '0' or unset); previous: the previous beta's commit;
 *   changed: files changed from it to the commit being shipped (null when git could not say).
 * @returns {{ run: boolean, reason: string }}
 */
export function dryRunDecision({ force, previous, changed }) {
  if (force === '1') return { run: true, reason: 'MIRA_SHIP_DRY=1 forces it on' }
  if (force === '0') return { run: false, reason: 'MIRA_SHIP_DRY=0 forces it off' }
  if (!previous) return { run: true, reason: 'no previous beta commit found in release-notes/betas.tsv' }
  if (!changed) return { run: true, reason: `could not list the files changed since the previous beta ${previous}` }
  const room = changed.filter(touchesRoom)
  if (room.length) {
    const shown = room.slice(0, 5).join(', ') + (room.length > 5 ? ` and ${room.length - 5} more` : '')
    return { run: true, reason: `${room.length} room file(s) changed since the previous beta ${previous}: ${shown}` }
  }
  return { run: false, reason: `nothing under ${ROOM_PATHS.join(', ')} changed since the previous beta ${previous}` }
}

/** The last beta's commit in a betas.tsv text (third column; # lines are comments), or null. */
export function previousBetaCommit(tsv) {
  const rows = tsv.split('\n').filter((line) => line.trim() && !line.startsWith('#'))
  const commit = rows.at(-1)?.split('\t')[2]?.trim()
  return commit && /^[0-9a-f]{7,40}$/.test(commit) ? commit : null
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  let previous = null
  let changed = null
  try { previous = previousBetaCommit(readFileSync(resolve(root, 'release-notes/betas.tsv'), 'utf8')) } catch { /* runs */ }
  if (previous) {
    try {
      changed = execFileSync('git', ['diff', '--name-only', `${previous}..HEAD`], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
        .split('\n').filter(Boolean)
    } catch { /* runs */ }
  }
  const { run, reason } = dryRunDecision({ force: process.env.MIRA_SHIP_DRY, previous, changed })
  console.log(`DRY RUN DECISION: ${run ? 'run' : 'skip'} (${reason})`)
}
