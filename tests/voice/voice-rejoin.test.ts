/**
 * Voice comes back by itself (#853). The bugs these would catch: a microphone opened for a player
 * who never turned voice on, voice returning after the player or the host turned it off, voice
 * following a player into a different room, and an endless retry loop against a dead connection.
 * Delays and the retry count are tuning and are not pinned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params, voiceRange } from '../../shared/params'
import { masterVolume, muted as soundMuted } from '../../src/audio/params'
import { VOICE_RENEW_COVER_MS, VOICE_RENEW_HARD_BYTES, VOICE_RENEW_MIN_AGE_MS, VOICE_RENEW_SOFT_BYTES, VOICE_REPEAT_MS, VOICE_ROSTER_GRACE_MS, voiceOn } from '../../shared/voice'

interface FakeState { status: 'off' | 'requesting' | 'live' | 'error'; muted: boolean; speaking: boolean; waiting?: boolean; failure?: string; ended?: string }
const made: FakeSession[] = []
/** What the next sessions' enable() does: 'live', 'waiting' for a join the room has yet to answer, or a failure name to refuse the microphone with. */
let nextEnable: string = 'live'
class FakeSession {
  state: FakeState = { status: 'off', muted: false, speaking: false }
  disposed = false
  /** What the browser's last answer to the room weighed (#937). */
  answerBytes = 0
  constructor(readonly options: { muted?: boolean; onState(state: FakeState): void }) { made.push(this); if (options.muted) this.state = { ...this.state, muted: true } }
  set(patch: Partial<FakeState>) { this.state = { ...this.state, ...patch }; this.options.onState(this.state) }
  async enable() {
    if (nextEnable === 'live' || nextEnable === 'waiting') { this.set({ status: 'live', waiting: nextEnable === 'waiting' }); return true }
    this.set({ status: 'error', failure: nextEnable })
    return false
  }
  dispose() { this.disposed = true }
  setMuted(muted: boolean) { this.set({ muted }) }
  readonly level = 0
  readonly inputId = undefined
  inputs() { return Promise.resolve([]) }
  setInput() { return Promise.resolve(false) }
  receive() { return Promise.resolve() }
  micSettings() { return undefined }
  selectedCandidateTypes() { return Promise.resolve([]) }
  connectionSummary() { return '' }
  get hasConnectedPeer() { return false }
  readonly earshot = true
}
vi.mock('../../src/voice/VoiceSession', () => ({ VoiceSession: FakeSession }))

/** Controls made by a test, so none keeps its own timer past it. */
const open: { dispose(): void }[] = []
let now = 0
const sent: { type: string; channel?: string; open?: boolean; m?: number; ids?: number[] }[] = []
/** Metres from the camera to the player's own vehicle, and whom the player has muted. */
let cameraAway = 0
const muted = new Set<number>()
beforeEach(() => { made.length = 0; sent.length = 0; nextEnable = 'live'; now = 1_000; cameraAway = 0; muted.clear(); vi.spyOn(performance, 'now').mockImplementation(() => now) })
afterEach(() => { for (const vc of open.splice(0)) vc.dispose(); vi.useRealTimers(); params.set(voiceOn.def.id, true); for (const p of [soundMuted, masterVolume]) params.set(p.def.id, p.def.default); vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function control(host: { panelsOpen?(): boolean; paused?(): boolean } = {}) {
  const makeEl = (): unknown => Object.assign(new EventTarget(), {
    className: '', textContent: '', type: '', hidden: false, open: false, disabled: false, title: '',
    classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() }, dataset: {} as Record<string, string>,
    add: vi.fn(), setAttribute: vi.fn(), getAttribute: () => null, append: vi.fn(), remove: vi.fn(), replaceChildren: vi.fn(),
    querySelector: () => makeEl(),
  })
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('Option', class { constructor(public text = '', public value = '') {} })
  vi.stubGlobal('document', Object.assign(new EventTarget(), { activeElement: null, body: makeEl(), createElement: () => makeEl() }))
  const { VoiceControl } = await import('../../src/voice/VoiceControl')
  const vc = new VoiceControl({
    switches: { elementVoice: false, listenOnly: false, echoCancellation: true, relayOnly: false },
    name: id => `P${id}`, otherHumans: () => 1,
    audio: { voiceContext: {} as AudioContext, unlock: async () => {}, attachSpeech: () => undefined },
    send: (message: { type: string }) => { sent.push(message) }, position: () => undefined, listenerReach: () => cameraAway,
    muted: id => muted.has(id), mutedIds: () => [...muted], setMuted: () => {}, onMuteChange: () => () => {},
    isHost: () => false, ...host,
  })
  open.push(vc)
  const mute = () => (vc as unknown as { mic: { onclick(): void } }).mic.onclick()
  const tap = () => (vc as unknown as { join: { onclick(): void } }).join.onclick()
  /** Let start()'s awaits settle. */
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
  /** One frame in the world, `ms` later. */
  const frame = async (driving = true, ms = 16) => { now += ms; vc.update(driving); await settle() }
  const live = () => made.filter(s => !s.disposed && s.state.status === 'live').length
  return { vc, tap, mute, settle, frame, live }
}

/** Into the room and the world, voice turned on by the player. */
async function turnedOn(room = 'alpha', host: Parameters<typeof control>[0] = {}) {
  const c = await control(host)
  c.vc.attach(room)
  await c.frame()
  c.tap()
  await c.settle()
  expect(c.live()).toBe(1)
  return c
}

describe('voice comes back by itself', () => {
  it('never starts for a player who has not turned voice on', async () => {
    const { vc, frame } = await control()
    vc.attach('alpha')
    for (let i = 0; i < 5; i++) await frame(true, 5_000)
    vc.detach(); vc.attach('alpha')
    for (let i = 0; i < 5; i++) await frame(true, 5_000)
    expect(made.length).toBe(0)
    vc.dispose()
  })

  it('returns after the connection drops and the same room is back', async () => {
    const { vc, frame, live } = await turnedOn()
    vc.detach()
    expect(live()).toBe(0)
    await frame(true, 5_000) // still disconnected: nothing starts
    expect(made.length).toBe(1)
    vc.attach('alpha')
    await frame(true, 5_000)
    expect(live()).toBe(1)
    vc.dispose()
  })

  it('returns when the player comes back into the world', async () => {
    const { vc, frame, live } = await turnedOn()
    await frame(false)
    expect(live()).toBe(0)
    await frame(true, 5_000)
    expect(live()).toBe(1)
    vc.dispose()
  })

  it('stays off once the player turns it off, through drops and returns', async () => {
    const { vc, tap, frame, live } = await turnedOn()
    tap()
    expect(live()).toBe(0)
    vc.detach(); vc.attach('alpha')
    await frame(false); await frame(true, 5_000); await frame(true, 5_000)
    expect(made.length).toBe(1)
    vc.dispose()
  })

  it('can be called off while it is waiting to come back', async () => {
    const { vc, tap, frame } = await turnedOn()
    vc.detach()
    tap() // the button reads "Turn voice off" while the choice stands
    vc.attach('alpha')
    await frame(true, 5_000)
    expect(made.length).toBe(1)
    vc.dispose()
  })

  it('does not follow the player into a different room', async () => {
    const { vc, frame } = await turnedOn('alpha')
    vc.detach(); vc.attach('beta')
    for (let i = 0; i < 3; i++) await frame(true, 5_000)
    expect(made.length).toBe(1)
    vc.dispose()
  })

  it('stays off after the host turns room voice off and on again', async () => {
    const { vc, frame, live } = await turnedOn()
    params.set(voiceOn.def.id, false)
    await frame()
    expect(live()).toBe(0)
    params.set(voiceOn.def.id, true)
    for (let i = 0; i < 3; i++) await frame(true, 5_000)
    expect(made.length).toBe(1)
    vc.dispose()
  })

  it('stops asking when the browser refuses the microphone on the way back', async () => {
    const { vc, frame } = await turnedOn()
    vc.detach(); vc.attach('alpha')
    nextEnable = 'NotAllowedError'
    for (let i = 0; i < 6; i++) await frame(true, 30_000)
    expect(made.length).toBe(2) // one try, refused, no more
    vc.dispose()
  })

  it('gives up after a bounded number of tries when the connection keeps failing', async () => {
    const { vc, frame, live } = await turnedOn()
    // Every session fails shortly after going live.
    for (let i = 0; i < 40; i++) {
      for (const s of made) if (!s.disposed && s.state.status === 'live') s.set({ status: 'error', failure: 'Connection failed' })
      await frame(true, 4_000)
    }
    const tries = made.length
    expect(tries).toBeGreaterThan(1)
    expect(tries).toBeLessThan(12)
    for (let i = 0; i < 10; i++) await frame(true, 30_000)
    expect(made.length).toBe(tries)
    expect(live()).toBe(0)
    vc.dispose()
  })

  // A return must never open a microphone the player had muted: before #853's fix each return made
  // a fresh, unmuted session, so a muted player went live again without touching anything.
  it('comes back muted after a drop when the player had muted', async () => {
    const { vc, mute, frame, live } = await turnedOn()
    mute()
    expect(made[0].state.muted).toBe(true)
    vc.detach(); vc.attach('alpha')
    await frame(true, 5_000)
    expect(live()).toBe(1)
    expect(made.at(-1)).not.toBe(made[0])
    expect(made.at(-1)!.options.muted).toBe(true) // muted from the session's first moment, not after
    expect(made.at(-1)!.state.muted).toBe(true)
    vc.dispose()
  })

  it('comes back muted after leaving the world and returning', async () => {
    const { vc, mute, frame, live } = await turnedOn()
    mute()
    await frame(false)
    await frame(true, 5_000)
    expect(live()).toBe(1)
    expect(made.at(-1)!.options.muted).toBe(true)
    expect(made.at(-1)!.state.muted).toBe(true)
    vc.dispose()
  })

  it('comes back unmuted when the player had unmuted again', async () => {
    const { vc, mute, frame } = await turnedOn()
    mute(); mute()
    vc.detach(); vc.attach('alpha')
    await frame(true, 5_000)
    expect(made.at(-1)!.state.muted).toBe(false)
    vc.dispose()
  })

  it('asks for the channel the player was on when it comes back', async () => {
    const { vc, frame, live } = await turnedOn()
    vc.setSelf(7)
    vc.receive({ type: 'voice-channel', from: 7, channel: 'global' })
    sent.length = 0
    vc.detach(); vc.attach('alpha')
    await frame(true, 5_000)
    expect(live()).toBe(1)
    expect(sent.filter(m => m.type === 'voice-channel')).toEqual([{ type: 'voice-channel', channel: 'global' }])
    vc.dispose()
  })

  it('starts afresh, unmuted and on the default channel, when the player turns voice off and on again', async () => {
    const { vc, tap, mute, settle } = await turnedOn()
    vc.setSelf(7)
    vc.receive({ type: 'voice-channel', from: 7, channel: 'global' })
    mute()
    tap(); await settle() // off
    sent.length = 0
    tap(); await settle() // on again, by the player's own hand
    expect(made.at(-1)!.options.muted).toBe(false)
    expect(sent.filter(m => m.type === 'voice-channel')).toEqual([])
    vc.dispose()
  })

  // Renewing a grown connection (#937). The bug: after about 30 mutes or returns to earshot the
  // browser's answer passed the room's size limit and voice ended. Marks come from shared/voice.ts.
  /** Another player whose voice this listener hears, loud while `heard.level` is 1. */
  const speaker = (vc: unknown) => {
    const heard = { level: 1 }
    ;(vc as { speakers: Map<number, unknown> }).speakers.set(2, { level: () => heard.level, presence: () => 1, position() {}, dispose() {} })
    return heard
  }

  it('replaces a connection grown past the hard mark, keeping the mute, even while someone speaks', async () => {
    const c = await turnedOn()
    c.mute()
    await c.frame(true, VOICE_RENEW_MIN_AGE_MS + 1)
    const old = made.at(-1)!
    speaker(c.vc)
    await c.frame(true, 200)
    expect(c.vc.anySpeaking).toBe(true)
    old.answerBytes = VOICE_RENEW_HARD_BYTES
    await c.frame(true, 200)
    await c.frame(true, 200)
    expect(old.disposed).toBe(true)
    expect(c.live()).toBe(1)
    expect(made.at(-1)).not.toBe(old)
    expect(made.at(-1)!.state.muted).toBe(true)
  })

  it('past the soft mark waits for a moment when nobody is heard speaking', async () => {
    const c = await turnedOn()
    await c.frame(true, VOICE_RENEW_MIN_AGE_MS + 1)
    const old = made.at(-1)!
    const heard = speaker(c.vc)
    await c.frame(true, 200)
    expect(c.vc.anySpeaking).toBe(true)
    old.answerBytes = VOICE_RENEW_SOFT_BYTES
    for (let i = 0; i < 5; i++) await c.frame(true, 200)
    expect(old.disposed).toBe(false)
    heard.level = 0
    for (let i = 0; i < 20 && !old.disposed; i++) await c.frame(true, 200) // however long the mark holds
    expect(old.disposed).toBe(true)
    for (let i = 0; i < 20 && c.live() === 0; i++) await c.frame(true, 200)
    expect(c.live()).toBe(1)
  })

  it('leaves a small connection alone, and never renews just after a join or a return', async () => {
    const c = await turnedOn()
    const first = made.at(-1)!
    first.answerBytes = VOICE_RENEW_SOFT_BYTES - 1
    await c.frame(true, VOICE_RENEW_MIN_AGE_MS + 1)
    await c.frame()
    expect(first.disposed).toBe(false)
    // Grown, and old enough: renewed once.
    first.answerBytes = VOICE_RENEW_HARD_BYTES
    await c.frame()
    await c.frame()
    const second = made.at(-1)!
    expect(second).not.toBe(first)
    // The new one reads as grown at once (it cannot be, but if it did): no second renewal on its heels.
    second.answerBytes = VOICE_RENEW_HARD_BYTES
    await c.frame()
    await c.frame()
    expect(second.disposed).toBe(false)
    expect(made.at(-1)).toBe(second)
  })

  it('does not bring voice back after the player turned it off with a grown connection', async () => {
    const c = await turnedOn()
    await c.frame(true, VOICE_RENEW_MIN_AGE_MS + 1)
    made.at(-1)!.answerBytes = VOICE_RENEW_HARD_BYTES
    c.tap() // off
    await c.settle()
    await c.frame()
    await c.frame(true, 5_000)
    expect(c.live()).toBe(0)
  })

  // What the player sees during a renewal: nothing. The bug: the control flicking to
  // "Reconnecting", the mute button vanishing, or a mute tapped in that second being lost.
  it('keeps the control reading on across a renewal, and holds a mute tapped during it', async () => {
    const c = await turnedOn()
    const inner = c.vc as unknown as { summary(): string; join: { textContent: string }; mic: { hidden: boolean; onclick(): void }; chip: { textContent: string } }
    await c.frame(true, VOICE_RENEW_MIN_AGE_MS + 1)
    const shown = { summary: inner.summary(), join: inner.join.textContent, mic: inner.mic.hidden }
    expect(shown.mic).toBe(false)
    const old = made.at(-1)!
    // The next session takes a while to come up, as a real one does.
    let release!: () => void
    const held = new Promise<void>(done => { release = done })
    const enable = FakeSession.prototype.enable
    FakeSession.prototype.enable = async function (this: FakeSession) { await held; return enable.call(this) }
    try {
      old.answerBytes = VOICE_RENEW_HARD_BYTES
      await c.frame()
      await c.frame()
      expect(old.disposed).toBe(true)
      expect(c.live()).toBe(0) // between the two sessions
      expect({ summary: inner.summary(), join: inner.join.textContent, mic: inner.mic.hidden }).toEqual(shown)
      c.mute() // tapped while there is no live session
      // The bug: a chip that still read "Mic on" earned a second tap, which opened the microphone again.
      expect(inner.chip.textContent).toContain('muted')
      expect(inner.summary()).toContain('muted')
      release()
      for (let i = 0; i < 10 && c.live() === 0; i++) await c.frame()
    } finally {
      FakeSession.prototype.enable = enable
    }
    expect(c.live()).toBe(1)
    expect(made.at(-1)!.state.muted).toBe(true)
    expect(inner.summary()).toContain('muted')
  })

  // The new session has a microphone but no answer from the room yet (#977): still the old picture,
  // unless the answer takes so long that the picture would be untrue.
  it('keeps the control reading on until the room answers the renewed session, but not for ever', async () => {
    const c = await turnedOn()
    const summary = () => (c.vc as unknown as { summary(): string }).summary()
    const renewed = async () => {
      nextEnable = 'waiting'
      await c.frame(true, VOICE_RENEW_MIN_AGE_MS + 1)
      const old = made.at(-1)!
      old.answerBytes = VOICE_RENEW_HARD_BYTES
      await c.frame()
      await c.frame()
      expect(made.at(-1)).not.toBe(old)
    }
    await renewed()
    expect(summary()).toBe('On')
    made.at(-1)!.set({ waiting: false })
    expect(summary()).toBe('On')
    await renewed()
    await c.frame(true, VOICE_RENEW_COVER_MS + 1)
    expect(summary()).toBe('Connecting')
  })

  // What the others see when someone's connection renews: nothing. The bug: a name blinking out
  // of the voice list and back.
  it('keeps a player in the voice list through a leave and a quick return, and drops one who stays gone', async () => {
    const c = await turnedOn()
    const members = (c.vc as unknown as { members: Set<number> }).members
    c.vc.receive({ type: 'voice-ready', from: 7, enabled: true } as never)
    c.vc.receive({ type: 'voice-ready', from: 8, enabled: true } as never)
    c.vc.receive({ type: 'voice-ready', from: 7, enabled: false } as never)
    c.vc.receive({ type: 'voice-ready', from: 8, enabled: false } as never)
    await c.frame(true, 200)
    expect([...members].sort()).toEqual([7, 8])
    c.vc.receive({ type: 'voice-ready', from: 7, enabled: true } as never) // 7 renewed
    await c.frame(true, VOICE_ROSTER_GRACE_MS + 1)
    expect([...members]).toEqual([7]) // 8 really left
  })

  // Only the row lingers. The bug: a ring, glow or level on the nameplate, minimap or Voice tab
  // for a player whose voice has already gone, for as long as the grace keeps their row.
  it('never marks a player as speaking once they have left, even while their row lingers and sound still plays', async () => {
    const c = await turnedOn()
    const members = (c.vc as unknown as { members: Set<number> }).members
    c.vc.receive({ type: 'voice-ready', from: 2, enabled: true } as never)
    speaker(c.vc) // player 2, loud, and their audio keeps reading loud after they leave
    await c.frame(true, 200)
    expect(c.vc.isSpeaking(2)).toBe(true)
    c.vc.receive({ type: 'voice-ready', from: 2, enabled: false } as never)
    expect(c.vc.isSpeaking(2)).toBe(false) // from the moment the room says so, not a poll later
    expect(c.vc.anySpeaking).toBe(false)
    for (let i = 0; i < 5; i++) {
      await c.frame(true, 200)
      expect(members.has(2)).toBe(true) // the row is still there
      expect(c.vc.isSpeaking(2)).toBe(false)
    }
    // Back within the grace and still loud: marked again.
    c.vc.receive({ type: 'voice-ready', from: 2, enabled: true } as never)
    await c.frame(true, 200)
    expect(c.vc.isSpeaking(2)).toBe(true)
  })
})

// A hidden page (another tab, another app, a locked phone) cannot hear the room, so its
// microphone must not send. The bug: a phone locked in a pocket with a live microphone, and
// others hearing a player marked PAUSED. The player's own mute is a separate choice and is what
// comes back with the page.
describe('a hidden page stops the microphone', () => {
  const hide = (hidden: boolean) => {
    ;(document as unknown as { hidden: boolean }).hidden = hidden
    document.dispatchEvent(new Event('visibilitychange'))
  }

  it('mutes a live microphone while the page is hidden and opens it again on return', async () => {
    const c = await turnedOn()
    const session = made.at(-1)!
    expect(session.state.muted).toBe(false)
    hide(true)
    expect(session.state.muted).toBe(true)
    hide(false)
    expect(session.state.muted).toBe(false)
    c.vc.dispose()
  })

  // The microphone prompt and the connection take a moment, and the page can change in it.
  it.each([
    { name: 'hidden while connecting: goes live muted, and opens on return', before: false, during: true },
    { name: 'shown while connecting: goes live open', before: true, during: false },
  ])('$name', async ({ before, during }) => {
    const c = await control()
    c.vc.attach('alpha')
    await c.frame()
    let release!: () => void
    const held = new Promise<void>(done => { release = done })
    const enable = FakeSession.prototype.enable
    FakeSession.prototype.enable = async function (this: FakeSession) { await held; return enable.call(this) }
    try {
      hide(before)
      c.tap()
      await c.settle()
      expect(c.live()).toBe(0) // still connecting
      hide(during)
      release()
      for (let i = 0; i < 3; i++) await c.settle()
    } finally {
      FakeSession.prototype.enable = enable
    }
    expect(c.live()).toBe(1)
    expect(made.at(-1)!.state.muted).toBe(during)
    hide(false)
    expect(made.at(-1)!.state.muted).toBe(false)
    c.vc.dispose()
  })

  it('leaves a player who had muted still muted after the page returns', async () => {
    const c = await turnedOn()
    c.mute()
    hide(true)
    hide(false)
    expect(made.at(-1)!.state.muted).toBe(true)
    c.vc.dispose()
  })

  it('starts muted when voice comes back while the page is hidden, and opens only on return', async () => {
    const c = await turnedOn()
    hide(true)
    c.vc.detach(); c.vc.attach('alpha')
    await c.frame(true, 5_000) // a frame can still tick on a hidden page in some browsers
    expect(c.live()).toBe(1)
    const back = made.at(-1)!
    expect(back).not.toBe(made[0])
    expect(back.options.muted).toBe(true) // from the session's first moment
    expect(back.state.muted).toBe(true)
    hide(false)
    expect(back.state.muted).toBe(false)
    c.vc.dispose()
  })

  it('keeps a renewal that lands on a hidden page muted', async () => {
    const c = await turnedOn()
    await c.frame(true, VOICE_RENEW_MIN_AGE_MS + 1)
    hide(true)
    made.at(-1)!.answerBytes = VOICE_RENEW_HARD_BYTES
    await c.frame()
    for (let i = 0; i < 10 && c.live() === 0; i++) await c.frame()
    expect(c.live()).toBe(1)
    expect(made.at(-1)).not.toBe(made[0])
    expect(made.at(-1)!.state.muted).toBe(true)
    hide(false)
    expect(made.at(-1)!.state.muted).toBe(false)
    c.vc.dispose()
  })
})

// The player's own pause stops the game loop but not voice (#966). The bugs: a talking mark frozen
// on for the whole pause, and voice that dropped during a pause staying off until the player resumes.
describe('voice through a pause, with the game loop stopped', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }) })
  /** `ms` of a pause: no frames, only the control's own timer. */
  const paused = async (c: Awaited<ReturnType<typeof control>>, ms: number) => {
    for (let t = 0; t < ms; t += 100) { now += 100; vi.advanceTimersByTime(100); await c.settle() }
  }

  it('clears a talking mark when the speaker stops, and shows one who starts', async () => {
    const c = await turnedOn()
    const heard = { level: 1 }
    ;(c.vc as unknown as { speakers: Map<number, unknown> }).speakers.set(2, { level: () => heard.level, presence: () => 1, position() {}, dispose() {} })
    await c.frame(true, 200)
    expect(c.vc.isSpeaking(2)).toBe(true)
    heard.level = 0
    await paused(c, 3_000)
    expect(c.vc.isSpeaking(2)).toBe(false)
    heard.level = 1
    await paused(c, 3_000)
    expect(c.vc.isSpeaking(2)).toBe(true)
  })

  it('brings voice back after a drop during the pause', async () => {
    const c = await turnedOn()
    c.vc.detach(); c.vc.attach('alpha')
    expect(c.live()).toBe(0)
    await paused(c, 10_000)
    expect(c.live()).toBe(1)
  })

  it('stays quiet on a hidden page', async () => {
    const c = await turnedOn()
    ;(document as unknown as { hidden: boolean }).hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    c.vc.detach(); c.vc.attach('alpha')
    await paused(c, 10_000)
    expect(made.length).toBe(1)
  })

  it('lets its timer go once voice is off', async () => {
    const c = await turnedOn()
    expect(vi.getTimerCount()).toBe(1)
    c.tap()
    await paused(c, 300)
    expect(vi.getTimerCount()).toBe(0)
  })
})

// The room shows a paused player's microphone as open or off from what this browser says (#966).
// The bugs: an open microphone the room never hears of, or one that closed still shown as open.
describe('the room is told whether the microphone is open', () => {
  const told = () => sent.filter(m => m.type === 'voice-mic').map(m => m.open)

  it('on joining, on each mute, and as the page hides and returns', async () => {
    const c = await turnedOn()
    expect(told()).toEqual([true])
    c.mute(); c.mute()
    expect(told()).toEqual([true, false, true])
    ;(document as unknown as { hidden: boolean }).hidden = true
    document.dispatchEvent(new Event('visibilitychange'))
    expect(told().at(-1)).toBe(false)
    ;(document as unknown as { hidden: boolean }).hidden = false
    document.dispatchEvent(new Event('visibilitychange'))
    expect(told().at(-1)).toBe(true)
  })

  // The room forgets a player with their old session, so the same word must be said again.
  it('again after voice drops and returns, even when nothing changed', async () => {
    const c = await turnedOn()
    c.mute()
    c.vc.detach(); c.vc.attach('alpha')
    sent.length = 0
    await c.frame(true, 5_000)
    expect(c.live()).toBe(1)
    expect(told()).toEqual([false])
  })

  it('and not before voice is on', async () => {
    const c = await control()
    c.vc.attach('alpha')
    await c.frame()
    nextEnable = 'NotAllowedError'
    c.tap()
    await c.settle()
    expect(told()).toEqual([])
  })
})

// The player's own side of the same thing: an open microphone they cannot see.
describe('the mic chip through a pause', () => {
  const chip = (c: Awaited<ReturnType<typeof control>>) => (c.vc as unknown as { chip: { hidden: boolean; disabled: boolean; textContent: string; onclick(): void } }).chip

  it('shows in a pause even when the panels were left open, and mutes from there', async () => {
    let paused = false
    const c = await turnedOn('alpha', { panelsOpen: () => true, paused: () => paused })
    await c.frame()
    expect(chip(c).hidden).toBe(true) // the Voice tab has the same controls
    paused = true
    await c.frame()
    expect(chip(c).hidden).toBe(false)
    const openText = chip(c).textContent
    chip(c).onclick()
    expect(made.at(-1)!.state.muted).toBe(true)
    expect(chip(c).textContent).not.toBe(openText)
    paused = false
    await c.frame()
    expect(chip(c).hidden).toBe(true)
  })

  // The pause bar stands on the chip: if the chip went and came back, the bar would jump.
  it('keeps its place while voice drops and returns, without claiming an open microphone', async () => {
    const c = await turnedOn('alpha', { paused: () => true })
    await c.frame()
    const openText = chip(c).textContent
    c.vc.detach()
    await c.frame()
    expect(chip(c)).toMatchObject({ hidden: false, disabled: true })
    expect(chip(c).textContent).not.toBe(openText)
    c.vc.attach('alpha')
    await c.frame(true, 5_000)
    expect(c.live()).toBe(1)
    expect(chip(c)).toMatchObject({ hidden: false, disabled: false, textContent: openText })
  })
})

// Chrome lists the system's own choice as well as the microphone it stands for (#855). The bug:
// with one microphone, a picker came up with nothing to choose.
describe('the microphone picker', () => {
  it.each([
    ['hides for one microphone', ['builtin'], true],
    ['hides for one microphone that Chrome lists again', ['default', 'communications', 'builtin'], true],
    ['shows for two', ['default', 'builtin', 'headset'], false],
  ])('%s', async (_, ids, hidden) => {
    const c = await turnedOn()
    Object.assign(made.at(-1)!, { inputs: () => Promise.resolve(ids.map(id => ({ id, label: id }))) })
    const inner = c.vc as unknown as { inputPick: { hidden: boolean }; inputRow: { hidden: boolean }; onDevices(): void }
    inner.onDevices()
    await c.settle()
    expect(inner.inputPick.hidden).toBe(hidden)
    expect(inner.inputRow.hidden).toBe(false) // the level meter stays either way
  })
})

// Opening a microphone takes a moment (#855). The bug: one picked in that moment was refused, the
// first one stayed, and the player was told that the second could not be opened.
describe('a join the room has not answered yet (#977)', () => {
  // The bug: "On" and "Mic on" while nobody can hear this player.
  it('reads as connecting, never as on, until the answer', async () => {
    nextEnable = 'waiting'
    const c = await turnedOn()
    await c.frame()
    const inner = c.vc as unknown as { summary(): string; chip: { textContent: string; hidden: boolean }; status: { textContent: string } }
    expect(inner.chip.hidden).toBe(false)
    expect(inner.chip.textContent).not.toContain('Mic on')
    expect(inner.summary()).toBe('Connecting')
    expect(inner.status.textContent).toContain('Connecting')
    made.at(-1)!.set({ waiting: false })
    expect(inner.chip.textContent).toContain('Mic on')
    expect(inner.summary()).toBe('On')
  })
})

describe('a room that never lets the player speak (#977)', () => {
  // The bug: attempts that each took long to fail counted as voice having worked, so the microphone
  // opened and closed for ever.
  it('is given up after a few tries, however long each one takes', async () => {
    nextEnable = 'waiting'
    const c = await turnedOn()
    for (let i = 0; i < 40; i++) {
      await c.frame(true, 26_000)
      const last = made.at(-1)!
      if (!last.disposed) last.set({ status: 'error', ended: 'timeout', waiting: false })
    }
    const tries = made.length
    await c.frame(true, 60_000)
    await c.frame()
    expect(made.length).toBe(tries)
    expect(c.live()).toBe(0)
  })
})

describe('picking a second microphone while the first is still opening', () => {
  /** A live session on the built-in microphone that, like the real one, opens one at a time. */
  async function picking() {
    const c = await turnedOn()
    const mic = { using: 'builtin', settle: undefined as ((opens: boolean) => void) | undefined }
    Object.defineProperty(made.at(-1)!, 'inputId', { get: () => mic.using })
    Object.assign(made.at(-1)!, {
      setInput: (id: string) => mic.settle ? Promise.resolve(false) : new Promise<boolean>(done => {
        mic.settle = opens => { mic.settle = undefined; if (opens) mic.using = id; done(opens) }
      }),
    })
    const inner = c.vc as unknown as { inputPick: { value: string; onchange(): void }; message: string }
    const pick = (id: string) => { inner.inputPick.value = id; inner.inputPick.onchange() }
    const settle = async (opens: boolean) => { mic.settle!(opens); await c.settle() }
    return { c, mic, inner, pick, settle }
  }

  it('ends on the last one picked, and reports no fault', async () => {
    const { mic, inner, pick, settle } = await picking()
    pick('headset'); pick('desk'); pick('camera')
    await settle(true)
    await settle(true)
    expect(mic).toEqual({ using: 'camera', settle: undefined })
    expect(inner.message).toBe('')
  })

  it('reports no fault when the player went back to the one in use and the other never opened', async () => {
    const { mic, inner, pick, settle } = await picking()
    pick('headset'); pick('builtin')
    await settle(false)
    expect(mic).toEqual({ using: 'builtin', settle: undefined })
    expect(inner.message).toBe('')
  })

  // A renewal (#937) opens the remembered microphone, which the one still opening is not yet.
  it('is not undone by a connection renewed in that moment', async () => {
    const { c, mic, pick, settle } = await picking()
    await c.frame(true, VOICE_RENEW_MIN_AGE_MS + 1)
    const session = made.at(-1)!
    pick('headset')
    session.answerBytes = VOICE_RENEW_SOFT_BYTES
    for (let i = 0; i < 5; i++) await c.frame(true, 200)
    expect(session.disposed).toBe(false)
    await settle(true)
    expect(mic.using).toBe('headset')
    for (let i = 0; i < 5 && !session.disposed; i++) await c.frame(true, 200)
    expect(session.disposed).toBe(true) // renewed once the choice had settled
  })

  it('still says so when the last one picked cannot be opened', async () => {
    const { mic, inner, pick, settle } = await picking()
    pick('headset'); pick('desk')
    await settle(true)
    await settle(false)
    expect(mic).toEqual({ using: 'headset', settle: undefined })
    expect(inner.message).not.toBe('')
  })
})

describe('whom the room is asked to relay (#856)', () => {
  const ranges = () => sent.filter(m => m.type === 'voice-range').map(m => m.m!)

  it('reaches past a camera left far behind, so a friend beside it is still heard', async () => {
    const { frame } = await turnedOn()
    await frame()
    expect(ranges()).toEqual([voiceRange.value])
    cameraAway = 3_050
    await frame(true, 2_000)
    // A friend at the camera's own range is this far from the vehicle the room measures from.
    expect(ranges().at(-1)!).toBeGreaterThanOrEqual(voiceRange.value + cameraAway)
  })

  it('says its range and its mutes again, the empty list too, so one the room lost does not last', async () => {
    const { vc, frame } = await turnedOn()
    const mutes = () => sent.filter(m => m.type === 'voice-mutes').map(m => m.ids)
    await frame()
    muted.add(7); (vc as unknown as { sendMutes(): void }).sendMutes()
    muted.clear(); (vc as unknown as { sendMutes(): void }).sendMutes()
    expect(mutes()).toEqual([[7], []])
    const before = ranges().length
    await frame(true, VOICE_REPEAT_MS)
    expect(mutes()).toEqual([[7], [], []])
    expect(ranges().length).toBe(before + 1)
  })
})

// The bug (#2148): with the game's sound off a player in voice hears nobody, and nothing said so.
describe('voice with the sound off', () => {
  type Row = { hidden: boolean; append: { mock: { calls: [unknown, { onclick(): void }][] } } }
  for (const [what, off] of [['muted', () => params.set(soundMuted.def.id, true)], ['at volume zero', () => params.set(masterVolume.def.id, 0)]] as const) {
    it(`says so while voice is on and the sound is ${what}, and its button makes voices heard again`, async () => {
      off()
      const { vc, frame, tap, settle } = await control()
      const row = (vc as unknown as { silence: Row }).silence
      vc.attach('alpha')
      await frame()
      expect(row.hidden).toBe(true) // voice is off: the player chose silence, and nothing is missing
      tap()
      await settle()
      expect(row.hidden).toBe(false)
      row.append.mock.calls[0][1].onclick()
      expect(soundMuted.value).toBe(false)
      expect(masterVolume.value).toBeGreaterThan(0)
      expect(row.hidden).toBe(true)
      off() // switched off again while talking, from anywhere in the game
      await frame()
      expect(row.hidden).toBe(false)
    })
  }
})
