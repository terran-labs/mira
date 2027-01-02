import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { checkHandover } from './smoke-handover.mjs'

// Drive the smoke's actual browser callbacks with one window per player. No clocks
// or network races are needed to replay Carol winning while Bob still sees a bot.
async function replay({ host = 2, bob = {}, carol = {}, onHide, frozen = false,
  remote = false, backHost = host, legacy = false } = {}) {
  const results = []
  const ready = id => ({ id, ageMs: 10, held: false, inLobby: false, paused: false })
  const handover = { respondingMs: 1500, guests: [{ ...ready(2), ...bob }, { ...ready(3), ...carol }] }
  const players = ['Alice', 'Bob', 'Carol'].map((name, i) => {
    const id = i + 1
    let x = 0
    const bot = { body: { translation: () => ({ x: frozen ? 0 : x += 2, y: 0, z: 0 }) } }
    const ws = new EventTarget()
    const net = { id, connected: true, isHost: id === 1, game: { host: 1 }, heartbeat: { paused: false }, conn: { ws } }
    const bots = { remote: id !== 1, vehicles: [bot] }
    const window = { miraNet: net, mira: { bots, params: { set() {} } } }
    const document = new EventTarget()
    const evaluate = async (fn, arg) => runInNewContext('(' + fn + ')(arg)', { window, document, Event, arg })
    const waitForFunction = async (fn, arg) => {
      if (!await evaluate(fn, arg)) throw new DOMException('no host', 'TimeoutError')
    }
    return { id, name, net, bots, ws, document, page: { evaluate, waitForFunction }, samples: () => x }
  })
  const [alice, ...guests] = players
  alice.document.addEventListener('visibilitychange', () => {
    const hidden = alice.document.hidden
    alice.net.heartbeat.paused = hidden
    if (hidden) onHide?.()
    const next = hidden ? host : backHost
    if (!next) return
    for (const p of players) {
      p.net.game.host = next
      p.net.isHost = p.id === next
      p.bots.remote = remote || !p.net.isHost
      if (hidden) p.ws.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
        type: 'game', event: 'host', from: 1, reason: 'away', game: { host }, handover: legacy ? undefined : handover,
      }) }))
    }
  })
  const settle = async (read, done) => {
    const first = await read()
    return { value: done(first) ? first : await read(), waitedMs: 0 }
  }
  await checkHandover({ alice, guests, settle, distance: (p, q) => Math.abs(p[0] - q[0]),
    check: (name, ok, detail) => results.push({ name, ok: Boolean(ok), detail }) })
  return { checks: results.map(r => r.ok), samples: guests.map(p => p.samples()) }
}

test('Bob wins at the freshness boundary and keeps the bot when Alice returns', async () => {
  assert.deepEqual(await replay({ bob: { ageMs: 1500 } }), { checks: [true, true, true], samples: [4, 0] })
})

test('a stale Bob sees Carol as host and only Carol simulates the bot', async () => {
  assert.deepEqual(await replay({ host: 3, bob: { ageMs: 1501 } }), { checks: [true, true, true], samples: [0, 4] })
})

test('a paused, held, lobby or never heard guest cannot take over', async () => {
  for (const bob of [{ paused: true }, { held: true }, { inLobby: true }, { ageMs: null }]) {
    assert.equal((await replay({ bob, host: 3 })).checks[0], true)
    assert.equal((await replay({ bob })).checks[0], false)
  }
})

test('rejects skipping a fresh Bob, an ineligible Carol and an unexplained skip on rollback', async () => {
  assert.equal((await replay({ host: 3 })).checks[0], false)
  assert.equal((await replay({ host: 3, bob: { paused: true }, carol: { held: true } })).checks[0], false)
  assert.equal((await replay({ host: 3, legacy: true })).checks[0], false)
  assert.equal((await replay({ legacy: true })).checks[0], true)
})

test('fails when nobody takes over or the winner misses the five second deadline', async t => {
  assert.deepEqual((await replay({ host: null })).checks, [false])
  let now = 0
  t.mock.method(Date, 'now', () => now)
  assert.equal((await replay({ onHide: () => { now += 5001 } })).checks[0], false)
})

test('rejects a frozen bot, a replica and Alice reclaiming host', async () => {
  assert.deepEqual((await replay({ frozen: true })).checks, [true, false, true])
  assert.deepEqual((await replay({ remote: true })).checks, [true, false, false])
  assert.deepEqual((await replay({ backHost: 1 })).checks, [true, true, false])
})
