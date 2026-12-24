#!/usr/bin/env node
/**
 * The lost work ledger (#1063): every piece of unshipped work, who has it, and what is stuck, rebuilt
 * from the record on each run. No agent's memory is in the loop.
 *
 *   node tools/lost-work-ledger.mjs            read everything, write one page and one data file
 *     --out <folder>    where they go; default <main checkout>/.runtime/ledger
 *     --label           also add a missing built-unshipped label
 *     --nudge           also send a stopped builder one message, once per tip, at most three a run
 *     --triage          read nothing new: print the last run's red rows by the thread that last held them,
 *                       with its account, model and allowance (the same list is `triage` in ledger.json)
 *     --no-walk         do not read the worktrees again: keep what the last check found, and say how old it
 *                       is. Reading them is most of a run's work (tools/ledger-job.sh)
 *     --gate            exit 3 when lost work stops new work (ops/PROTOCOL.md)
 *     --waiting         read nothing new: say in the last page's first line that it waits for a release to end.
 *                       tools/ledger-job.sh calls it, and the next page no longer says it
 *     --start           write down, once, that the rule starts now, and which work is on one disk only on
 *                       the last page: no row's clock starts before this, and that work does not count for
 *                       48 hours. tools/ledger-job.sh install calls it; a second time it changes nothing
 *     --answer <key> "<answer>"   record what became of something the owner asked for, and stop there:
 *                       "#1051", "card ...", "answered ..." or "not work ..."; the page prints each key.
 *                       For a Nexus job that hid a failure the key is the job, and the answer is
 *                       "proof ...", "passed ...", "dropped ...", "no fault ..." or, for one the page took as
 *                       deliberate, "real ..."
 *     --host-state <folder>   Vorteo's state, default $PASEO_HOME or ~/.local/share/vorteo-host/state/host
 *
 * It reads: unmerged remote branches (tools/unshipped-report.mjs), accepted tips (tools/accepted.mjs),
 * worktrees touched in the last week, issue labels and text, Vorteo's threads with their reminders and
 * deadlines, account allowance, and the files nexus-collector.json and local-rescue.json that two
 * sibling tools leave in the same folder. tools/lib/ledger-judge.mjs decides what is red.
 *
 * Work in the places that local-rescue-skip.txt names, a private list in the same folder, is held on purpose
 * (the coordinator, 24 December 2026): no commit and no file of it is opened, and the page gives its counts and
 * no name. Without the list no commit of this disk is opened and no worktree is read.
 *
 * The page also lists what the owner asked for in the last week and what became of each
 * (tools/lib/ledger-asks.mjs). Those rows are counted on their own and do not stop new work.
 *
 * With no flags it changes nothing but its own folder. It never stops a process, runs a suite, a build
 * or a browser, posts a comment, pushes or prints a credential. It fetches nothing: it says on the page
 * when GitHub has branches this checkout has not seen. The page quotes private things (thread names):
 * the folder is readable by its owner alone and ignores itself in git.
 */
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { carries, parseLeftBehind, readAccepted } from './accepted.mjs'
import { asksFrom, judgeAsks, parseAnswer, quotedOn, standingOf } from './lib/ledger-asks.mjs'
import { readHidden, rememberHidden } from './lib/hidden-failures.mjs'
import { age, backlogText, DEFAULTS, diskKey, firstLine, issuesIn, judge, labelsFor, nudgesFor, olderText, parkedLines, shutText, triage, when } from './lib/ledger-judge.mjs'
import { page } from './lib/ledger-page.mjs'
import { placeOf, placesToSkip } from './lib/lost-work.mjs'
import { issueOf, parseLatestBetaRow, resolveLiveBeta } from './unshipped-report.mjs'

const exec = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const WEEK = 7 * 24 * 3_600_000
// Nothing here waits for ever: a call that hangs is ended, and the page names what could not be read.
const run = async (cmd, args, options = {}) => (await exec(cmd, args, { encoding: 'utf8', maxBuffer: 256 << 20, timeout: 900_000, ...options })).stdout
/** One plain line from a failed call: paseo writes its errors as JSON, git and gh as text. */
const why = (error) => { const text = String(error.stderr || error.stdout || error.message).trim(); return (/"message":\s*"((?:[^"\\]|\\.)*)"/.exec(text)?.[1] ?? text.split('\n')[0]).slice(0, 200) }
/** Vorteo's command, told which state it belongs to: outside an agent's thread nothing says so. */
const paseo = (state, ...args) => run('paseo', args, { env: { ...process.env, PASEO_HOME: state } })
const time = (iso) => { const at = Date.parse(iso ?? ''); return Number.isFinite(at) ? at : null }

/** `work` over `items`, a few at a time: this Mac has other things to do. */
async function pool(items, work, size = 4) {
  const out = []
  let next = 0
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => { while (next < items.length) { const i = next++; out[i] = await work(items[i]) } }))
  return out
}

/** Threads as the judge wants them, from `paseo ls` rows and Vorteo's own records. Throws when the records changed shape. */
export function threadsFrom({ list, records, schedules, watches, inRepo, journals = new Map() }) {
  const status = new Map(list.map((t) => [t.id, t.status]))
  const mine = records.filter((r) => inRepo(r?.cwd))
  const odd = mine.filter((r) => typeof r.id !== 'string' || typeof r.lastStatus !== 'string' || time(r.lastActivityAt) === null || (r.tasks !== undefined && !Array.isArray(r.tasks)))
  if (!mine.length || odd.length > mine.length / 10) throw new Error(`Vorteo's thread records are not in the shape this tool knows (${odd.length} of ${mine.length})`)
  const oddSchedules = schedules.filter((s) => typeof s?.status !== 'string' || typeof s?.target?.type !== 'string' || !('nextRunAt' in s))
  if (oddSchedules.length) throw new Error(`Vorteo's reminder files are not in the shape this tool knows (${oddSchedules.length} of ${schedules.length})`)
  const beats = new Map()
  for (const s of schedules) {
    const next = time(s.nextRunAt)
    if (s.status !== 'active' || !s.target.agentId || !next || next < Date.now() - 600_000 || (s.expiresAt && time(s.expiresAt) < next)) continue
    if (!beats.has(s.target.agentId) || beats.get(s.target.agentId).next > next) beats.set(s.target.agentId, { next })
  }
  const children = new Map()
  for (const r of mine) if (!r.archivedAt) children.set(r.createdByAgentId, (children.get(r.createdByAgentId) ?? 0) + 1)
  return mine.filter((r) => !odd.includes(r)).map((r) => {
    const tasks = (r.tasks ?? []).filter((t) => t.status !== 'completed').map((t) => ({ id: t.id, text: t.text, status: t.status,
      wake: t.wakeCondition ? { kind: t.wakeCondition.kind, at: time(t.wakeCondition.at) } : null, issues: issuesIn(`${t.text} ${t.description ?? ''}`) }))
    return { id: r.id, title: r.title ?? 'untitled', status: status.get(r.id) ?? r.lastStatus, archived: Boolean(r.archivedAt), last: time(r.lastActivityAt), cwd: r.cwd,
      account: r.provider, model: r.config?.model ?? '', tasks, titleIssues: issuesIn(r.title), taskIssues: [...new Set(tasks.flatMap((t) => t.issues))],
      children: children.get(r.id) ?? 0, journal: journals.get(r.id) ?? '', heartbeat: beats.get(r.id) ?? null, question: (r.questions ?? []).some((q) => q.status === 'open'),
      watches: watches.filter((w) => w.callerAgentId === r.id).map((w) => w.childAgentId) }
  })
}

/** Account readings by account: { scope, percent, at }. */
export function accountsFrom(history) {
  const out = {}
  for (const [key, series] of Object.entries(history?.series ?? {})) {
    const [account, scope] = key.split('\0'), last = series.at(-1)
    if (scope && last) (out[account] ??= []).push({ scope, percent: last[1], at: last[0] })
  }
  return out
}

/** Where all of a worktree's work is besides this disk, or null: its commits on GitHub, and its files copied. */
const backedUp = (w) => (w.unpushed || (!w.copied && (w.files || w.untracked)) ? null : [w.pushedTo && `pushed to ${w.pushedTo}`, w.copied].filter(Boolean).join(', ') || null)

/** Worktree rows from local-rescue.json, or null when it is missing, failing or older than `limit`. */
export function worktreesFrom(rescue, now, limit = 2 * 3_600_000) {
  const good = time(rescue?.goodAt ?? rescue?.at)
  if (rescue?.version !== 1 || !good || now - good > limit) return null
  // A local branch at the commit a worktree is on is the same work, so the two have one row, the worktree's. One
  // with no branch checked out knows neither its name nor whether it may be pushed: that comes from the branch.
  const shown = new Set(rescue.rows.filter((r) => r.path).map((r) => r.head)), named = new Map()
  for (const r of rescue.rows) if (!r.path && r.branch && (r.push === 'ready' || !named.has(r.head))) named.set(r.head, { branch: r.branch, push: r.push, heldBecause: r.heldBecause })
  return rescue.rows.filter((r) => r.path || !shown.has(r.head)).map((own) => {
    const r = own.branch ? own : { ...own, ...named.get(own.head) }
    const edited = time(r.newestEdit), copied = (r.files || r.untracked) && r.copiedAt && (!edited || edited <= time(r.copiedAt)) ? `copied ${when(time(r.copiedAt))}` : null
    // Places the rescue counts and never opens. Their newest file dates a row that nothing else dates. Beside a commit
    // it does not: notes that are written all day would keep a lost commit looking new.
    const places = Object.entries(r.skipped?.places ?? {}), noted = Math.max(0, ...places.map(([, n]) => time(n.newestEdit) ?? 0))
    return { path: r.path ?? `(no worktree) ${r.branch ?? r.ref}`, branch: r.branch, ref: r.ref ?? null, head: r.head, unpushed: r.unpushed, newestCommit: time(r.lastCommitAt ?? r.newestEdit), files: r.files, untracked: r.untracked ?? 0, newestEdit: edited ?? ((!r.unpushed && noted) || null), closed: Boolean(r.closed), places: places.map(([place, n]) => ({ place, files: n.files })),
      push: r.push, heldBecause: r.heldBecause, skipped: Object.entries(r.skipped ?? {}).filter(([kind, list]) => kind !== 'ignored' && Array.isArray(list)).flatMap(([, list]) => list),
      // A whole path here is a closed place. It counts, and its name stays off the page.
      ignored: { some: (r.skipped?.ignored ?? []).filter((p) => !p.startsWith('/')).slice(0, 5), all: r.skipped?.ignored?.length ?? 0 },
      pushedTo: r.pushedTo, copied, bundleHeld: r.bundleHeld, bundled: r.unpushed && r.bundledAt ? `commits bundled ${when(time(r.bundledAt))}` : null, backedUp: backedUp({ ...r, copied }) }
  })
}

/** `git log <args> | git patch-id --stable`, each with its own time limit: ending a shell leaves its two gits running. */
async function patchIds(cwd, args) {
  const limit = { cwd, timeout: 600_000 }, log = spawn('git', ['log', '--no-merges', '--no-ext-diff', '--no-textconv', '--format=commit %H', '-p', ...args], { ...limit, stdio: ['ignore', 'pipe', 'ignore'] })
  const ids = spawn('git', ['patch-id', '--stable'], { ...limit, stdio: [log.stdout, 'pipe', 'ignore'] })
  let text = ''
  log.stdout.destroy() // patch-id holds its own end: this process must not keep the pipe open
  ids.stdout.setEncoding('utf8').on('data', (d) => { text += d })
  // Both must have ended well: patch-id takes a log that was cut off for one that was finished, and the
  // commits missing from it would then count as holding no work.
  await Promise.all([[log, 'git log'], [ids, 'git patch-id']].map(([child, name]) => new Promise((done, fail) => {
    child.on('error', fail)
    child.on('close', (code) => (code === 0 ? done() : fail(new Error(`${name} did not finish`))))
  })))
  return text
}

/**
 * For each of `heads`, the commits it holds that are on no branch of GitHub and have work of their own, read once
 * for all of them. `patch` says what that work is: git's patch id, or for a merge with lines that are in neither
 * parent, a conflict somebody resolved by hand, its tree. A clean merge, or a commit that changes nothing, has none.
 * `shut` are the heads of closed places. A head that stands on one of their commits is closed too, because its own
 * work shows as a difference to theirs: `all` still lists its commits, and git opens none of them.
 */
async function looseWork(root, heads, shut = []) {
  if (!heads.length && !shut.length) return () => ({ closed: false, all: [], commits: [] })
  const loose = new Map((await run('git', ['--no-optional-locks', 'log', '--format=%H %ct %P', ...heads, ...shut, '--not', '--remotes=origin'], { cwd: root })).trim().split('\n').filter(Boolean)
    .map((l) => { const [commit, at, ...from] = l.split(' '); return [commit, { at: Number(at) * 1000, from }] }))
  const reach = (head) => {
    const own = new Set(), queue = [head]
    while (queue.length) { const c = queue.pop(); if (loose.has(c) && !own.has(c)) { own.add(c); queue.push(...loose.get(c).from) } }
    return [...own]
  }
  const closed = new Set(shut.flatMap(reach)), stands = (head) => reach(head).some((c) => closed.has(c)), open = heads.filter((h) => !stands(h))
  const all = (head) => reach(head).map((c) => loose.get(c)), read = (head) => ({ closed: stands(head), all: all(head), commits: all(head).filter((c) => c.patch) })
  if (!open.length) return read
  for (const line of (await patchIds(root, [...open, '--not', '--remotes=origin'])).trim().split('\n').filter(Boolean)) {
    const [patch, commit] = line.split(' ')
    if (loose.has(commit)) loose.get(commit).patch = patch
  }
  let merge = null
  for (const line of (await run('git', ['--no-optional-locks', 'log', '--merges', '--cc', '--no-ext-diff', '--no-textconv', '--format=commit %H %T', ...open, '--not', '--remotes=origin'], { cwd: root })).split('\n')) {
    const [, commit, tree] = /^commit ([0-9a-f]{40}) ([0-9a-f]{40})$/.exec(line) ?? []
    if (commit) merge = { commit, tree }
    else if (line.startsWith('diff --') && loose.has(merge?.commit)) loose.get(merge.commit).patch = `tree ${merge.tree}`
  }
  return read
}

/** Worktrees touched in the last week that hold commits on no remote branch, or edits to tracked files. `shut` says which are closed. */
async function walkWorktrees(root, common, always, shut) {
  const git = (cwd, ...args) => run('git', ['--no-optional-locks', ...args], { cwd })
  const trees = (await git(root, 'worktree', 'list', '--porcelain')).split('\n\n').filter(Boolean).map((block) => {
    const get = (key) => block.split('\n').find((l) => l.startsWith(`${key} `))?.slice(key.length + 1) ?? null
    return { path: get('worktree'), head: get('HEAD'), branch: get('branch')?.replace('refs/heads/', '') ?? null }
  }).filter((t) => t.path && existsSync(t.path))
  // When HEAD last moved, from the reflog's own text: file times lie after a folder has been moved.
  const moved = new Map()
  for (const name of existsSync(join(common, 'worktrees')) ? readdirSync(join(common, 'worktrees')) : []) try {
    const at = Number(/> (\d+) [-+]\d{4}/.exec(readFileSync(join(common, 'worktrees', name, 'logs/HEAD'), 'utf8').trim().split('\n').at(-1))?.[1]) * 1000
    moved.set(readFileSync(join(common, 'worktrees', name, 'gitdir'), 'utf8').trim().replace(/\/\.git$/, ''), at)
  } catch { /* a worktree being made or removed */ }
  const recent = trees.filter((t) => t.path === root || Date.now() - (moved.get(t.path) ?? 0) < WEEK || always.has(t.path))
  const heads = (which) => [...new Set(recent.filter((t) => shut(t.path) === which).map((t) => t.head))], own = await looseWork(root, heads(false), heads(true))
  const rows = await pool(recent, async (tree) => {
    let files = []
    if (!shut(tree.path)) try { files = (await git(tree.path, '-c', 'core.preloadIndex=false', 'status', '--porcelain', '--untracked-files=no')).split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^.* -> /, '').replace(/^"|"$/g, '')) } catch { /* removed while we looked */ }
    const { closed, all, commits: open } = own(tree.head), commits = closed ? all : open
    if (!files.length && !commits.length) return null
    const edited = files.map((f) => { try { return statSync(join(tree.path, f)).mtimeMs } catch { return 0 } })
    return { ...tree, files: files.length, newestEdit: Math.max(0, ...edited) || null, unpushed: commits.length, closed, patches: closed ? null : commits.map((c) => c.patch), newestCommit: Math.max(0, ...commits.map((c) => c.at)) || null }
  })
  return { from: 'walk', at: Date.now(), rows: rows.filter(Boolean), looked: recent.length, total: trees.length }
}

/** Each issue's text on GitHub, and its comments with who wrote them: number => { text, comments }. */
async function issueText(root, numbers) {
  const [owner, name] = await repoOf(root)
  const text = new Map(), batches = []
  for (let i = 0; i < numbers.length; i += 40) batches.push(numbers.slice(i, i + 40))
  await pool(batches, async (batch) => {
    const query = `{repository(owner:"${owner}",name:"${name}"){${batch.map((n) => `i${n}:issue(number:${n}){body comments(last:100){nodes{body createdAt authorAssociation author{login}}}}`).join(' ')}}}`
    const { data } = JSON.parse(await run('gh', ['api', 'graphql', '-f', `query=${query}`], { cwd: root }))
    for (const n of batch) { const i = data.repository[`i${n}`]; if (i) text.set(n, { text: [i.body, ...i.comments.nodes.map((c) => c.body)].join('\n'), comments: i.comments.nodes.map((c) => ({ body: c.body, by: c.author?.login ?? null, at: time(c.createdAt), association: c.authorAssociation })) }) }
  }, 3)
  return text
}

const repoOf = async (root) => /[/:]([^/:]+)\/([^/]+?)(?:\.git)?$/.exec((await run('git', ['remote', 'get-url', 'origin'], { cwd: root })).trim()).slice(1)

/** Every issue changed since `since`, with its text: { number, state, labels, text }. */
async function issuesSince(root, since) {
  const [owner, name] = await repoOf(root), out = []
  for (let after = ''; ;) {
    const query = `{repository(owner:"${owner}",name:"${name}"){issues(first:50${after},orderBy:{field:UPDATED_AT,direction:DESC},filterBy:{since:"${new Date(since).toISOString()}"}){pageInfo{hasNextPage endCursor} nodes{number state labels(first:20){nodes{name}} body comments(last:100){nodes{body}}}}}}`
    const { nodes, pageInfo } = JSON.parse(await run('gh', ['api', 'graphql', '-f', `query=${query}`], { cwd: root })).data.repository.issues
    out.push(...nodes.map((i) => ({ number: i.number, state: i.state, labels: i.labels.nodes.map((l) => l.name), text: [i.body, ...i.comments.nodes.map((c) => c.body)].join('\n') })))
    if (!pageInfo.hasNextPage) return out
    after = `,after:"${pageInfo.endCursor}"`
  }
}

/** The owner's messages of the last week in this project's threads, as Vorteo stored them. */
function ownerMessages(state, agents, now) {
  return agents.flatMap((a) => {
    const folder = join(state, 'task-owner-evidence', createHash('sha256').update(a.id).digest('hex'))
    if (!existsSync(folder)) return []
    return readdirSync(folder).map((f) => { try { return JSON.parse(readFileSync(join(folder, f), 'utf8')) } catch { return null } })
      .filter((m) => typeof m?.text === 'string' && m.principalId === 'owner' && now - time(m.receivedAt) < WEEK)
      .map((m) => ({ key: `${a.id.slice(0, 8)}:${m.sequence}`, at: time(m.receivedAt), text: m.text, thread: a.title ?? 'untitled', threadId: a.id }))
  })
}

/** Read everything at once. A part that fails is null and is named in `problems`; `blind` ones stop new work. */
async function readRecord({ root, common, out, state, memory, start, noWalk }) {
  const now = Date.now(), problems = []
  const part = async (source, blind, work) => { try { return await work() } catch (error) { problems.push({ source, blind, text: why(error) }); return null } }
  const json = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }

  const folder = (name) => readdirSync(join(state, name), { recursive: true }).filter((f) => f.endsWith('.json')).map((f) => json(join(state, name, f))).filter(Boolean)
  const trees = new Set(gitSync('git', ['worktree', 'list', '--porcelain'], root).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)))
  const inRepo = (cwd) => typeof cwd === 'string' && (cwd === root || cwd.startsWith(`${root}/`) || cwd.startsWith(`${root}-`) || trees.has(cwd))
  const agents = (await part('the threads', true, async () => folder('agents'))) ?? []
  const threads = part('the threads', true, async () => threadsFrom({ list: JSON.parse(await paseo(state, 'ls', '-a', '--json')), records: agents, schedules: folder('schedules'), watches: json(join(state, 'finish-subscriptions.json')) ?? [],
    journals: new Map(agents.filter((a) => inRepo(a.cwd) && !a.archivedAt).map((a) => { try { return [a.id, readFileSync(join(state, 'agent-journals', `${a.id}.json`), 'utf8')] } catch { return [a.id, ''] } })), inRepo }))
  const patchFile = join(out, `patches.${process.pid}.txt`)
  const branches = part('the branches', true, async () => {
    const rows = JSON.parse(await run(process.execPath, [join(HERE, 'unshipped-report.mjs'), '--json', `--patches=${patchFile}`], { cwd: root }))
    if (!rows.some((r) => r.labels.length)) throw new Error('GitHub gave no issue labels')
    // What a parked branch says is left: a Left-behind trailer on its own tip, naming itself.
    const left = new Map((await run('git', ['for-each-ref', '--format=%(refname:lstrip=3)%09%(trailers:key=Left-behind,valueonly,separator=%x2C)', 'refs/remotes/origin'], { cwd: root })).split('\n').filter((l) => l.split('\t')[1]).map((l) => { const [name, value] = l.split('\t'); return [name, parseLeftBehind(value).get(name)] }))
    return rows.map((r) => ({ ...r, at: r.at * 1000, left: left.get(r.branch.replace(/^origin\//, '')) ?? null }))
  })
  const beta = part('the newest beta', true, async () => {
    const found = resolveLiveBeta((cmd, args) => gitSync(cmd, args, root))
    const row = parseLatestBetaRow(gitSync('git', ['show', `${found.ref}:release-notes/betas.tsv`], root))
    return { version: found.version, commit: found.commit, train: found.ref.replace(/^origin\//, ''), ref: found.ref, at: time(row.date) }
  })
  const accepted = part('the accepted list', true, async () => readAccepted(root))
  const behind = part('GitHub', false, async () => {
    const [theirs, ours] = await Promise.all([run('git', ['ls-remote', '--heads', 'origin'], { cwd: root }), run('git', ['for-each-ref', '--format=%(objectname)\t%(refname:lstrip=3)', 'refs/remotes/origin'], { cwd: root })])
    // A branch that is gone there and still remembered here hides the commits only it had: they look pushed.
    const there = theirs.replaceAll('refs/heads/', '').split('\n').filter(Boolean), here = ours.split('\n').filter((l) => l && !l.endsWith('\tHEAD'))
    const have = new Set(here), names = new Set(there.map((l) => l.split('\t')[1]))
    return [[there.filter((l) => !have.has(l)).length, 'on GitHub are newer than this checkout'], [here.filter((l) => !names.has(l.split('\t')[1])).length, 'are gone from GitHub and still count here']].filter(([n]) => n).map(([n, what]) => `${n} branches ${what}`).join(', and ')
  })
  const rescue = json(join(out, 'local-rescue.json')), collector = json(join(out, 'nexus-collector.json'))
  const rescuedAt = time(rescue?.goodAt ?? rescue?.at) ?? 0
  const fromRescue = noWalk && rescuedAt < (memory.treesAt ?? 0) ? null : worktreesFrom(rescue, now, noWalk ? Infinity : undefined)
  // The week goes back from the page the rule started with, and stays there: a row never leaves by growing old.
  const listed = (w) => Math.max(w.newestCommit ?? 0, w.newestEdit ?? 0) > (start?.page ?? now) - WEEK
  // The places somebody closed on purpose. The rescue marks their rows too, but a record from before a place was closed has no mark.
  const places = await part('the closed places', false, async () => {
    // What went wrong may name such a place, and the page may not.
    try { return placesToSkip(root, join(out, 'local-rescue.json')).filter((p) => p !== join(root, '.runtime')) } catch { throw new Error('No commit on this disk was compared with GitHub: local-rescue-skip.txt, the list of closed places beside this page, is missing or names a place that is not there.') }
  })
  const shut = (path) => Boolean(places && placeOf(path, places))
  const walked = part('the worktrees', false, async () => (fromRescue ? { from: 'rescue', at: rescuedAt, rows: fromRescue.map((w) => ({ ...w, old: !listed(w) })) }
    : noWalk || !places ? { from: 'memory', at: memory.treesAt ?? null, rows: memory.treesAt ? memory.worktrees ?? [] : [] }
    : walkWorktrees(root, common, new Set([...agents.filter((a) => !a.archivedAt).map((a) => a.cwd), ...(memory.worktrees ?? []).filter((w) => !w.old).map((w) => w.path)]), shut)))

  // Quotations found once are remembered, so later runs read only the issues that changed since.
  const asked = part("the owner's requests", false, async () => {
    const { asks, skipped } = asksFrom(ownerMessages(state, agents.filter((a) => inRepo(a.cwd)), now))
    if (!asks.length) return { asks, skipped, quoted: {}, issues: new Map(), readAt: now }
    const changed = await issuesSince(root, memory.asks ? memory.asks.readAt - 600_000 : now - WEEK)
    const quoted = { ...memory.asks?.quoted, ...quotedOn(asks, changed) }
    const issues = new Map([...(memory.asks?.issues ?? []), ...changed.map((i) => [i.number, { state: i.state, labels: i.labels }])])
    return { asks, skipped, quoted: Object.fromEntries(asks.filter((a) => quoted[a.key]).map((a) => [a.key, quoted[a.key]])), issues, readAt: now }
  })

  const record = { now, start, problems, threads: await threads, branches: await branches, beta: await beta, accounts: accountsFrom(json(join(state, 'provider-usage-history.json'))) }
  if (await behind) problems.push({ source: 'GitHub', text: `${await behind}. Run git fetch origin --prune, then this again.` })
  for (const [name, file] of [['The Nexus collector', collector], ['The local rescue', rescue]]) {
    const good = time(file?.goodAt ?? file?.at)
    const [gone, unread] = [file?.notWorktrees, file?.unreadable].map((list) => (list ?? []).filter((w) => !shut(w.path ?? w)))
    if (gone.length) problems.push({ source: name, text: `Nobody can say what changed in these folders, their git link is gone: ${gone.map((w) => w.path ?? w).join(', ')}.` })
    if (unread.length) problems.push({ source: name, text: `These worktrees could not be read, so work in them is not on this page: ${unread.map((w) => `${w.path} (${w.why})`).join(', ')}.` })
    // How old the worktree check is has a line of its own on the page: it waits for a quiet Mac.
    if (file && (!file.ok || (file !== rescue && now - good > 2 * 3_600_000))) problems.push({ source: name, text: `${name} last worked ${good ? `${age(now - good)} ago` : 'at an unknown time'}${file.problem ? `: ${file.problem}` : '.'}` })
  }
  const jobsFresh = collector?.version === 1 && now - time(collector.goodAt ?? collector.at) < 2 * 3_600_000
  record.jobs = jobsFresh ? collector.rows.map((j) => ({ ...j, endedAt: time(j.endedAt) })) : []
  const hidden = await part('the Nexus jobs that hid a failure', false, async () => readHidden(root, out))
  record.hidden = hidden?.rows ?? null
  record.keep = hidden?.keep ?? null
  record.nexusAt = hidden?.readAt ?? null

  const list = await accepted
  record.accepted = list?.map((a) => ({ ...a, seenAt: memory.accepted?.[a.branch]?.sha === a.sha ? memory.accepted[a.branch].seenAt : null,
    onBeta: record.beta ? carries(root, record.beta.commit, a.sha) : false, inTrain: record.beta ? carries(root, record.beta.ref, a.sha) : false })) ?? null

  const unshipped = (record.branches ?? []).filter((b) => !b.beta && !b.next && b.issue && b.state !== 'ISSUE NOT FOUND')
  const titles = new Map((record.branches ?? []).map((b) => [b.issue, b.title]))
  const text = await part('the issue text', false, () => issueText(root, [...new Set(unshipped.map((b) => b.issue))]))
  // A branch whose name gives no issue may be parked on one: any number in the name says where to look. Asked
  // one by one, because GitHub refuses the whole question when an issue does not exist.
  const nameOf = (b) => b.branch.replace(/^origin\//, ''), nameless = (record.branches ?? []).filter((b) => !b.beta && !b.next && !b.issue)
  if (text) await pool([...new Set(nameless.map((b) => Number(/\d{2,4}/.exec(nameOf(b))?.[0])))].filter((n) => n && !text.has(n)), async (n) => {
    try { for (const [number, found] of await issueText(root, [n])) text.set(number, found) } catch { /* no such issue: the branch stays without one */ }
  }, 3)
  const lines = [...text ?? []].flatMap(([issue, found]) => parkedLines(found.comments).map((l) => ({ ...l, issue }))).sort((x, y) => y.at - x.at)
  for (const b of [...unshipped, ...nameless]) {
    const found = text?.get(b.issue)
    if (found) b.named = found.text.includes(nameOf(b)) || found.text.includes(b.sha.slice(0, 7))
    b.parked = lines.find((l) => l.branch === nameOf(b) && b.sha.startsWith(l.tip)) ?? null
    if (b.parked && !b.issue) { b.issue = b.parked.issue; b.title = titles.get(b.issue) ?? b.title }
  }

  // A check that failed is named in `problems`, and the last one stands, with its age.
  const found = (await walked) ?? { from: 'memory', at: memory.treesAt ?? null, rows: memory.worktrees ?? [] }
  record.looked = { looked: found.looked, total: found.total, from: found.from }
  record.treesAt = found.at
  record.firstAt = memory.firstAt ?? now // where a page that has never read them counts from
  // The rescue counts commits, and an older check may list some that have been pushed since: read them again here.
  for (const w of found.rows) if (shut(w.path)) w.closed = true
  const holds = (w) => w.head && (w.unpushed || w.onClosed), headsOf = (which) => [...new Set(found.rows.filter((w) => holds(w) && which(w)).map((w) => w.head))]
  if (found.from !== 'walk' && places) try {
    const own = await looseWork(root, headsOf((w) => !w.closed), headsOf((w) => w.closed))
    for (const w of found.rows) if (holds(w) && !w.closed) { const { closed, commits } = own(w.head); if (closed) w.closed = true; else w.patches = commits.map((c) => c.patch) }
  } catch { /* a commit that is gone from this checkout: the rows stay as they were */ }
  const held = found.rows.filter((w) => w.closed), heads = headsOf((w) => w.closed || w.onClosed), counted = held.length || places?.length
  let commits = 0
  if (heads.length) try { commits = Number(await run('git', ['rev-list', '--count', ...heads, '--not', '--remotes=origin'], { cwd: root })) } catch { commits = held.reduce((n, w) => n + w.unpushed, 0) }
  // A worktree that is open itself and only stands on closed commits: its files are ordinary work, with a row like any other.
  const mixed = held.filter((w) => places && w.path.startsWith('/') && !shut(w.path) && (w.files || w.untracked))
  for (const w of mixed) Object.assign(w, { closed: false, onClosed: true, branch: null, pushedTo: null, bundled: null, bundleHeld: null, patches: null, newestCommit: null })
  record.shut = counted ? { places: places?.length ?? held.filter((w) => w.path.startsWith('/')).length, commits, files: held.filter((w) => w.closed).reduce((n, w) => n + (w.files ?? 0) + (w.untracked ?? 0), 0) } : null
  // A commit rebased or picked onto any branch on GitHub is not on one disk only: its patch is there.
  let onGitHub = new Set()
  try {
    onGitHub = new Set(readFileSync(patchFile, 'utf8').split('\n')); rmSync(patchFile)
    for (const tree of (await run('git', ['log', '--format=tree %T', '--remotes=origin'], { cwd: root })).split('\n')) onGitHub.add(tree)
  } catch { /* every local commit counts */ }
  const all = found.rows.map(({ patches, ...w }) => {
    const issue = (w.branch && issueOf(w.branch)) || (w.path.startsWith('/') ? issueOf(`x/${w.path.split('/').at(-1)}`) : null)
    const left = { ...w, unpushed: w.onClosed ? 0 : patches ? patches.filter((p) => !onGitHub.has(p)).length : w.unpushed }
    return { ...left, backedUp: backedUp(left), issue, title: titles.get(issue) ?? '' }
  })
  // New files alone hold no row, but in a worktree nobody has touched for a week nobody else will count them.
  const scrap = (w) => w.old && !w.closed && !w.unpushed && !w.files && w.untracked > 0, scraps = all.filter((w) => scrap(w) && !w.copied)
  record.scraps = scraps.length ? { trees: scraps.length, files: scraps.reduce((n, w) => n + w.untracked, 0) } : null
  record.worktrees = all.filter((w) => (w.unpushed || w.files || w.untracked) && !scrap(w))
  const byBranch = new Map((record.worktrees ?? []).filter((w) => w.branch && !w.old && !w.closed).map((w) => [w.branch, w.path]))
  for (const b of record.branches ?? []) b.path = byBranch.get(b.branch.replace(/^origin\//, ''))
  record.asked = await asked
  return record
}

/** A reader sees the old file or the new one, and two runs at once do not share a draft. */
const writeWhole = (file, text) => { writeFileSync(`${file}.${process.pid}.draft`, text, { mode: 0o600 }); renameSync(`${file}.${process.pid}.draft`, file) }

const gitSync = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20, timeout: 300_000, stdio: ['ignore', 'pipe', 'ignore'] })

const nudgeText = ({ row, who }) => `From the lost work ledger (tools/lost-work-ledger.mjs), one message for this tip. ${row.issue ? `#${row.issue}, ` : ''}branch ${row.branch} at ${row.tip} is on no beta. You stopped ${when(who.last)} and nothing on record will wake you. Carry on from what is pushed, or reply with what blocks you and who can lift it. If you are waiting for a job, set yourself a heartbeat that reads its result. Label the issue built-unshipped if it is not.`

async function main(argv) {
  const flag = (name) => argv.includes(name)
  const value = (name) => (flag(name) ? argv[argv.indexOf(name) + 1] : undefined)
  const started = Date.now()
  const common = gitSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], process.cwd()).trim()
  const root = dirname(common)
  const out = value('--out') ?? join(root, '.runtime/ledger')
  if (existsSync(join(out, '.git'))) { console.error(`${out} is a checkout. Give the page a folder of its own.`); return 2 }
  const state = value('--host-state') ?? process.env.PASEO_HOME ?? join(homedir(), '.local/share/vorteo-host/state/host')
  mkdirSync(out, { recursive: true, mode: 0o700 })
  chmodSync(out, 0o700)
  writeFileSync(join(out, '.gitignore'), '*\n')
  const dataFile = join(out, 'ledger.json')
  const answersFile = join(out, 'answers.json')
  let answers = {}
  if (existsSync(answersFile)) answers = JSON.parse(readFileSync(answersFile, 'utf8'))
  if (flag('--answer')) {
    const key = value('--answer'), text = argv[argv.indexOf('--answer') + 2]
    const good = /^[0-9a-f]{8}:\d+$/.test(key ?? '') ? parseAnswer(text) : /^\d{4}-\d{6}-[a-z]+-[0-9a-f]{9}(~\d+)?$/.test(key ?? '') && /^(proof|passed|dropped|no fault|real)[\s:]+\S/.test(text ?? '')
    if (!good) { console.error('usage: --answer <key from the page> "#1051" | "card ..." | "answered ..." | "not work ..."\n       --answer <Nexus job> "proof ..." | "passed ..." | "dropped ..." | "no fault ..." | "real ..."'); return 2 }
    writeWhole(answersFile, JSON.stringify({ ...answers, [key]: text }, null, 1))
    console.log(`Recorded for ${key}: ${text}`)
    return 0
  }
  if (flag('--triage')) {
    const last = JSON.parse(readFileSync(dataFile, 'utf8'))
    console.log(`${firstLine(last)}. Read ${age(Date.now() - time(last.at))} ago.`)
    for (const { thread: t, rows } of last.triage) {
      console.log(`\n${t ? `${t.id.slice(0, 8)}  ${t.title}\n  ${t.status}, last turn ${when(t.last)}, ${t.account.replace(/-account-(\w{8})[\w-]*/, ' $1')}, ${t.model}, ${t.spent ? `OUT OF ${t.spent.toUpperCase()}` : 'has allowance'}` : 'No thread'}: ${rows.length} red`)
      for (const r of rows) console.log(`  ${r.issue ? `#${r.issue}` : '-'}  ${r.kinds.join('+')}  ${r.branch ?? r.key}${r.tip ? ` at ${r.tip}` : ''}`)
    }
    return 0
  }
  if (flag('--waiting')) {
    const last = { ...JSON.parse(readFileSync(dataFile, 'utf8')), waiting: Date.now() }
    for (const [file, text] of [[dataFile, JSON.stringify(last, null, 1)], [join(out, 'ledger.html'), page(last)]]) writeWhole(file, text)
    console.log(firstLine(last))
    return 0
  }
  const startFile = join(out, 'start.json')
  if (flag('--start')) {
    if (existsSync(startFile)) { console.log(`The rule started ${when(time(JSON.parse(readFileSync(startFile, 'utf8')).at))}. That stays.`); return 0 }
    const last = existsSync(dataFile) ? JSON.parse(readFileSync(dataFile, 'utf8')) : {}
    // A run that walked the worktrees itself does not know the branches without one.
    if (!last.treesAt || last.looked?.from !== 'rescue') { console.error('The last page does not show everything that is on this disk only, so nobody can say what was there before. Run: tools/ledger-job.sh run'); return 1 }
    const at = Date.now(), red = new Set(last.rows.filter((r) => r.level === 'red').map((r) => r.key))
    const rows = Object.fromEntries(last.worktrees.filter((w) => red.has(diskKey(w))).map((w) => [diskKey(w), { head: w.head }]))
    writeWhole(startFile, JSON.stringify({ version: 1, at: new Date(at).toISOString(), until: new Date(at + DEFAULTS.backlogMs).toISOString(), page: last.at, rows }, null, 1))
    console.log(`The rule starts now. ${Object.keys(rows).length} rows on one disk only do not count until ${when(at + DEFAULTS.backlogMs)}. They are from the page of ${when(time(last.at))}, which read the worktrees ${when(last.treesAt)}.`)
    return 0
  }
  let start = null
  if (existsSync(startFile)) { const s = JSON.parse(readFileSync(startFile, 'utf8')); start = { at: time(s.at), until: time(s.until), page: time(s.page), rows: s.rows } }
  let memory = {}
  try { memory = JSON.parse(readFileSync(dataFile, 'utf8')) } catch { /* the first run here */ }

  const record = await readRecord({ root, common, out, state, memory: { ...memory.memory, worktrees: memory.worktrees, treesAt: memory.treesAt }, start, noWalk: flag('--no-walk') })
  if (record.keep) rememberHidden(out, record.keep)
  const verdict = judge(record)
  const asks = record.asked && judgeAsks({ ...record.asked, answers, threads: record.threads, now: record.now, standing: standingOf(record.asked.issues, verdict.rows.filter((r) => r.level !== 'older'), verdict.attention) })
  const actions = []
  if (flag('--label')) for (const issue of labelsFor(verdict.rows)) {
    try { await run('gh', ['issue', 'edit', String(issue), '--add-label', 'built-unshipped'], { cwd: root }); actions.push(`Labelled #${issue} built-unshipped.`) } catch (error) { actions.push(`Could not label #${issue}: ${why(error)}`) }
  }
  const nudged = { ...memory.memory?.nudged }
  if (flag('--nudge')) for (const pick of nudgesFor(verdict.rows, { now: record.now, nudged })) {
    // Asked again just before sending: a message must never land in a turn that has since begun, and
    // `steer` joins one rather than cancelling it if it does.
    try {
      const { Status } = JSON.parse(await paseo(state, 'inspect', '--json', pick.who.id))
      if (!['idle', 'closed'].includes(Status)) continue
      await paseo(state, 'send', pick.who.id, '--behavior', 'steer', '--no-wait', '--prompt', nudgeText(pick))
      nudged[`${pick.row.branch}@${pick.row.tip}`] = new Date().toISOString()
      actions.push(`Told "${pick.who.title}" about ${pick.row.branch}.`)
    } catch (error) { actions.push(`Could not tell "${pick.who.title}": ${why(error)}`) }
  }
  const accepted = Object.fromEntries((record.accepted ?? []).map((a) => [a.branch, { sha: a.sha, seenAt: a.seenAt ?? (memory.memory?.accepted ? record.now : null) }]))
  const hidden = (record.hidden ?? []).reduce((n, h) => ({ ...n, [h.verdict]: (n[h.verdict] ?? 0) + 1 }), {})
  const data = { version: 1, at: new Date(record.now).toISOString(), seconds: Math.round((Date.now() - started) / 1000), headline: verdict.headline, stopped: verdict.stopped, stoppers: verdict.stoppers, start: start?.at ?? null, backlog: verdict.backlog, older: verdict.older, shut: record.shut, counts: verdict.counts,
    problems: record.problems, actions, beta: record.beta, looked: record.looked, treesAt: record.treesAt, nexusAt: record.nexusAt, hidden, meant: (record.hidden ?? []).filter((h) => h.verdict === 'meant').map((h) => ({ job: h.job, issue: h.issue, words: String(h.meantToFail).slice(0, 200) })), accounts: record.accounts, rows: verdict.rows, triage: triage(verdict.rows), asks, skipped: record.asked?.skipped, worktrees: record.worktrees,
    memory: { firstAt: record.firstAt, nudged, accepted, asks: record.asked ? { quoted: record.asked.quoted, issues: [...record.asked.issues], readAt: record.asked.readAt } : memory.memory?.asks } }
  for (const [file, text] of [[dataFile, JSON.stringify(data, null, 1)], [join(out, 'ledger.html'), page(data)]]) writeWhole(file, text)
  console.log(verdict.headline)
  if (verdict.backlog) console.log(backlogText(verdict.backlog))
  if (verdict.older) console.log(olderText(verdict.older))
  if (record.shut) console.log(shutText(record.shut))
  for (const p of record.problems) console.log(`Could not see everything: ${p.source}: ${p.text}`)
  for (const a of actions) console.log(a)
  console.log(record.treesAt ? `Worktrees last checked ${age(Date.now() - record.treesAt)} ago${Date.now() - record.treesAt > DEFAULTS.treesMs ? ': too long' : ''}` : 'Worktrees have never been checked')
  if (hidden.open) console.log(`Reported pass, test failed, no later pass: ${hidden.open}`)
  if (asks) console.log(`The owner's requests: ${asks.filter((a) => a.level === 'red').length} of ${asks.length} red`)
  console.log(`${Object.entries(verdict.counts).map(([k, n]) => `${n} ${k}`).join(', ')}; ${data.seconds} s; ${join(out, 'ledger.html')}`)
  return flag('--gate') && verdict.stopped ? 3 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(await main(process.argv.slice(2)))
