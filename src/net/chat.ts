/**
 * The client's side of chat: what arrived, what to show, who is muted. No DOM, so it can be
 * tested on its own; the panel (src/ui/chat) draws it and the bots (src/bots/banter) listen.
 *
 * Display rules live here, not in the panel, so they hold for every view: muted players,
 * bot lines while "Hide bot chatter" is on, and everything while "Show chat" is off are
 * never shown. Listeners that act on lines (the bot simulator reading requests) still hear
 * people's lines whatever this screen shows, because the room, not this screen, owns chat.
 */
import { isBotId, type ServerMessage } from '../../shared/protocol'
import { chatHideBots, chatOn, chatShow, cleanChatText } from '../../shared/chat'

export interface ChatLine {
  /** Local sequence number, unique per page. */
  seq: number
  from: number
  name: string
  /** The speaker's vehicle tint, a CSS colour. */
  color: string
  bot: boolean
  /** The speaker's role in the room (PlayerInfo.role) when the line arrived; never from its text. */
  role?: 'creator'
  text: string
  /** performance.now() when it arrived. */
  at: number
  /** Wall clock ms, for the hover timestamp. */
  wall: number
  /** Said by this player. */
  mine: boolean
  /** A note from this screen (refused, not delivered), not a line from the room. */
  system?: boolean
}

export interface ChatHost {
  /** Our own id, 0 before the welcome. */
  selfId(): number
  nameOf(id: number): string
  colorOf(id: number): string
  /** The room's role for a player; optional so older hosts and tests need not supply it. */
  roleOf?(id: number): 'creator' | undefined
  connected(): boolean
  send(msg: { type: 'chat'; text: string; bot?: number }): void
}

/** Lines kept for the scrollback. Older ones are forgotten: chat is not a record. */
const KEEP = 120
/** A sent line not echoed by the room within this long was not delivered (an older room). */
const ECHO_MS = 4000

export type ChatListener = (line: ChatLine) => void

export class ChatChannel {
  readonly lines: ChatLine[] = []
  /** Player ids muted on this screen, while in this room. */
  readonly muted = new Set<number>()
  private readonly shown = new Set<ChatListener>()
  private readonly heard = new Set<ChatListener>()
  private readonly changed = new Set<() => void>()
  private seq = 0
  /**
   * Lines sent and not yet answered by the room, oldest first: it answers in the order they went.
   * `settled`: nothing more is owed to the player. It went back already, or a copy of it arrived.
   */
  private awaiting: { text: string; settled: boolean }[] = []
  private readonly returned = new Set<(text: string) => void>()
  private readonly delivered = new Set<(text: string) => void>()
  /** The room has answered a chat line, so it has chat whatever else goes wrong. */
  private roomHasChat = false
  private echoTimer: ReturnType<typeof setTimeout> | undefined
  private refusedUntil = 0
  private disposed = false

  constructor(private readonly host: ChatHost, private readonly now: () => number = () => performance.now()) {}

  /** Lines this screen shows, newest last. */
  visible(): ChatLine[] {
    if (!chatShow.value) return []
    const hideBots = chatHideBots.value
    const hasMutes = this.muted.size > 0
    const lines = this.lines
    const out: ChatLine[] = []
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i]
      if (!l.system) {
        if (hasMutes && this.muted.has(l.from)) continue
        if (hideBots && l.bot) continue
      }
      out.push(l)
    }
    return out
  }

  /** Whether a line passes this screen's own rules (mute, hide bots, chat shown). */
  shows(line: ChatLine): boolean {
    if (line.system) return chatShow.value
    if (!chatShow.value) return false
    if (this.muted.has(line.from)) return false
    if (line.bot && chatHideBots.value) return false
    return true
  }

  /** Whether this player can type right now, and if not, why. */
  canSend(): { ok: true } | { ok: false; why: string } {
    if (!chatShow.value) return { ok: false, why: 'Chat is off in your settings' }
    if (!this.host.connected()) return { ok: false, why: 'Chat needs a room connection' }
    if (!chatOn.value) return { ok: false, why: 'The host turned chat off' }
    return { ok: true }
  }

  /** Send a line typed by this player. Returns false if it was not sent. */
  send(raw: string): boolean {
    if (this.disposed) return false
    const text = cleanChatText(raw)
    if (!text || !this.canSend().ok) return false
    if (this.now() < this.refusedUntil) { this.note('Slow down a little: one line every couple of seconds.'); return false }
    this.host.send({ type: 'chat', text })
    this.awaiting.push({ text, settled: false })
    clearTimeout(this.echoTimer)
    this.echoTimer = setTimeout(() => {
      this.echoTimer = undefined
      if (this.disposed || this.awaiting.every((l) => l.settled)) return
      // A room with chat is only slow, or the connection is dying: keep the line for connectionLost.
      if (this.roomHasChat) { this.note('That line has not reached the room yet. The connection may be slow.'); return }
      // It may still answer: the line goes back to the box, and stays here so a late answer finds it.
      this.note('The room has not answered that line. It may be slow, or running an older version without chat.')
      this.giveBack(this.awaiting)
    }, ECHO_MS)
    return true
  }

  /** Bot simulator only: say a line for bot `bot`. */
  sendAsBot(bot: number, text: string): void {
    this.host.send({ type: 'chat', text, bot })
  }

  /** Feed every server message through here; returns true if it was a chat message. */
  receive(msg: ServerMessage): boolean {
    if (msg.type !== 'chat' && msg.type !== 'chat-refused') return false
    if (this.disposed) return true
    this.roomHasChat = true
    if (msg.type === 'chat-refused') {
      if (msg.reason === 'rate') {
        const waitSec = typeof msg.wait === 'number' && Number.isFinite(msg.wait) ? Math.max(0, Math.min(60, msg.wait)) : 2
        this.refusedUntil = this.now() + waitSec * 1000
        this.note('Slow down a little: one line every couple of seconds.')
        this.giveBack(this.awaiting.splice(0, 1))
        return true
      } else if (msg.reason === 'muted') {
        this.note('You are muted in this room.')
      } else this.note('The host has turned chat off for this room.')
      this.awaiting = []
      return true
    }
    // The room relays only clean text, but this screen does not take that on trust.
    const text = typeof msg.text === 'string' ? cleanChatText(msg.text) : null
    if (!text || typeof msg.from !== 'number' || !Number.isFinite(msg.from)) return true
    const mine = msg.from === this.host.selfId()
    if (mine) this.answered(text)
    const bot = isBotId(msg.from), role = bot ? undefined : this.host.roleOf?.(msg.from)
    this.add({ from: msg.from, name: this.host.nameOf(msg.from), color: this.host.colorOf(msg.from), bot, ...(role ? { role } : {}), text, mine })
    return true
  }

  /** A line from this screen to this player only. */
  note(text: string): void {
    if (this.disposed) return
    this.add({ from: 0, name: '', color: '', bot: false, text, mine: false, system: true })
  }

  mute(id: number, muted = true): void {
    const had = this.muted.has(id)
    if (muted === had) return
    if (muted) this.muted.add(id); else this.muted.delete(id)
    for (const l of this.changed) l()
  }

  /** Lines shown on this screen, as they arrive. */
  onShow(listener: ChatListener): () => void { this.shown.add(listener); return () => this.shown.delete(listener) }
  /** Every line from the room, shown here or not (the bots read requests from these). */
  onHear(listener: ChatListener): () => void { this.heard.add(listener); return () => this.heard.delete(listener) }
  /** Mutes or settings changed: redraw. */
  onChange(listener: () => void): () => void { this.changed.add(listener); return () => this.changed.delete(listener) }

  /** A line of this player's that the room did not take (#989): the panel puts it back in the box. */
  onReturned(listener: (text: string) => void): () => void { this.returned.add(listener); return () => this.returned.delete(listener) }
  /** The room has a line of this player's: the panel takes it out of the box if it had gone back there. */
  onDelivered(listener: (text: string) => void): () => void { this.delivered.add(listener); return () => this.delivered.delete(listener) }

  private giveBack(lines: { text: string; settled: boolean }[]): void {
    for (const line of lines) {
      if (line.settled) continue
      line.settled = true
      for (const l of this.returned) l(line.text)
    }
  }

  /** The room relayed `text` for this player: settle the line it answers. */
  private answered(text: string): void {
    // By its words, because the room can drop a line without an answer; by order when its word
    // filter changed them.
    const [line] = this.awaiting.splice(Math.max(0, this.awaiting.findIndex((l) => l.text === text)), 1)
    // Given back and sent again by the player before this answer came: that copy is not owed either.
    if (line?.settled) for (const l of this.awaiting) if (l.text === line.text) l.settled = true
    for (const l of this.delivered) l(line?.text ?? text)
  }

  /** The connection dropped: say so for any line still unanswered, and give it back. */
  connectionLost(): void {
    const lost = this.awaiting.filter((l) => !l.settled)
    this.clearPendingEcho()
    if (!lost.length || this.disposed) return
    this.note('The connection dropped before the room had your last line.')
    this.giveBack(lost)
  }

  /**
   * Another room: its players are other people under the same small ids, so the mutes and the
   * log of the last one go (#985). A reconnect to the same room keeps both.
   */
  newRoom(): void {
    this.clearPendingEcho()
    this.refusedUntil = 0
    this.lines.length = 0
    this.muted.clear()
    for (const l of this.changed) l()
  }

  /** Forget lines still unanswered, without a word, when leaving or switching rooms. */
  clearPendingEcho(): void {
    clearTimeout(this.echoTimer)
    this.echoTimer = undefined
    this.awaiting = []
    this.roomHasChat = false
  }

  dispose(): void {
    this.disposed = true
    this.clearPendingEcho()
    this.shown.clear(); this.heard.clear(); this.returned.clear(); this.delivered.clear(); this.changed.clear()
  }

  private add(fields: Omit<ChatLine, 'seq' | 'at' | 'wall'>): void {
    const line: ChatLine = { ...fields, seq: ++this.seq, at: this.now(), wall: Date.now() }
    this.lines.push(line)
    if (this.lines.length > KEEP) this.lines.splice(0, this.lines.length - KEEP)
    if (!line.system) for (const l of this.heard) l(line)
    if (this.shows(line)) {
      for (const l of this.shown) l(line)
      // For the name labels (feat/nameplates-phone) or anything else that wants a moment of
      // emphasis on the speaker: `{ id, text, bot }`. Only for lines this screen shows.
      if (!line.system && typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
        window.dispatchEvent(new CustomEvent(CHAT_SPEAK_EVENT, { detail: { id: line.from, text: line.text, bot: line.bot } }))
      }
    }
  }
}

/** Window event fired when a shown line is spoken; detail is `{ id, text, bot }`. */
export const CHAT_SPEAK_EVENT = 'mira:chat-speak'
