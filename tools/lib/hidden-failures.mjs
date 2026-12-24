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

/** A file that is missing is null. One that cannot be read is an error, never "nothing to report". */
const json = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null)
const at = (iso) => (typeof iso === 'number' ? iso : Date.parse(iso ?? '') || null)

/**
 * Each hidden failure among `jobs` comes back as 'meant' (its own words say so), 'passed' (a later pass
 * covers every failed file), 'settled' (somebody wrote down what it was) or 'open'. What a job proves is
 * `passedTests`, which tools/nexus-collector.mjs takes from its log. Its name and its command prove
 * nothing: a run may skip most of a file it names.
 * @param settled what somebody recorded, by job. "real ..." overrules words that called it deliberate
 * @param proves (failed, pass) whether that pass was made on a commit that speaks for the failed one
 */
export function hiddenFailures(jobs, { settled = {}, proves }) {
  const full = (files) => files?.length > 0 && files.every((f) => /\.test\.\w+$/.test(f))
  const covers = (passed, files) => passed.includes('*') || (files.length > 0 && files.every((f) => passed.includes(f)))
  const passes = jobs.filter((j) => j.state === 'passed' && j.passedTests?.length)
  return jobs.filter((j) => j.state === 'failed' && j.rc === 0).map((j) => {
    // No list means nobody knows which files failed: then all the command names must pass, or everything.
    const files = j.failedTests?.length ? j.failedTests : full(j.tests) ? j.tests : [], said = settled[j.job]
    const verdict = said && !/^real\b/.test(said) ? 'settled' : j.meantToFail && !said ? 'meant'
      : passes.some((p) => p.endedAt > j.endedAt && covers(p.passedTests, files) && proves(j, p)) ? 'passed' : 'open'
    return { ...j, files, verdict }
  })
}

/**
 * The commit graph above origin/main, read once: asking git about each pair of commits took minutes.
 * contains(b, a): b holds a. knows(c): c is here and not on main. branchOf(c, issue): the branch on
 * origin that holds c, by its tip if one does, else the one for that issue, else the only one.
 */
export function commitGraph(root, commits) {
  const git = (args, input) => execFileSync('git', args, { cwd: root, input, encoding: 'utf8', maxBuffer: 256 << 20, timeout: 120_000, stdio: ['pipe', 'pipe', 'ignore'] })
  const refs = git(['for-each-ref', '--format=%(objectname) %(refname:lstrip=3)', 'refs/remotes/origin']).split('\n').filter(Boolean).map((l) => l.split(' ')).filter(([, name]) => name !== 'HEAD' && name !== 'main')
  const wanted = [...new Set([...commits.filter(Boolean), ...refs.map(([sha]) => sha)])]
  const here = wanted.length ? git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], wanted.join('\n')).split('\n').filter((l) => l.endsWith(' commit')).map((l) => l.split(' ')[0]) : []
  const children = new Map(), known = new Set()
  if (here.length) for (const line of git(['rev-list', '--parents', '--stdin'], [...here, '--not', 'origin/main'].join('\n')).split('\n').filter(Boolean)) {
    const [commit, ...parents] = line.split(' ')
    known.add(commit)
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
  const branchOf = (commit, issue) => {
    const work = refs.filter(([sha, name]) => !/^(release|preview)\//.test(name) && contains(sha, commit)).map(([sha, name]) => ({ sha, name }))
    return (work.find((r) => r.sha === commit) ?? work.find((r) => issue && issueOf(r.name) === issue) ?? (work.length === 1 ? work[0] : null))?.name ?? null
  }
  return { contains, knows: (c) => known.has(c), branchOf }
}

/**
 * Everything on record: the collector's 48 hours, the open ones remembered from before that, and what
 * people settled. @param within only a pass on a commit inside this one counts: what `accept` asks.
 * @returns { rows, readAt, graph }; readAt is when Nexus was last read well, null when it cannot be told
 */
export function readHidden(root, folder, { within = null } = {}) {
  const record = json(join(folder, 'nexus-collector.json')), kept = json(join(folder, 'hidden-failures.json')), settled = json(join(folder, 'answers.json')) ?? {}
  const usable = record?.version === 1 && record.fields >= FIELDS, rows = usable ? record.rows : []
  const seen = new Set(rows.map((j) => j.job))
  const jobs = [...rows, ...(kept?.rows ?? []).filter((j) => !seen.has(j.job))].map((j) => ({ ...j, endedAt: at(j.endedAt) }))
  const graph = commitGraph(root, [within, ...jobs.map((j) => j.tip)])
  // A name found once is kept: after the branch has moved, its old commit is on no branch at all.
  const names = new Map(Object.entries(kept?.branches ?? {}))
  const branch = (j) => { if (!names.has(j.job)) names.set(j.job, j.branch ?? graph.branchOf(j.tip, j.issue)); return names.get(j.job) }
  const proves = (failed, pass) => {
    if (within && !graph.contains(within, pass.tip)) return false
    if (graph.contains(pass.tip, failed.tip)) return true
    // The fix may have been folded into the commit that failed. Then the pass is on the same branch, and
    // not on a commit the failed one was built on, which says nothing about it.
    return Boolean(branch(failed)) && branch(failed) === branch(pass) && graph.knows(pass.tip) && !graph.contains(failed.tip, pass.tip)
  }
  return { readAt: usable ? at(record.goodAt) : null, graph, rows: hiddenFailures(jobs, { settled, proves }).map((j) => ({ ...j, branch: branch(j) })) }
}

/**
 * Keep the open ones: the queue's record goes back 48 hours, and a failure stays one for longer. And keep
 * every branch name found, or a failure cleared by a pass on its branch would come back once that moved.
 */
export function rememberHidden(folder, rows) {
  const file = join(folder, 'hidden-failures.json'), draft = `${file}.${process.pid}.draft`
  writeFileSync(draft, JSON.stringify({ version: 1, branches: Object.fromEntries(rows.filter((h) => h.branch).map((h) => [h.job, h.branch])), rows: rows.filter((h) => h.verdict === 'open').map(({ tail, files, verdict, ...h }) => h) }, null, 1), { mode: 0o600 })
  renameSync(draft, file)
}
