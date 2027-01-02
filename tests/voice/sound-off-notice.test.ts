/**
 * Voice tab sound-off notice (#2148). The bugs these catch:
 * - Turning voice on while Mira's sound is muted or master volume is 0 with no explanation or way out.
 * - Switching sound on automatically without a player tap, or leaving the notice stuck after unmuting.
 * - Touching the player's own microphone state when turning Mira's sound back on.
 * - Showing the warning while voice is off.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { voiceOn } from '../../shared/voice'
import { masterVolume, muted as audioMuted } from '../../src/audio/params'

interface FakeState {
  status: 'off' | 'requesting' | 'live' | 'error'
  muted: boolean
  speaking: boolean
  waiting?: boolean
}

const made: FakeSession[] = []
class FakeSession {
  state: FakeState = { status: 'off', muted: false, speaking: false }
  disposed = false
  answerBytes = 0
  readonly earshot = true
  readonly level = 0
  readonly inputId = undefined
  constructor(readonly options: { muted?: boolean; onState(state: FakeState): void }) {
    made.push(this)
    if (options.muted) this.state = { ...this.state, muted: true }
  }
  set(patch: Partial<FakeState>) {
    this.state = { ...this.state, ...patch }
    this.options.onState(this.state)
  }
  async enable() {
    this.set({ status: 'live', waiting: false })
    return true
  }
  dispose() { this.disposed = true }
  setMuted(isMuted: boolean) { this.set({ muted: isMuted }) }
  inputs() { return Promise.resolve([]) }
  setInput() { return Promise.resolve(false) }
  receive() { return Promise.resolve() }
  micSettings() { return undefined }
  selectedCandidateTypes() { return Promise.resolve([]) }
  connectionSummary() { return '' }
  get hasConnectedPeer() { return false }
}
vi.mock('../../src/voice/VoiceSession', () => ({ VoiceSession: FakeSession }))

interface FakeEl extends EventTarget {
  className: string
  textContent: string
  type: string
  hidden: boolean
  open: boolean
  disabled: boolean
  title: string
  onclick: (() => void) | null
  children: FakeEl[]
  dataset: Record<string, string>
  classList: { toggle: ReturnType<typeof vi.fn>; add: ReturnType<typeof vi.fn>; remove: ReturnType<typeof vi.fn> }
  setAttribute: ReturnType<typeof vi.fn>
  getAttribute: (name: string) => string | null
  append: (...nodes: FakeEl[]) => void
  remove: ReturnType<typeof vi.fn>
  replaceChildren: (...nodes: FakeEl[]) => void
  querySelector: () => FakeEl
}

const open: { dispose(): void }[] = []

function makeFakeEl(): FakeEl {
  const attrs = new Map<string, string>()
  const children: FakeEl[] = []
  return Object.assign(new EventTarget(), {
    className: '',
    textContent: '',
    type: '',
    hidden: false,
    open: false,
    disabled: false,
    title: '',
    onclick: null as (() => void) | null,
    children,
    dataset: {} as Record<string, string>,
    classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() },
    setAttribute: vi.fn((name: string, value: string) => { attrs.set(name, value) }),
    getAttribute: (name: string) => attrs.get(name) ?? null,
    append: (...nodes: FakeEl[]) => { children.push(...nodes) },
    remove: vi.fn(),
    replaceChildren: (...nodes: FakeEl[]) => { children.splice(0, children.length, ...nodes) },
    querySelector: () => makeFakeEl(),
  }) as FakeEl
}

beforeEach(() => {
  made.length = 0
  params.set(voiceOn.def.id, true)
  params.set(audioMuted.def.id, false)
  params.set(masterVolume.def.id, masterVolume.def.default)
})

afterEach(() => {
  for (const vc of open.splice(0)) vc.dispose()
  params.set(voiceOn.def.id, true)
  params.set(audioMuted.def.id, false)
  params.set(masterVolume.def.id, masterVolume.def.default)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

async function setup(options: { listenOnly?: boolean } = {}) {
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('Option', class { constructor(public text = '', public value = '') {} })
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    activeElement: null,
    hidden: false,
    body: makeFakeEl(),
    createElement: () => makeFakeEl(),
  }))
  const unlock = vi.fn(async () => {})
  const { VoiceControl } = await import('../../src/voice/VoiceControl')
  const vc = new VoiceControl({
    switches: { elementVoice: false, listenOnly: options.listenOnly === true, echoCancellation: true, relayOnly: false },
    name: id => `P${id}`,
    otherHumans: () => 1,
    audio: { voiceContext: {} as AudioContext, unlock, attachSpeech: () => undefined },
    send: () => {},
    position: () => undefined,
    muted: () => false,
    mutedIds: () => [],
    setMuted: () => {},
    onMuteChange: () => () => {},
    isHost: () => false,
  })
  open.push(vc)
  vc.attach('alpha')
  vc.update(true)
  const inner = vc as unknown as {
    join: FakeEl
    mic: FakeEl
    soundNotice: FakeEl
    unmuteSound: FakeEl
    status: FakeEl
    roster: FakeEl
  }
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
  const toggleVoice = async () => { inner.join.onclick?.(); await settle() }
  const toggleMic = () => { inner.mic.onclick?.() }
  const tapTurnSoundOn = () => { inner.unmuteSound.onclick?.() }
  return { vc, inner, unlock, toggleVoice, toggleMic, tapTurnSoundOn }
}

describe('Voice tab sound-off notice (#2148)', () => {
  it('stays hidden while voice is off even when Mira sound is muted or master volume is 0', async () => {
    params.set(audioMuted.def.id, true)
    const { inner } = await setup()
    expect(inner.soundNotice.hidden).toBe(true)

    params.set(audioMuted.def.id, false)
    params.set(masterVolume.def.id, 0)
    expect(inner.soundNotice.hidden).toBe(true)

    params.set(audioMuted.def.id, true)
    expect(inner.soundNotice.hidden).toBe(true)
    expect(audioMuted.value).toBe(true)
  })

  it('shows the notice while voice is on and Mira sound is muted, and clears it on Turn sound on without touching the mic', async () => {
    params.set(audioMuted.def.id, true)
    params.set(masterVolume.def.id, 0.45)
    const { inner, unlock, toggleVoice, toggleMic, tapTurnSoundOn } = await setup()

    await toggleVoice()
    // Sound stays muted until the player taps the button.
    expect(audioMuted.value).toBe(true)
    expect(inner.soundNotice.hidden).toBe(false)
    expect(inner.soundNotice.children[0].textContent).toBe('Mira’s sound is off, so you cannot hear anyone.')
    expect(inner.unmuteSound.textContent).toBe('Turn sound on')

    // Mute the player's own microphone first, then turn Mira's sound back on:
    // the player's own microphone must remain untouched.
    toggleMic()
    expect(made[0].state.muted).toBe(true)

    unlock.mockClear()
    tapTurnSoundOn()
    expect(audioMuted.value).toBe(false)
    expect(masterVolume.value).toBe(0.45)
    expect(inner.soundNotice.hidden).toBe(true)
    expect(made[0].state.muted).toBe(true)
    expect(unlock).toHaveBeenCalledTimes(1)
  })

  it('keeps an unmuted microphone open when turning sound on', async () => {
    params.set(audioMuted.def.id, true)
    const { inner, toggleVoice, tapTurnSoundOn } = await setup()

    await toggleVoice()
    expect(made[0].state.muted).toBe(false)
    expect(inner.soundNotice.hidden).toBe(false)

    tapTurnSoundOn()
    expect(audioMuted.value).toBe(false)
    expect(inner.soundNotice.hidden).toBe(true)
    expect(made[0].state.muted).toBe(false)
  })

  it('shows the notice when master volume is 0 and restores default master volume on tap', async () => {
    params.set(masterVolume.def.id, 0)
    const { inner, toggleVoice, tapTurnSoundOn } = await setup()

    await toggleVoice()
    expect(audioMuted.value).toBe(false)
    expect(masterVolume.value).toBe(0)
    expect(inner.soundNotice.hidden).toBe(false)

    tapTurnSoundOn()
    expect(audioMuted.value).toBe(false)
    expect(masterVolume.value).toBe(masterVolume.def.default)
    expect(inner.soundNotice.hidden).toBe(true)
  })

  it('reacts immediately when sound mute or master volume toggles externally while voice is active', async () => {
    const { vc, inner, toggleVoice } = await setup()

    await toggleVoice()
    vc.receive({ type: 'voice-ready', from: 7, enabled: true })
    expect(inner.roster.hidden).toBe(false)
    expect(inner.soundNotice.hidden).toBe(true)

    // Muting externally (e.g. lobby speaker or Settings) shows the notice immediately beside the roster.
    params.set(audioMuted.def.id, true)
    expect(inner.soundNotice.hidden).toBe(false)
    expect(inner.roster.hidden).toBe(false)

    // Unmuting externally clears the notice immediately.
    params.set(audioMuted.def.id, false)
    expect(inner.soundNotice.hidden).toBe(true)

    // Turning voice off while muted hides the notice cleanly.
    params.set(audioMuted.def.id, true)
    expect(inner.soundNotice.hidden).toBe(false)
    await toggleVoice()
    expect(inner.soundNotice.hidden).toBe(true)
  })

  it('also warns and unmutes in listen-only voice mode', async () => {
    params.set(audioMuted.def.id, true)
    const { inner, toggleVoice, tapTurnSoundOn } = await setup({ listenOnly: true })

    await toggleVoice()
    expect(inner.soundNotice.hidden).toBe(false)

    tapTurnSoundOn()
    expect(audioMuted.value).toBe(false)
    expect(inner.soundNotice.hidden).toBe(true)
  })
})
