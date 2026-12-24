/**
 * Voice comes back by itself (#853). The bugs these would catch: a microphone opened for a player
 * who never turned voice on, voice returning after the player or the host turned it off, voice
 * following a player into a different room, and an endless retry loop against a dead connection.
 * Delays and the retry count are tuning and are not pinned.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { voiceOn } from '../../shared/voice'

interface FakeState { status: 'off' | 'requesting' | 'live' | 'error'; muted: boolean; speaking: boolean; failure?: string; ended?: string }
const made: FakeSession[] = []
/** What the next sessions' enable() does: 'live', or a failure name to refuse the microphone with. */
let nextEnable: string = 'live'
class FakeSession {
  state: FakeState = { status: 'off', muted: false, speaking: false }
  disposed = false
  constructor(readonly options: { muted?: boolean; onState(state: FakeState): void }) { made.push(this); if (options.muted) this.state = { ...this.state, muted: true } }
  set(patch: Partial<FakeState>) { this.state = { ...this.state, ...patch }; this.options.onState(this.state) }
  async enable() {
    if (nextEnable === 'live') { this.set({ status: 'live' }); return true }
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
}
vi.mock('../../src/voice/VoiceSession', () => ({ VoiceSession: FakeSession }))

let now = 0
const sent: { type: string; channel?: string }[] = []
beforeEach(() => { made.length = 0; sent.length = 0; nextEnable = 'live'; now = 1_000; vi.spyOn(performance, 'now').mockImplementation(() => now) })
afterEach(() => { params.set(voiceOn.def.id, true); vi.restoreAllMocks(); vi.unstubAllGlobals() })

async function control() {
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
    send: (message: { type: string }) => { sent.push(message) }, position: () => undefined,
    muted: () => false, mutedIds: () => [], setMuted: () => {}, onMuteChange: () => () => {},
    isHost: () => false,
  })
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
async function turnedOn(room = 'alpha') {
  const c = await control()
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
})

// Opening a microphone takes a moment (#855). The bug: one picked in that moment was refused, the
// first one stayed, and the player was told that the second could not be opened.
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
    return { mic, inner, pick, settle }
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

  it('still says so when the last one picked cannot be opened', async () => {
    const { mic, inner, pick, settle } = await picking()
    pick('headset'); pick('desk')
    await settle(true)
    await settle(false)
    expect(mic).toEqual({ using: 'headset', settle: undefined })
    expect(inner.message).not.toBe('')
  })
})
