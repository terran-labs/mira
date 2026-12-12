#!/usr/bin/env node
// Lists every remote branch with commits that are not on origin/main, beside the state of the
// GitHub issue its name points at, so built work cannot sit unshipped without anyone tracking it
// (AGENTS.md, "Nothing built is left unshipped in silence"). Read-only: it fetches nothing,
// changes nothing and posts nothing. Run `git fetch origin --prune` first for a current answer.
//
//   node tools/unshipped-report.mjs            every unmerged work branch
//   node tools/unshipped-report.mjs --untracked only the ones no label accounts for
//   node tools/unshipped-report.mjs --json     machine-readable
//
// A branch is accounted for when its issue is open and carries one of TRACKED_LABELS. Branches
// whose issue is closed, missing, or unlabelled are the ones a coordinator must resolve.
import { execFileSync } from 'node:child_process'

const TRACKED_LABELS = ['ready-to-merge', 'built-unshipped', 'needs-owner', 'later']
// Lanes that are never meant to merge to main as they stand: filming overlays, release pins and
// ledgers, throwaway studies and experiments. Listed with --all.
// issue-media holds images that closed issues embed by raw URL: it never merges and must not be
// deleted.
const NOT_FOR_MAIN = /^origin\/(?:(?:cinema|film|release|study|exp|probe)\/|issue-media$)/

const args = new Set(process.argv.slice(2))
const run = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 << 20 })

const refs = run('git', [
  'for-each-ref', '--no-merged=origin/main',
  '--format=%(refname:short)\t%(objectname:short)\t%(committerdate:short)\t%(subject)',
  'refs/remotes/origin',
]).trim().split('\n').filter(Boolean).map((line) => {
  const [branch, tip, date, subject] = line.split('\t')
  return { branch, tip, date, subject }
}).filter((r) => r.branch !== 'origin/HEAD' && (args.has('--all') || !NOT_FOR_MAIN.test(r.branch)))

// One request for every issue, open and closed, instead of one per branch.
let issues = new Map()
try {
  const list = JSON.parse(run('gh', [
    'issue', 'list', '--state', 'all', '--limit', '2000', '--json', 'number,state,title,labels',
  ]))
  issues = new Map(list.map((i) => [i.number, i]))
} catch (error) {
  console.error(`unshipped-report: could not read issues with gh (${error.message.split('\n')[0]}); branch states will show as unknown`)
}

/** The issue a branch names: the first run of 2 to 4 digits standing alone in its path. */
function issueOf(branch) {
  // perf/wave-819 and perf/gpu-wave-52 carry performance wave numbers, not issue numbers.
  if (/^origin\/perf\/(gpu-)?wave-/.test(branch)) return null
  const match = branch.replace(/^origin\//, '').match(/(?:^|[/\-_])(\d{2,4})(?=$|[/\-_])/)
  return match ? Number(match[1]) : null
}

const rows = refs.map((r) => {
  const number = issueOf(r.branch)
  const issue = number === null ? null : issues.get(number) ?? null
  const ahead = Number(run('git', ['rev-list', '--count', `origin/main..${r.branch}`]).trim())
  const labels = issue ? issue.labels.map((l) => l.name) : []
  const tracked = labels.filter((l) => TRACKED_LABELS.includes(l))
  let state
  if (number === null) state = 'NO ISSUE IN NAME'
  else if (!issue) state = issues.size ? 'ISSUE NOT FOUND' : 'unknown'
  else if (issue.state !== 'OPEN') state = 'ISSUE CLOSED, BRANCH UNMERGED'
  else if (tracked.length === 0) state = 'OPEN, NO STATE LABEL'
  else state = tracked.join(',')
  return { ...r, ahead, issue: number, title: issue?.title ?? '', labels, state, tracked: tracked.length > 0 }
}).sort((a, b) => Number(a.tracked) - Number(b.tracked) || b.date.localeCompare(a.date))

const shown = args.has('--untracked') ? rows.filter((r) => !r.tracked) : rows
if (args.has('--json')) {
  console.log(JSON.stringify(shown, null, 2))
} else {
  for (const r of shown) {
    const issue = r.issue === null ? '-' : `#${r.issue}`
    console.log(`${r.date}  ${r.tip}  +${String(r.ahead).padEnd(3)} ${issue.padEnd(5)} ${r.state.padEnd(30)} ${r.branch.replace(/^origin\//, '')}`)
  }
  const untracked = rows.filter((r) => !r.tracked).length
  console.log(`\n${rows.length} unmerged work branches; ${untracked} not accounted for by a state label (${TRACKED_LABELS.join(', ')}).`)
}
