#!/usr/bin/env node
// Tells a thread that its Nexus job has ended (#1118), so that no thread holds a connection open or wakes
// up only to look. The owner chose this on 24 December 2026: "A small job on this Mac that tells threads
// when a Nexus job ends". launchd starts one turn a minute.
//
//   node tools/nexus-notices.mjs run --sender <thread id>                one turn
//   node tools/nexus-notices.mjs plist --sender <thread id>              print the launchd file, install nothing
//   node tools/nexus-notices.mjs install <commit> --sender <thread id>   copy the tool at <commit>, load it
//   node tools/nexus-notices.mjs uninstall                               unload it, remove its copy and its cursor
//
// A turn asks the queue on Nexus once which jobs ended since the last turn (`nexus-queue.py ended`, #1066) and
// sends each thread that queued one a message through Vorteo. It sends messages and does nothing else: no job is
// started, stopped, marked or queued, and nothing secret goes to Nexus.
//
// The sender. Vorteo takes a message that comes from a plain command for the owner's own words, and lets it interrupt
// the turn that is running. So this never sends without the id of a thread to send as: a line from a test log must not
// reach anybody as an order from the owner. For the same reason every message opens with one fixed line, and what a
// log says comes after it, on one line, cut short and in quotation marks.
//
// Once. What was read and what is about to be sent are on disk before the message leaves, and the last thousand jobs are
// known by their id, so no job is told twice, whatever stops a turn or whatever the queue repeats. A message lost that
// way is named in the log (the coordinator: "A missing message named in the log beats a doubled one").
//
// The one exception is a restart of Vorteo. "Handed to Vorteo" in the log is no proof that a message arrived: Vorteo keeps
// it in memory until the thread's next pause, and in the minutes before a restart it takes messages and loses them, 20 on
// the evening of 24 December 2026. So what was handed over in the four minutes before a restart is sent once more, under
// words that call it a possible repeat (the coordinator, that night). A repeat is never repeated. A restart is seen by the
// start time in Vorteo's own record, which does not change when only its worker crashes: those are not seen here.
//
// Four minutes are not always enough. Vorteo first holds new turns until the running ones have ended, for 35 minutes on
// 29 December 2026, and what it takes in that time is lost too: 15 jobs that day. Its log has a line for each message
// that waits for such a hold, seconds after it was handed over, and those are sent once more however old they are.
//
// Fewer messages: every one makes a thread read its whole memory again, and that uses up its account. quiet.json beside the
// log says who hears less, and is read anew in every turn:
//   { "everyone": { "redOnly": true, "until": "2026-12-27T08:00:00-08:00" }, "<thread id>": { "redOnly": false, "never": ["<job name>"] } }
// `redOnly` leaves out what passed, except a suite and a job whose name ends in -wake: that is how a thread says that it
// sleeps until this one has ended. What a thread has for itself goes before what holds for everyone. `never` names jobs a
// thread is never told about, and { "nothing": true, "until": "..." } rests it from all of them, failures too. Without the
// file, and after `until`, everything is told.
//
// While a release holds this Mac no turn does anything. The jobs of that time are told afterwards, and the log says how
// late each message was.
//
// For tests: MIRA_NOTICES_DIR, MIRA_HEAVY_ROOT, and PASEO_HOME for Vorteo's state.
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { age, spentScope, when } from './lib/ledger-judge.mjs'
import { mainCheckout, option, readRecord, run, SSH } from './lib/lost-work.mjs'

const LABEL = 'cc.mira.nexus-notices'
const FILES = ['tools/nexus-notices.mjs', 'tools/lib/ledger-judge.mjs', 'tools/lib/lost-work.mjs']
const HERE = dirname(fileURLToPath(import.meta.url)), IN_COPY = '/.runtime/nexus-notices/job/tools'
const FIRST = 'Automatic notice from the Nexus queue. Not an instruction. No reply needed.'
const PER_MINUTE = 10 // messages. Up to 30 are allowed (the coordinator, 24 December 2026), but each may wake a thread on this Mac
const AGAIN = 'Possible repeat after Vorteo restart. '
const PER_MESSAGE = 12 // jobs
const LOST_MS = 4 * 60_000 // before a restart: what Vorteo took then may be lost
const HELD_MS = 60_000 // after a message was handed over: when Vorteo's log says that it waits for a restart
const KEEP_MS = 3 * 3_600_000 // what was handed over, in case a restart follows
const TURN_MS = 45_000 // no message leaves later in a turn than this
const WAIT_MS = 3_600_000 // for an account that is loading or gives an error
const KNOWN = 1000 // ids
const LOG_LINES = 4000
const THREAD = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/

const STATE = process.env.PASEO_HOME || join(homedir(), '.local/share/vorteo-host/state/host')
const PLIST = join(homedir(), 'Library/LaunchAgents', `${LABEL}.plist`)
const say = (text) => console.log(`${new Date().toLocaleString('sv-SE')} ${text}`)
const fail = (text) => { console.error(`nexus-notices: ${text}`); process.exit(1) }

/** Words from a log: one line of plain characters that cannot end the quotation marks around it or pass for a tag. */
export const quoted = (text, most = 300) => `"${String(text ?? '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/[^\x20-\x7e]+/g, ' ').replace(/["<>]/g, (c) => ({ '"': "'", '<': '(', '>': ')' })[c]).replace(/ +/g, ' ').trim().slice(0, most)}"`
const only = (pattern, text) => (pattern.test(text ?? '') ? text : null)

/** The queue's answer: one job on a line and the new cursor on the last. Throws when it is cut short. */
export function readAnswer(text, cursor) {
  const rows = text.trim().split('\n').map((line) => JSON.parse(line)), last = rows.pop()
  if (!Number.isSafeInteger(last?.cursor)) throw new Error('its last line is no cursor')
  if (last.cursor < (cursor ?? 0)) throw new Error(`its cursor went back from ${cursor} to ${last.cursor}. When that is right, uninstall and install this again, and it starts from now`)
  return { cursor: last.cursor, jobs: rows }
}

/** Why nobody is told about this job, or null. */
export function untold(job) {
  if (!THREAD.test(job.by ?? '')) return 'the queue was not told which thread queued it'
  const own = !job.ended_by || job.ended_by === job.by
  return ['dropped', 'replaced'].includes(job.rc) && own ? `${job.rc}, and the queue names no other thread as the cause` : null
}

/** Whether what passed is left out for everyone now. A rule without a readable end does not hold: nobody would notice it. */
const quietNow = (quiet) => quiet?.everyone?.redOnly === true && Date.now() < Date.parse(quiet.everyone.until)

/** Why quiet.json says not to tell the thread that queued this job, or null. */
export function unwanted(job, quiet) {
  const own = quiet && Object.hasOwn(quiet, job.by) ? quiet[job.by] : null
  if (own?.nothing === true && Date.now() < Date.parse(own.until)) return `its thread asked to hear nothing until ${when(Date.parse(own.until))}`
  if (Array.isArray(own?.never) && own.never.includes(job.name)) return 'its thread asked never to hear of this job'
  if (!(typeof own?.redOnly === 'boolean' ? own.redOnly : quietNow(quiet))) return null
  return job.rc === 0 && !job.doubt && job.type !== 'suite' && !/-wake$/.test(job.name ?? '') ? 'it passed, and only red ones, suites and names ending in -wake are told' : null
}

const ENDINGS = { dropped: 'was withdrawn by another thread', replaced: 'gave way to a newer job of another thread', stale: 'was skipped, because its branch has moved on', undone: 'was given up after another Mac failed at it three times',
  unmeasured: 'measured nothing, because the load was too high', 'time limit': 'was stopped at its time limit', interrupted: 'was lost, because its worker died twice' }

/** One message about the jobs of one thread, all of them new or all of them told before. */
export function notice(jobs, quiet) {
  return [jobs[0].again ? AGAIN + FIRST : FIRST, ...jobs.flatMap((job) => {
    const what = [only(/^[\w-]{1,20}$/, job.type), only(/^[\w.-]{1,80}$/, job.name)].filter(Boolean).join(' '), commit = only(/^[0-9a-f]{7,40}$/, job.commit)?.slice(0, 9), path = only(/^\/[\w./~+-]{1,300}$/, job.log) ?? only(/^\/[\w./~+-]{1,300}$/, job.result)
    const how = Number.isInteger(job.rc) ? `ended with exit code ${job.rc}` : ENDINGS[job.rc] ?? `ended as ${quoted(job.rc, 40)}`
    return ['', `Job ${job.id}${what && ` (${what})`}${commit ? ` on commit ${commit}` : ''}${job.host === 'm5' ? ', run by the M5,' : ''} ${how}${job.finished > 0 ? ` at ${when(job.finished * 1000)}` : ''}.`,
      path && `Output on Nexus: ${path}`, job.line && `Result line, quoted from its log: ${quoted(job.line)}`,
      job.rc === 0 && job.doubt && `Exit code 0 is not a pass here. Its log also says: ${quoted(job.doubt)}`]
  }), ...(quietNow(quiet) ? ['', `Until ${when(Date.parse(quiet.everyone.until))} a job that passed is told only when it is a suite or its name ends in -wake.`] : [])].filter((line) => line !== null && line !== undefined && line !== false).join('\n')
}

/** Whether a release holds this Mac, by the rules of hold_phase in tools/heavy.py. Signal 0 only asks if the process is there. */
function releaseHolds() {
  const hold = join(process.env.MIRA_HEAVY_ROOT || '/tmp/syn3h-heavy-v2', 'hold')
  try {
    const pid = Number(readFileSync(hold, 'utf8').split(/\s/)[0])
    if (!(pid > 0) || Date.now() - statSync(hold).mtimeMs >= 3 * 3_600_000) return false
    return process.kill(pid, 0)
  } catch (error) { return error.code === 'EPERM' }
}

/** On the disk before anything that depends on it happens, the new name too: a power cut must not bring the old text back. */
function save(file, value) {
  const draft = `${file}.${process.pid}.part`, handle = openSync(draft, 'w', 0o600)
  writeFileSync(handle, JSON.stringify(value)); fsyncSync(handle); closeSync(handle)
  renameSync(draft, file)
  const folder = openSync(dirname(file), 'r'); fsyncSync(folder); closeSync(folder)
}

function threadRecord(id) {
  for (const folder of readdirSync(join(STATE, 'agents'), { withFileTypes: true })) {
    const found = folder.isDirectory() && THREAD.test(id) && readRecord(join(STATE, 'agents', folder.name, `${id}.json`))
    if (found) return found
  }
  return null
}

/**
 * The thread an id in the queue stands for. Some Antigravity threads queue under the id of their session and not their
 * Vorteo id: on 25 and 26 December 2026 sixteen of them did, and were not told of 77 jobs, 61 of them failed. Vorteo's
 * record of a thread holds both. An id that fits no thread, or more than one, stays as it is.
 */
function threadOf(id) {
  if (!THREAD.test(id ?? '') || threadRecord(id)) return id
  const found = []
  for (const folder of readdirSync(join(STATE, 'agents'), { withFileTypes: true })) if (folder.isDirectory()) for (const name of readdirSync(join(STATE, 'agents', folder.name))) {
    if (!THREAD.test(name.replace(/\.json$/, ''))) continue
    try {
      const text = readFileSync(join(STATE, 'agents', folder.name, name), 'utf8'), known = text.includes(id) && JSON.parse(text).persistence
      if (known && [known.sessionId, known.metadata?.pluginProviderPersistence?.data?.sessionId].includes(id)) found.push(name.slice(0, -5))
    } catch { /* being written now, or gone */ }
  }
  return found.length === 1 ? found[0] : id
}

/** When Vorteo wrote that a message to a thread waits for a restart: [{ to, at }], from the log in use and the last three put away. */
function heldMessages() {
  const old = readdirSync(STATE).filter((name) => /^\d{8}-\d{4}-\d+-daemon\.log$/.test(name)).sort().slice(-3), out = []
  for (const name of [...old, 'daemon.log']) {
    let text
    try { text = readFileSync(join(STATE, name), 'utf8') } catch { continue }
    for (const line of text.split('\n')) if (line.includes('Agent message waits for the restart hold to end')) {
      try { const { agentId, time } = JSON.parse(line); if (Number.isFinite(time)) out.push({ to: agentId, at: time }) } catch { /* cut short */ }
    }
  }
  return out
}

/** What stands against a message to this thread: { skip: why }, { wait: why } or {}. A message would bring an archived thread back. */
function against(thread, providers, accounts) {
  if (!thread) return { skip: 'Vorteo has no such thread' }
  if (thread.archivedAt) return { skip: 'its thread is archived' }
  const account = providers.find((p) => p.provider === thread.provider)
  // An error is most often a reading that came too late on a busy Mac, and passes.
  if (account && ['loading', 'error'].includes(account.status) && account.enabled === 'Enabled') return { wait: `Vorteo reads its account as "${account.status}"` }
  if (account?.status !== 'available' || account.enabled !== 'Enabled') return { skip: "its thread's account is not available" }
  const spent = spentScope({ account: thread.provider, model: thread.config?.model }, accounts, Date.now())
  return spent ? { skip: `its thread's ${spent} is used up` } : {}
}

/** The last reading of each account's allowances, in the shape spentScope() knows. */
function accountsNow() {
  const out = {}
  for (const [key, series] of Object.entries(readRecord(join(STATE, 'provider-usage-history.json'))?.series ?? {})) {
    const [account, scope] = key.split('\0'), last = series.at(-1)
    if (scope && last) (out[account] ??= []).push({ scope, percent: last[1], at: last[0] })
  }
  return out
}

/** Only one turn at a time. launchd never starts a second one, but a person might. A process id left by a crash may since be anybody's. */
async function alone(file) {
  for (let tries = 0; tries < 2; tries++) {
    try { writeFileSync(file, `${process.pid}\n`, { flag: 'wx' }); return true } catch (error) { if (error.code !== 'EEXIST') throw error }
    let holder
    try { holder = Number(readFileSync(file, 'utf8')) } catch { continue } // that turn has just ended
    if (holder > 0 && (await run('ps', ['-o', 'command=', '-p', String(holder)])).out.includes('nexus-notices')) return false
    rmSync(file, { force: true })
  }
  return false
}

async function turn(dir, sender) {
  const started = Date.now(), file = join(dir, 'state.json'), minute = () => Date.now() - 60_000
  const last = readRecord(file)
  if (!last && existsSync(file)) say('MAYBE LOST: the cursor could not be read, so what ended until now is not told.')
  let state = { cursor: null, waiting: [], sending: null, sentAt: [], told: [], handed: [], vorteo: null, ...last }
  const keep = (change) => { state = { ...state, ...change }; save(file, state) }
  const ids = (jobs) => jobs.map((j) => j.id).join(', '), knowing = (jobs) => [...state.told, ...jobs.map((j) => j.id)].slice(-KNOWN)
  if (state.sending) { say(`MAYBE LOST: a turn stopped while it told ${state.sending.thread} about ${state.sending.ids}. It is not told again.`); keep({ sending: null }) }

  if (releaseHolds()) { if (!state.held) { say('WAITS: a release holds this Mac'); keep({ held: started }) } return }
  if (state.held) { say(`The release held this for ${age(started - state.held)}.`); keep({ held: null }) }

  const vorteo = Date.parse(readRecord(join(STATE, 'paseo.pid'))?.startedAt) || state.vorteo
  if (vorteo !== state.vorteo) {
    // Kept in one write with the new start time, so a turn that is killed here repeats nothing twice.
    const before = state.vorteo === null ? [] : state.handed.filter((h) => h.at <= vorteo), held = before.length ? heldMessages() : []
    const waited = (h) => held.some((m) => m.to === h.jobs[0].by && m.at >= h.at && m.at <= Math.min(h.at + HELD_MS, vorteo))
    const lost = before.filter((h) => h.at >= vorteo - LOST_MS || waited(h)).flatMap((h) => h.jobs)
    keep({ vorteo, handed: state.handed.filter((h) => h.at > vorteo), waiting: [...state.waiting, ...lost.map((j) => ({ ...j, said: undefined, again: true }))] })
    if (lost.length) say(`Vorteo restarted at ${when(vorteo)} and may have lost these, so they are sent once more: ${ids(lost)}.`)
  }

  const answer = await run('ssh', [...SSH, 'python3', 'mira-runner/nexus-queue.py', 'ended', ...(state.cursor === null ? [] : ['--since', String(state.cursor)])], { limitMs: 30_000 })
  try {
    if (answer.code) throw new Error(answer.err.split('\n').at(-1) || `ssh ended with ${answer.code}`)
    const { cursor, jobs } = readAnswer(answer.out, state.cursor)
    if (state.silent) say(`Nexus answers again, after ${age(started - state.silent)}.`)
    if (state.cursor === null) say(`Starts at ${cursor}. What ended before is not told.`)
    const good = jobs.filter((j) => /^[\w.~-]{1,80}$/.test(j?.id)), seen = new Set([...state.told, ...state.waiting.map((j) => j.id)])
    const repeated = good.filter((j) => seen.has(j.id) || !seen.add(j.id)), names = new Map(), name = (id) => { if (!names.has(id)) names.set(id, threadOf(id)); return names.get(id) }
    const fresh = good.filter((j) => !repeated.includes(j)).map((j) => ({ ...j, by: name(j.by), ended_by: name(j.ended_by) }))
    const quiet = readRecord(join(dir, 'quiet.json')), why = (j) => untold(j) ?? unwanted(j, quiet), skipped = fresh.filter(why)
    if (fresh.length && !quiet && existsSync(join(dir, 'quiet.json'))) say('quiet.json could not be read, so every thread is told everything.')
    if (cursor !== state.cursor || state.silent || fresh.length) keep({ cursor, silent: null, told: knowing(skipped), waiting: [...state.waiting, ...(state.cursor === null ? [] : fresh.filter((j) => !why(j)))] })
    if (good.length < jobs.length) say(`Skipped ${jobs.length - good.length} jobs whose id could not be read.`)
    if (fresh.length < good.length) say(`Skipped ${ids(repeated)}: the queue has given it before.`)
    for (const job of skipped) say(`Skipped ${job.id}: ${why(job)}.`)
  } catch (error) {
    if (!state.silent) { say(`Nexus gave no usable answer, so nothing new is told: ${error.message}`); keep({ silent: started }) }
  }
  if (!state.waiting.length) return

  // Asked once for all messages of this turn. When Vorteo does not answer, everything waits.
  const listed = await run('paseo', ['provider', 'ls', '--json'], { env: { ...process.env, PASEO_HOME: STATE }, limitMs: 20_000 })
  let providers
  try { providers = JSON.parse(listed.out) } catch { return say(`Vorteo did not answer, so ${state.waiting.length} jobs wait.`) }
  const accounts = accountsNow()
  const group = (j) => `${j.by}${j.again ? ' again' : ''}` // a repeat and a new job never share a message
  for (const one of new Set(state.waiting.map(group))) {
    const jobs = state.waiting.filter((j) => group(j) === one).slice(0, PER_MESSAGE), thread = jobs[0].by, rest = state.waiting.filter((j) => !jobs.includes(j)), sentAt = state.sentAt.filter((at) => at > minute())
    if (sentAt.length >= PER_MINUTE || Date.now() - started > TURN_MS || releaseHolds()) return say(`${state.waiting.length} jobs wait for the next turn.`)
    const { wait, skip = wait && started - jobs[0].said > WAIT_MS ? `${wait}, for an hour now` : null } = against(threadRecord(thread), providers, accounts)
    if (skip) { keep({ waiting: rest, told: knowing(jobs) }); say(`Skipped ${ids(jobs)}: ${skip}.`); continue }
    if (wait) { // said once for each job, and the hour counts from then: when Vorteo comes back after a long silence, every account is loading
      if (jobs.some((j) => !j.said)) { say(`${ids(jobs)} waits: ${wait}.`); keep({ waiting: state.waiting.map((j) => (jobs.includes(j) ? { ...j, said: j.said ?? started } : j)) }) }
      continue
    }
    keep({ waiting: rest, told: knowing(jobs), sending: { thread, ids: ids(jobs) }, sentAt: [...sentAt, Date.now()] })
    const sent = await run('paseo', ['send', thread, '--behavior', 'steer', '--no-wait', '--prompt', notice(jobs, readRecord(join(dir, 'quiet.json')))], { env: { ...process.env, PASEO_HOME: STATE, PASEO_AGENT_ID: sender }, limitMs: 20_000 })
    keep({ sending: null })
    // It may have arrived all the same, so it is not sent again. One lost message says enough: the others wait a minute.
    if (sent.code) return say(`MAYBE LOST: Vorteo did not confirm the message to ${thread} about ${ids(jobs)}: ${sent.err ? quoted(sent.err) : `exit code ${sent.code}`}`)
    if (!jobs[0].again) keep({ handed: [...state.handed.filter((h) => h.at > Date.now() - KEEP_MS), { at: Date.now(), jobs }] })
    say(`Handed to Vorteo for ${thread}${jobs[0].again ? ' once more' : ''}: ${ids(jobs)}, ${Math.round(Date.now() / 1000 - Math.min(...jobs.map((j) => j.finished || Date.now() / 1000)))} s after the first of them ended.`)
  }
}

const plist = (root, dir, sender) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>/usr/bin/env</string><string>node</string>
    <string>${join(dir, 'job/tools/nexus-notices.mjs')}</string>
    <string>run</string><string>--sender</string><string>${sender}</string>
  </array>
  <key>WorkingDirectory</key><string>${root}</string>
  <key>EnvironmentVariables</key>
  <dict><key>PATH</key><string>/opt/homebrew/opt/node@24/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string></dict>
  <key>StartInterval</key><integer>60</integer>
  <key>RunAtLoad</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>Nice</key><integer>19</integer>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>${join(dir, 'job.log')}</string>
  <key>StandardErrorPath</key><string>${join(dir, 'job.log')}</string>
</dict>
</plist>
`

const target = `gui/${process.getuid()}`
async function unload() {
  const was = (await run('launchctl', ['bootout', `${target}/${LABEL}`])).code === 0
  // Unloading returns before it is done, and loading again too early fails.
  for (let i = 0; i < 20 && (await run('launchctl', ['print', `${target}/${LABEL}`])).code === 0; i++) await pause(1000)
  return was
}

async function install(root, dir, commit, sender) {
  const full = (await run('git', ['rev-parse', '--verify', '--quiet', `${commit}^{commit}`], { cwd: root })).out.trim()
  if (!full) fail('install needs the commit to run')
  const job = join(dir, 'job'), fresh = `${job}.new`, tar = join(fresh, 'tools.tar')
  // Beside the copy in use, tried, and only then put in its place.
  rmSync(fresh, { recursive: true, force: true }); mkdirSync(fresh)
  if ((await run('git', ['archive', '-o', tar, full, ...FILES], { cwd: root })).code || (await run('tar', ['-x', '-C', fresh, '-f', tar])).code) fail('that commit does not have this tool')
  rmSync(tar); writeFileSync(join(fresh, 'COMMIT'), `${full}\n`)
  if ((await run(process.execPath, [join(fresh, 'tools/nexus-notices.mjs'), 'plist', '--sender', sender], { cwd: root })).code) fail('the copy of that commit does not start')
  await unload()
  rmSync(job, { recursive: true, force: true }); renameSync(fresh, job)
  mkdirSync(dirname(PLIST), { recursive: true }); writeFileSync(PLIST, plist(root, dir, sender))
  const loaded = await run('launchctl', ['bootstrap', target, PLIST])
  // Left there, it would start at the next login.
  if (loaded.code) { rmSync(PLIST); fail(`launchctl would not load it, so nothing is installed: ${loaded.err}`) }
  console.log(`Installed ${LABEL} from ${full}. It sends as ${sender}. Log: ${join(dir, 'job.log')}. Remove it with: node tools/nexus-notices.mjs uninstall`)
}

async function main() {
  const command = process.argv[2]
  if (!['run', 'plist', 'install', 'uninstall'].includes(command)) fail('run | plist | install <commit> | uninstall, the first three with --sender <thread id>')
  const root = HERE.endsWith(IN_COPY) ? HERE.slice(0, -IN_COPY.length) : await mainCheckout(HERE)
  const dir = process.env.MIRA_NOTICES_DIR || join(root, '.runtime/nexus-notices')
  mkdirSync(dir, { recursive: true, mode: 0o700 }); chmodSync(dir, 0o700)
  if (!existsSync(join(dir, '.gitignore'))) writeFileSync(join(dir, '.gitignore'), '*\n')
  if (command === 'uninstall') {
    const was = await unload()
    for (const path of [PLIST, join(dir, 'job'), join(dir, 'job.new'), join(dir, 'state.json')]) rmSync(path, { recursive: true, force: true })
    return console.log(`${was ? 'Removed' : 'It was not loaded. Removed what was left of'} ${LABEL}. Its log stays in ${dir}.`)
  }
  const sender = option('--sender')
  if (!THREAD.test(sender ?? '') || !threadRecord(sender)) fail('REFUSED: --sender must name a thread Vorteo knows. Without one, Vorteo takes a message for the owner\'s own words')
  if (command === 'plist') return process.stdout.write(plist(root, dir, sender))
  if (command === 'install') return install(root, dir, process.argv[3], sender)
  const lock = join(dir, 'turn.pid'), log = join(dir, 'job.log')
  if (!await alone(lock)) return
  try {
    const lines = existsSync(log) ? readFileSync(log, 'utf8').split('\n') : []
    if (lines.length > LOG_LINES) { truncateSync(log); writeFileSync(log, lines.slice(-LOG_LINES / 2).join('\n'), { flag: 'a' }) } // launchd holds it open to append
    await turn(dir, sender)
  } finally { rmSync(lock, { force: true }) }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) await main()
