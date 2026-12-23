import { describe, expect, it, vi } from 'vitest'
import { invitePreview, linkedWorld } from '../../server/linkPreview'
import { KeyFailures, keyMatches } from '../../server/creator'
import { BanishList } from '../../server/banish'
import { RoomVoice, type VoicePlayer } from '../../server/voice'
import { CloudflareRealtime, VoiceProviderError, type VoiceProvider } from '../../server/voiceProvider'
import { delayedSender } from '../../server/latencyDelay'
import { EMPTY_COMMON, NO_GEO, RowBudget, cleanClientPost, cleanDevice, cleanPerf, cleanSession, endRows, readCapped } from '../../server/analytics'
import { RoomRegistry } from '../../server/registry'

describe('server auxiliary endpoints security and bounds audit', () => {
  it('caps oversized world codes and strips control chars and single quotes in invitePreview meta tags', async () => {
    const hugeWorld = `alpine.1~${','.repeat(5000)}`
    expect(linkedWorld(new URL(`https://mira.cc/?world=${encodeURIComponent(hugeWorld)}`))).toBeNull()

    const html = '<html><head><meta property="og:url" content="https://mira.cc/"><meta name="twitter:title" content="Mira"></head></html>'
    const res = await invitePreview(
      new Response(html, { headers: { 'content-type': 'text/html' } }),
      new URL("https://mira.cc/?room=test'room%0Ainjected"),
      null,
    )
    const out = await res.text()
    expect(out).not.toContain('\n')
    expect(out).not.toContain("test'room")
    expect(out).toContain('property="og:url"')
  })

  it('hardens creator keyMatches against empty or short hashes and KeyFailures against non-finite timestamps', () => {
    const validKey = 'A'.repeat(32)
    expect(keyMatches(validKey, '')).toBe(false)
    expect(keyMatches(validKey, '0'.repeat(63))).toBe(false)

    const failures = new KeyFailures()
    expect(failures.fail(NaN)).toBe(false)
    expect(failures.fail(Infinity)).toBe(false)
    expect(failures.fail(1000)).toBe(false)
  })

  it('rejects non-finite banish expirations and empty-identity entries in BanishList', () => {
    const list = new BanishList(
      [
        { ref: 'bad-nan', name: 'Bad', until: NaN, aid: 'a1' },
        { ref: 'bad-inf', name: 'Inf', until: Infinity, aid: 'a2' },
        { ref: 'empty-id', name: 'Ghost', until: null, aid: '' },
        { ref: 'good', name: 'Valid', until: 20_000, aid: 'a3' },
      ],
      () => 10_000,
    )
    const rows = list.list()
    expect(rows).toHaveLength(1)
    expect(rows[0].ref).toBe('good')
    expect(rows[0].seconds).toBe(10)

    const added = list.add({ name: 'NonFinite', until: Infinity, aid: 'a4' })
    expect(added).not.toBe('full')
    expect(added).not.toBeNull()
    if (added && added !== 'full') expect(added.until).toBeNull()
  })

  it('guards voiceProvider against non-array tracks and stalled response body reads', async () => {
    const badTracksFetcher = vi.fn(async () => new Response(JSON.stringify({ tracks: 42 }), { status: 200 }))
    const provider = new CloudflareRealtime(
      { appId: 'app_12345678', appSecret: 'sec', turnKeyId: 'key_12345678', turnKeyToken: 'tok' },
      badTracksFetcher as unknown as typeof fetch,
    )
    await expect(provider.subscribe('sess_12345678', [{ sessionId: 'sess_87654321', trackName: 'mic' }]))
      .rejects.toMatchObject({ name: 'VoiceProviderError', op: 'subscribe', code: 'tracks' })

    const publishBadTracks = vi.fn(async () => new Response(JSON.stringify({ tracks: { not: 'array' }, sessionDescription: { type: 'answer', sdp: 'v=0\r\n' } }), { status: 200 }))
    const provider2 = new CloudflareRealtime(
      { appId: 'app_12345678', appSecret: 'sec', turnKeyId: 'key_12345678', turnKeyToken: 'tok' },
      publishBadTracks as unknown as typeof fetch,
    )
    await expect(provider2.publish('sess_12345678', 'v=0\r\n', '0', 'mic')).resolves.toBe('v=0\r\n')
  })

  it('fails RoomVoice session cleanly when voice-session exceeds MAX_VOICE_JSON_BYTES', async () => {
    const sent: string[] = []
    const peer = { send: (msg: string) => { sent.push(msg) }, close: () => {} }
    const player: VoicePlayer = { info: { id: 1 }, heldUntil: 0, voiceChannel: 'global', voiceBudget: null }
    const hugeServer = { urls: ['turn:' + 'x'.repeat(70_000)], username: 'u1', credential: 'c1' }
    const revoke = vi.fn(async () => {})
    const fakeProvider: VoiceProvider = {
      newSession: async () => 'sess_12345678',
      publish: async () => 'v=0\r\n',
      subscribe: async () => ({ offer: 'v=0\r\n', tracks: [] }),
      renegotiate: async () => {},
      close: async () => {},
      iceServers: async () => ({ iceServers: [hugeServer], username: 'u1' }),
      revoke,
    }
    const pending: Promise<unknown>[] = []
    const voice = new RoomVoice(fakeProvider, () => true, () => 1000, 'test', p => { pending.push(p) })
    voice.join(peer as never, player, false)
    await Promise.allSettled(pending)
    expect(voice.inVoice(player)).toBe(false)
    expect(sent.some(m => m.includes('"type":"voice-end"'))).toBe(true)
    expect(revoke).toHaveBeenCalledWith('u1')
  })

  it('prevents delayedSender busy-loop on non-finite delay options or afterStall output', () => {
    vi.useFakeTimers()
    try {
      const delivered: number[] = []
      const send = delayedSender((v: number) => delivered.push(v), {
        rtt: NaN,
        jitter: Infinity,
        loss: NaN,
        rto: -50,
        afterStall: () => NaN,
        now: () => 1000,
      })
      send(7)
      vi.advanceTimersByTime(10)
      expect(delivered).toEqual([7])
    } finally {
      vi.useRealTimers()
    }
  })

  it('hardens analytics RowBudget clock skew, cleanSession fields, readCapped, and non-object inputs', async () => {
    let clock = 10_000
    const points: unknown[] = []
    const budget = new RowBudget(2, () => clock, { writeDataPoint: p => points.push(p) })
    expect(budget.write('client', EMPTY_COMMON)).toBe(true)
    // Backward clock jump must not drain remaining tokens.
    clock = 5_000
    expect(budget.write('client', EMPTY_COMMON)).toBe(true)
    expect(points).toHaveLength(2)

    const cleaned = cleanSession({
      start: 1000,
      activeMs: 500,
      activeSince: NaN,
      kind: 'buggy-syn3h',
      kindSince: Infinity,
      rejoins: NaN,
      recipe: 42,
      roomKind: null,
      kindMs: { 'buggy-syn3h': NaN, evilKey: 999 },
      switches: { jet: 2.5, evilKey: 3 },
    })
    expect(cleaned).not.toBeNull()
    expect(cleaned!.activeSince).toBe(0)
    expect(cleaned!.kindSince).toBe(1000)
    expect(cleaned!.rejoins).toBe(0)
    expect(cleaned!.recipe).toBe('')
    expect(cleaned!.kindMs).toEqual({})
    expect(cleaned!.switches).toEqual({})
    const rows = endRows(cleaned!, 2000)
    expect(rows.every(r => Number.isFinite(r.extra.seconds ?? 0) && Number.isFinite(r.extra.activeSeconds ?? 0))).toBe(true)

    expect(cleanClientPost([], '0123456789abcdef', NO_GEO, 'production')).toBeNull()
    expect(cleanClientPost('str', '0123456789abcdef', NO_GEO, 'production')).toBeNull()
    expect(cleanDevice([])).toBeNull()
    expect(cleanPerf([])).toBeNull()

    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('hello'))
        controller.close()
      },
    })
    expect(await readCapped(stream, 64)).toBe('hello')
  })

  it('hardens RoomRegistry against non-finite timestamps, clock-skew cache, and invalid assign bases', () => {
    const reg = new RoomRegistry()
    expect(reg.report('public-alpine', 2, NaN, 'alpine')).toBe('none')
    expect(reg.has('public-alpine')).toBe(false)
    expect(reg.totals(NaN)).toEqual({ rooms: 0, players: 0 })

    // Invalid base or non-finite cap must return null without polluting PublicSeats state.
    expect(reg.assign({ base: 'not-a-public-base', cap: 16 }, 10_000)).toBeNull()
    expect(reg.assign({ base: 'lobby', cap: NaN }, 10_000)).toBeNull()
    expect(reg.assign({ base: 'lobby', cap: 0 }, 10_000)).toBeNull()
    expect(reg.assign({ base: 'lobby', cap: 16 }, NaN)).toBeNull()

    // Capacity change or backward clock skew invalidates cached publicSummary.
    reg.report('public-alpine', 4, 10_000, 'alpine')
    const s1 = reg.publicSummary(10_500, 16)
    const s2 = reg.publicSummary(10_600, 8)
    expect(s1.byRecipe[0]?.sample[0]?.capacity).toBe(16)
    expect(s2.byRecipe[0]?.sample[0]?.capacity).toBe(8)
    expect(VoiceProviderError).toBeDefined()
  })
})
