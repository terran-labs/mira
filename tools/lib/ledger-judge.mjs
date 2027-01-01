// Decides which rows of the lost work ledger are red (tools/lost-work-ledger.mjs, #1063). Pure: it is
// given the record that was read and returns rows, so every rule here is tested without git, GitHub
// or Vorteo. All times are milliseconds.
//
// The question asked of a thread is never "is it idle" but "what will wake it, and when". On
// 24 December 2026 two builders sat idle after a successful turn, looking healthy, for five hours.

const MINUTE = 60_000
const HOUR = 60 * MINUTE
export const DEFAULTS = Object.freeze({
  quietMs: 30 * MINUTE, // a thread that stopped this recently is not lost yet
  freshMs: HOUR, // work this new may still be on one disk only
  stopMs: 2 * HOUR, // a red row whose work is older than this stops new work (the owner, 24 December 2026)
  backlogMs: 48 * HOUR, // how long the work that was on one disk only at the install does not count (the coordinator)
  spentPercent: 99.5,
  usageMs: 2 * HOUR, // an account reading older than this says nothing
  coordinatorChildren: 40, // a thread with this many live children hands work out, it does not do it
  coordinatorIssues: 12, // so does one whose open checklist names more issues than this
  jobsMs: 15 * MINUTE, // how long a result may wait to be read
  treesMs: 6 * HOUR, // a worktree check older than this is shown in red (the coordinator, 24 December 2026)
  treesStopMs: 24 * HOUR, // and one older than this stops new work: nobody can say nothing is lost (the coordinator)
  nexusMs: 2 * HOUR, // the same for the Nexus jobs, which each turn of the job reads
  waitMs: 25 * MINUTE, // the hourly job looks every ten minutes, so a page that has said it waits for longer than this is wrong
  parkedMs: 14 * 24 * HOUR, // a line on the issue parks a branch this long, then it is asked about again (the coordinator)
})

/** Issue numbers written as #123 in a text. */
export const issuesIn = (text) => [...new Set([...String(text ?? '').matchAll(/#(\d{1,4})\b/g)].map((m) => Number(m[1])))]

const clock = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
export const when = (at) => (at ? clock.format(at) : 'an unknown time')
export function age(ms) {
  if (!(ms >= 0)) return 'unknown'
  if (ms < HOUR) return `${Math.max(1, Math.round(ms / MINUTE))} min`
  if (ms < 48 * HOUR) return `${Math.round(ms / HOUR)} h`
  return `${Math.round(ms / HOUR / 24)} days`
}

const rowsOf = (b) => `${b.push + b.backup} row${b.push + b.backup > 1 ? 's' : ''}`
/** What a row for work on this disk goes by. A stash entry's number changes with the next one, so a commit that only a stash or a tag holds goes by itself. */
export const diskKey = (w) => `disk:${w.ref ? w.head : w.path}`

/** The page's first line begins with this. A page that is old because a release needed this Mac says so, or it would look broken. */
export const waitsText = (d) => (d.waiting ? `Waiting for a release to end, so this is from ${when(Date.parse(d.at))}. ` : '')
export const firstLine = (d, now = Date.now()) => (now - (d.waiting ?? 0) < DEFAULTS.waitMs ? waitsText(d) : '') + d.headline

/**
 * Work branches that are closed only because a scratch worktree stood on them: nobody saves them, pushes them or shows them
 * red. "I want it to shout the day it does" (the coordinator, 24 December 2026), so it comes before everything else. Only
 * how many: the rescue's own output names them.
 */
export const scratchedText = (count) => `${count} work branch${count > 1 ? 'es hold' : ' holds'} commits on this Mac only that nobody saves, so this line is red. The local rescue names ${count > 1 ? 'them' : 'it'}. `

/**
 * Saved archives that the last backup found gone or changed on Nexus, or whole there and without their second copy on this Mac, as
 * one put there by hand is at first. The record does not say which, so the words fit all three. Only how many, as above. It stops
 * nothing: whether work is lost is not known until somebody has looked.
 */
export const lostText = (count) => `${count} saved archive${count > 1 ? 's are' : ' is'} gone, changed or without ${count > 1 ? 'their' : 'its'} second copy, so this line is red. The local rescue names ${count > 1 ? 'them' : 'it'}. `

/** What was on one disk only before the rule started, and until when it does not count. */
export const backlogText = (b) => `Not counted until ${when(b.until)}: ${rowsOf(b)} on one disk only from before the start. With commits, waiting for a push or a decision to drop them: ${b.push}. Files only, waiting for the backup: ${b.backup}.`

/** What nobody had touched for a week when the page began. It counts toward nothing, so it is said out loud. */
export const olderText = (o) => `${o.all} worktrees and branches nobody has touched for over a week hold commits or changed files that are not on GitHub, and nobody has decided about them. ${o.safe ? `${o.safe} ${o.safe === 1 ? 'is' : 'are'} backed up. ${o.all - o.safe} ${o.all - o.safe === 1 ? 'is' : 'are'}` : 'All are'} on this Mac only.${o.scraps ? ` Another ${o.scraps.trees} hold only new files nobody added to git, ${o.scraps.files} in all.` : ''} They count toward nothing and stop nothing.`

/** Places somebody closed on purpose (the coordinator, 24 December 2026): how much is there, and never what. */
export const shutText = (s) => {
  const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`, head = `Held on purpose, only counted, and no part of the rule: ${many(s.places, 'closed place')}`
  if (s.commits === undefined) return `${head}. What is in them has not been counted since the list of them changed.`
  // A copy holds back every commit that stands on it, so the two numbers differ. Those rows are on no list either.
  const copies = [s.copies && `${many(s.copies, 'copy of such a commit', 'copies of such commits')}${s.withCopies ? `, which ${s.copies === 1 ? 'keeps' : 'keep'} ${many(s.withCopies, 'commit')} here` : ''}`,
    s.fileCopies && many(s.fileCopies, 'uncommitted file that is a copy', 'uncommitted files that are copies')].filter(Boolean).join(', and ')
  return `${head} with ${many(s.commits, 'commit')} and ${many(s.files, 'file')} that GitHub does not have.${copies && ` Elsewhere on this Mac: ${copies}.`}`
}

/** The allowance a thread has used up, or null. Readings that are missing or old answer null. */
export function spentScope(thread, accounts, now, options = DEFAULTS) {
  for (const { scope, percent, at } of accounts?.[thread.account] ?? []) {
    if (now - at > options.usageMs || percent < options.spentPercent) continue
    const model = /_model_(.+)$/.exec(scope)?.[1]
    if (!model || String(thread.model ?? '').includes(model)) return model ? `${model} allowance` : 'allowance'
  }
  return null
}

/**
 * What will make this thread work again: { kind, at, text }. kind is 'now' (a turn is running), 'timer'
 * (a time is known), 'event' (something will happen, no time known), 'unknown' (Vorteo's record could
 * not be understood) or 'none'.
 */
export function wakeOf(thread, record, seen = new Set()) {
  if (thread.status === 'running') return { kind: 'now', at: record.now, text: 'working now' }
  if (seen.has(thread.id)) return { kind: 'none', text: 'waits on a thread that waits on it' }
  seen.add(thread.id)
  const wakes = []
  if (thread.heartbeat) wakes.push({ kind: 'timer', at: thread.heartbeat.next, text: `its reminder at ${when(thread.heartbeat.next)}` })
  for (const task of thread.tasks ?? []) {
    if (task.status !== 'blocked' || !task.wake) continue
    if (task.wake.kind === 'deadline') { if (task.wake.at > record.now) wakes.push({ kind: 'timer', at: task.wake.at, text: `a deadline at ${when(task.wake.at)}` }) }
    else if (/^github_/.test(task.wake.kind)) wakes.push({ kind: 'event', text: 'a check or pull request on GitHub' })
    else return { kind: 'unknown', text: `wake unknown: Vorteo wrote a condition this tool does not know (${task.wake.kind})` }
  }
  if (thread.question) wakes.push({ kind: 'event', owner: true, text: 'the owner answering its open question' })
  for (const id of thread.watches ?? []) {
    const child = record.threads.find((t) => t.id === id)
    if (!child || child.archived) continue
    const wake = wakeOf(child, record, seen)
    // Five threads waited on 24 December for a thread that had itself stopped: that is not a wake.
    if (wake.kind !== 'none' && wake.kind !== 'unknown') wakes.push({ kind: 'event', text: `"${child.title}" finishing (${wake.text})` })
  }
  for (const job of record.jobs ?? []) {
    if (job.thread === thread.id && (job.state === 'waiting' || job.state === 'running')) wakes.push({ kind: 'event', text: `Nexus job ${job.job}, ${job.state}` })
  }
  wakes.sort((a, b) => (a.at ?? Infinity) - (b.at ?? Infinity))
  return wakes[0] ?? { kind: 'none', text: 'nothing is due to wake it' }
}

/** The threads that hold an issue: named in the title, else on the open checklist of someone who builds. */
export function ownersOf({ issue, path }, record, options = DEFAULTS) {
  const live = record.threads.filter((t) => !t.archived)
  const here = path ? live.filter((t) => t.cwd === path) : []
  if (issue === null || issue === undefined) return here
  const titled = live.filter((t) => t.titleIssues.includes(issue))
  const owners = [...new Set([...here, ...titled])]
  if (owners.length) return owners
  return live.filter((t) => t.taskIssues.includes(issue) && t.taskIssues.length <= options.coordinatorIssues && t.children < options.coordinatorChildren)
}

/** The stopped or working thread whose journal names a branch most: a clue to who had it, never proof. */
export function traceOf(branch, record, options = DEFAULTS) {
  let best = null
  for (const t of record.threads) {
    if (t.archived || !t.journal || t.children >= options.coordinatorChildren) continue
    const times = t.journal.split(branch).length - 1
    if (times && (!best || times > best.times)) best = { t, times }
  }
  return best?.t ?? null
}

/**
 * Branches parked by a line in an issue comment: Parked: `<tip>` on `<branch>` (what is left, or why it is
 * kept). Only from people who can write to the repository: it is public, and a stranger's comment must not
 * hide a row. @param comments { body, by, at, association }
 */
export const parkedLines = (comments) => linesOf('Parked', comments)

function linesOf(word, comments) {
  return comments.filter((c) => ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(c.association)).flatMap((c) =>
    [...c.body.matchAll(/^\s*(?:[-*]\s+)?(Parked|Dropped):\s*`?([0-9a-f]{7,40})`?\s+on\s+`?([^\s`]+)`?\s+\((.+)\)\.?\s*$/gm)].filter((m) => m[1] === word).map((m) => ({ tip: m[2], branch: m[3], why: m[4], by: c.by, at: c.at })))
}

/** Names no line settles, because nobody may ever push them either. */
export const NEVER_PUSHED = /^(main|master|HEAD)$|^release\//

/**
 * Work somebody decided to drop: Dropped: `<tip>` on `<branch>` (<reason>; bundle `<file>`). The file is only a name, to be looked
 * for in the rescue folder on Nexus: a comment on a public issue never says where to look, nor holds what a shell would read.
 * The branch is named as GitHub names it, however git printed it: `origin/x`, which no list of GitHub's holds, would pass for gone.
 */
export function droppedLines(comments) {
  return linesOf('Dropped', comments).flatMap((line) => {
    const said = /^([^<>]{10,}?)\s*[;,]\s*bundle\s+`?(\w[\w.-]*\.bundle)`?$/.exec(line.why)
    const branch = line.branch.replace(/^(?:refs\/)?(?:heads|remotes)\//, '').replace(/^origin\//, '')
    return said && !NEVER_PUSHED.test(branch) ? [{ ...line, branch, why: said[1], file: said[2] }] : []
  })
}

/**
 * What a Parked line says when the branch is on this Mac only, on purpose: (local on purpose: <why>; bundle `<file>`). Any
 * other line says nothing about such a branch: one that could be pushed has to be pushed (the coordinator, 24 December 2026).
 */
export function localLine(line) {
  const said = /^local on purpose:\s*([^<>]{10,}?)\s*[;,]\s*bundle\s+`?([^\s`]+\.bundle)`?$/.exec(line.why)
  return said && { ...line, why: said[1], file: said[2] }
}

/** Why such a line does not park this work, or null when it does. */
function notParked(w, { at, file }, now, parkedMs) {
  if (now - at > parkedMs) return 'it is more than 14 days old'
  if (!`/${w.bundle}`.endsWith(`/${file}`)) return `the bundle with this tip is ${w.bundle.split('/').at(-1)}, and it names another`
  return notSaved(w, w.heads)
}

/** Why nobody can say that all the work here is in the bundle, or null. `heads` is what the bundle itself, on Nexus, says it holds. */
function notSaved(w, heads) {
  if (w.unread) return 'its worktree could not be read, so nobody knows whether uncommitted files are there'
  if (w.files || w.untracked) return 'files nobody committed are here too, and no line speaks for those'
  if (!heads) return 'Nexus has not confirmed the bundle for a day'
  return heads.includes(w.head) ? null : 'the bundle on Nexus is gone, is damaged or does not hold this tip'
}

/**
 * Whether a Parked line names this failure: the Nexus job, or every test file that failed. Words that only describe it are
 * for people. A line older than the failure cannot mean it, whatever files it names, and a word such as "typecheck" is no name.
 */
function namesFault({ why, at }, { job, files, endedAt }) {
  const words = why.split(/[^\w./~-]+/).map((w) => w.replace(/\.+$/, ''))
  return words.includes(job) || (at > endedAt && files.length > 0 && files.every((f) => /\.test\.\w+$/.test(f) && words.some((w) => w && `/${f}`.endsWith(`/${w}`))))
}

/**
 * @param record { now, beta: {version, at, train}, branches, accepted, worktrees, threads, accounts, jobs, hidden, treesAt, firstAt, nexusAt }
 *   A part that could not be read is null, and is named in `record.problems` as { source, text }.
 * @returns { headline, stopped, stoppers, rows, counts, attention }; attention(issue) says who is on an issue
 */
export function judge(record, overrides = {}) {
  const options = { ...DEFAULTS, ...overrides }
  const { now, beta } = record
  const rows = []
  const add = (row) => rows.push({ issue: null, title: '', branch: null, tip: null, at: null, reasons: [], who: [], next: '', since: null, notes: [], ...row })
  const known = record.threads !== null && record.threads !== undefined
  const threads = known ? record : { ...record, threads: [] }

  const describe = (t) => {
    const wake = wakeOf(t, threads)
    const spent = t.status === 'running' ? null : spentScope(t, record.accounts, now, options)
    return { id: t.id, title: t.title, status: t.status, last: t.last, account: t.account, model: t.model, wake, spent, titled: true }
  }
  /** Whether anybody works on something: the owners, the level it earns, and why. */
  const attention = (what, tipAt) => {
    if (!known) return { level: 'red', who: [], why: 'Wake unknown: this run could not read the threads.', since: null }
    const owners = ownersOf(what, threads, options)
    const who = owners.map((t) => ({ ...describe(t), titled: t.titleIssues.includes(what.issue) })).sort((a, b) => (b.last ?? 0) - (a.last ?? 0))
    const lastAt = Math.max(0, ...who.map((w) => w.last ?? 0))
    const since = Math.max(lastAt, tipAt ?? 0) || null
    const good = who.find((w) => w.wake.kind === 'now') ?? who.find((w) => ['timer', 'event'].includes(w.wake.kind) && !w.spent)
    if (good) return { level: good.wake.owner ? 'owner' : 'ok', who, why: good.wake.kind === 'now' ? 'Being worked on now.' : `Next: ${good.wake.text}.`, since }
    if (who.some((w) => w.wake.kind === 'unknown')) return { level: 'red', who, why: 'Wake unknown: Vorteo wrote something this tool does not understand.', since }
    if (!who.length) {
      const trace = what.branch ? traceOf(what.branch, threads, options) : null
      if (!trace) return { level: 'red', who, why: 'No thread has this issue.', since }
      const seen = describe(trace), alive = ['now', 'timer', 'event'].includes(seen.wake.kind) && !seen.spent
      return { level: alive ? 'watch' : 'red', who: [{ ...seen, titled: false }], since: Math.max(tipAt ?? 0, alive ? 0 : trace.last ?? 0) || null,
        why: alive ? `No thread has this issue. "${trace.title}" names the branch in its journal, and may have it.` : `No thread has this issue. "${trace.title}" last named the branch in its journal, and nothing is due to wake it.` }
    }
    const [last] = who
    if (last.spent) return { level: 'red', who, why: `Its thread is out of ${last.spent}, so nothing can wake it${last.wake.kind === 'none' ? '' : `, not even ${last.wake.text}`}.`, since }
    if (last.last && now - last.last < options.quietMs) return { level: 'watch', who, why: `Its thread stopped ${age(now - last.last)} ago and nothing is due to wake it.`, since }
    return { level: 'red', who, why: `Its thread stopped ${last.last ? `${age(now - last.last)} ago` : 'at an unknown time'} and nothing is due to wake it.`, since }
  }

  // Accepted tips: one ref each (tools/accepted.mjs).
  const acceptedIssues = new Set()
  for (const a of record.accepted ?? []) {
    if (a.issue !== null) acceptedIssues.add(a.issue)
    const branch = record.branches?.find((b) => b.branch === `origin/${a.branch}`)
    const row = { key: `accepted:${a.branch}`, issue: a.issue, title: branch?.title ?? '', branch: a.branch, tip: a.sha.slice(0, 9), at: branch?.at ?? null }
    if (branch && branch.sha !== a.sha) row.notes = [`The branch has moved since you accepted it: it is at ${branch.tip}, you accepted ${row.tip}.`]
    if (a.onBeta) add({ ...row, level: 'done', reasons: [{ kind: 'accepted', text: `Accepted, and on ${beta.version}.` }], next: `node tools/accepted.mjs withdraw ${a.branch} "on ${beta.version}"` })
    else if (a.inTrain) add({ ...row, level: 'ok', reasons: [{ kind: 'accepted', text: `Accepted, and in ${beta.train} for the next beta.` }] })
    else {
      // Accepted after the newest beta left is not a missed train. The ref has no date, so this goes by
      // when the ledger first saw it, or by a tip newer than the beta; without either, it is missed. One
      // accepted just before that beta left was too late for it too, and is red once it misses the next.
      const after = beta?.at && Math.max(a.seenAt ?? 0, branch?.sha === a.sha ? branch.at : 0) > beta.at
      add({ ...row, level: after ? 'watch' : 'red', since: beta?.at ?? null, reasons: [{ kind: 'accepted-left', text: after ? 'Accepted, and first seen here after the newest beta left. It rides the next one.' : `Accepted, and not on the newest beta${beta ? `, ${beta.version}` : ''}.` }], next: `Merge ${row.tip} into the next train, leave it behind by name in an empty commit there, or: node tools/accepted.mjs withdraw ${a.branch} "why"` })
    }
  }

  for (const b of record.branches ?? []) {
    const name = b.branch.replace(/^origin\//, '')
    const row = { key: `branch:${name}`, issue: b.issue, title: b.title, branch: name, tip: b.tip, at: b.at, ahead: b.ahead }
    if (b.beta || b.next) {
      const stale = b.beta && /ISSUE SAYS/.test(b.state)
      if (stale || b.next) add({ ...row, level: 'done', reasons: [{ kind: 'shipped', text: stale ? `On ${b.beta}, but the issue still says built-unshipped.` : `Merged into ${b.next}, not live yet.` }] })
      continue
    }
    if (record.accepted?.some((a) => a.branch === name)) continue // judged above
    if (name.startsWith('preview/')) { add({ ...row, issue: null, level: 'parked', reasons: [{ kind: 'preview', text: 'A preview build. Its parts are judged on their own branches.' }] }); continue }
    const on = attention({ issue: b.issue, path: b.path, branch: name }, b.at)
    const parkLine = `Parked: \`${b.tip}\` on \`${name}\` (what is left)`
    row.who = on.who
    const jobs = (record.jobs ?? []).filter((j) => j.branch === name && j.state !== 'replaced').sort((x, y) => (y.endedAt ?? now) - (x.endedAt ?? now))
    row.notes = [b.issue !== null && b.named === false && 'The issue never names this branch or its tip.', jobs[0] && `Nexus: job ${jobs[0].job} ${jobs[0].state}${jobs[0].endedAt ? ` ${age(now - jobs[0].endedAt)} ago` : ''}${jobs.length > 1 ? `, and ${jobs.length - 1} more` : ''}.`].filter(Boolean)
    // One branch at one tip, on an open or closed issue: a new commit ends it, and so does time.
    if (b.parked) {
      const old = now - b.parked.at > options.parkedMs
      add({ ...row, level: old ? 'watch' : 'parked', reasons: [{ kind: 'parked', text: `Parked on purpose${old ? ', more than 14 days ago. Is that still right?' : '.'} ${b.parked.why}` }], notes: [`${b.parked.by ?? 'Somebody'} wrote that on the issue ${when(b.parked.at)}.`], next: old ? 'Ship it, drop it, or write the line again in a new comment.' : '' })
    } else if (name.startsWith('rescue/') && b.state === 'ISSUE CLOSED, BRANCH UNMERGED') {
      add({ ...row, level: 'parked', reasons: [{ kind: 'kept', text: 'A rescue copy of work on a closed issue, kept on purpose.' }] })
    } else if (!b.tracked) {
      const text = { 'OPEN, NO STATE LABEL': 'Commits, and no state label on the issue.', 'NO ISSUE IN NAME': 'Commits, and no issue number in the branch name.', 'ISSUE NOT FOUND': 'Commits, and the issue it names does not exist.', 'ISSUE CLOSED, BRANCH UNMERGED': 'The issue is closed, and these commits are not on the beta.' }[b.state] ?? `Commits, and no state (${b.state}).`
      add({ ...row, level: 'red', since: b.at, reasons: [{ kind: 'no-state', text }, ...(on.level === 'red' ? [{ kind: 'nobody', text: on.why }] : [])], notes: [...row.notes, ...(on.level === 'red' ? [] : [on.why])], next: b.state === 'OPEN, NO STATE LABEL' ? `gh issue edit ${b.issue} --add-label built-unshipped` : 'Say on an issue what this is, or drop the branch.' })
    } else if (b.labels.includes('ready-to-merge')) {
      if (acceptedIssues.has(b.issue)) add({ ...row, level: 'watch', reasons: [{ kind: 'accepted-other', text: 'Another branch of this issue is the accepted one.' }] })
      else add({ ...row, level: 'red', since: b.at, reasons: [{ kind: 'accepted-unnamed', text: 'Accepted, tip not named.' }], next: `node tools/accepted.mjs accept ${name} ${b.sha}` })
    } else if (b.labels.includes('needs-owner')) add({ ...row, level: 'owner', reasons: [{ kind: 'owner', text: 'Waits on the owner.' }], notes: [...row.notes, on.why] })
    else if (b.labels.includes('later')) add({ ...row, level: 'parked', reasons: [{ kind: 'parked', text: 'Parked on purpose: labelled later.' }] })
    // built-unshipped alone does not say parked: somebody has to have written down what is left.
    else if (b.left && on.level !== 'ok') add({ ...row, level: 'parked', reasons: [{ kind: 'parked', text: `Parked on purpose. Left: ${b.left}.` }] })
    else if (on.level === 'red') add({ ...row, level: 'red', since: on.since, reasons: [{ kind: 'nobody', text: on.why }], next: on.who.length ? `Wake or reassign ${on.who[0].id.slice(0, 8)}, or park it with a line on the issue: ${parkLine}` : `Give it a builder, or park it with a line on the issue: ${parkLine}` })
    else add({ ...row, level: on.level, since: on.since, reasons: [{ kind: 'worked', text: on.why }] })
  }

  for (const t of threads.threads) {
    if (t.archived) continue
    for (const task of t.tasks ?? []) {
      if (task.status !== 'blocked' || task.wake?.kind !== 'deadline' || task.wake.at > now) continue
      const who = describe(t), ongoing = ['now', 'timer', 'event'].includes(who.wake.kind) && !who.spent
      add({ key: `hold:${t.id}:${task.id}`, issue: t.titleIssues[0] ?? null, title: t.title, at: t.last, who: [who], level: ongoing ? 'watch' : 'red', since: task.wake.at,
        reasons: [{ kind: 'hold-over', text: `Its hold ended ${when(task.wake.at)} and "${task.text}" is still blocked.` }], notes: ongoing ? [`Next: ${who.wake.text}.`] : [], next: `Wake ${t.id.slice(0, 8)}, or give the hold a new end.` })
    }
  }

  // Where the rule started, and the work that was on one disk only before anybody was asked to look (the
  // coordinator, 24 December 2026): it does not count for 48 hours, unless its worktree has changed since.
  const start = record.start
  const before = (key, w, at) => {
    const was = start && record.now < start.until && !(at > start.at) && (start.rows[key] ?? Object.values(start.rows).find((x) => w.unpushed && x.head === w.head))
    return !was ? null : w.unpushed ? 'push' : 'backup'
  }

  for (const w of record.worktrees ?? []) {
    if (!w.unpushed && !w.files && !w.untracked) continue
    const at = Math.max(w.unpushed ? w.newestCommit ?? 0 : 0, w.files || w.untracked ? w.newestEdit ?? 0 : 0) || null
    const commits = w.unpushed ? `${w.unpushed} commit${w.unpushed > 1 ? 's' : ''} on no remote branch` : null
    const files = [w.files && `${w.files} changed file${w.files > 1 ? 's' : ''} not committed`, w.untracked && `${w.untracked} new file${w.untracked > 1 ? 's' : ''} nobody added`].filter(Boolean).join(' and ')
    const what = [commits, files].filter(Boolean).join(' and ')
    // Files in a place the rescue never opens, and browser test output, are never copied, and a note of the row says so. `rest` are the others.
    const sum = (list) => (list ?? []).reduce((n, c) => n + c.files, 0), shut = sum(w.places), output = sum(w.output), rest = (w.files ?? 0) + (w.untracked ?? 0) - shut - output
    // When there is nothing else, nobody has to act: they are private notes, closed work or browser test output, and this repository is public.
    const onlyShut = shut + output > 0 && rest <= 0 && !w.unpushed, copies = (w.places ?? []).find((c) => !c.place)?.files
    // New files alone are as often scratch as work, so they are shown and do not go red by themselves.
    // Copied to Nexus is not decided: a bundle of commits, or old work that was only copied, stays on the list.
    const missed = Boolean(w.skipped?.length || shut || output), bundled = commits && w.bundled // commits that reached GitHub since need no bundle
    const safe = !w.skipped?.length && (w.backedUp || (bundled && (w.copied || rest <= 0)))
    const saved = shut || output ? [commits, rest > 0 && `${rest} file${rest > 1 ? 's' : ''}`].filter(Boolean).join(' and ') : what
    // One local branch at one tip that somebody keeps on this Mac on purpose. A closed place is never asked about.
    const line = !w.closed && w.unpushed && w.parked, but = line && notParked(w, line, now, options.parkedMs), parked = Boolean(line && !but)
    // Work somebody decided to drop. Unlike a parking line it has no end, and it never speaks for a branch that is still on GitHub.
    const drop = !w.closed && w.unpushed && w.dropped, kept = drop && (w.still || notSaved(w, w.droppedHeads)), dropped = Boolean(drop && !kept)
    const level = dropped ? 'done' : parked ? 'parked' : w.closed || onlyShut ? 'watch' : w.old ? 'older' : w.backedUp ? (missed ? 'watch' : 'done') : (at && now - at < options.freshMs) || !(w.unpushed || w.files) ? 'watch' : 'red'
    add({ key: diskKey(w), closed: w.closed || undefined, backlog: level === 'red' ? before(diskKey(w), w, at) : null, issue: w.issue, title: w.title ?? '', branch: w.branch, tip: w.head?.slice(0, 9) ?? null, at, path: w.path, who: known ? ownersOf({ issue: w.issue, path: w.path }, threads, options).map(describe) : [], level, since: at,
      notes: [dropped && `${drop.by ?? 'Somebody'} wrote that on issue #${drop.issue} ${when(drop.at)}. The bundle on Nexus holds this tip, and ${drop.branch} is gone from GitHub.${w.branch && w.branch !== drop.branch ? ` Here the branch is called ${w.branch}.` : ''}`, kept && `The line on issue #${drop.issue} does not settle it: ${kept}.`,
        !dropped && parked && `${line.by ?? 'Somebody'} wrote that on issue #${line.issue} ${when(line.at)}. The bundle on Nexus holds this tip.`, but && `The line on issue #${line.issue} does not park it: ${but}.`,
        level === 'red' && w.unpushed && w.bundle && w.branch && w.issue && !w.unread && !w.files && !w.untracked && `When it stays on this Mac on purpose, this line on issue #${w.issue} parks it: Parked: \`${w.head.slice(0, 9)}\` on \`${w.branch}\` (local on purpose: <why>; bundle \`${w.bundle.split('/').at(-1)}\`)`,
        level === 'red' && w.deleted && !w.unread && !w.files && !w.untracked && `When it was dropped on purpose, this line on issue #${w.issue ?? 1063} settles it: Dropped: \`${w.head.slice(0, 9)}\` on \`${w.branch}\` (<why>; bundle \`${w.bundle?.split('/').at(-1) ?? '<file>'}\`)`,
        w.bundleHeld && `Its commits are in no bundle, so they are on this disk only until somebody looks: ${w.bundleHeld}.`, w.skipped?.length && `Never copied, and nothing else will save them: ${w.skipped.slice(0, 12).join(', ')}${w.skipped.length > 12 ? ` and ${w.skipped.length - 12} more` : ''}.`,
        ...(w.places ?? []).map((c) => (!c.place ? `${c.files} file${c.files > 1 ? 's here are copies' : ' here is a copy'} of files of a closed place, never copied.`
          : `${c.files} file${c.files > 1 ? 's' : ''} in ${c.place.endsWith('/.runtime') ? '.runtime' : 'a closed place'}, never opened and never copied.`)),
        ...(w.output ?? []).map((c) => `${c.files} file${c.files > 1 ? 's' : ''} of browser test output in ${c.folder}, never copied.`),
        // Git was told these are not work, so they hold no row open. They are named, because nobody else will.
        w.ignored?.all > 0 && `Ignored by git, so not copied: ${[...w.ignored.some, w.ignored.all > w.ignored.some.length && `${w.ignored.all - w.ignored.some.length} more`].filter(Boolean).join(', ')}.`].filter(Boolean),
      reasons: [dropped ? { kind: 'dropped', text: `Dropped on purpose. ${drop.why}` } : parked ? { kind: 'parked', text: `On this Mac only, on purpose. ${line.why}` } : { kind: 'one-disk', text: safe && saved && (w.old || w.unpushed) ? `Backed up, undecided: ${saved}, ${[bundled, w.copied].filter(Boolean).join(', ') || w.backedUp}.` : w.backedUp && saved ? `${saved}, copied: ${w.backedUp}.` : `${bundled ? `Backed up: ${commits}, ${bundled}. ` : ''}On this disk only: ${bundled ? files : what}.` }], safe: Boolean(safe),
      // A push is only ever the rescue's own, of a commit it has looked through: this repository is public. The
      // command is not shown, because nobody runs it before the coordinator says so (24 December 2026).
      next: dropped ? `${w.path.startsWith('/') ? 'The worktree' : 'The local branch'} can go${w.ignored?.all ? ' once somebody has looked at what git ignores there' : ''}: the bundle holds its commits.` : parked ? '' : w.closed ? 'Nothing: it is held on purpose.' : onlyShut ? (shut ? 'Nothing: what is left there must not be committed.' : 'Look through it, then delete it when nobody needs it.') : w.unpushed && w.push === 'ready' ? 'The local rescue has looked through it and can push it, when the coordinator says so.' : w.unpushed && w.push === 'held' ? `Not to be pushed as it is: ${w.heldBecause}.`
        : w.unpushed ? `node tools/local-rescue.mjs --only ${w.branch ?? w.path}`
        : copies ? `Ask the coordinator before anybody commits from ${w.path}: ${copies} of its files must not leave this Mac.`
        : `Commit and push from ${w.path}, or drop it.${shut ? ` ${shut} of its files must stay out of the commit.` : ''}` })
  }

  // A result nobody has looked at: the job ended, and its thread has neither worked since nor will.
  for (const job of record.jobs ?? []) {
    const t = job.endedAt && job.state !== 'replaced' && threads.threads.find((x) => x.id === job.thread && !x.archived)
    if (!t || (t.last ?? 0) > job.endedAt || now - job.endedAt < options.jobsMs) continue
    const who = describe(t)
    if (['now', 'timer', 'event'].includes(who.wake.kind) && !who.spent) continue
    add({ key: `job:${job.job}`, issue: job.issue ?? t.titleIssues[0] ?? null, title: t.title, branch: job.branch ?? null, at: job.endedAt, since: job.endedAt, who: [who], level: 'red', reasons: [{ kind: 'job-untold', text: `Nexus job ${job.job} ${job.state}, and its thread has not worked since.` }], next: `Tell ${t.id.slice(0, 8)}.` })
  }

  for (const h of (record.hidden ?? []).filter((x) => x.verdict === 'open')) {
    const { branch, issue } = h, on = record.branches?.find((b) => b.branch === `origin/${branch}`), tip = h.tip?.slice(0, 9) ?? null
    // A true fault that is written down with what is left is not lost, so it stops nothing (the coordinator, 24 December 2026).
    // `accept` refuses its branch all the same. The line speaks for one tip: a new commit ends it, and so does time.
    const line = h.real && on?.labels.includes('built-unshipped') && !record.accepted?.some((a) => a.branch === branch) && on.parked && now - on.parked.at <= options.parkedMs ? on.parked : null, noted = Boolean(line && namesFault(line, h))
    add({ known: noted, key: `hidden:${h.job}`, issue, title: on?.title ?? record.branches?.find((b) => issue && b.issue === issue)?.title ?? '', branch, tip, at: h.endedAt, since: h.endedAt, level: h.maybe || noted ? 'watch' : 'red', who: attention({ issue, branch }, h.endedAt).who,
      reasons: [{ kind: 'hidden-failure', text: noted ? `Known fault, parked: ${line.why}` : h.maybe ? `Unmarked failure, may be deliberate${h.files.length ? `: ${h.files.join(', ')}` : ''}.` : h.failedChecks?.length ? `Reported pass, a check failed, and nobody has said it is fixed: ${h.failedChecks.join('; ')}.` : h.real ? `Reported pass, test failed, somebody called it real, and nobody has said it is fixed${h.files.length ? `: ${h.files.join(', ')}` : ''}.` : `Reported pass, test failed, no later pass${h.files.length ? `: ${h.files.join(', ')}` : h.failedFiles ? `: ${h.failedFiles} files, their names cut off` : ''}.` }],
      notes: [`Nexus job ${h.job}${h.name ? ` (${h.name})` : ''}: ${h.text}`, h.real && !noted && `It counts until it is cured, or parked as a known fault: a Parked line for the branch's current tip that names ${h.job} inside its brackets, on an issue labelled built-unshipped.`,
        h.real && h.by.length > 0 && `Job ${h.by.at(-1)} passed the same ${h.files.length === 1 ? 'file' : 'files'} later. That does not clear it: the test that failed may have been taken out.`,
        on && on.sha !== h.tip && !h.by.length && `The branch has moved on to ${on.tip}, and no pass of these files is on record there.`,
        h.mayBeMeant && !h.maybe && /WANT_FAIL/.test(h.mayBeMeant) ? `Its author marked a test that must fail: "${h.mayBeMeant}". The mark was not taken, because it does not stand right behind one failed test with nothing else failing beside it.` : h.mayBeMeant && !h.real && `It may have been meant to fail: "${h.mayBeMeant}". That is for a person to say, and until then the branch cannot be accepted. A job that marks its proof is never asked about: put "; echo WANT_FAIL=$?" right after the test that must fail.`,
        h.tests === null && 'It ran a script, which may have tested another commit than its own.'].filter(Boolean),
      next: `${h.real && h.by.length ? 'See whether the test that failed is still there and passes.' : `Run ${h.files.length > 1 ? 'them' : 'it'} again on the branch's tip.`} ${h.failedChecks?.length || h.real ? `No test run can clear this one. When it has passed: node tools/lost-work-ledger.mjs --answer ${h.job} "passed at <commit> ...", and if it was no fault: "no fault ..."` : `If it was no fault: node tools/lost-work-ledger.mjs --answer ${h.job} "proof ..."${h.maybe ? ', and if it was one: "real ..."' : ''}`}` })
  }

  const order = { red: 0, older: 1, watch: 2, owner: 3, ok: 4, parked: 5, done: 6 }
  rows.sort((a, b) => order[a.level] - order[b.level] || (b.at ?? 0) - (a.at ?? 0))
  const red = rows.filter((r) => r.level === 'red')
  const stoppers = red.filter((r) => r.since && !r.backlog && now - Math.max(r.since, start?.at ?? 0) > options.stopMs)
  const waiting = (what) => red.filter((r) => r.backlog === what).length
  const backlog = red.some((r) => r.backlog) ? { until: start.until, push: waiting('push'), backup: waiting('backup') } : null
  const blind = (record.problems ?? []).filter((p) => p.blind)
  const aged = rows.filter((r) => r.level === 'older'), older = aged.length ? { all: aged.length, safe: aged.filter((r) => r.safe).length, scraps: record.scraps ?? null } : null
  const counts = Object.fromEntries(Object.keys(order).map((level) => [level, rows.filter((r) => r.level === level).length]))
  // A run that could not see is never a green light, and an old reading takes the shine off one.
  const late = (at, limit) => at !== undefined && (at === null || now - at > limit)
  const unseen = [late(record.treesAt, options.treesMs) && 'the worktrees', late(record.nexusAt, options.nexusMs) && 'the Nexus jobs'].filter(Boolean)
  // Never read at all: counted from the first page, so a new install on a busy Mac gets its day.
  const unread = record.treesAt === undefined ? 0 : now - (record.treesAt ?? record.firstAt ?? now)
  const stops = blind.length ? [`this run could not read ${blind.map((p) => p.source).join(' or ')}`]
    : [stoppers.length && `${stoppers.length} red row${stoppers.length > 1 ? 's' : ''} older than two hours`,
      unread > options.treesStopMs && (record.treesAt ? `the worktrees were last read in full ${age(unread)} ago` : `the worktrees have not been read once in ${age(unread)}`)].filter(Boolean)
  // What the backlog excuses is said in the first line too: a go that leaves it out would be forgotten by its end.
  const buts = [unseen.length && `this page has no recent reading of ${unseen.join(' or ')}`, backlog && `${rowsOf(backlog)} from before the start ${rowsOf(backlog) === '1 row' ? 'does' : 'do'} not count until ${when(backlog.until)}`].filter(Boolean)
  // Said apart, so that they cannot pile up unseen (the coordinator).
  const faults = rows.filter((r) => r.known).length, apart = faults ? `. ${faults} known fault${faults > 1 ? 's' : ''} parked` : ''
  const headline = (record.lost ? lostText(record.lost) : '') + (record.scratched ? scratchedText(record.scratched) : '') + (stops.length ? `New work is stopped: ${stops.join(', and ')}` : `New work may start${buts.length ? `, but ${buts.join(', and ')}` : ''}`) + apart
  return { headline, stopped: stops.length > 0, stoppers: stoppers.map((r) => r.key), backlog, older, rows, counts, attention: (issue) => attention({ issue }, null) }
}

/**
 * The stopped builders one message may help, newest first, at most `limit`. Never a thread that is
 * working, has a wake or a hold, is out of allowance, or was already told about this tip.
 */
export function nudgesFor(rows, { now, nudged = {}, limit = 3, days = 7 }) {
  const chosen = [], taken = new Set()
  for (const row of rows) {
    if (row.level !== 'red' || !row.branch || !row.key.startsWith('branch:') || row.reasons.some((r) => r.kind === 'accepted-unnamed')) continue
    if (`${row.branch}@${row.tip}` in nudged || now - row.at > days * 24 * HOUR) continue
    const who = row.who.find((w) => w.titled && ['idle', 'closed'].includes(w.status))
    if (!who || who.wake.kind !== 'none' || who.spent || !who.last || now - who.last < DEFAULTS.quietMs || now - who.last > days * 24 * HOUR || taken.has(who.id)) continue
    taken.add(who.id)
    chosen.push({ row, who })
    if (chosen.length === limit) break
  }
  return chosen
}

/** Red rows by the thread that last held them, largest first; rows no thread held come last under null. */
export function triage(rows) {
  const groups = new Map()
  for (const row of rows.filter((r) => r.level === 'red')) {
    const holder = row.who[0] ?? null, key = holder?.id ?? null
    if (!groups.has(key)) groups.set(key, { thread: holder && { id: holder.id, title: holder.title, status: holder.status, last: holder.last, account: holder.account, model: holder.model, spent: holder.spent, wake: holder.wake.text }, rows: [] })
    groups.get(key).rows.push({ key: row.key, issue: row.issue, branch: row.branch, tip: row.tip, kinds: row.reasons.map((r) => r.kind), next: row.next })
  }
  return [...groups.values()].sort((a, b) => Number(!a.thread) - Number(!b.thread) || b.rows.length - a.rows.length)
}

/** Issues whose only fault is a missing state label, for --label. */
export const labelsFor = (rows) => [...new Set(rows.filter((r) => r.ahead > 0 && r.issue && r.reasons.some((x) => x.kind === 'no-state' && /no state label/.test(x.text))).map((r) => r.issue))]
