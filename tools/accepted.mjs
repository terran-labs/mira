#!/usr/bin/env node
/**
 * The list of accepted work, and the check that a beta train carries all of it (#1063).
 *
 * "Accepted" used to live in chat, and on 24 December 2026 three accepted changes (#943, #933, #920)
 * had missed three or four betas because nothing compared a train with the list. Each accepted branch
 * is now one git ref on origin, refs/accepted/<branch>, at the exact tip that was reviewed. Git refuses
 * a tip it does not have, only someone who can push can write one, and reading the list needs no
 * GitHub call. The issue stays the record people read: `accept` prints the line to put on it.
 *
 *   node tools/accepted.mjs list                      every accepted branch and its tip
 *   node tools/accepted.mjs accept <branch> [<tip>]   the coordinator: accept a branch at its tip on origin
 *   node tools/accepted.mjs check [<rev>]             tools/ship.sh: does this train (HEAD) carry them all?
 *
 * `accept` refuses a branch when a Nexus job on it, or on a commit it contains, reported a pass while a
 * test in it failed, with no later pass on record: the lost work ledger's page keeps that list.
 *
 * `check` exits 0 when it does, 1 when an accepted tip is missing, 2 when the list could not be read.
 * To leave a branch behind on purpose, say so in a commit on the train, and the next train asks again:
 *   git commit --allow-empty -m "Leave the test audit for the next train" -m "Left-behind: fix/933-test-audit (waits for #1050)"
 * Only commits made on the train itself count, not those a merge brings: a parked work branch says what
 * is left of it with the same trailer on its tip (ops/PROTOCOL.md, tools/lost-work-ledger.mjs).
 * A branch rebased or changed on the way into the train has a new tip: accept that one.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { issueOf } from './unshipped-report.mjs'
import { previousBetaCommit } from './ship-dry.mjs'

const PREFIX = 'refs/accepted/'
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'pipe'] }).trim()

/** Accepted branches from the text of `git ls-remote origin 'refs/accepted/*'`. */
export const parseAccepted = (text) => text.split('\n').filter((l) => l.includes(`\t${PREFIX}`)).map((line) => {
  const [sha, ref] = line.split('\t')
  const branch = ref.trim().slice(PREFIX.length)
  return { branch, sha, issue: issueOf(branch) }
})
export const readAccepted = (cwd) => parseAccepted(git(cwd, 'ls-remote', 'origin', `${PREFIX}*`))

/** Whether `target` holds `sha`: as an ancestor, or commit by commit as the same patch. A commit this checkout lacks is not held. */
export function carries(cwd, target, sha) {
  try { git(cwd, 'merge-base', '--is-ancestor', sha, target); return true } catch { /* not an ancestor, or not here */ }
  try { return !git(cwd, 'cherry', target, sha).split('\n').some((l) => l.startsWith('+')) } catch { return false }
}

/** Branches named by a `Left-behind: <branch> (<why>)` trailer in a git log text of trailer values. A name without a reason does not count. */
export const parseLeftBehind = (text) => new Map(text.split('\n').map((l) => /^\s*(\S+)\s+\((.+)\)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]))

/** Compare a train with the list. @returns { missing, left, carried } */
export function checkTrain(cwd, rev, accepted = readAccepted(cwd)) {
  let previous = null
  try { previous = previousBetaCommit(readFileSync(join(cwd, 'release-notes/betas.tsv'), 'utf8')) } catch { /* the whole history is read */ }
  const left = parseLeftBehind(git(cwd, 'log', '--first-parent', '--no-merges', '--format=%(trailers:key=Left-behind,valueonly)', previous ? `${previous}..${rev}` : rev))
  const out = { missing: [], left: [], carried: [] }
  for (const a of accepted) {
    if (carries(cwd, rev, a.sha)) out.carried.push(a)
    else if (left.has(a.branch)) out.left.push({ ...a, why: left.get(a.branch) })
    else out.missing.push(a)
  }
  return out
}

/**
 * The hidden failures (tools/lib/ledger-judge.mjs) on this branch or inside `sha`, by the ledger's last
 * page: { at, rows }, or null when this machine has no page. A branch that has moved on since still counts:
 * nothing on record says its new tip passes.
 */
export function hiddenIn(cwd, sha, branch) {
  let page
  try { page = JSON.parse(readFileSync(join(dirname(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')), '.runtime/ledger/ledger.json'), 'utf8')) } catch { return null }
  const inside = (commit) => { try { git(cwd, 'merge-base', '--is-ancestor', commit, sha); return true } catch { return false } }
  return { at: page.at, rows: page.rows.filter((r) => r.reasons.some((x) => x.kind === 'hidden-failure') && (r.branch === branch || inside(r.sha))) }
}

function main([command, ...args]) {
  const cwd = git(process.cwd(), 'rev-parse', '--show-toplevel')
  if (command === 'list') {
    const all = readAccepted(cwd)
    for (const a of all) console.log(`${a.sha.slice(0, 9)}  ${a.branch}`)
    console.log(`${all.length} accepted.`)
    return 0
  }
  if (command === 'accept' && args[0]) {
    const branch = args[0].replace(/^(?:origin|refs\/heads)\//, '')
    const [onOrigin] = git(cwd, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')
    if (!onOrigin) { console.error(`accepted: there is no branch ${branch} on origin. Nothing was accepted.`); return 1 }
    const sha = args[1] ? git(cwd, 'rev-parse', '--verify', `${args[1]}^{commit}`) : onOrigin
    const hidden = hiddenIn(cwd, sha, branch)
    if (hidden?.rows.length) {
      for (const r of hidden.rows) console.error(`accepted: ${r.tip} on ${r.branch}. ${r.reasons[0].text} ${r.notes[0]}`)
      console.error(`Nothing was accepted. Get a pass of those files on the branch, or say why it was no fault, then run the ledger again:\n${hidden.rows.map((r) => `  node tools/lost-work-ledger.mjs --answer ${r.key.replace('hidden:', '')} "no fault ..."`).join('\n')}`)
      return 1
    }
    console.log(hidden ? `No hidden test failure on it, by the ledger's page of ${hidden.at}.` : 'Not checked for hidden test failures: there is no ledger page on this machine.')
    git(cwd, 'push', 'origin', `+${sha}:${PREFIX}${branch}`)
    const now = parseAccepted(git(cwd, 'ls-remote', 'origin', `${PREFIX}${branch}`))[0]
    if (now?.sha !== sha) { console.error(`accepted: origin does not list ${branch} at ${sha}. Check it with: node tools/accepted.mjs list`); return 1 }
    const issue = issueOf(branch)
    console.log(`ACCEPTED ${branch} at ${sha}${onOrigin === sha ? '' : ` (the branch itself is at ${onOrigin.slice(0, 9)})`}`)
    console.log(`For ${issue ? `issue #${issue}` : 'its issue'}, one line:\nAccepted: \`${sha.slice(0, 9)}\` on \`${branch}\`, for the next beta.`)
    if (issue) console.log(`And its label: gh issue edit ${issue} --add-label ready-to-merge --remove-label built-unshipped`)
    return 0
  }
  if (command === 'check') {
    const rev = args[0] ?? 'HEAD'
    let result
    try { result = checkTrain(cwd, rev) } catch (error) {
      console.error(`TRAIN CHECK: could not read the accepted list (${String(error.stderr || error.message).trim().split('\n')[0]}). Nothing was compared.`)
      return 2
    }
    for (const a of result.left) console.log(`TRAIN CHECK: left behind by name: ${a.branch} at ${a.sha.slice(0, 9)} (${a.why})`)
    for (const a of result.missing) console.log(`TRAIN CHECK: MISSING ${a.branch} at ${a.sha.slice(0, 9)}${a.issue ? ` (#${a.issue})` : ''}. Merge it, or commit to the train: Left-behind: ${a.branch} (why)`)
    console.log(`TRAIN CHECK: ${result.missing.length ? 'STOP' : 'OK'}, ${result.carried.length} accepted in the train, ${result.left.length} left behind by name, ${result.missing.length} missing`)
    return result.missing.length ? 1 : 0
  }
  console.error('usage: node tools/accepted.mjs list | accept <branch> [<tip>] | check [<rev>]')
  return 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main(process.argv.slice(2)))
