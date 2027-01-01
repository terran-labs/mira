// Nexus jobs that said they passed although a test in them failed (#1063). In the two days to
// 24 December 2026 there were 132: a job's last command gives its verdict, and that was often the one
// that trims the log. The ledger shows those nobody has answered, and tools/accepted.mjs refuses a
// branch that has one. Both ask here, so they cannot disagree.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { issueOf } from '../unshipped-report.mjs'

// What a record must hold: before 3 the collector let ordinary words excuse a failure.
const FIELDS = 3
// How long a failure that a pass has cleared is kept while its commit is on no train.
const KEEP_MS = 60 * 24 * 3_600_000

/** A file that is missing is null. One that cannot be read is an error, never "nothing to report". */
const json = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null)
const at = (iso) => (typeof iso === 'number' ? iso : Date.parse(iso ?? '') || null)

/**
 * What somebody wrote about one job: a line for each answer, the newest first. "passed" and "dropped" speak for one
 * line of work, and every other answer for the failure itself. A pass counts where its commit is, named as
 * "passed at <commit>" or by the Nexus job, whose id ends in it: a branch cut from the failing commit has no part in
 * another branch's cure. Passes from before the last "real" cured nothing.
 */
export function answerOf(text) {
  const lines = (text ?? '').split('\n').filter(Boolean), [last = ''] = lines, end = lines.findIndex((l) => !/^passed\b/.test(l))
  const cures = lines.slice(0, end < 0 ? lines.length : end).map((l) => /^passed[\s:]+(?:at\s+)?(?:\d{4}-\d{6}-[a-z]+-)?([0-9a-f]{7,40})\b/.exec(l)?.[1]).filter(Boolean)
  return { last, cures, real: lines.some((l) => /^real\b/.test(l)), bound: /^(?:passed|dropped)\b/.test(last) }
}

/**
 * Each hidden failure among `jobs` comes back as 'meant' (its own words say so), 'passed' (a later pass
 * covers every failed file), 'settled' (somebody wrote down what it was) or 'open'. What a job proves is
 * `passedTests`, which tools/nexus-collector.mjs takes from its log. Its name and its command prove
 * nothing: a run may skip most of a file it names. A failure that is not a test (`failedChecks`: a browser
 * check, a probe, a refused receipt) is one no test run can prove fixed, so only a person's word clears it.
 * The same goes for one somebody called real: a file also passes once the test that failed is taken out of it, and the
 * record knows files and not tests (#925, 24 December 2026).
 * @param settled what somebody recorded, by job. "real ..." overrules words that called it deliberate, and every pass
 * @param proves (failed, pass) whether that pass was made on a commit that speaks for the failed one
 * @param holds (cure, failed) whether a commit named as the cure is one, and is in the work asked about. The page asks
 *   about none: it takes the word, and a "passed" that names no commit
 */
export function hiddenFailures(jobs, { settled = {}, proves, holds = () => true }) {
  const full = (files) => files?.length > 0 && files.every((f) => /\.test\.\w+$/.test(f))
  const covers = (passed, files) => passed.includes('*') || (files.length > 0 && files.every((f) => passed.includes(f)))
  const passes = jobs.filter((j) => j.state === 'passed' && j.passedTests?.length)
  return jobs.filter((j) => j.state === 'failed' && j.rc === 0).map((j) => {
    // No list means nobody knows which files failed: then all the command names must pass, or everything.
    const files = j.failedTests?.length ? j.failedTests : full(j.tests) ? j.tests : [], { last: said, cures, real, bound } = answerOf(settled[j.job]), check = j.failedChecks?.length > 0
    // Every pass that proves it, not only the first: `accept` asks later which of them is inside one tip.
    const by = check ? [] : passes.filter((p) => p.endedAt > j.endedAt && covers(p.passedTests, files) && proves(j, p)).map((p) => p.job)
    const answered = said && !/^real\b/.test(said) && (!bound || (cures.length ? cures : [null]).some((cure) => holds(cure, j)))
    const verdict = answered ? 'settled' : j.meantToFail && !said && !check ? 'meant' : by.length && !real ? 'passed' : 'open'
    // Words that may excuse it, and nobody's answer yet. The page shows it in amber; it is still open, and `accept` refuses it.
    // A WANT_FAIL mark the collector did not take is not such a word: something beside the proof failed too.
    return { ...j, files, by, verdict, real, bound, cures, maybe: verdict === 'open' && !said && !check && Boolean(j.mayBeMeant) && !/WANT_FAIL/.test(j.mayBeMeant) }
  })
}

/**
 * The commit graph, read once: asking git about each pair of commits took minutes. It is the whole graph.
 * When it stopped at origin/main, every production release brought back failures that had been cleared: their
 * commits were on main by then, and nothing could be seen to contain them.
 * contains(b, a): b holds a. here(c): this checkout has c. full(c): the whole name of a short one it was given.
 * released(c): c is on main or on a train, the ground under many branches and no one branch's own work. branchOf(c,
 * issue): the work branch on origin that holds c, by its tip if one does, else the one for that issue, else the
 * only one.
 * ranOn(c, name): a run on c was a run of that branch: c is its tip, or no other branch holds c. ground(c): c was
 * made on main or on a train itself. The work that shipped came in beside that line, by a merge.
 */
export function commitGraph(root, commits) {
  const git = (args, input) => execFileSync('git', args, { cwd: root, input, encoding: 'utf8', maxBuffer: 256 << 20, timeout: 120_000, stdio: ['pipe', 'pipe', 'ignore'] })
  const refs = git(['for-each-ref', '--format=%(objectname) %(refname:lstrip=3)', 'refs/remotes/origin']).split('\n').filter(Boolean).map((l) => l.split(' ')).filter(([, name]) => name !== 'HEAD' && name !== 'main')
  const wanted = [...new Set([...commits.filter(Boolean), ...refs.map(([sha]) => sha)])]
  const here = wanted.length ? git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], wanted.join('\n')).split('\n').filter((l) => l.endsWith(' commit')).map((l) => l.split(' ')[0]) : []
  const children = new Map(), present = new Set(here), main = new Set(git(['rev-list', 'origin/main']).split('\n'))
  if (here.length) for (const line of git(['rev-list', '--parents', '--stdin'], here.join('\n')).split('\n').filter(Boolean)) {
    const [commit, ...parents] = line.split(' ')
    for (const p of parents) children.has(p) ? children.get(p).push(commit) : children.set(p, [commit])
  }
  const above = new Map()
  const holders = (a) => {
    if (!above.has(a)) {
      const seen = new Set(), queue = [a]
      while (queue.length) for (const c of children.get(queue.pop()) ?? []) if (!seen.has(c)) { seen.add(c); queue.push(c) }
      above.set(a, seen)
    }
    return above.get(a)
  }
  const contains = (b, a) => Boolean(a) && (a === b || holders(a).has(b))
  const trains = refs.filter(([, name]) => name.startsWith('release/')), work = refs.filter(([, name]) => !/^(release|preview)\//.test(name))
  const released = (c) => present.has(c) && (main.has(c) || trains.some(([sha]) => contains(sha, c)))
  const holding = (c) => (released(c) ? [] : work.filter(([sha]) => contains(sha, c)))
  const branchOf = (commit, issue) => {
    const on = holding(commit)
    return (on.find(([sha]) => sha === commit) ?? on.find(([, name]) => issue && issueOf(name) === issue) ?? (on.length === 1 ? on[0] : null))?.[1] ?? null
  }
  const ranOn = (commit, branch) => { const on = holding(commit); return on.some(([sha, name]) => name === branch && (sha === commit || on.length === 1)) }
  const line = new Set(git(['rev-list', '--first-parent', 'origin/main', ...trains.map(([sha]) => sha)]).split('\n'))
  return { contains, here: (c) => present.has(c), full: (c) => here.find((x) => c && x.startsWith(c)), released, branchOf, ranOn, ground: (c) => line.has(c) }
}

/**
 * Everything on record: the collector's 48 hours, what was kept from before that, and what people settled.
 * @param within only a pass on a commit inside this one counts: what `accept` asks
 * @returns { rows, readAt, graph, keep }; readAt is when Nexus was last read well, null when it cannot be
 *   told; keep is for rememberHidden
 */
export function readHidden(root, folder, { within = null } = {}) {
  const record = json(join(folder, 'nexus-collector.json')), kept = json(join(folder, 'hidden-failures.json')), settled = json(join(folder, 'answers.json')) ?? {}
  const usable = record?.version === 1 && record.fields >= FIELDS, now = usable ? record.rows : []
  const seen = new Set(now.map((j) => j.job))
  const jobs = [...now, ...[...(kept?.rows ?? []), ...(kept?.passes ?? [])].filter((j) => !seen.has(j.job))].map((j) => ({ ...j, endedAt: at(j.endedAt) }))
  const graph = commitGraph(root, [within, ...jobs.map((j) => j.tip), ...jobs.flatMap((j) => answerOf(settled[j.job]).cures)])
  // A name found once is kept: after the branch has moved, its old commit is on no branch at all. But a run
  // on a beta's own commit, such as a "before" run, is a run of no work branch, whatever it was called.
  const names = new Map(Object.entries(kept?.branches ?? {})), found = new Map()
  const named = (j) => (graph.released(j.tip) ? null : names.get(j.job) ?? j.branch ?? null)
  const branch = (j) => { if (!found.has(j.job)) found.set(j.job, named(j) ?? graph.branchOf(j.tip, j.issue)); return found.get(j.job) }
  const proves = (failed, pass) => {
    if (within && !graph.contains(within, pass.tip)) return false
    if (graph.contains(pass.tip, failed.tip)) return true
    // The fix may have been folded into the commit that failed. Then the pass was a run of the same branch,
    // and not of a commit the failed one was built on, which says nothing about it. A pass that was once found
    // to be the branch's own stays that after the branch has shipped, when its commit is the train's too.
    const name = branch(failed)
    return Boolean(name) && ((names.get(pass.job) === name && !graph.ground(pass.tip)) || named(pass) === name || graph.ranOn(pass.tip, name)) && graph.here(pass.tip) && !graph.contains(failed.tip, pass.tip)
  }
  const holds = (named, failed) => {
    const cure = graph.full(named)
    // A commit from before the failure is in every branch that has the failure, so it cures none of them.
    if (cure && cure !== failed.tip && graph.contains(failed.tip, cure)) return false
    return !within || graph.contains(within, cure)
  }
  const rows = hiddenFailures(jobs, { settled, proves, holds }).map((j) => ({ ...j, branch: branch(j) }))
  return { readAt: usable ? at(record.goodAt) : null, graph, rows, keep: worthKeeping(jobs, rows, graph) }
}

/**
 * The queue's record goes back 48 hours, and a failure stays one for longer. One that a pass has cleared is
 * kept as well, with that pass, until it is on a train or KEEP_MS old: a branch cut from the failing commit
 * may be offered later, without the fix. So is one that somebody's word cleared for one line of work only. And
 * every branch name found is kept, the passes' names too, or a failure cleared by a run of its branch would come
 * back once that branch moved.
 */
function worthKeeping(jobs, rows, graph) {
  const kept = rows.filter((h) => h.verdict === 'open' || ((h.verdict === 'passed' || h.bound) && !graph.released(h.tip) && Date.now() - h.endedAt < KEEP_MS))
  const branches = Object.fromEntries(rows.filter((h) => h.branch).map((h) => [h.job, h.branch])), byJob = new Map(jobs.map((j) => [j.job, j])), passes = new Map()
  for (const h of kept) for (const job of h.by) {
    const { tip, issue, state, endedAt, passedTests } = byJob.get(job)
    passes.set(job, { job, tip, issue, state, endedAt, passedTests })
    if (h.branch && !graph.contains(tip, h.tip)) branches[job] = h.branch
  }
  return { version: 1, branches, rows: kept.map(({ tail, files, by, verdict, real, bound, cures, maybe, ...h }) => h), passes: [...passes.values()] }
}

/** Written whole beside the page, by the page alone: `accept` only reads it. */
export function rememberHidden(folder, keep) {
  const file = join(folder, 'hidden-failures.json'), draft = `${file}.${process.pid}.draft`
  writeFileSync(draft, JSON.stringify(keep, null, 1), { mode: 0o600 })
  renameSync(draft, file)
}
