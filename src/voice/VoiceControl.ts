/**
 * Room voice as a normal control: a Voice tab inside the Chat card for every player in a room
 * that offers voice, and, while voice is on and the player is driving, one mic chip over the
 * game (Mute / Unmute in one tap). Voice is off until the player turns it on: before that
 * nothing asks for the microphone or makes a connection.
 *
 * The tab explains who can hear before the microphone prompt, turns voice on and off, mutes
 * the microphone, picks Nearby (spatial) or Everyone (global), lists who is in voice with a
 * Mute for each (the same per-player mute as chat, on this screen: their speech is silenced at
 * once and the room stops sending it), lets the host turn room voice off, and holds the voice
 * diagnostics.
 */
import './voice.css'
import type { ClientMessage, ServerMessage } from '../../shared/protocol'
import { params, voiceDuckHold } from '../../shared/params'
import { DEFAULT_VOICE_CHANNEL, voiceOn, type VoiceChannel, type VoiceEndReason, VOICE_RENEW_COVER_MS, VOICE_RENEW_HARD_BYTES, VOICE_RENEW_MIN_AGE_MS, VOICE_RENEW_SOFT_BYTES, VOICE_ROSTER_GRACE_MS } from '../../shared/voice'
import { voiceRange } from '../../shared/params'
import { VOICE_REPEAT_MS, voiceReach } from '../../shared/voice'
import type { GameAudio, Position } from '../audio'
import { VoiceSession, type VoiceServerMessage } from './VoiceSession'
import { describeFailure, failureName } from './captureFailure'
import { VoiceReadout } from './VoiceReadout'
import { masterVolume, muted } from '../audio/params'
import type { VoiceSwitches } from './switches'
import { localStore } from '../core/safeStorage'

export type { VoiceSwitches }

function switchLine(s: VoiceSwitches): string {
  return [s.elementVoice && 'voiceout=element', s.listenOnly && 'voicelisten=1', !s.echoCancellation && 'voiceec=0', s.relayOnly && 'voicerelay=1', s.dtx === false && 'voicedtx=0']
    .filter(Boolean).join(', ')
}

export interface VoiceHost {
  switches: VoiceSwitches
  name(id: number): string
  otherHumans(): number
  audio: Pick<GameAudio, 'attachSpeech' | 'voiceContext' | 'unlock'> & Partial<Pick<GameAudio, 'onLoadingAudioChange' | 'setSpeechPresence'>>
  send(message: ClientMessage): void
  position(id: number): Position | undefined
  /** Metres from the camera, where the player listens, to their own vehicle (#856). */
  listenerReach?(): number
  /** The shared per-player mute (chat's, src/net/chat.ts). */
  muted(id: number): boolean
  mutedIds(): number[]
  setMuted(id: number, muted: boolean): void
  onMuteChange(callback: () => void): () => void
  isHost(): boolean
  /** The sidebar: mount inside the Chat card's Voice tab (once). Absent in tests that only drive the session. */
  mountVoice?(body: HTMLElement, summary: () => string): (() => void) | void
  unmountVoice?(): void
  /** Where the mic chip goes over the game: the shell's bottom stack (bottom-stack.css). */
  overlay?: HTMLElement
  /** The sidebar covers play: the card has the same controls, so the chip steps aside. */
  panelsOpen?(): boolean
  /** The player's own pause holds: the panels are out of sight, whatever panelsOpen says. */
  paused?(): boolean
  /** True while the player is typing in Chat or another text input. */
  isTyping?(): boolean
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

// The microphone picker and level meter (#855). The chosen microphone's id is remembered on this
// device only; ids and names never leave it.
const MIC_KEY = 'mira.voice.mic'
/** Ids under which Chrome lists the system's own choice again, beside the microphone it stands for. */
const SYSTEM_CHOICE = new Set(['default', 'communications'])
/** RMS that fills the meter: ordinary speech into a built-in microphone lands around half. */
const METER_FULL_RMS = 0.2
const METER_STEPS = 20
function rememberedMic(): string | undefined {
  try { return localStore()?.getItem(MIC_KEY) || undefined } catch { return undefined }
}

// Who is talking (#852), measured on this device from the speech it plays. Nothing is sent.
/** Milliseconds between level reads. */
const SPEAKING_POLL_MS = 80
/** Mean square at or above which a heard voice counts as speech (0.02 RMS). */
const SPEAKING_LEVEL = 0.02 * 0.02
/** A speaker stays marked this long after the last loud read, so pauses between words do not flicker. */
const SPEAKING_HOLD_MS = 350
// The dip under speech (#854) holds longer than the mark, on its own timer (audio.voiceDuckHold):
// at the mark's 350 ms the motor surged back in the gaps between phrases ("Okay ... take the next
// left"), which a listening pass heard as pumping. The default covers those gaps and still lets
// the game breathe after a sentence ends.
const dipHoldMs = () => (Number.isFinite(voiceDuckHold.value) ? Math.max(0, voiceDuckHold.value) : voiceDuckHold.def.default)

// Coming back by itself (#853). Once the player has turned voice on, a dropped socket, a failed
// connection or a spell outside the world no longer ends that choice: voice starts again through
// the ordinary start path when the same room and the world are back. The choice ends when the
// player turns voice off, the host turns room voice off, the room is full or has no voice, the
// browser refuses the microphone, or the player arrives in a different room (other people).
/** Room endings worth another try; the rest are answers, not accidents. */
const RETRY_ENDS: ReadonlySet<VoiceEndReason> = new Set(['error', 'reset', 'timeout'])
/** Session failures worth another try: the connection, not the microphone permission. */
const RETRY_FAILURES: ReadonlySet<string> = new Set(['Connection failed', 'Negotiation failed', 'Track ended'])
/** Wait this long after a failure before trying again, times the attempt number. */
const RETRY_DELAY_MS = 1_500
/** Tries in a row before giving up; a session that stayed live this long starts the count again. */
const RETRY_LIMIT = 4
const RETRY_RESET_MS = 20_000
/** The chip beside the game: what it shows, and what a screen reader says. The M key stands in neither: voice.css and aria-keyshortcuts add it (#1160). */
const CHIP = {
  away: ['Voice reconnecting', 'Voice reconnecting. The microphone is off'],
  connecting: ['Voice connecting', 'Voice connecting. Mute'],
  muted: ['Mic muted', 'Microphone muted. Unmute'],
  speaking: ['Speaking', 'Microphone on. Mute'],
  on: ['Mic on', 'Microphone on. Mute'],
} as const

// The player's own pause keeps voice (#966), but it stops the game loop that drives this control.
/** With no frame for this long the loop is taken as stopped, and the control drives itself. */
const LOOP_STOPPED_MS = 250
/** How often it then does: often enough for the talking marks. */
const SELF_STEP_MS = 100

export class VoiceControl {
  private readonly body = document.createElement('div')
  private readonly blurb = document.createElement('p')
  private readonly soundNotice = document.createElement('div')
  private readonly unmuteSound = document.createElement('button')
  private readonly status = document.createElement('p')
  private readonly join = document.createElement('button')
  private readonly mic = document.createElement('button')
  private readonly channels = document.createElement('div')
  private readonly channelButtons: HTMLButtonElement[] = []
  private readonly roster = document.createElement('ul')
  private readonly inputRow = document.createElement('div')
  private readonly inputPick = document.createElement('select')
  private readonly meter = document.createElement('progress')
  private inputsKey = ''
  private inputCount = 0
  private meterShown = -1
  private readonly onDevices = () => { void this.refreshInputs() }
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
  /** Players this listener can hear speaking right now. */
  private readonly talking = new Set<number>()
  private readonly lastSpeech = new Map<number, number>()
  /** Until when each heard speaker keeps the game dipped (audio.voiceDuckHold past their last loud read). */
  private readonly dipUntil = new Map<number, number>()
  private nextLevels = 0
  /** Roster rows by player, so a speaking mark toggles a class without rebuilding the list. */
  private readonly rows = new Map<number, HTMLElement>()
  private connected = false
  private driving = false
  private starting = false
  /** The player turned voice on in this room and has not turned it off (#853). */
  private wanted = false
  // What a return keeps (#853): the player's mute and their channel. A return must never open a
  // microphone the player had muted, nor move them off the channel they chose. Both start afresh
  // when the player turns voice on themselves.
  private keptMute = false
  private keptChannel: VoiceChannel = DEFAULT_VOICE_CHANNEL
  private wantedRoom = ''
  /** The room the socket is in now, as the welcome named it. */
  private roomName = ''
  private retries = 0
  private retryAt = 0
  /** When voice was last really on, the room's answer included. Infinity while a session is still on its way there. */
  private liveSince = Infinity
  private epoch = 0
  private message = ''
  private lastKey = -1
  private lastRosterKey: string | null = null
  /** The mutes the room last heard on this session, null to say them again whatever they are. */
  private sentMutes: string | null = ''
  /** This session has told the room of a mute: until then there is none to lift. */
  private toldMutes = false
  /** When to repeat the range and the mutes (VOICE_REPEAT_MS). */
  private repeatAt = 0
  /** The voice range the room last heard from this listener, and when it may hear the next (#856). */
  private sentRange = NaN
  private rangeAt = 0
  private readonly onVoiceChange?: () => void
  private readonly unsubscribe: () => void
  private readonly unwatchAudio: () => void
  private readonly pageExit = () => this.stop(true, 'page')
  /**
   * The page is hidden: another tab, another app, or a locked phone. The player cannot hear the
   * room then (the game's sound stops with the page), so their microphone must not send. It is
   * muted under this flag, apart from the player's own mute (`keptMute`), which is what comes
   * back when the page does. The game loop does not run while hidden, hence a listener.
   */
  private away = false
  private readonly onVisibility = () => {
    const away = document.hidden === true
    if (away === this.away) return
    this.away = away
    this.applyMute()
  }
  /** The mute the session should have now: the player's own, or the hidden page's. */
  private get wantMute(): boolean { return this.keptMute || this.away }
  /** What the room was last told of this session's microphone (#966); undefined until it is told. */
  private micTold?: boolean
  private tellMic(): void {
    const session = this.session
    if (!session || session.state.status !== 'live' || this.host.switches.listenOnly) return
    const open = !session.state.muted
    if (open === this.micTold) return
    this.micTold = open
    this.host.send({ type: 'voice-mic', open })
  }
  private applyMute(): void {
    const session = this.session
    if (!session || session.state.status !== 'live' || this.host.switches.listenOnly) return
    if (session.state.muted !== this.wantMute) session.setMuted(this.wantMute)
  }
  private readonly onKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    if (event.code !== 'KeyM') return
    if (!this.live || !this.driving || this.host.switches.listenOnly) return
    if (this.host.isTyping?.() || isEditableElement(event.target) || isEditableElement(document.activeElement)) return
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
    this.soundNotice.className = 'voice-sound-notice'
    this.soundNotice.setAttribute('role', 'status')
    this.soundNotice.setAttribute('aria-live', 'polite')
    this.soundNotice.hidden = true
    const soundNoticeText = document.createElement('span')
    soundNoticeText.className = 'voice-sound-notice-text'
    soundNoticeText.textContent = 'Mira’s sound is off, so you cannot hear anyone.'
    this.unmuteSound.type = 'button'
    this.unmuteSound.className = 'voice-sound-unmute'
    this.unmuteSound.textContent = 'Turn sound on'
    this.unmuteSound.onclick = () => this.turnSoundOn()
    this.soundNotice.append(soundNoticeText, this.unmuteSound)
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
      this.channelButtons.push(button)
      this.channels.append(button)
    }
    this.inputRow.className = 'voice-input'
    const inputLabel = document.createElement('span')
    inputLabel.textContent = 'Microphone' // names the level meter too, when there is nothing to pick
    this.inputPick.setAttribute('aria-label', 'Microphone')
    this.inputPick.onchange = () => { void this.chooseInput(this.inputPick.value) }
    this.meter.className = 'voice-meter'
    this.meter.max = 1
    this.meter.value = 0
    this.meter.setAttribute('aria-label', 'Microphone level')
    this.inputRow.append(inputLabel, this.inputPick, this.meter)
    this.roster.className = 'voice-roster'
    this.roster.setAttribute('aria-label', 'In voice')
    const hostRow = document.createElement('div')
    hostRow.className = 'wi-actions voice-host'
    hostRow.append(this.room)
    this.body.append(this.blurb, actions, this.channels, this.inputRow, this.soundNotice, this.status, this.roster, hostRow, this.readout.element)

    this.join.onclick = () => {
      if (this.session || this.starting || this.wanted) { this.wanted = false; this.message = ''; this.stop(true, 'player') }
      else void this.start()
    }
    this.mic.onclick = () => this.toggleMute()
    this.chip.className = 'voice-chip'
    this.chip.setAttribute('aria-keyshortcuts', 'M')
    this.chip.hidden = true
    this.chip.onclick = () => this.toggleMute()
    this.room.onclick = () => { if (host.isHost()) params.set(voiceOn.def.id, !voiceOn.value) }

    this.onVoiceChange = host.mountVoice?.(this.body, () => this.summary()) ?? undefined
    ;(host.overlay ?? document.body).append(this.chip)
    this.unsubscribe = host.onMuteChange(() => { this.sendMutes(); this.positionSpeakers(); this.render() })
    this.unwatchAudio = params.onChange(id => { if (id === muted.def.id || id === masterVolume.def.id) this.render() })
    window.addEventListener('pagehide', this.pageExit)
    window.addEventListener('keydown', this.onKeyDown)
    // A headset plugged in or pulled out while voice is on updates the list.
    globalThis.navigator?.mediaDevices?.addEventListener?.('devicechange', this.onDevices)
    document.addEventListener('visibilitychange', this.onVisibility)
    this.away = document.hidden === true
    this.render()
  }

  /** What the controls show that no message announces: a change in it draws them again. */
  private get lookKey(): number {
    return (this.host.isHost() ? 1 : 0) | (voiceOn.value ? 2 : 0) | (this.driving ? 4 : 0) | (this.panelsShown ? 8 : 0) | (this.host.paused?.() === true ? 16 : 0) | (this.soundOff ? 32 : 0)
  }
  /** True while Mira's own sound is silenced (matches GameAudio.silenced in src/audio/index.ts). */
  private get soundOff(): boolean { return muted.value || !(masterVolume.value > 0) }
  /** Switch Mira's sound back on without touching the player's own microphone (#2148). */
  private turnSoundOn(): void {
    if (muted.value) params.set(muted.def.id, false)
    if (!(masterVolume.value > 0)) params.set(masterVolume.def.id, masterVolume.def.default)
    void this.host.audio.unlock().catch(() => {})
    this.render()
  }
  /** The Voice tab can be seen, so the chip steps aside. A pause hides the panels, open or not, and keeps the chip. */
  private get panelsShown(): boolean { return this.host.panelsOpen?.() === true && this.host.paused?.() !== true }
  private get live(): boolean { return this.session?.state.status === 'live' }

  /** The room offers voice and the socket is up. A different room ends the wish to be in voice: other people are there. */
  attach(room = ''): void {
    this.roomName = room
    if (this.wanted && room !== this.wantedRoom) { this.wanted = false; this.message = '' }
    this.connected = true
    this.retries = 0
    this.retryAt = 0
    this.render()
  }

  /** The socket dropped or the room offers no voice: voice ends, the card stays. */
  detach(): void {
    this.connected = false
    this.stop(false, 'disconnected')
  }

  /** Turn voice on: the microphone request starts in this tap's own stack. Also the path back in after a drop. */
  async start(): Promise<void> {
    // Only in the world: voice ends on leaving it, so a tap before arrival would ask for the mic for nothing.
    if (!this.connected || !voiceOn.value || !this.driving || this.starting || this.session) return
    const epoch = ++this.epoch
    this.starting = true
    this.liveSince = Infinity
    this.micTold = undefined
    this.ticker ??= setInterval(this.tick, SELF_STEP_MS)
    this.message = ''
    // A return (the choice is still standing) keeps the mute and the channel; a fresh tap does not.
    const returning = this.wanted
    if (!returning) { this.keptMute = false; this.keptChannel = DEFAULT_VOICE_CHANNEL }
    try {
      const session = this.session = new VoiceSession({
        muted: this.wantMute,
        listenOnly: this.host.switches.listenOnly,
        inputId: rememberedMic(),
        echoCancellation: this.host.switches.echoCancellation,
        relayOnly: this.host.switches.relayOnly,
        dtx: this.host.switches.dtx,
        audioContext: this.host.audio.voiceContext,
        send: message => this.host.send(message),
        onRemoteAudio: (id, stream) => this.attachSpeaker(id, stream),
        onState: state => {
          if (this.session !== session) return
          if (state.status === 'error' || (state.status === 'off' && state.ended)) {
            this.renewing = false
            const again = this.wanted && (state.ended ? RETRY_ENDS.has(state.ended) : RETRY_FAILURES.has(state.failure ?? ''))
            this.message = again ? 'Voice dropped. Reconnecting…' : state.ended ? endText[state.ended] : describeFailure(state.failure ?? 'UnknownError')
            if (again) this.retryAt = performance.now() + RETRY_DELAY_MS
            else this.wanted = false
            this.readout.setFailure(this.message)
            this.clear()
            // Ended: let go of the session so the player can turn voice on again.
            this.session = undefined
            this.starting = false
            this.epoch++
            this.readout.afterLeave()
            session.dispose()
          }
          // The first word waits for the join to be sent (below): the room ignores one before it.
          if (this.micTold !== undefined) this.tellMic()
          // A renewal is over once the room has answered the new session, not before (#977).
          if (state.status === 'live' && !state.waiting) {
            if (this.liveSince === Infinity) this.liveSince = performance.now()
            this.endRenewal()
          }
          this.render()
        },
      })
      this.readout.beforeCapture()
      this.render()
      const enablePromise = session.enable()
      const unlockPromise = this.host.audio.unlock()
      // Attach a noop rejection handler so an early return (mic denied or stopped) never leaks unhandledrejection.
      void unlockPromise.catch(() => {})
      const ok = await enablePromise
      if (epoch !== this.epoch || !ok) return
      this.readout.afterCapture(session)
      this.inputsKey = ''
      void this.refreshInputs()
      this.wanted = true
      this.wantedRoom = this.roomName
      // The page may have been hidden, or come back, while the session was connecting: settle the
      // microphone now, or it would be open on a hidden page (or stay shut on a visible one).
      this.applyMute()
      this.tellMic()
      this.sentMutes = ''
      this.toldMutes = false
      this.repeatAt = performance.now() + VOICE_REPEAT_MS
      this.sendMutes()
      // The room starts everyone on the default channel: ask for the one the player had.
      if (returning && this.keptChannel !== DEFAULT_VOICE_CHANNEL && !this.host.switches.listenOnly) this.host.send({ type: 'voice-channel', channel: this.keptChannel })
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
        this.wanted = false
        this.stop()
      }
    } catch (error) {
      if (epoch !== this.epoch) return
      this.message = describeFailure(failureName(error))
      this.wanted = false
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
        if (msg.enabled) {
          // Back within the grace (their connection renewed): they never left the list. The room
          // starts them on the default channel again until they say otherwise.
          if (this.leaving.delete(msg.from)) this.remoteChannels.delete(msg.from)
          this.members.add(msg.from)
        } else if (this.members.has(msg.from)) {
          this.leaving.set(msg.from, performance.now() + VOICE_ROSTER_GRACE_MS)
          this.pendingStreams.delete(msg.from)
          // Only the row lingers: from this moment they are not marked as speaking anywhere.
          if (this.talking.has(msg.from)) this.setTalking(msg.from, false)
          return
        }
        this.render()
        return
      case 'voice-channel':
        if (!this.session) return
        if (msg.from === this.self) this.channel = this.keptChannel = msg.channel
        else if (this.members.has(msg.from)) this.remoteChannels.set(msg.from, msg.channel)
        this.positionSpeakers()
        this.render()
        return
    }
  }

  private lastFrame = 0
  private ticker?: ReturnType<typeof setInterval>
  /**
   * While voice is on or wanted, stand in for the game loop whenever it is stopped, so the marks,
   * the return after a drop and the renewal all work through a pause. Not on a hidden page.
   */
  private readonly tick = () => {
    if (!this.session && !this.starting && !this.wanted) { clearInterval(this.ticker); this.ticker = undefined; return }
    if (this.away || performance.now() - this.lastFrame < LOOP_STOPPED_MS) return
    this.step(this.driving)
  }

  /** Per frame, from the game loop. */
  update(driving: boolean): void {
    this.lastFrame = performance.now()
    this.step(driving)
    this.readout.frame(driving, this.live)
  }

  /** Speech follows vehicles; voice ends on leaving play or when the room turns it off. */
  private step(driving: boolean): void {
    if ((!driving || !voiceOn.value) && (this.session || this.starting)) {
      this.stop(true, driving ? 'room off' : 'not driving')
      // The host's switch ends the choice; a spell outside the world only pauses it.
      if (driving) this.wanted = false
      else this.message = this.wanted ? 'Voice is paused outside the world and returns with you.' : 'Voice turned off when you left the world.'
    }
    // The host turning room voice off ends the choice even while it is only waiting.
    if (this.wanted && !voiceOn.value) { this.wanted = false; this.render() }
    if (driving && !this.driving) { this.retries = 0; this.retryAt = 0 }
    this.driving = driving
    this.rejoin(performance.now())
    this.renew(performance.now())
    this.sweepLeaving(performance.now())
    this.showLevel()
    this.positionSpeakers()
    this.readLevels(performance.now())
    if (this.lookKey !== this.lastKey) this.render()
    this.repeat(performance.now())
    this.sendRange(performance.now())
  }

  /**
   * Tell the room how far from their own vehicle this listener hears Nearby speakers, so it stops
   * sending the ones beyond (#856). Only to a room that said it takes the message, on a change,
   * at most once a second while the slider or the camera moves.
   */
  private sendRange(now: number): void {
    const session = this.session
    if (!session || session.state.status !== 'live' || !session.earshot) { this.sentRange = NaN; return }
    const metres = voiceReach(voiceRange.value, this.host.listenerReach?.() ?? 0)
    if (metres === this.sentRange || !Number.isFinite(metres) || now < this.rangeAt) return
    this.sentRange = metres
    this.rangeAt = now + 1_000
    this.host.send({ type: 'voice-range', m: metres })
  }

  /** The room drops what comes too fast. Say the range and the mutes again now and then: a repeat costs it nothing. */
  private repeat(now: number): void {
    if (now < this.repeatAt || !this.live) return
    this.repeatAt = now + VOICE_REPEAT_MS
    this.sentRange = NaN
    if (this.toldMutes) { this.sentMutes = null; this.sendMutes() }
  }

  /**
   * A connection that has grown towards the room's limit is replaced by a fresh one before the
   * room would refuse it and end voice (#937, shared/voice.ts). It goes through the same path as
   * any return (#853), so the mute and the channel carry over. Past the soft mark it waits for a
   * moment when nobody is heard speaking; past the hard mark it does not wait.
   */
  private renew(now: number): void {
    // A renewal that never came back live must not leave the control frozen on a stale picture.
    if (this.renewing && now - this.renewingSince > VOICE_RENEW_COVER_MS) this.endRenewal()
    const session = this.session
    if (!session || !this.live || !this.wanted || this.renewing || now - this.liveSince < VOICE_RENEW_MIN_AGE_MS) return
    const bytes = session.answerBytes
    if (!(bytes >= VOICE_RENEW_SOFT_BYTES)) return
    // Below the hard mark, wait until nobody is heard and this player is not speaking either.
    const speaking = this.anySpeaking || (session.state.speaking && !session.state.muted)
    // Nor while a microphone just picked is still opening (#855): the new session would open the one before.
    if (bytes < VOICE_RENEW_HARD_BYTES && (speaking || this.choosingIn === session)) return
    this.renewals++
    // The words to hold: nobody may have read them yet, and a card opened during the renewal does.
    this.shownSummary = this.currentSummary()
    this.renewing = true
    this.renewingSince = now
    this.stop(true, 'renew')
    this.retryAt = 0
  }
  /** Players who left voice, and when each drops out of the list if they have not come back (VOICE_ROSTER_GRACE_MS). */
  private readonly leaving = new Map<number, number>()
  private sweepLeaving(now: number): void {
    if (this.leaving.size === 0) return
    let changed = false
    for (const [id, at] of this.leaving) {
      if (now < at) continue
      this.leaving.delete(id)
      this.members.delete(id)
      this.remoteChannels.delete(id)
      changed = true
    }
    if (changed) this.render()
  }
  /** Sessions replaced for size since the page loaded, for diagnostics. */
  renewals = 0
  /**
   * True from a renewal's stop until its new session is live (or fails, or the cover time runs
   * out). While it is true the control keeps showing what it showed: voice stays "on", the mute
   * button and the list stay as they were, and nothing announces a leave. The start that follows
   * is not counted as a retry of a failed connection.
   */
  private renewing = false
  private renewingSince = 0
  private endRenewal(): void {
    if (!this.renewing) return
    this.renewing = false
    // A mute tapped during the renewal holds on the new session.
    this.applyMute()
    this.render()
  }

  /** Start again when the player's choice stands and the room and world are back; a few tries, then stop asking. */
  private rejoin(now: number): void {
    if (this.live && this.retries && now - this.liveSince > RETRY_RESET_MS) this.retries = 0
    if (!this.wanted || this.session || this.starting || !this.connected || !this.driving || !voiceOn.value || now < this.retryAt) return
    // The start that follows a renewal is not a retry of a failed connection: it is not counted.
    if (!this.renewing) {
      if (++this.retries > RETRY_LIMIT) {
        this.wanted = false
        this.message = 'Voice could not reconnect. Turn it on again to retry.'
        this.render()
        return
      }
      this.retryAt = now + RETRY_DELAY_MS * this.retries
    }
    void this.start()
  }

  /** The player's own id, so the channel echo can be told apart from others'. */
  setSelf(id: number): void { this.self = id }
  private self = 0

  /** Refresh the voice roster when a remote player's profile name changes. */
  refreshRoster(): void {
    if (this.session) this.render()
  }

  /** The meter follows the microphone while the Voice tab can be seen; in steps, so quiet frames write nothing. */
  private showLevel(): void {
    const live = this.live && !this.host.switches.listenOnly && this.host.panelsOpen?.() !== false
    const rms = live ? this.session!.level : 0
    // No reading while the game's sound is off (#980): a flat meter would look like a dead microphone.
    if (this.meter.hidden !== (rms === undefined)) this.meter.hidden = rms === undefined
    if (rms === undefined) return
    const shown = Math.round(Math.min(1, rms / METER_FULL_RMS) * METER_STEPS) / METER_STEPS
    if (shown === this.meterShown) return
    this.meterShown = shown
    this.meter.value = shown
  }

  /** Fill the picker with the microphones the browser offers; it shows only when there is a choice. */
  private async refreshInputs(): Promise<void> {
    const session = this.session
    if (!session || session.state.status !== 'live' || this.host.switches.listenOnly) return
    const inputs = await session.inputs()
    if (this.session !== session) return
    const current = session.inputId
    const key = `${inputs.map(input => `${input.id}:${input.label}`).join('|')}>${current ?? ''}`
    if (key === this.inputsKey) return
    this.inputsKey = key
    // One microphone listed twice is no choice: count the microphones, not the entries.
    this.inputCount = inputs.filter(input => !SYSTEM_CHOICE.has(input.id)).length
    this.inputPick.replaceChildren(...inputs.map((input, i) => new Option(input.label || `Microphone ${i + 1}`, input.id, false, input.id === current)))
    this.render()
  }

  /** The microphone picked last, and the session a switch is under way in. */
  private pickedInput = ''
  private choosingIn?: VoiceSession
  /**
   * Switch to the microphone picked last. A session switches one at a time, so one picked while
   * another is still opening waits for that to settle, instead of being refused and shown as a fault.
   */
  private async chooseInput(id: string): Promise<void> {
    const session = this.session
    if (!session || !id) return
    this.pickedInput = id
    if (this.choosingIn === session || id === session.inputId) return
    this.choosingIn = session
    let ok = true
    try {
      for (let next = id; ; next = this.pickedInput) {
        // Picked back to the one in use while another was opening: nothing to do, and nothing failed.
        ok = next === session.inputId || await session.setInput(next)
        if (this.session !== session) return
        if (ok) try { localStore()?.setItem(MIC_KEY, next) } catch { /* private mode: the choice lasts for this visit */ }
        if (next === this.pickedInput) break
      }
    } finally {
      if (this.choosingIn === session) this.choosingIn = undefined
    }
    this.message = ok ? '' : 'That microphone could not be opened. Still using the one before.'
    this.inputsKey = ''
    await this.refreshInputs()
    this.render()
  }

  /** True while this listener hears that player speaking. A muted or out-of-range player never is. */
  isSpeaking(id: number): boolean { return this.talking.has(id) }

  /** Anyone marked as speaking: lets per-frame callers skip their loops in a quiet room. */
  get anySpeaking(): boolean { return this.talking.size > 0 }

  private readLevels(now: number): void {
    // A dip still held must be released even after the last speaker has gone.
    if (this.speakers.size === 0 && this.talking.size === 0 && this.dipUntil.size === 0) return
    if (now < this.nextLevels) return
    this.nextLevels = now + SPEAKING_POLL_MS
    for (const [id, speaker] of this.speakers) {
      // Someone on their way out of the list (the roster grace) is never marked, whatever still plays.
      if (this.leaving.has(id)) { if (this.talking.has(id)) this.setTalking(id, false); continue }
      const loud = !this.host.muted(id) && speaker.level() >= SPEAKING_LEVEL
      if (loud) { this.lastSpeech.set(id, now); this.dipUntil.set(id, now + dipHoldMs()) }
      const on = loud || (this.talking.has(id) && !this.host.muted(id) && now - (this.lastSpeech.get(id) ?? -Infinity) < SPEAKING_HOLD_MS)
      if (on !== this.talking.has(id)) this.setTalking(id, on)
    }
    for (const id of this.talking) if (!this.speakers.has(id)) this.setTalking(id, false)
    this.reportPresence(now)
  }

  /** Tell the game audio how present the loudest heard speaker is, in tenths, so it can dip under them (#854). */
  private reportPresence(now: number): void {
    let presence = 0
    for (const [id, until] of this.dipUntil) {
      const speaker = this.speakers.get(id)
      if (!speaker || now >= until || this.host.muted(id)) { this.dipUntil.delete(id); continue }
      presence = Math.max(presence, speaker.presence())
    }
    presence = Math.round(presence * 10) / 10
    if (presence === this.reportedPresence) return
    this.reportedPresence = presence
    this.host.audio.setSpeechPresence?.(presence)
  }
  private reportedPresence = 0

  private setTalking(id: number, on: boolean): void {
    if (on) this.talking.add(id)
    else { this.talking.delete(id); this.lastSpeech.delete(id) }
    this.rows.get(id)?.classList.toggle('is-speaking', on)
  }

  private toggleMute(): void {
    const s = this.session
    if (this.renewing && !this.host.switches.listenOnly) {
      // Between two sessions: the tap must not be lost, and the microphone must never open unmuted after it.
      this.keptMute = !this.keptMute
      s?.setMuted(this.wantMute)
      // The picture is held through a renewal, but never the mute: a chip that still read "Mic on"
      // would earn a second tap, and that tap would open the microphone.
      this.nameMic(this.keptMute)
      this.nameChip(this.keptMute ? 'muted' : 'on')
      this.shownSummary = this.shownSummary.replace(/^(On|Mic muted)/, this.keptMute ? 'Mic muted' : 'On')
      this.onVoiceChange?.()
      return
    }
    if (!s || s.state.status !== 'live' || this.host.switches.listenOnly) return
    this.keptMute = !this.keptMute
    s.setMuted(this.wantMute)
  }

  /** The mute button of the Voice tab: what a tap does next. */
  private nameMic(muted: boolean): void {
    setText(this.mic, muted ? 'Unmute mic' : 'Mute mic')
    const title = muted ? 'Unmute mic (M)' : 'Mute mic (M)'
    if (this.mic.title !== title) this.mic.title = title
    setAttr(this.mic, 'aria-pressed', muted ? 'true' : 'false')
  }

  /** The chip: what the microphone is doing now. */
  private nameChip(state: keyof typeof CHIP): void {
    setText(this.chip, CHIP[state][0])
    setAttr(this.chip, 'aria-label', CHIP[state][1])
    if (this.chip.dataset.state !== state) this.chip.dataset.state = state
  }

  private sendMutes(): void {
    if (!this.live) return
    const ids = this.host.mutedIds().sort((a, b) => a - b)
    const key = ids.join(',')
    if (key === this.sentMutes) return
    this.sentMutes = key
    this.toldMutes = true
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
    if (this.speakers.size === 0) return
    for (const [id, speaker] of this.speakers) speaker.position(this.host.position(id), this.remoteChannels.get(id), this.host.muted(id))
  }

  /** The comparison route (?voiceout=element) plays the received stream at a fixed level. */
  private elementSpeaker(id: number, stream: MediaStream): Speaker {
    const element = new Audio()
    let loading = false
    const position = () => {
      const rawVolume = Number.isFinite(masterVolume.value) ? masterVolume.value : 1
      const silent = loading || this.host.muted(id) || muted.value || rawVolume <= 0
      if (element.muted !== silent) element.muted = silent
      const volume = Math.min(1, Math.max(0, rawVolume))
      if (element.volume !== volume) element.volume = volume
    }
    // The direct output bypasses Web Audio, so apply the hold before its first sample.
    const offLoading = this.host.audio.onLoadingAudioChange?.(held => { loading = held; position() })
    position()
    element.srcObject = stream
    void element.play().catch(() => {})
    // The comparison route bypasses Web Audio, so it has no meter: nobody is marked on it.
    return { level: () => 0, presence: () => 0, position, dispose() { offLoading?.(); element.pause(); element.srcObject = null } }
  }

  private summary(): string {
    if (!this.renewing) this.shownSummary = this.currentSummary()
    return this.shownSummary
  }
  private shownSummary = ''

  private currentSummary(): string {
    const s = this.session?.state
    if (!this.connected) return ''
    if (!voiceOn.value) return 'Off in this room'
    if (s?.status !== 'live') return this.wanted ? 'Reconnecting' : 'Off'
    if (s.waiting) return 'Connecting'
    const others = this.members.size
    const who = others ? ` · ${others} other${others === 1 ? '' : 's'}` : ''
    if (this.host.switches.listenOnly) return `Listening${who}`
    return (s.muted ? 'Mic muted' : 'On') + who
  }

  private render(): void {
    // A renewal is invisible: the control keeps its last picture until the new session is live.
    if (this.renewing) return
    this.lastKey = this.lookKey
    const s = this.session?.state
    const live = s?.status === 'live'
    const listen = this.host.switches.listenOnly
    const allowed = voiceOn.value
    const on = live || this.starting || this.wanted
    setText(this.join, on ? 'Turn voice off' : listen ? 'Listen to voice' : 'Turn voice on')
    // While the choice stands the button always works, so the player can call it off from anywhere.
    this.join.disabled = !on && (!this.connected || !allowed || !this.driving)
    this.join.classList.toggle('is-on', live)
    setAttr(this.join, 'aria-pressed', live ? 'true' : 'false')
    this.mic.hidden = !live || listen
    this.nameMic(s?.muted === true)
    this.channels.hidden = !live || listen
    this.inputRow.hidden = !live || listen
    this.inputPick.hidden = this.inputCount < 2
    for (let i = 0; i < this.channelButtons.length; i++) {
      const button = this.channelButtons[i]
      const on = button.dataset.channel === this.channel
      button.classList.toggle('is-on', on)
      setAttr(button, 'aria-pressed', on ? 'true' : 'false')
    }
    this.soundNotice.hidden = !live || !this.soundOff
    let line = this.message
    if (!this.connected) line = this.wanted ? this.message || 'Voice returns with the connection.' : 'Voice is available once you are in a room.'
    else if (!allowed && !live) line = 'The host has turned voice off in this room.'
    else if (!this.driving && !live && !this.starting) line = this.message || 'Voice is available once you are in the world.'
    else if (this.starting && s?.status === 'requesting') line = 'Asking for the microphone…'
    else if (live && s.waiting) line = 'Connecting to voice…'
    else if (live && !line) line = this.members.size ? '' : 'Nobody else is in voice yet.'
    setText(this.status, line)
    this.status.hidden = !line
    this.renderRoster(live)
    this.room.hidden = !this.host.isHost() || !this.connected
    setText(this.room, allowed ? 'Turn voice off for this room' : 'Allow voice in this room')
    // The chip: one tap (or M) to mute while driving, only while voice is on.
    // In a pause it also stands through a drop and the return, so the pause bar above it never jumps.
    const chipShown = (live || (this.wanted && this.host.paused?.() === true)) && this.driving && !listen && !this.panelsShown
    this.chip.hidden = !chipShown
    this.chip.disabled = !live // while voice is away there is no microphone to open or close
    if (chipShown && !live) {
      this.nameChip('away')
    } else if (chipShown) {
      // Until the room has answered, nobody hears this player: the chip never says "Mic on" before that (#977).
      this.nameChip(s!.muted ? 'muted' : s!.waiting ? 'connecting' : s!.speaking ? 'speaking' : 'on')
    }
    this.onVoiceChange?.()
  }

  private renderRoster(live: boolean): void {
    if (!live || this.members.size === 0) {
      if (this.lastRosterKey === '') return
      this.lastRosterKey = ''
      this.roster.dataset.key = ''
      this.roster.hidden = true
      this.roster.replaceChildren()
      this.rows.clear()
      return
    }
    const ids = [...this.members].sort((a, b) => a - b)
    let key = ''
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]
      if (i > 0) key += '|'
      key += `${id}:${this.host.name(id)}:${this.host.muted(id)}:${this.remoteChannels.get(id) ?? ''}:${this.speakers.has(id)}`
    }
    if (this.lastRosterKey === key) return
    this.lastRosterKey = key
    this.roster.dataset.key = key
    this.roster.hidden = false
    this.rows.clear()
    this.roster.replaceChildren(...ids.map(id => {
      const row = document.createElement('li')
      this.rows.set(id, row)
      row.classList.toggle('is-speaking', this.talking.has(id))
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
    if (why !== 'renew') this.renewing = false
    const had = !!this.session || this.starting
    this.epoch++
    this.starting = false
    const session = this.session
    this.session = undefined
    if (!notify && had && !this.message) this.message = this.wanted ? 'Voice dropped with the connection and returns with it.' : endText.reset
    if (session) session.dispose(notify)
    if (had) this.readout.afterLeave()
    this.clear()
    this.render()
  }

  private clear(): void {
    this.members.clear()
    this.leaving.clear()
    this.remoteChannels.clear()
    this.pendingStreams.clear()
    this.channel = DEFAULT_VOICE_CHANNEL
    for (const speaker of this.speakers.values()) speaker.dispose()
    this.speakers.clear()
    for (const id of [...this.talking]) this.setTalking(id, false)
    this.lastSpeech.clear()
    this.dipUntil.clear()
    this.reportPresence(0)
  }

  dispose(): void {
    this.wanted = false
    this.connected = false
    this.unsubscribe()
    this.unwatchAudio()
    window.removeEventListener('pagehide', this.pageExit)
    window.removeEventListener('keydown', this.onKeyDown)
    globalThis.navigator?.mediaDevices?.removeEventListener?.('devicechange', this.onDevices)
    document.removeEventListener('visibilitychange', this.onVisibility)
    clearInterval(this.ticker); this.ticker = undefined
    this.stop()
    this.readout.dispose()
    this.chip.remove()
    this.host.unmountVoice?.()
  }
}

function isEditableElement(el: unknown): boolean {
  if (!el || typeof el !== 'object') return false
  const node = el as { tagName?: string; isContentEditable?: boolean }
  return node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || Boolean(node.isContentEditable)
}

function setText(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text
}

function setAttr(element: HTMLElement, name: string, value: string): void {
  if (element.getAttribute(name) !== value) element.setAttribute(name, value)
}
