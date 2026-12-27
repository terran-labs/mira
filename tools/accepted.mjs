#!/usr/bin/env node
/**
 * The list of accepted work, and the check that a beta train carries all of it (#1063).
 *
 * "Accepted" used to live in chat, and on 24 December 2026 three accepted changes (#943, #933, #920)
 * had missed three or four betas because nothing compared a train with the list. Each accepted branch
 * is now one git ref on origin, refs/accepted/<branch>, at the exact tip that was reviewed. Only someone
 * who can push can write one, and reading the list needs no GitHub call. The issue stays the record
 * people read: `accept` and `withdraw` print the line to put on it.
 *
 *   node tools/accepted.mjs list                      every accepted branch and its tip
 *   node tools/accepted.mjs accept <branch> [<tip>]   the coordinator: accept a branch at its tip on origin; asks Nexus
 *   node tools/accepted.mjs withdraw <branch> "<why>" it is accepted no longer: dropped, or shipped under another name
 *   node tools/accepted.mjs check [<rev>]             tools/ship.sh: does this train (HEAD) carry them all?
 *
 * `accept` takes only commits that are on the branch on origin: it publishes nothing. It first reads the
 * Nexus queue (tools/nexus-collector.mjs) and refuses a branch when a job on it, or on a commit inside
 * it, reported a pass while a test in it failed and nothing inside the tip proves otherwise. That opens a
 * connection to Nexus. When Nexus takes none within five seconds, or cannot be read, it refuses too;
 * --unchecked "<why>" accepts without that check, opens no connection and says so.
 *
 * `check` exits 0 when the train carries everything, 1 when an accepted tip is missing or was taken back
 * by a revert, 2 when the list could not be read. To leave a branch behind on purpose, say so in an
 * EMPTY commit on the train, and the next train asks again:
 *   git commit --allow-empty -m "Leave the test audit for the next train" -m "Left-behind: fix/933-test-audit (waits for #1050)"
 * A parked work branch says what is left of it with the same trailer on its tip (ops/PROTOCOL.md,
 * tools/lost-work-ledger.mjs). Merged or picked onto a train, that must not excuse it, so only empty
 * commits made on the train itself count.
 * A branch rebased or changed on the way into the train has a new tip: accept that one.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readHidden } from './lib/hidden-failures.mjs'
import { ledgerFolder } from './lib/lost-work.mjs'
import { issueOf, resolveLiveBeta } from './unshipped-report.mjs'
import { previousBetaCommit } from './ship-dry.mjs'

const PREFIX = 'refs/accepted/'
const COLLECTOR = fileURLToPath(new URL('./nexus-collector.mjs', import.meta.url))
// A connection that hangs must not hang a release.
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 120_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
const yes = (cwd, ...args) => { try { git(cwd, ...args); return true } catch { return false } }
const inside = (cwd, sha, target) => yes(cwd, 'merge-base', '--is-ancestor', sha, target)
const firstLine = (error) => String(error.stderr || error.message).trim().split('\n')[0]

/** Accepted branches from the text of `git ls-remote origin 'refs/accepted/*'`. */
export const parseAccepted = (text) => text.split('\n').filter((l) => l.includes(`\t${PREFIX}`)).map((line) => {
  const [sha, ref] = line.split('\t')
  const branch = ref.trim().slice(PREFIX.length)
  return { branch, sha, issue: issueOf(branch) }
})
export const readAccepted = (cwd, branch = '*') => parseAccepted(git(cwd, 'ls-remote', 'origin', `${PREFIX}${branch}`))

/** Whether `target` holds `sha`: as an ancestor, or commit by commit as the same patch. A commit this checkout lacks is not held. */
export function carries(cwd, target, sha) {
  if (inside(cwd, sha, target)) return true
  try {
    // A merge in the branch may hold work of its own, and git cherry does not look at merges.
    if (git(cwd, 'rev-list', '--merges', '--max-count=1', `${target}..${sha}`)) return false
    return !git(cwd, 'cherry', target, sha).split('\n').some((l) => l.startsWith('+'))
  } catch { return false }
}

/** Branches named by a `Left-behind: <branch> (<why>)` trailer in a git log text of trailer values. A name without a reason does not count. */
export const parseLeftBehind = (text) => new Map(text.split('\n').map((l) => /^\s*(\S+)\s+\((.+)\)\s*$/.exec(l)).filter(Boolean).map((m) => [m[1], m[2]]))

/** Reverts by git's own words, as [the revert, what it takes back], from thirty days before the previous beta on. One that was itself reverted takes nothing back. */
function reverts(cwd, previous, rev) {
  const pairs = [], undone = new Set(), since = Number(git(cwd, 'show', '-s', '--format=%ct', previous)) - 30 * 86_400
  for (const entry of git(cwd, 'log', '--topo-order', `--since=${since}`, '--grep=This reverts commit', '--format=%x00%H%n%B', rev).split('\0').filter(Boolean)) {
    const by = entry.slice(0, 40)
    if (!undone.has(by)) for (const m of entry.matchAll(/This reverts commit ([0-9a-f]{40})/g)) { undone.add(m[1]); pairs.push([by, m[1]]) }
  }
  return pairs
}

/** Whether `sha` holds any commit that `c` brought. A branch that was merged and went on from its own tip holds what the merge brought, and not the merge. */
function partOf(cwd, sha, c) {
  const brought = (...not) => Number(git(cwd, 'rev-list', '--count', `${c}^1..${c}`, ...not))
  try { return brought(`^${sha}`) < brought() } catch { return false }
}

/** Whether `sha` has the change of commit `c`, or any of what merge `c` brought: as that commit, or as a copy picked from one to the other. */
function shares(cwd, sha, c) {
  if (inside(cwd, c, sha) || partOf(cwd, sha, c)) return true
  try {
    return git(cwd, 'cherry', sha, c, `${c}^`).split('\n').some((l) => l.startsWith('-'))
  } catch { return false }
}

/** The commit on the train's own line that brought `c`: the merge whose side branch held it, or `c` itself. */
function bringer(cwd, rev, c) {
  const line = git(cwd, 'rev-list', '--first-parent', rev, `^${c}`).split('\n').filter(Boolean)
  let has = 0, not = line.length
  if (!not) return c
  while (not - has > 1) { const middle = (has + not) >> 1; if (inside(cwd, c, line[middle])) has = middle; else not = middle }
  return git(cwd, 'rev-parse', `${line[has]}^1`) === c ? c : line[has]
}

/** Compare a train with the list. @returns { missing, left, carried }. Throws when it cannot tell where the last beta ended. */
export function checkTrain(cwd, rev, accepted = readAccepted(cwd)) {
  const previous = previousBetaCommit(readFileSync(join(cwd, 'release-notes/betas.tsv'), 'utf8'))
  if (!previous) throw new Error('release-notes/betas.tsv names no earlier beta')
  const left = new Map()
  for (const entry of git(cwd, 'log', '--first-parent', '--no-merges', '--format=%x00%T %P%n%(trailers:key=Left-behind,valueonly)', `${previous}..${rev}`).split('\0').filter(Boolean)) {
    const [head, ...lines] = entry.split('\n'), [tree, parent] = head.split(' ')
    const named = parseLeftBehind(lines.join('\n'))
    if (named.size && git(cwd, 'rev-parse', `${parent}^{tree}`) === tree) for (const [branch, why] of named) if (!left.has(branch)) left.set(branch, why)
  }
  const pairs = reverts(cwd, previous, rev)
  // Taken back on the way here: a commit of the branch, a copy of one, or the merge that brought it. A revert
  // the accepted work holds itself is part of that work. What an earlier beta had already is the ground the work
  // stands on, not the work, unless the work holds it without the merge that brought it to the train: then it was
  // merged before, taken back in this train or an earlier one, and merging it again does not bring that part back.
  const reverted = (sha) => pairs.find(([by, c]) => !shares(cwd, sha, by) && (inside(cwd, c, previous) ? partOf(cwd, sha, c) && (c === sha || !inside(cwd, bringer(cwd, rev, c), sha)) : shares(cwd, sha, c)))?.[1]
  const out = { missing: [], left: [], carried: [] }
  for (const a of accepted) {
    const held = carries(cwd, rev, a.sha), back = held ? reverted(a.sha) : null
    if (left.has(a.branch) && (!held || back)) out.left.push({ ...a, why: left.get(a.branch) })
    else if (held && !back) out.carried.push(a)
    else out.missing.push({ ...a, back })
  }
  return out
}

/** Hidden test failures that speak against accepting `sha` on `branch`, and those every branch starts from: { mine, ground }. Throws when Nexus cannot be read. */
function hiddenIn(cwd, sha, branch) {
  const folder = ledgerFolder(dirname(git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir')))
  execFileSync(process.execPath, [COLLECTOR, '--wait', '5', '--out', join(folder, 'nexus-collector.json')], { cwd, encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'ignore', 'pipe'] })
  const { rows, readAt, graph } = readHidden(cwd, folder, { within: sha })
  if (!readAt || Date.now() - readAt > 600_000) throw new Error('the record of Nexus jobs is not a new one')
  const issue = issueOf(branch), open = rows.filter((r) => r.verdict === 'open')
  let live = null
  try { live = resolveLiveBeta((cmd, args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }))?.commit } catch { /* then nothing is excused */ }
  // A branch that has moved on still counts, and so does a job whose branch nobody can name any more, by its issue.
  const about = open.filter((r) => r.branch === branch || graph.contains(sha, r.tip) || (!r.branch && issue && r.issue === issue))
  // A failure on the beta or on main is every branch's starting point, and no reason to hold one of them back.
  // Branches are cut from the tip of the beta's release branch, which is the beta and its release notes.
  const onBeta = (tip) => inside(cwd, tip, live) || yes(cwd, 'diff', '--quiet', live, tip, '--', ':/', ':(top,exclude)release-notes')
  const ground = about.map((r) => ({ ...r, on: live && onBeta(r.tip) ? 'the beta' : inside(cwd, r.tip, 'origin/main') ? 'main' : null })).filter((r) => r.on), held = new Set(ground.map((r) => r.job))
  return { mine: about.filter((r) => !held.has(r.job)), ground }
}

function accept(cwd, name, tip, unchecked) {
  const branch = name.replace(/^(?:origin|refs\/heads)\//, ''), refuse = (text) => { console.error(`accepted: ${text}\nNothing was accepted.`); return 1 }
  const [onOrigin] = git(cwd, 'ls-remote', 'origin', `refs/heads/${branch}`).split('\t')
  if (!onOrigin) return refuse(`there is no branch ${branch} on origin.`)
  if (!yes(cwd, 'cat-file', '-e', `${onOrigin}^{commit}`)) git(cwd, '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', 'fetch', '--quiet', 'origin', `refs/heads/${branch}`)
  const sha = tip ? git(cwd, 'rev-parse', '--verify', `${tip}^{commit}`) : onOrigin
  if (!inside(cwd, sha, onOrigin)) return refuse(`${sha.slice(0, 9)} is not on ${branch} on origin, which is at ${onOrigin.slice(0, 9)}. Push it and have it reviewed there.`)
  let said = `Not checked for hidden test failures: ${unchecked}`
  if (!unchecked) {
    console.log('Asking Nexus for hidden test failures in it.')
    let hidden
    try { hidden = hiddenIn(cwd, sha, branch) } catch (error) {
      const text = firstLine(error)
      return refuse(`${text.startsWith('Nexus unreachable') ? text : `could not check Nexus for hidden test failures (${text})`}. Try again, or accept without the check: --unchecked "<why>"`)
    }
    for (const r of hidden.ground) console.log(`Not held against this branch, it is on ${r.on} already: ${r.job} on ${r.tip.slice(0, 9)}, ${r.text}`)
    if (hidden.mine.length) {
      for (const r of hidden.mine) console.error(`accepted: Nexus job ${r.job} on ${r.tip?.slice(0, 9)}${r.branch ? ` (${r.branch})` : ''} reported a pass, ${r.cures.length ? `a ${r.failedChecks?.length ? 'check' : 'test'} failed, and somebody saw it pass at ${r.cures.join(', ')}, which ${sha.slice(0, 9)} does not hold or which is older than the failure: ${r.failedChecks?.join('; ') || r.files.join(', ') || r.text}` : r.failedChecks?.length ? `a check failed, and nobody has said it is fixed: ${r.failedChecks.join('; ')}` : r.real ? `a test failed, somebody called it real, and nobody has said it is fixed: ${r.files.join(', ') || r.text}` : `a test failed, and no pass inside ${sha.slice(0, 9)} covers it: ${r.files.join(', ') || r.text}`}`)
      return refuse(`run ${hidden.mine.length > 1 ? 'them' : 'it'} again on the branch, or say why it was no fault:\n${hidden.mine.map((r) => `  node tools/lost-work-ledger.mjs --answer ${r.job} "no fault ..."`).join('\n')}\nNo run clears a check that is not a test, or a fault somebody called real. When it passes on this branch, write "passed at <commit> ..." instead.`)
    }
    said = 'No hidden test failure in it, by the Nexus queue just now.'
  }
  const before = readAccepted(cwd, branch)[0]
  git(cwd, 'push', 'origin', `+${sha}:${PREFIX}${branch}`)
  if (readAccepted(cwd, branch)[0]?.sha !== sha) { console.error(`accepted: origin does not list ${branch} at ${sha}. Check it with: node tools/accepted.mjs list`); return 1 }
  const issue = issueOf(branch)
  console.log(`ACCEPTED ${branch} at ${sha}${onOrigin === sha ? '' : ` (the branch itself is at ${onOrigin.slice(0, 9)})`}`)
  if (before && before.sha !== sha) console.log(`It replaces ${before.sha.slice(0, 9)}, accepted before.`)
  console.log(said)
  console.log(`For ${issue ? `issue #${issue}` : 'its issue'}, one line:\nAccepted: \`${sha.slice(0, 9)}\` on \`${branch}\`, for the next beta.${unchecked ? ` ${said}.` : ''}`)
  if (issue) console.log(`And its label: gh issue edit ${issue} --add-label ready-to-merge --remove-label built-unshipped`)
  return 0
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
    const i = args.indexOf('--unchecked'), unchecked = i < 0 ? null : args[i + 1]
    if (i > 0 && !unchecked) { console.error('accepted: --unchecked needs its reason.'); return 2 }
    return accept(cwd, args[0], i === 1 ? null : args[1], unchecked)
  }
  if (command === 'withdraw' && args[0] && args[1]) {
    const branch = args[0].replace(/^(?:origin|refs\/heads)\//, ''), [was] = readAccepted(cwd, branch)
    if (!was) { console.error(`accepted: ${branch} is not on the list.`); return 1 }
    git(cwd, 'push', 'origin', '--delete', `${PREFIX}${branch}`)
    console.log(`WITHDRAWN ${branch}, which was accepted at ${was.sha}\nFor ${was.issue ? `issue #${was.issue}` : 'its issue'}, one line:\nWithdrawn: \`${was.sha.slice(0, 9)}\` on \`${branch}\` (${args[1]}).`)
    return 0
  }
  if (command === 'check') {
    const rev = args[0] ?? 'HEAD'
    let accepted, result
    try { accepted = readAccepted(cwd); result = accepted.length ? checkTrain(cwd, rev, accepted) : null } catch (error) {
      console.error(`TRAIN CHECK: could not read the accepted list or where the last beta ended (${firstLine(error)}). Nothing was compared.`)
      return 2
    }
    if (!result) { console.log('TRAIN CHECK: NOTHING COMPARED. The accepted list on origin is empty, so nobody has accepted anything for this train.'); return 0 }
    for (const a of result.left) console.log(`TRAIN CHECK: left behind by name: ${a.branch} at ${a.sha.slice(0, 9)} (${a.why})`)
    for (const a of result.missing) console.log(`TRAIN CHECK: MISSING ${a.branch} at ${a.sha.slice(0, 9)}${a.issue ? ` (#${a.issue})` : ''}${a.back ? `: merged, and taken back by the revert of ${a.back.slice(0, 9)}` : ''}. Merge it, or make an empty commit on the train: git commit --allow-empty -m "Leave it behind" -m "Left-behind: ${a.branch} (why)"`)
    console.log(`TRAIN CHECK: ${result.missing.length ? 'STOP' : 'OK'}, ${result.carried.length} accepted in the train, ${result.left.length} left behind by name, ${result.missing.length} missing`)
    return result.missing.length ? 1 : 0
  }
  console.error('usage: node tools/accepted.mjs list | accept <branch> [<tip>] [--unchecked "<why>"] | withdraw <branch> "<why>" | check [<rev>]\naccept asks Nexus for hidden test failures, and accepts nothing when Nexus does not answer; --unchecked does not ask.')
  return 2
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(main(process.argv.slice(2)))
