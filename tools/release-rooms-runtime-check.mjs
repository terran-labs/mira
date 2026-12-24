/** Run via tools/heavy.sh: node tools/release-rooms-runtime-check.mjs
 *
 * Same release, same room (#836), on the real Workers runtime, with no browser and no build:
 * the Worker is given a small assets folder whose build.json names the deployment's release.
 * Four sockets take the same room name, two on the current release and two on an older one,
 * and each pair must see itself and not the other.
 */
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join as path } from 'node:path'
import assert from 'node:assert/strict'
import WebSocket from 'ws'

const CURRENT = '26.12.2302', OLDER = '26.12.2301'
const port = 18136
const origin = `http://127.0.0.1:${port}`
const work = await mkdtemp(path(tmpdir(), 'mira-release-rooms-'))
const assets = path(work, 'assets')
await mkdir(assets)
await writeFile(path(assets, 'build.json'), JSON.stringify({ version: `v${CURRENT}` }))
await writeFile(path(assets, 'index.html'), '<!doctype html><title>Mira</title>')
const version = Number((await readFile('shared/protocol.ts', 'utf8')).match(/PROTOCOL_VERSION = (\d+)/)[1])
const wait = ms => new Promise(r => setTimeout(r, ms))
let logs = '', child
const sockets = new Set()

async function start() {
  child = spawn(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--port', String(port),
    '--ip', '127.0.0.1', '--persist-to', path(work, 'state'), '--assets', assets],
  { env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] })
  child.stdout.on('data', x => { logs += x }); child.stderr.on('data', x => { logs += x })
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error(`Server exited: ${logs}`)
    try { if ((await fetch(`${origin}/build.json`)).ok) return } catch {}
    await wait(200)
  }
  throw new Error(`Startup timed out: ${logs}`)
}
async function stop() {
  if (!child || child.exitCode !== null) return
  const stopped = new Promise(r => child.once('exit', r))
  child.kill('SIGTERM'); await stopped
}

/** Join `room` as `name` on `release` (null: a build from before the rule). */
async function join(room, name, release) {
  const ws = new WebSocket(`${origin.replace('http:', 'ws:')}/ws?room=${room}${release ? `&rel=${release}` : ''}`)
  sockets.add(ws); ws.on('error', () => {})
  const player = { ws, name, told: null, roster: new Map(), id: null }
  const welcomed = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`${name}: no welcome`)), 8000)
    ws.on('message', (data, binary) => {
      if (binary) return
      const m = JSON.parse(String(data))
      if (m.type === 'release') player.told = m.current
      if (m.type === 'welcome') {
        player.id = m.id
        for (const p of m.players ?? []) player.roster.set(p.id, p.name)
        clearTimeout(timeout); resolve()
      }
      if ((m.type === 'join' || m.type === 'profile') && m.player) player.roster.set(m.player.id, m.player.name)
      if (m.type === 'error') { clearTimeout(timeout); reject(new Error(`${name}: ${JSON.stringify(m)}`)) }
    })
  })
  await new Promise((resolve, reject) => { ws.once('open', resolve); ws.once('error', reject) })
  ws.send(JSON.stringify({ type: 'hello', v: version, name, params: { 'world.seed': 836 } }))
  await welcomed
  return player
}
const names = p => [...p.roster.values()].sort()
async function sees(player, expected, label) {
  for (let i = 0; i < 50; i++) {
    if (JSON.stringify(names(player)) === JSON.stringify(expected)) { console.log(`PASS ${label}`); return }
    await wait(100)
  }
  throw new Error(`${label}: ${player.name} sees ${JSON.stringify(names(player))}, expected ${JSON.stringify(expected)}`)
}

try {
  await start()
  const ada = await join('friends', 'Ada', CURRENT)
  const ben = await join('friends', 'Ben', CURRENT)
  const cyd = await join('friends', 'Cyd', OLDER)
  const dov = await join('friends', 'Dov', OLDER)
  const eve = await join('friends', 'Eve', null)

  await sees(ada, ['Ada', 'Ben'], 'current release players share the room')
  await sees(ben, ['Ada', 'Ben'], 'the second current player sees the same room')
  await sees(eve, ['Eve'], 'a build that names no release is seated apart from both')
  await sees(cyd, ['Cyd', 'Dov'], 'older release players share a room of their own')
  await sees(dov, ['Cyd', 'Dov'], 'the second older player sees the same room')

  assert.equal(ada.told, null); assert.equal(ben.told, null); assert.equal(eve.told, CURRENT)
  console.log('PASS a current player is told nothing')
  assert.equal(cyd.told, CURRENT); assert.equal(dov.told, CURRENT)
  console.log('PASS an older player is told which release everyone else is on')

  const status = await (await fetch(`${origin}/status`)).json()
  assert.deepEqual(status, { rooms: 3, players: 5 })
  console.log('PASS every room is counted, as three rooms and five players')
  // The room object judges each seat by its own release, read from its own assets. If that read
  // did not work inside a room object on the real runtime, the judge would be asleep.
  assert.ok(logs.includes(`"judged":"${CURRENT}"`), 'a room object read its own release')
  console.log('PASS room objects read their own release and judged each seat')
  console.log('RELEASE ROOMS OK')
} catch (error) { console.error(logs.slice(-4000)); throw error }
finally { for (const ws of sockets) ws.terminate(); await stop(); await rm(work, { recursive: true, force: true }) }
