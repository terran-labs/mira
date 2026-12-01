/**
 * Room voice as a normal control: a Voice card in the sidebar for every player in a room that
 * offers voice, and, while voice is on and the player is driving, one mic chip over the game
 * (Mute / Unmute in one tap). Voice is off until the player turns it on: before that nothing
 * asks for the microphone or makes a connection.
 *
 * The card explains who can hear before the microphone prompt, turns voice on and off, mutes
 * the microphone, picks Nearby (spatial) or Everyone (global), lists who is in voice with a
 * Mute for each (the same per-player mute as chat, on this screen: their speech is silenced at
 * once and the room stops sending it), lets the host turn room voice off, and holds the voice
 * diagnostics.
 */
import './voice.css'
import type { ClientMessage, ServerMessage } from '../../shared/protocol'
import { params } from '../../shared/params'
import { DEFAULT_VOICE_CHANNEL, voiceOn, type VoiceChannel, type VoiceEndReason } from '../../shared/voice'
import type { GameAudio, Position } from '../audio'
import { VoiceSession, type VoiceServerMessage } from './VoiceSession'
import { describeFailure, failureName } from './captureFailure'
import { VoiceReadout } from './VoiceReadout'
import { masterVolume, muted } from '../audio/params'
import type { VoiceSwitches } from './switches'

export type { VoiceSwitches }

/** The card's id in the sidebar (src/ui/inspector/model.ts CARD_ORDER). */
export const VOICE_CARD = 'voice'

function switchLine(s: VoiceSwitches): string {
  return [s.elementVoice && 'voiceout=element', s.listenOnly && 'voicelisten=1', !s.echoCancellation && 'voiceec=0', s.relayOnly && 'voicerelay=1']
    .filter(Boolean).join(', ')
}

export interface VoiceHost {
  switches: VoiceSwitches
  name(id: number): string
  otherHumans(): number
  audio: Pick<GameAudio, 'attachSpeech' | 'voiceContext' | 'unlock'>
  send(message: ClientMessage): void
  position(id: number): Position | undefined
  /** The shared per-player mute (chat's, src/net/chat.ts). */
  muted(id: number): boolean
  mutedIds(): number[]
  setMuted(id: number, muted: boolean): void
  onMuteChange(callback: () => void): () => void
  isHost(): boolean
  /** The sidebar: add the card (once). Absent in tests that only drive the session. */
  addCard?(id: string, title: string, body: HTMLElement, summary: () => string): HTMLElement
  removeCard?(id: string): void
  /** Where the mic chip goes over the game: the shell's bottom stack (bottom-stack.css). */
  overlay?: HTMLElement
  /** The sidebar covers play: the card has the same controls, so the chip steps aside. */
  panelsOpen?(): boolean
}

const endText: Record<VoiceEndReason, string> = {
  off: 'Voice is turned off in this room.',
  full: 'Voice is full in this room. Try again later.',
  unavailable: 'Voice is not available right now.',
  error: 'The voice connection failed. Try again.',
  reset: 'Voice restarted. Turn it on again to rejoin.',
  timeout: 'The voice connection stopped answering. Try again.',
}

type Speaker = NonNullable<ReturnType<GameAudio['attachSpeech']>>

export class VoiceControl {
  private readonly body = document.createElement('div')
  private readonly blurb = document.createElement('p')
  private readonly status = document.createElement('p')
  private readonly join = document.createElement('button')
  private readonly mic = document.createElement('button')
  private readonly channels = document.createElement('div')
  private readonly roster = document.createElement('ul')
  private readonly room = document.createElement('button')
  private readonly chip = document.createElement('button')
  private readonly readout: VoiceReadout
  private session?: VoiceSession
  private channel: VoiceChannel = DEFAULT_VOICE_CHANNEL
  private readonly remoteChannels = new Map<number, VoiceChannel>()
  /** Players in voice, as the room announced them. */
  private readonly members = new Set<number>()
  private readonly speakers = new Map<number, Speaker>()
  private readonly pendingStreams = new Map<number, MediaStream>()
  private connected = false
  private driving = false
  private starting = false
  private epoch = 0
  private message = ''
  private lastKey = ''
  private sentMutes = ''
  private readonly unsubscribe: () => void
  private readonly pageExit = () => this.stop(true, 'page')
  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.code !== 'KeyM') return
    if (!this.live || !this.driving || this.host.switches.listenOnly) return
    const target = event.target as HTMLElement | null
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
    event.preventDefault()
    this.toggleMute()
  }

  constructor(private readonly host: VoiceHost) {
    const { switches } = host
    this.readout = new VoiceReadout(() => host.audio.voiceContext, switches.listenOnly, host.otherHumans, switchLine(switches))
    this.readout.element.querySelector('summary')!.textContent = switches.elementVoice ? 'Voice diagnostics · element' : 'Voice diagnostics'
    this.body.className = 'voice-body'
    this.blurb.className = 'wi-blurb voice-blurb'
    this.blurb.textContent = 'Talk with players in this room. Nearby players hear you louder the closer they are; Everyone reaches the whole room. Voice goes through Mira’s voice server, so other players never see your network address. Nothing is recorded.'
    this.status.className = 'voice-status'
    this.status.setAttribute('aria-live', 'polite')
    const actions = document.createElement('div')
    actions.className = 'wi-actions voice-actions'
    this.join.type = this.mic.type = this.room.type = this.chip.type = 'button'
    actions.append(this.join, this.mic)
    this.channels.className = 'wi-seg voice-channels'
    this.channels.setAttribute('role', 'group')
    this.channels.setAttribute('aria-label', 'Who hears you')
    for (const channel of ['spatial', 'global'] as const) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = channel === 'spatial' ? 'Nearby' : 'Everyone'
      button.dataset.channel = channel
      button.onclick = () => { if (this.live) host.send({ type: 'voice-channel', channel }) }
      this.channels.append(button)
    }
    this.roster.className = 'voice-roster'
    this.roster.setAttribute('aria-label', 'In voice')
    const hostRow = document.createElement('div')
    hostRow.className = 'wi-actions voice-host'
    hostRow.append(this.room)
    this.body.append(this.blurb, actions, this.channels, this.status, this.roster, hostRow, this.readout.element)

    this.join.onclick = () => { if (this.session || this.starting) this.stop(true, 'player'); else void this.start() }
    this.mic.onclick = () => this.toggleMute()
    this.chip.className = 'voice-chip'
    this.chip.hidden = true
    this.chip.onclick = () => this.toggleMute()
    this.room.onclick = () => { if (host.isHost()) params.set(voiceOn.def.id, !voiceOn.value) }

    host.addCard?.(VOICE_CARD, 'Voice', this.body, () => this.summary())
    ;(host.overlay ?? document.body).append(this.chip)
    this.unsubscribe = host.onMuteChange(() => { this.sendMutes(); this.positionSpeakers(); this.render() })
    window.addEventListener('pagehide', this.pageExit)
    window.addEventListener('keydown', this.onKeyDown)
    this.render()
  }

  private get live(): boolean { return this.session?.state.status === 'live' }

  /** The room offers voice and the socket is up. */
  attach(): void {
    this.connected = true
    this.render()
  }

  /** The socket dropped or the room offers no voice: voice ends, the card stays. */
  detach(): void {
    this.connected = false
    this.stop(false, 'disconnected')
  }

  /** Turn voice on: the microphone request starts in this tap's own stack. */
  async start(): Promise<void> {
    // Only in the world: voice ends on leaving it, so a tap before arrival would ask for the mic for nothing.
    if (!this.connected || !voiceOn.value || !this.driving || this.starting || this.session) return
    const epoch = ++this.epoch
    this.starting = true
    this.message = ''
    try {
      const session = this.session = new VoiceSession({
        listenOnly: this.host.switches.listenOnly,
        echoCancellation: this.host.switches.echoCancellation,
        relayOnly: this.host.switches.relayOnly,
        audioContext: this.host.audio.voiceContext,
        send: message => this.host.send(message),
        onRemoteAudio: (id, stream) => this.attachSpeaker(id, stream),
        onState: state => {
          if (this.session !== session) return
          if (state.status === 'error' || (state.status === 'off' && state.ended)) {
            this.message = state.ended ? endText[state.ended] : describeFailure(state.failure ?? 'UnknownError')
            this.readout.setFailure(this.message)
            this.clear()
            // Ended: let go of the session so the player can turn voice on again.
            this.session = undefined
            this.starting = false
            this.epoch++
            this.readout.afterLeave()
            session.dispose()
          }
          this.render()
        },
      })
      this.readout.beforeCapture()
      this.render()
      const enablePromise = session.enable()
      const unlockPromise = this.host.audio.unlock()
      const ok = await enablePromise
      if (epoch !== this.epoch || !ok) return
      this.readout.afterCapture(session)
      this.sentMutes = ''
      this.sendMutes()
      try {
        await unlockPromise
        if (epoch !== this.epoch) return
        if (this.pendingStreams.size) {
          for (const [id, stream] of [...this.pendingStreams]) {
            this.pendingStreams.delete(id)
            if (this.session === session) this.attachSpeaker(id, stream)
          }
        }
      } catch (error) {
        if (epoch !== this.epoch) return
        this.message = `Game audio unavailable (${failureName(error)})`
        this.stop()
      }
    } catch (error) {
      if (epoch !== this.epoch) return
      this.message = describeFailure(failureName(error))
      this.stop()
    } finally {
      if (epoch === this.epoch) { this.starting = false; this.render() }
    }
  }

  receive(msg: ServerMessage): void {
    switch (msg.type) {
      case 'voice-session': case 'voice-answer': case 'voice-offer': case 'voice-drop': case 'voice-ice': case 'voice-end':
        void this.session?.receive(msg as VoiceServerMessage)
        return
      case 'voice-ready':
        if (!this.session) return
        if (msg.enabled) this.members.add(msg.from)
        else { this.members.delete(msg.from); this.remoteChannels.delete(msg.from) }
        this.render()
        return
      case 'voice-channel':
        if (!this.session) return
        if (msg.from === this.self) this.channel = msg.channel
        else if (this.members.has(msg.from)) this.remoteChannels.set(msg.from, msg.channel)
        this.positionSpeakers()
        this.render()
        return
    }
  }

  /** Per frame: speech follows vehicles; voice ends on leaving play or when the room turns it off. */
  update(driving: boolean): void {
    if ((!driving || !voiceOn.value) && (this.session || this.starting)) {
      this.stop(true, driving ? 'room off' : 'not driving')
      if (!driving) this.message = 'Voice turned off when you left the world.'
    }
    this.driving = driving
    this.readout.frame(driving, this.live)
    this.positionSpeakers()
    const key = `${this.host.isHost()}|${voiceOn.value}|${driving}|${this.host.panelsOpen?.() === true}`
    if (key !== this.lastKey) this.render()
  }

  /** The player's own id, so the channel echo can be told apart from others'. */
  setSelf(id: number): void { this.self = id }
  private self = 0

  /** Refresh the voice roster when a remote player's profile name changes. */
  refreshRoster(): void {
    if (this.session) this.render()
  }

  private toggleMute(): void {
    const s = this.session
    if (!s || s.state.status !== 'live' || this.host.switches.listenOnly) return
    s.setMuted(!s.state.muted)
  }

  private sendMutes(): void {
    if (!this.session) return
    const ids = this.host.mutedIds().sort((a, b) => a - b)
    const key = ids.join(',')
    if (key === this.sentMutes) return
    this.sentMutes = key
    this.host.send({ type: 'voice-mutes', ids })
  }

  private attachSpeaker(id: number, stream: MediaStream | null): void {
    this.speakers.get(id)?.dispose()
    this.speakers.delete(id)
    if (!stream) { this.pendingStreams.delete(id); this.render(); return }
    const speaker = this.host.switches.elementVoice ? this.elementSpeaker(id, stream) : this.host.audio.attachSpeech(stream)
    if (speaker) { this.pendingStreams.delete(id); this.speakers.set(id, speaker) }
    else this.pendingStreams.set(id, stream)
    this.positionSpeakers()
    this.render()
  }

  private positionSpeakers(): void {
    for (const [id, speaker] of this.speakers) speaker.position(this.host.position(id), this.remoteChannels.get(id), this.host.muted(id))
  }

  /** The comparison route (?voiceout=element) plays the received stream at a fixed level. */
  private elementSpeaker(id: number, stream: MediaStream): Speaker {
    const element = new Audio()
    const position = () => {
      const silent = this.host.muted(id) || muted.value || masterVolume.value === 0
      if (element.muted !== silent) element.muted = silent
      const volume = Math.min(1, Math.max(0, masterVolume.value))
      if (element.volume !== volume) element.volume = volume
    }
    position()
    element.srcObject = stream
    void element.play().catch(() => {})
    return { position, dispose() { element.pause(); element.srcObject = null } }
  }

  private summary(): string {
    const s = this.session?.state
    if (!this.connected) return ''
    if (!voiceOn.value) return 'Off in this room'
    if (s?.status !== 'live') return 'Off'
    const others = this.members.size
    const who = others ? ` · ${others} other${others === 1 ? '' : 's'}` : ''
    if (this.host.switches.listenOnly) return `Listening${who}`
    return (s.muted ? 'Mic muted' : 'On') + who
  }

  private render(): void {
    this.lastKey = `${this.host.isHost()}|${voiceOn.value}|${this.driving}|${this.host.panelsOpen?.() === true}`
    const s = this.session?.state
    const live = s?.status === 'live'
    const listen = this.host.switches.listenOnly
    const allowed = voiceOn.value
    setText(this.join, live || this.starting ? 'Turn voice off' : listen ? 'Listen to voice' : 'Turn voice on')
    this.join.disabled = !this.connected || (!live && (!allowed || !this.driving))
    this.join.classList.toggle('is-on', live)
    this.join.setAttribute('aria-pressed', String(live))
    this.mic.hidden = !live || listen
    setText(this.mic, s?.muted ? 'Unmute mic' : 'Mute mic')
    this.mic.title = s?.muted ? 'Unmute mic (M)' : 'Mute mic (M)'
    this.mic.setAttribute('aria-pressed', String(!!s?.muted))
    this.channels.hidden = !live || listen
    for (const button of this.channels.querySelectorAll('button')) {
      const on = button.dataset.channel === this.channel
      button.classList.toggle('is-on', on)
      button.setAttribute('aria-pressed', String(on))
    }
    let line = this.message
    if (!this.connected) line = 'Voice is available once you are in a room.'
    else if (!allowed && !live) line = 'The host has turned voice off in this room.'
    else if (!this.driving && !live && !this.starting) line = this.message || 'Voice is available once you are in the world.'
    else if (this.starting && s?.status === 'requesting') line = 'Asking for the microphone…'
    else if (live && !line) line = this.members.size ? '' : 'Nobody else is in voice yet.'
    setText(this.status, line)
    this.status.hidden = !line
    this.renderRoster(live)
    this.room.hidden = !this.host.isHost() || !this.connected
    setText(this.room, allowed ? 'Turn voice off for this room' : 'Allow voice in this room')
    // The chip: one tap (or M) to mute while driving, only while voice is on.
    const chipShown = live && this.driving && !listen && this.host.panelsOpen?.() !== true
    this.chip.hidden = !chipShown
    if (chipShown) {
      setText(this.chip, s!.muted ? 'Mic muted · M' : s!.speaking ? 'Speaking · M' : 'Mic on · M')
      this.chip.setAttribute('aria-label', s!.muted ? 'Microphone muted. Unmute (M)' : 'Microphone on. Mute (M)')
      this.chip.dataset.state = s!.muted ? 'muted' : s!.speaking ? 'speaking' : 'on'
    }
  }

  private renderRoster(live: boolean): void {
    const ids = live ? [...this.members].sort((a, b) => a - b) : []
    const key = ids.map(id => `${id}:${this.host.name(id)}:${this.host.muted(id)}:${this.remoteChannels.get(id) ?? ''}:${this.speakers.has(id)}`).join('|')
    if (this.roster.dataset.key === key) return
    this.roster.dataset.key = key
    this.roster.hidden = !ids.length
    this.roster.replaceChildren(...ids.map(id => {
      const row = document.createElement('li')
      const name = document.createElement('span')
      name.className = 'voice-name'
      name.textContent = this.host.name(id)
      const where = document.createElement('span')
      where.className = 'voice-where'
      const isMuted = this.host.muted(id)
      where.textContent = isMuted ? 'Muted' : this.remoteChannels.get(id) === 'global' ? 'Everyone' : 'Nearby'
      const mute = document.createElement('button')
      mute.type = 'button'
      mute.textContent = isMuted ? 'Unmute' : 'Mute'
      mute.setAttribute('aria-label', `${isMuted ? 'Unmute' : 'Mute'} ${this.host.name(id)} (voice and chat, on this screen)`)
      mute.onclick = () => this.host.setMuted(id, !isMuted)
      row.append(name, where, mute)
      return row
    }))
  }

  /** Leave voice. `notify` false when the socket is already gone. */
  /** Why voice last stopped, for diagnostics (no private data). */
  lastStop = ''

  stop(notify = true, why = 'other'): void {
    if (this.session || this.starting) this.lastStop = why
    const had = !!this.session || this.starting
    this.epoch++
    this.starting = false
    const session = this.session
    this.session = undefined
    if (!notify && had && !this.message) this.message = endText.reset
    if (session) session.dispose()
    if (had) this.readout.afterLeave()
    this.clear()
    this.render()
  }

  private clear(): void {
    this.members.clear()
    this.remoteChannels.clear()
    this.pendingStreams.clear()
    this.channel = DEFAULT_VOICE_CHANNEL
    for (const speaker of this.speakers.values()) speaker.dispose()
    this.speakers.clear()
  }

  dispose(): void {
    this.connected = false
    this.unsubscribe()
    window.removeEventListener('pagehide', this.pageExit)
    window.removeEventListener('keydown', this.onKeyDown)
    this.stop()
    this.readout.dispose()
    this.chip.remove()
    this.host.removeCard?.(VOICE_CARD)
  }
}

function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text
}
