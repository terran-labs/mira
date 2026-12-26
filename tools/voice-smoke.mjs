/**
 * Two-player room voice through the real SFU, end to end. Needs a server whose Worker has the
 * four VOICE_* values (wrangler dev with a gitignored .dev.vars, or the staging Worker):
 *
 *   node tools/voice-smoke.mjs http://127.0.0.1:8799/ [--relay] [--apart]
 *
 * Two headless Chromes with a fake microphone (a tone) join one fresh room with no voice switch.
 * Checks, in order, each printed as one VOICE line:
 *  1. off by default: no microphone request and no peer connection before turning voice on
 *  2. both turn voice on; audio packets flow through the SFU in both directions (getStats)
 *  3. A mutes: A's microphone track is disabled, B keeps receiving only silence frames
 *  4. B mutes A for itself (the per-player mute): A's speech stops being delivered to B
 *  5. B leaves voice: B's connection closes and its mic stops; A drops B's subscription, and soon B's row
 *  6. A leaves: A's connection closes
 * With --apart, between 4 and 5 (earshot, #856): B sets the shortest voice range, A is placed
 * beyond it and the room stops sending A to B; B drops its socket, returns, and A is still not
 * sent; A comes back and delivery resumes. This places a
 * vehicle, so it is a by-hand check on a private room, never part of a release gate.
 * With --relay both pages use ?voicerelay=1 and the selected ICE pair must be a TURN relay.
 * Gives up after four minutes, six with --apart, so a page that stops answering cannot hold up a release.
 * Prints byte counts per direction; no SDP, address or credential is printed.
 */
import './lib/legacy-env.mjs'
import { randomBytes } from 'node:crypto'
import { chromium } from 'playwright-core'
import { browserEnv } from './lib/safe-env.mjs'

const base = process.argv[2] ?? 'http://127.0.0.1:8799/'
const relay = process.argv.includes('--relay')
const apart = process.argv.includes('--apart')
const room = `voice${Date.now()}-${randomBytes(4).toString('hex')}`
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
const failures = []
const check = (ok, line) => { console.log(`VOICE ${ok ? 'PASS' : 'FAIL'} ${line}`); if (!ok) failures.push(line) }
const browsers = []
const consoleLines = []
setTimeout(async () => {
  console.log('VOICE FAIL no result in time')
  await Promise.race([Promise.allSettled(browsers.map((b) => b.close())), wait(10000)])
  process.exit(1)
}, apart ? 360000 : 240000).unref()

async function open(name) {
  const browser = await chromium.launch({
    channel: 'chrome', headless: true, env: browserEnv(),
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required',
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  })
  browsers.push(browser)
  const ctx = await browser.newContext({ viewport: { width: 960, height: 540 }, permissions: ['microphone'] })
  await ctx.addInitScript((q) => localStorage.setItem('mira.quality.v2', JSON.stringify(q)), { level: 0, auto: false, pinned: true, overrides: {} })
  // Count microphone requests and peer connections from the first script on.
  await ctx.addInitScript(() => {
    window.__voiceProbe = { gum: 0, pcs: 0 }
    const gum = navigator.mediaDevices?.getUserMedia?.bind(navigator.mediaDevices)
    if (gum) navigator.mediaDevices.getUserMedia = (c) => { window.__voiceProbe.gum++; return gum(c) }
    const Native = window.RTCPeerConnection
    window.RTCPeerConnection = class extends Native { constructor(...a) { super(...a); window.__voiceProbe.pcs++ } }
  })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => failures.push(`${name} pageerror: ${e.message}`))
  page.on('console', (m) => { const t = m.text(); if (/voice|Voice|microphone|AudioContext/.test(t)) consoleLines.push(`${name} ${m.type()}: ${t.slice(0, 200)}`) })
  await page.goto(`${base}?room=${room}&name=${name}&autoplay=1${relay ? '&voicerelay=1' : ''}${apart ? '&voicedtx=0' : ''}`, { waitUntil: 'load' })
  await page.waitForFunction(() => window.mira?.shell, null, { timeout: 30000 })
  await page.evaluate(() => { window.mira.shell.play(); document.activeElement?.blur?.() })
  await page.waitForFunction(() => window.miraNet?.connected && window.miraNet.welcomed, null, { timeout: 30000 })
  // Voice is offered once the player is in the world (VoiceControl: driving).
  await page.waitForFunction(() => window.mira.shell.playing, null, { timeout: 30000 })
  // The sidebar builds its cards when it first opens: open Chat as a player would.
  await page.evaluate(() => window.mira.shell.showCard('chat'))
  return page
}

const card = (page) => page.waitForFunction(() => !!document.querySelector('[data-section="chat"].has-voice'), null, { timeout: 20000 }).then(() => true, () => false)
const openVoiceTab = (page) => page.evaluate(() => {
  const chat = document.querySelector('[data-section="chat"]')
  if (!chat) throw new Error('no chat card')
  if (!chat.classList.contains('is-open')) chat.querySelector('.wi-head')?.click()
  const tab = chat.querySelector('[data-chat-tab="voice"]')
  if (!tab) throw new Error('no voice tab')
  tab.click()
})
const click = (page, label) => page.evaluate((label) => {
  const b = [...document.querySelectorAll('[data-section="chat"] .voice-body button')].find(x => x.textContent === label)
  if (!b) throw new Error(`no voice button "${label}"`)
  b.click()
}, label)
const flow = (page) => page.evaluate(async () => {
  const s = window.miraNet.voice?.session
  if (!s) return null
  return { ...(await s.flow()), pairs: await s.selectedCandidateTypes(), connected: s.hasConnectedPeer }
})
const probe = (page) => page.evaluate(() => ({ ...window.__voiceProbe }))
/** What a page's voice control shows, for a failure: state and the status line, nothing private. */
const state = (page) => page.evaluate(() => {
  const v = window.miraNet?.voice
  return { session: v?.session?.state ?? null, status: document.querySelector('[data-section="chat"] .voice-status')?.textContent ?? null, button: document.querySelector('[data-section="chat"] .voice-body .voice-actions button')?.textContent ?? null, connected: v?.connected, lastStop: v?.lastStop, driving: v?.driving }
})

try {
  const a = await open('Ann'), b = await open('Ben')
  check(await card(a) && await card(b), 'the Voice tab in Chat is there for both players with no link switch')
  await openVoiceTab(a)
  await openVoiceTab(b)
  const before = [await probe(a), await probe(b)]
  check(before.every(p => p.gum === 0 && p.pcs === 0), `off by default: microphone requests ${before.map(p => p.gum)}, peer connections ${before.map(p => p.pcs)}`)

  await click(a, 'Turn voice on')
  await click(b, 'Turn voice on')
  const flowing = async () => {
    const [fa, fb] = [await flow(a), await flow(b)]
    return fa && fb && fa.bytesSent > 2000 && fb.bytesSent > 2000 && fa.bytesReceived > 2000 && fb.bytesReceived > 2000 ? [fa, fb] : null
  }
  let both = null
  for (let i = 0; i < 60 && !both; i++) { await wait(500); both = await flowing() }
  const [fa, fb] = both ?? [await flow(a), await flow(b)]
  if (!both) console.log(`VOICE INFO state A ${JSON.stringify(await state(a))} B ${JSON.stringify(await state(b))}`)
  check(!!both, `audio flows both ways through the SFU: A sent ${fa?.bytesSent} B received ${fb?.bytesReceived}; B sent ${fb?.bytesSent} A received ${fa?.bytesReceived} bytes`)
  const pairs = [...(fa?.pairs ?? []), ...(fb?.pairs ?? [])]
  console.log(`VOICE INFO selected pairs ${JSON.stringify(pairs)}`)
  if (relay) check(pairs.length > 0 && pairs.every(p => p.local === 'relay'), 'forced relay: every selected local candidate is a TURN relay')
  const probes = [await probe(a), await probe(b)]
  check(probes.every(p => p.gum === 1 && p.pcs === 1), `one microphone request and one peer connection each: ${JSON.stringify(probes)}`)

  // Rates over 3 s, before and after A mutes.
  const rate = async (page, key) => { const x = (await flow(page))[key]; await wait(3000); return ((await flow(page))[key] - x) / 3 }
  const liveRate = await rate(b, 'bytesReceived')
  await click(a, 'Mute mic')
  await wait(1000)
  const trackOff = await a.evaluate(() => window.miraNet.voice.session.stream?.getAudioTracks().every(t => t.enabled === false))
  const mutedRate = await rate(b, 'bytesReceived')
  check(trackOff === true, `A's microphone track is disabled on mute; B received ${liveRate.toFixed(0)} B/s live, ${mutedRate.toFixed(0)} B/s muted (silence frames)`)
  await click(a, 'Unmute mic')

  // B mutes A for itself: the room stops sending A to B.
  const aId = await a.evaluate(() => window.miraNet.id)
  await b.evaluate((id) => window.miraNet.chat.mute(id, true), aId)
  await wait(2500)
  const afterMute = await rate(b, 'bytesReceived')
  const aStillSends = await rate(a, 'bytesSent')
  // Against what A sends, not a fixed number: a quiet microphone sends next to nothing by itself (#857).
  check(afterMute < aStillSends / 4, `B's per-player mute of A stops delivery: B receives ${afterMute.toFixed(0)} B/s while A sends ${aStillSends.toFixed(0)} B/s`)
  await b.evaluate((id) => window.miraNet.chat.mute(id, false), aId)

  if (apart) {
    // Earshot (#856). Thresholds come from the registry and shared/voice.ts through the page,
    // so retuning the range or its margins moves this step with them.
    const until = async (fn, seconds) => { for (let i = 0; i < seconds; i++) { if (await fn()) return true } return false }
    const earshot = await b.evaluate(() => window.miraNet.voice.session?.earshot === true)
    check(earshot, 'the room says it applies earshot to this session')
    check(await until(async () => await rate(b, 'bytesReceived') > 1000, 5), 'B hears A again after lifting its own mute, before the players part')
    const range = await b.evaluate(() => { const r = window.mira.params.get('audio.voiceRange'); window.mira.params.set('audio.voiceRange', r.def.min); return r.def.min })
    // Place A beyond B's range plus the drop margin (shared/voice.ts VOICE_EARSHOT_DROP_M, 260 m)
    // yet inside half of the smallest world tile (512 m), since the room measures round the wrap.
    const place = async (metres) => a.evaluate(({ metres, bPos }) => {
      const t = window.mira.terrain, x = bPos[0] + metres, z = bPos[2]
      const y = t.heightAt(x, z) + 1.5
      const s = t.spawnPoint(0)
      s.position.set(x, y, z)
      window.mira.player.teleport(s.position, 0)
    }, { metres, bPos: await b.evaluate(() => { const t = window.mira.player.body.translation(); return [t.x, t.y, t.z] }) })
    const far = range + 340
    await place(far)
    // The room keeps relaying for VOICE_EARSHOT_LINGER_MS (20 s) after a speaker drives off.
    const gone = await until(async () => await rate(b, 'bytesReceived') < 200, 12)
    const aSends = await rate(a, 'bytesSent')
    const subs = await b.evaluate(() => window.miraNet.voice.session?.mids?.size ?? -1)
    check(gone && aSends > 1000, `A ${far} m away with B's range at ${range} m: the room stops sending A to B (B subscriptions ${subs}) while A still sends ${aSends.toFixed(0)} B/s`)
    const roster = await b.evaluate(() => window.miraNet.voice.members.size)
    check(roster === 1, `B still lists A in voice while out of earshot: roster ${roster}`)
    // The listener's socket drops and voice returns by itself (#853). The new session starts at
    // the widest range until the listener's own range arrives again, so the far speaker may be
    // sent for a moment; it must fall away once the room has the range and both positions.
    await b.evaluate(() => { window.__oldVoice = window.miraNet.voice.session; window.miraNet.conn.ws?.close() })
    const rejoined = await b.waitForFunction(() => { const s = window.miraNet.voice.session; return !!s && s !== window.__oldVoice && s.state.status === 'live' }, null, { timeout: 40000 }).then(() => true, () => false)
    check(rejoined, 'B dropped its socket and voice came back on a new session with nobody tapping')
    await wait(4000)
    const stillGone = rejoined && await until(async () => await rate(b, 'bytesReceived') < 200, 12)
    check(stillGone, `after B's return the far speaker is still not delivered: B's range reached the room again`)
    await place(20)
    check(await until(async () => await rate(b, 'bytesReceived') > 1000, 6), 'A back beside B: delivery resumes')
  }

  await click(b, 'Turn voice off')
  const left = Date.now()
  await wait(2000)
  const bGone = await b.evaluate(() => ({ session: !!window.miraNet.voice.session, card: document.querySelector('[data-section="chat"] .voice-body .voice-actions button')?.textContent }))
  const aAfter = await a.evaluate(() => ({ mids: window.miraNet.voice.session?.mids?.size ?? -1, members: window.miraNet.voice.members.size }))
  // B's sound is gone at once. B's row stays a few seconds on purpose, so a player whose connection renews does
  // not blink out of the list (VOICE_ROSTER_GRACE_MS, shared/voice.ts): wait well past that, and it must be gone.
  let rows = aAfter.members
  while (rows > 0 && Date.now() - left < 8000) { await wait(200); rows = await a.evaluate(() => window.miraNet.voice.members.size) }
  check(!bGone.session && bGone.card === 'Turn voice on' && aAfter.mids === 0 && rows === 0, `B left: B session ${bGone.session}, A subscriptions ${aAfter.mids}, A roster ${rows} after ${((Date.now() - left) / 1000).toFixed(1)} s`)
  await click(a, 'Turn voice off')
  await wait(500)
  check(!(await a.evaluate(() => !!window.miraNet.voice.session)), 'A left: no voice session remains')
} catch (error) {
  failures.push(String(error?.message ?? error).split('\n')[0])
  console.log(`VOICE FAIL ${failures.at(-1)}`)
} finally {
  for (const browser of browsers) await browser.close().catch(() => {})
}
if (failures.length) for (const line of consoleLines.slice(-20)) console.log(`VOICE CONSOLE ${line}`)
console.log(failures.length ? `VOICE SMOKE FAILED (${failures.length})` : 'VOICE SMOKE PASSED')
process.exit(failures.length ? 1 : 0)
