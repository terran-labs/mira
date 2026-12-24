#!/usr/bin/env node
/**
 * The lost work ledger (#1063): every piece of unshipped work, who has it, and what is stuck, rebuilt
 * from the record on each run. No agent's memory is in the loop.
 *
 *   node tools/lost-work-ledger.mjs            read everything, write one page and one data file
 *     --out <folder>    where they go; default <main checkout>/.runtime/ledger
 *     --label           also add a missing built-unshipped label
 *     --nudge           also send a stopped builder one message, once per tip, at most three a run
 *     --gate            exit 3 when lost work stops new work (ops/PROTOCOL.md)
 *     --host-state <folder>   Vorteo's state, default $PASEO_HOME or ~/.local/share/vorteo-host/state/host
 *
 * It reads: unmerged remote branches (tools/unshipped-report.mjs), accepted tips (tools/accepted.mjs),
 * worktrees touched in the last week, issue labels and text, Vorteo's threads with their reminders and
 * deadlines, account allowance, and the files nexus-collector.json and local-rescue.json that two
 * sibling tools leave in the same folder. tools/lib/ledger-judge.mjs decides what is red.
 *
 * With no flags it changes nothing but its own folder. It never stops a process, runs a suite, a build
 * or a browser, posts a comment, pushes or prints a credential. It fetches nothing: it says on the page
 * when GitHub has branches this checkout has not seen. The page quotes private things (thread names):
 * the folder is readable by its owner alone and ignores itself in git.
 */
import { execFile, execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { carries, readAccepted } from './accepted.mjs'
import { age, issuesIn, judge, labelsFor, nudgesFor, when } from './lib/ledger-judge.mjs'
import { page } from './lib/ledger-page.mjs'
import { issueOf, parseLatestBetaRow, resolveLiveBeta } from './unshipped-report.mjs'

const exec = promisify(execFile)
const HERE = dirname(fileURLToPath(import.meta.url))
const WEEK = 7 * 24 * 3_600_000
const run = async (cmd, args, options = {}) => (await exec(cmd, args, { encoding: 'utf8', maxBuffer: 256 << 20, ...options })).stdout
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

/** Worktree rows from local-rescue.json, or null when it is missing, failing or old. */
export function worktreesFrom(rescue, now) {
  const good = time(rescue?.goodAt ?? rescue?.at)
  if (rescue?.version !== 1 || !good || now - good > 2 * 3_600_000) return null
  return rescue.rows.map((r) => {
    const edited = time(r.newestEdit), pushed = !r.unpushed || Boolean(r.pushedTo), copied = !r.files || (r.copiedAt && (!edited || edited <= time(r.copiedAt)))
    return { path: r.path ?? `(no worktree) ${r.branch}`, branch: r.branch, head: r.head, unpushed: r.unpushed, newestCommit: time(r.lastCommitAt ?? r.newestEdit), files: r.files, newestEdit: edited,
      backedUp: pushed && copied ? [r.pushedTo && `pushed to ${r.pushedTo}`, r.files && `copied ${when(time(r.copiedAt))}`].filter(Boolean).join(', ') : null }
  })
}

/** Worktrees touched in the last week that hold commits on no remote branch, or edits to tracked files. */
async function walkWorktrees(root, common, always) {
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
  // Every commit on no remote branch, once, instead of asking per worktree.
  const heads = [...new Set(recent.map((t) => t.head))]
  const loose = new Map((await git(root, 'log', '--format=%H %ct %P', ...heads, '--not', '--remotes=origin')).trim().split('\n').filter(Boolean)
    .map((l) => { const [commit, at, ...from] = l.split(' '); return [commit, { at: Number(at) * 1000, from }] }))
  for (const line of gitSync('/bin/sh', ['-c', 'git log --no-merges --no-ext-diff --no-textconv --format="commit %H" -p "$@" --not --remotes=origin | git patch-id --stable', 'sh', ...heads], root).trim().split('\n').filter(Boolean)) {
    const [patch, commit] = line.split(' ')
    if (loose.has(commit)) loose.get(commit).patch = patch
  }
  const rows = await pool(recent, async (tree) => {
    let files = []
    try { files = (await git(tree.path, 'status', '--porcelain', '--untracked-files=no')).split('\n').filter(Boolean).map((l) => l.slice(3).replace(/^.* -> /, '').replace(/^"|"$/g, '')) } catch { /* removed while we looked */ }
    const own = new Set(), queue = [tree.head]
    while (queue.length) { const c = queue.pop(); if (loose.has(c) && !own.has(c)) { own.add(c); queue.push(...loose.get(c).from) } }
    // A merge, or a commit that changes nothing, holds no work of its own.
    const commits = [...own].map((c) => loose.get(c)).filter((c) => c.patch)
    if (!files.length && !commits.length) return null
    const edited = files.map((f) => { try { return statSync(join(tree.path, f)).mtimeMs } catch { return 0 } })
    return { ...tree, files: files.length, newestEdit: Math.max(0, ...edited) || null, unpushed: commits.length, patches: commits.map((c) => c.patch), newestCommit: Math.max(0, ...commits.map((c) => c.at)) || null }
  })
  return { rows: rows.filter(Boolean), looked: recent.length, total: trees.length }
}

/** Which of these issues name one of their branches or its tip, from their text on GitHub. */
async function issueText(root, numbers) {
  const [, owner, name] = /[/:]([^/:]+)\/([^/]+?)(?:\.git)?$/.exec((await run('git', ['remote', 'get-url', 'origin'], { cwd: root })).trim())
  const text = new Map(), batches = []
  for (let i = 0; i < numbers.length; i += 40) batches.push(numbers.slice(i, i + 40))
  await pool(batches, async (batch) => {
    const query = `{repository(owner:"${owner}",name:"${name}"){${batch.map((n) => `i${n}:issue(number:${n}){body comments(last:100){nodes{body}}}`).join(' ')}}}`
    const { data } = JSON.parse(await run('gh', ['api', 'graphql', '-f', `query=${query}`], { cwd: root }))
    for (const n of batch) { const i = data.repository[`i${n}`]; if (i) text.set(n, [i.body, ...i.comments.nodes.map((c) => c.body)].join('\n')) }
  }, 3)
  return text
}

/** Read everything at once. A part that fails is null and is named in `problems`; `blind` ones stop new work. */
async function readRecord({ root, common, out, state, memory }) {
  const now = Date.now(), problems = []
  const part = async (source, blind, work) => { try { return await work() } catch (error) { problems.push({ source, blind, text: String(error.stderr || error.message).trim().split('\n')[0].slice(0, 200) }); return null } }
  const json = (file) => { try { return JSON.parse(readFileSync(file, 'utf8')) } catch { return null } }

  const folder = (name) => readdirSync(join(state, name), { recursive: true }).filter((f) => f.endsWith('.json')).map((f) => json(join(state, name, f))).filter(Boolean)
  const trees = new Set(gitSync('git', ['worktree', 'list', '--porcelain'], root).split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9)))
  const inRepo = (cwd) => typeof cwd === 'string' && (cwd === root || cwd.startsWith(`${root}/`) || cwd.startsWith(`${root}-`) || trees.has(cwd))
  const agents = (await part('the threads', true, async () => folder('agents'))) ?? []
  const threads = part('the threads', true, async () => threadsFrom({ list: JSON.parse(await run('paseo', ['ls', '-a', '--json'])), records: agents, schedules: folder('schedules'), watches: json(join(state, 'finish-subscriptions.json')) ?? [],
    journals: new Map(agents.filter((a) => inRepo(a.cwd) && !a.archivedAt).map((a) => { try { return [a.id, readFileSync(join(state, 'agent-journals', `${a.id}.json`), 'utf8')] } catch { return [a.id, ''] } })), inRepo }))
  const patchFile = join(out, 'patches.txt')
  const branches = part('the branches', true, async () => {
    const rows = JSON.parse(await run(process.execPath, [join(HERE, 'unshipped-report.mjs'), '--json', `--patches=${patchFile}`], { cwd: root }))
    if (!rows.some((r) => r.labels.length)) throw new Error('GitHub gave no issue labels')
    return rows.map((r) => ({ ...r, at: r.at * 1000 }))
  })
  const beta = part('the newest beta', true, async () => {
    const found = resolveLiveBeta((cmd, args) => gitSync(cmd, args, root))
    const row = parseLatestBetaRow(gitSync('git', ['show', `${found.ref}:release-notes/betas.tsv`], root))
    return { version: found.version, commit: found.commit, train: found.ref.replace(/^origin\//, ''), ref: found.ref, at: time(row.date) }
  })
  const accepted = part('the accepted list', true, async () => readAccepted(root))
  const behind = part('GitHub', false, async () => {
    const [theirs, ours] = await Promise.all([run('git', ['ls-remote', '--heads', 'origin'], { cwd: root }), run('git', ['for-each-ref', '--format=%(objectname)\t%(refname:lstrip=3)', 'refs/remotes/origin'], { cwd: root })])
    const have = new Set(ours.split('\n'))
    return theirs.split('\n').filter((l) => l && !have.has(l.replace('refs/heads/', ''))).length
  })
  const rescue = json(join(out, 'local-rescue.json')), collector = json(join(out, 'nexus-collector.json'))
  const fromRescue = worktreesFrom(rescue, now)
  const walked = part('the worktrees', false, async () => (fromRescue ? { rows: fromRescue.filter((w) => now - Math.max(w.newestCommit ?? 0, w.newestEdit ?? 0) < WEEK) }
    : walkWorktrees(root, common, new Set([...agents.filter((a) => !a.archivedAt).map((a) => a.cwd), ...(memory.worktrees ?? []).map((w) => w.path)]))))

  const record = { now, problems, threads: await threads, branches: await branches, beta: await beta, accounts: accountsFrom(json(join(state, 'provider-usage-history.json'))) }
  if (await behind) problems.push({ source: 'GitHub', text: `${await behind} branches on GitHub are newer than this checkout. Run git fetch origin --prune, then this again.` })
  for (const [name, file] of [['The Nexus collector', collector], ['The local rescue', rescue]]) {
    const good = time(file?.goodAt ?? file?.at)
    if (file && (!file.ok || now - good > 2 * 3_600_000)) problems.push({ source: name, text: `${name} last worked ${good ? `${age(now - good)} ago` : 'at an unknown time'}${file.problem ? `: ${file.problem}` : '.'}` })
  }
  const jobsFresh = collector?.version === 1 && now - time(collector.goodAt ?? collector.at) < 2 * 3_600_000
  record.jobs = jobsFresh ? collector.rows.map((j) => ({ ...j, endedAt: time(j.endedAt) })) : []

  const list = await accepted
  record.accepted = list?.map((a) => ({ ...a, seenAt: memory.accepted?.[a.branch]?.sha === a.sha ? memory.accepted[a.branch].seenAt : null,
    onBeta: record.beta ? carries(root, record.beta.commit, a.sha) : false, inTrain: record.beta ? carries(root, record.beta.ref, a.sha) : false })) ?? null

  const unshipped = (record.branches ?? []).filter((b) => !b.beta && !b.next && b.issue && b.state !== 'ISSUE NOT FOUND')
  const titles = new Map((record.branches ?? []).map((b) => [b.issue, b.title]))
  const text = await part('the issue text', false, () => issueText(root, [...new Set(unshipped.map((b) => b.issue))]))
  for (const b of unshipped) { const t = text?.get(b.issue); if (t !== undefined) b.named = t.includes(b.branch.replace(/^origin\//, '')) || t.includes(b.sha.slice(0, 7)) }

  const found = await walked
  record.looked = found && { looked: found.looked, total: found.total, rescue: Boolean(fromRescue) }
  // A commit rebased or picked onto any branch on GitHub is not on one disk only: its patch is there.
  let onGitHub = new Set()
  try { onGitHub = new Set(readFileSync(patchFile, 'utf8').split('\n')); rmSync(patchFile) } catch { /* every local commit counts */ }
  record.worktrees = found && found.rows.map(({ patches, ...w }) => {
    const issue = w.branch ? issueOf(w.branch) : issueOf(`x/${w.path.split('/').at(-1)}`)
    return { ...w, unpushed: patches ? patches.filter((p) => !onGitHub.has(p)).length : w.unpushed, issue, title: titles.get(issue) ?? '' }
  }).filter((w) => w.unpushed || w.files)
  const byBranch = new Map((record.worktrees ?? []).filter((w) => w.branch).map((w) => [w.branch, w.path]))
  for (const b of record.branches ?? []) b.path = byBranch.get(b.branch.replace(/^origin\//, ''))
  return record
}

const gitSync = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'ignore'] })

const nudgeText = ({ row, who }) => `From the lost work ledger (tools/lost-work-ledger.mjs), one message for this tip. ${row.issue ? `#${row.issue}, ` : ''}branch ${row.branch} at ${row.tip} is on no beta. You stopped ${when(who.last)} and nothing on record will wake you. Carry on from what is pushed, or reply with what blocks you and who can lift it. If you are waiting for a job, set yourself a heartbeat that reads its result. Label the issue built-unshipped if it is not.`

async function main(argv) {
  const flag = (name) => argv.includes(name)
  const value = (name) => (flag(name) ? argv[argv.indexOf(name) + 1] : undefined)
  const started = Date.now()
  const common = gitSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], process.cwd()).trim()
  const root = dirname(common)
  const out = value('--out') ?? join(root, '.runtime/ledger')
  const state = value('--host-state') ?? process.env.PASEO_HOME ?? join(homedir(), '.local/share/vorteo-host/state/host')
  mkdirSync(out, { recursive: true, mode: 0o700 })
  chmodSync(out, 0o700)
  writeFileSync(join(out, '.gitignore'), '*\n')
  const dataFile = join(out, 'ledger.json')
  let memory = {}
  try { memory = JSON.parse(readFileSync(dataFile, 'utf8')) } catch { /* the first run here */ }

  const record = await readRecord({ root, common, out, state, memory: { ...memory.memory, worktrees: memory.worktrees } })
  const verdict = judge(record)
  const actions = []
  if (flag('--label')) for (const issue of labelsFor(verdict.rows)) {
    try { await run('gh', ['issue', 'edit', String(issue), '--add-label', 'built-unshipped'], { cwd: root }); actions.push(`Labelled #${issue} built-unshipped.`) } catch (error) { actions.push(`Could not label #${issue}: ${String(error.stderr || error.message).split('\n')[0]}`) }
  }
  const nudged = { ...memory.memory?.nudged }
  if (flag('--nudge')) for (const pick of nudgesFor(verdict.rows, { now: record.now, nudged })) {
    // Asked again just before sending: a message must never land in a turn that has since begun, and
    // `steer` joins one rather than cancelling it if it does.
    try {
      const { Status } = JSON.parse(await run('paseo', ['inspect', '--json', pick.who.id]))
      if (!['idle', 'closed'].includes(Status)) continue
      await run('paseo', ['send', pick.who.id, '--behavior', 'steer', '--no-wait', '--prompt', nudgeText(pick)])
      nudged[`${pick.row.branch}@${pick.row.tip}`] = new Date().toISOString()
      actions.push(`Told "${pick.who.title}" about ${pick.row.branch}.`)
    } catch (error) { actions.push(`Could not tell "${pick.who.title}": ${String(error.stderr || error.message).split('\n')[0]}`) }
  }
  const accepted = Object.fromEntries((record.accepted ?? []).map((a) => [a.branch, { sha: a.sha, seenAt: a.seenAt ?? (memory.memory?.accepted ? record.now : null) }]))
  const data = { version: 1, at: new Date(record.now).toISOString(), seconds: Math.round((Date.now() - started) / 1000), headline: verdict.headline, stopped: verdict.stopped, stoppers: verdict.stoppers, counts: verdict.counts,
    problems: record.problems, actions, beta: record.beta, looked: record.looked, accounts: record.accounts, rows: verdict.rows, worktrees: record.worktrees, memory: { nudged, accepted } }
  for (const [file, text] of [[dataFile, JSON.stringify(data, null, 1)], [join(out, 'ledger.html'), page(data)]]) {
    writeFileSync(`${file}.draft`, text, { mode: 0o600 })
    renameSync(`${file}.draft`, file)
  }
  console.log(verdict.headline)
  for (const p of record.problems) console.log(`Could not see everything: ${p.source}: ${p.text}`)
  for (const a of actions) console.log(a)
  console.log(`${Object.entries(verdict.counts).map(([k, n]) => `${n} ${k}`).join(', ')}; ${data.seconds} s; ${join(out, 'ledger.html')}`)
  return flag('--gate') && verdict.stopped ? 3 : 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exit(await main(process.argv.slice(2)))
