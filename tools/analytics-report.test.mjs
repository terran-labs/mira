// tools/analytics-report.mjs. Each test names the bug it catches.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { eventSql, format, main, sinceSql, summarize } from './analytics-report.mjs'

// Bug: counting rows instead of weighting by _sample_interval, which undercounts once
// Analytics Engine samples.
test('a sampled row counts as many as its sample interval', () => {
  const r = summarize({
    session_start: [{ timestamp: '2026-11-26 10:00:00', si: 10, aid: 'a'.repeat(32), country: 'NZ', continent: 'OC', device: 'phone', backend: 'webgpu', roomKind: 'public', ref: 'email' }],
    session_end: [{ timestamp: '2026-11-26 10:05:00', si: 10, recipe: 'alpine', seconds: 300, activeSeconds: 200, count: 1 }],
    vehicle: [{ si: 10, kind: 'jet', seconds: 300 }],
    presence: [{ timestamp: '2026-11-26 10:01:00', si: 2, players: 5, active: 4 }],
  })
  assert.equal(r.sessions, 10)
  assert.equal(r.playSeconds, 3000)
  assert.deepEqual(r.countries, [['NZ', 10]])
  assert.deepEqual(r.refs, [['email', 10]])
  assert.deepEqual(r.vehicles, [['jet', 3000]])
  assert.equal(r.peak, 10)
  assert.deepEqual(r.health.find(([k]) => k === 'rejoins'), ['rejoins', 10])
})

// Bug: returning players counted from the window only, so everyone looks new.
test('returning players are ids first seen on an earlier day', () => {
  const a = 'a'.repeat(32), b = 'b'.repeat(32)
  const r = summarize({ session_start: [
    { timestamp: '2026-11-26 09:00:00', si: 1, aid: a }, { timestamp: '2026-11-26 09:00:00', si: 1, aid: b },
    { timestamp: '2026-11-27 09:00:00', si: 1, aid: a },
  ] }, new Map([[a, '2026-11-20 08:00:00'], [b, '2026-11-26 09:00:00']]))
  assert.deepEqual(r.days, [{ day: '2026-11-26', uniques: 2, returning: 1 }, { day: '2026-11-27', uniques: 1, returning: 1 }])
})

// Bug: SQL injection through the window, or an unbounded query.
test('builds bounded queries only from known shapes', () => {
  assert.equal(sinceSql('24h'), "NOW() - INTERVAL '24' HOUR")
  assert.equal(sinceSql('2026-11-25'), "toDateTime('2026-11-25 00:00:00')")
  assert.throws(() => sinceSql("1d'; DROP"))
  assert.match(eventSql('crash', '7d', 'beta'), /blob1 = 'crash' AND timestamp >= NOW\(\) - INTERVAL '7' DAY AND blob2 = 'beta' LIMIT 200000 FORMAT JSON$/)
})

// Bug: the token printed, or a refused permission reported as an empty report.
test('never prints the token, and says which permission is missing', async () => {
  const token = 'secret-token-value-do-not-print'
  const lines = []
  const fetcher = async (url, init) => {
    assert.equal(init.headers.Authorization, `Bearer ${token}`)
    if (String(url).includes('/zones?')) return new Response(JSON.stringify({ result: [{ id: 'zone1', account: { id: 'acct1' } }] }))
    if (String(url).includes('/graphql')) return new Response(JSON.stringify({ errors: [{ message: 'not authorized for that zone' }] }))
    return new Response(JSON.stringify({ errors: [{ message: 'Authentication error' }] }), { status: 403 })
  }
  await assert.rejects(main(['--since', '24h'], fetcher, (l) => lines.push(l), token), (e) => {
    assert.match(e.message, /Account \| Account Analytics \| Read/)
    assert.doesNotMatch(e.message, new RegExp(token))
    return true
  })
  const ok = async (url) => {
    if (String(url).includes('/zones?')) return new Response(JSON.stringify({ result: [{ id: 'zone1', account: { id: 'acct1' } }] }))
    if (String(url).includes('/graphql')) return new Response(JSON.stringify({ errors: [{ message: 'not authorized for that zone' }] }))
    return new Response(JSON.stringify({ data: [] }))
  }
  assert.equal(await main(['--since', '24h'], ok, (l) => lines.push(l), token), 0)
  const out = lines.join('\n')
  assert.doesNotMatch(out, new RegExp(token))
  assert.match(out, /Zone \| Analytics \| Read/)
  assert.equal(await main([], ok, (l) => lines.push(l), ''), 1)
})

// Bug: device shares counted by rows instead of sampled weight, or GPU strings too fine to group.
test('devices and rendering: weighted shares, model families, median frame time by family', async () => {
  const { summarizeDevices, modelFamily } = await import('./analytics-report.mjs')
  assert.equal(modelFamily('GeForce RTX 4070'), 'GeForce RTX')
  assert.equal(modelFamily('Apple M2 Max'), 'Apple M2')
  assert.equal(modelFamily(''), '(not given)')
  const d = summarizeDevices([
    { si: 10, gpuVendor: 'apple', gpuModel: 'Apple M2 Max', gpuSource: 'webgpu', features: 'f32f,ts', memoryGB: 0 },
    { si: 1, gpuVendor: 'nvidia', gpuModel: 'GeForce RTX 4070', gpuSource: 'webgl', backendReason: 'adapter-missing', features: '', memoryGB: 16 },
  ], [
    { si: 10, gpuVendor: 'apple', gpuModel: 'Apple M2 Max', settledLevel: 4, medianMs: 8 },
    { si: 1, gpuVendor: 'nvidia', gpuModel: 'GeForce RTX 4070', settledLevel: 2, medianMs: 16 },
  ])
  assert.deepEqual(d.vendor.rows[0], ['apple', 10, 10 / 11])
  assert.equal(d.highOrAbove, 10 / 11)
  assert.deepEqual(d.features, [['f32f', 10, 1], ['ts', 10, 1]])
  assert.deepEqual(d.frameByFamily[0], ['apple: Apple M2', 8, 10])
  assert.ok(d.memory.rows.some(([k]) => k.startsWith('not reported')))
})

// Bug (#583): campaign arrivals unjoined, unweighted by _sample_interval, inflated by multi-session
// players, falsely joined on empty aid, leaked into Health, or breaking legacy rows without arrive.
test('campaigns join arrive and session_start on aid with sample weighting and handle legacy rows', () => {
  const a = 'a'.repeat(32), b = 'b'.repeat(32), c = 'c'.repeat(32), d = 'd'.repeat(32)
  const r = summarize({
    client: [
      { kind: 'arrive', ref: 'ep1', aid: a, si: 1 }, // arrived & played two sessions -> counts once
      { kind: 'arrive', ref: 'ep1', aid: b, si: 1 }, // arrived & bounced in lobby
      { kind: 'arrive', ref: 'ep1', aid: c, si: 10 }, // sampled arrival & played -> weight 10
      { kind: 'arrive', ref: 'ep1', aid: '', si: 2 }, // no aid -> arrived 2, never falsely joined
      { kind: 'ws_fail', aid: a, si: 3 }, // real health event stays in Health
    ],
    session_start: [
      { timestamp: '2026-12-12 10:00:00', si: 1, aid: a, ref: 'ep1' },
      { timestamp: '2026-12-12 10:10:00', si: 1, aid: a, ref: 'ep1' },
      { timestamp: '2026-12-12 10:05:00', si: 10, aid: c, ref: 'ep1' },
      { timestamp: '2026-12-12 10:05:00', si: 1, aid: '', ref: 'ep1' },
      { timestamp: '2026-12-12 09:00:00', si: 4, aid: d, ref: 'legacy-link' }, // pre-#583 row with no arrive
    ],
  })
  assert.deepEqual(r.campaigns, [
    { ref: 'ep1', arrived: 14, played: 11, sessions: 13, rate: 11 / 14 },
    { ref: 'legacy-link', arrived: 0, played: 0, sessions: 4, rate: null },
  ])
  // 'arrive' stays out of Health; real health events remain.
  assert.equal(r.health.find(([k]) => k === 'arrive'), undefined)
  assert.deepEqual(r.health.find(([k]) => k === 'ws_fail'), ['ws_fail', 3])
  // Formatted output shows arrived, played, conversion rate, and legacy rows cleanly.
  const text = format(r, 'since 24h, production')
  assert.match(text, /Campaigns \(\?ref=, arrived -> played\):/)
  assert.match(text, /ep1\s+arrived 14, played 11 \(79%\)/)
  assert.match(text, /legacy-link\s+arrived 0, played 0 \(n\/a, 4 sessions\)/)
})

// Bug (#252): invite counts unweighted, omitted from queries, or dividing by zero on empty windows.
test('invite rates compare sampled counts over the same window (#252)', () => {
  assert.match(eventSql('invite', '24h', 'beta'), /blob1 = 'invite'.*blob2 = 'beta'/)
  const report = format(summarize({
    session_start: [{ si: 8 }],
    invite: [
      { kind: 'shown', si: 4 },
      { kind: 'copied', si: 3 },
      { kind: 'qr', si: 4 },
      { kind: 'arrival', si: 2 },
      { kind: 'play', si: 1 },
    ],
  }), 'today')
  assert.match(report, /Invites shown: 4\. Links copied: 3\. QR codes shown: 4\./)
  assert.match(report, /Room-link arrivals: 2\. Reached play: 1\./)
  assert.match(report, /Invites per session: 0\.50/)
  assert.match(report, /Arrivals per invite shown: 0\.50/)
  assert.match(report, /Invited arrivals reaching play: 50\.00%/)
  assert.match(format(summarize({}), 'today'), /Invites per session: n\/a/)
})

// Bug (#1134): entry warm-up counts unweighted, missing >15s or give-up splits by phone/desktop and
// WebGPU/WebGL 2, leaking into Health, or omitting the mid-load tab-close caveat.
test('entry warm-up counts >15s and give-ups weighted by sample interval, split by device and backend (#1134)', () => {
  const r = summarize({
    client: [
      { kind: 'entry_done', device: 'desktop', backend: 'webgpu', seconds: 8, si: 10 }, // fast, weight 10
      { kind: 'entry_done', device: 'desktop', backend: 'webgpu', seconds: 15, si: 2 }, // exactly 15s -> NOT over 15s
      { kind: 'entry_done', device: 'phone', backend: 'webgpu', seconds: 18, si: 3 }, // >15s, weight 3
      { kind: 'entry_done', device: 'phone', backend: 'webgl2', seconds: 22, si: 4 }, // >15s, weight 4
      { kind: 'entry_giveup', device: 'phone', backend: 'webgl2', seconds: 30, si: 2 }, // >15s + gave up, weight 2
      { kind: 'entry_giveup', device: 'desktop', backend: 'webgl2', seconds: 6, si: 1 }, // gave up <=15s (e.g. device lost)
      { kind: 'ws_fail', device: 'desktop', backend: 'webgpu', seconds: 2, si: 5 }, // remains in Health
    ],
  })
  assert.equal(r.entries.total, 22)
  assert.equal(r.entries.finished, 19)
  assert.equal(r.entries.over15s, 9) // 3 + 4 + 2
  assert.equal(r.entries.gaveUp, 3) // 2 + 1
  assert.deepEqual(Object.fromEntries(r.entries.byDevice), {
    desktop: { total: 13, finished: 12, over15s: 0, gaveUp: 1 },
    phone: { total: 9, finished: 7, over15s: 9, gaveUp: 2 },
  })
  assert.deepEqual(Object.fromEntries(r.entries.byBackend), {
    webgpu: { total: 15, finished: 15, over15s: 3, gaveUp: 0 },
    webgl2: { total: 7, finished: 4, over15s: 6, gaveUp: 3 },
  })
  assert.deepEqual(Object.fromEntries(r.entries.byDeviceBackend), {
    'desktop / webgpu': { total: 12, finished: 12, over15s: 0, gaveUp: 0 },
    'phone / webgl2': { total: 6, finished: 4, over15s: 6, gaveUp: 2 },
    'phone / webgpu': { total: 3, finished: 3, over15s: 3, gaveUp: 0 },
    'desktop / webgl2': { total: 1, finished: 0, over15s: 0, gaveUp: 1 },
  })
  // Entry events stay out of Health while real health events remain.
  assert.equal(r.health.find(([k]) => k === 'entry_done' || k === 'entry_giveup'), undefined)
  assert.deepEqual(r.health.find(([k]) => k === 'ws_fail'), ['ws_fail', 5])

  const text = format(r, 'since 24h, production')
  assert.match(text, /Entries: 22 \(19 finished, 9 over 15 s, 3 gave up\)\./)
  assert.match(text, /Entries by device:/)
  assert.match(text, /phone\s+9 entries, 9 over 15 s, 2 gave up/)
  assert.match(text, /desktop\s+13 entries, 0 over 15 s, 1 gave up/)
  assert.match(text, /Entries by backend:/)
  assert.match(text, /webgpu\s+15 entries, 3 over 15 s, 0 gave up/)
  assert.match(text, /webgl2\s+7 entries, 6 over 15 s, 3 gave up/)
  assert.match(text, /Entries by device and backend:/)
  assert.match(text, /phone \/ webgl2\s+6 entries, 6 over 15 s, 2 gave up/)
  assert.match(text, /pages closed while still loading are not counted\./i)
})
