/**
 * Chat, as the last card in the sidebar's stack (the owner, 17 November 2026: "convert the
 * messaging panel to be a new card at the bottom of the card stack"). The card holds the log
 * and, last, the field; over the game, a strip shows the newest lines for a few seconds when
 * "Show new chat over the game" (a Me card setting, Interface group) is on. Who is in the room
 * is the Players & session card's; a name in the log, or a player's row there, opens the
 * mute menu (showMenu, offered to the Players card through chatLink).
 *
 * Opening: Y while driving, the left column's Chat row (through chatLink), or the card's own
 * header. Y and the row show the panels, open this card and put the caret in the field. Enter on
 * an empty field or Escape leaves the field and goes back to driving.
 *
 * Everything a player wrote is drawn with textContent, never as markup, and links are left as
 * plain text. Colour means identity in this game, so each name is drawn in its vehicle's tint,
 * lifted where a dark tint would vanish on the glass. Bots carry the bot mark before the name
 * (playerMarks.ts, the same mark every surface uses).
 *
 * While the field has focus `input.typing` is set, which stops every driving key, the stick and
 * the gamepad (src/core/Input.ts). It is cleared on blur, however focus leaves.
 */
import { CHAT_SPEAK_EVENT, type ChatChannel, type ChatLine } from '../../net/chat'
import { chatHideBots, chatOn, chatOverlay, chatShow, MAX_CHAT_LENGTH } from '../../../shared/chat'
import { restoreChatOverlay } from './overlayPreference'
import { markedName, legibleTint } from '../playerMarks'
import { chatLink } from './chatLink'
import { params } from '../../../shared/params'
import { touchLeftHanded as leftHanded } from '../TouchPreferences'
import { keycap } from '../keycap'
import { SPEAKER_ICON, SPEAKER_MUTED_ICON } from '../muteToggle'
import './chat.css'

/** What the card needs from the shell: a place in the stack, and the panels. */
export interface ChatHost {
  /** The shell's element: the strip, the mute menu and the live region go here. */
  element: HTMLElement
  /** Add the card to the sidebar's stack; returns the card element. */
  addCard(id: string, title: string, body: HTMLElement, summary: () => string): HTMLElement
  /** Show the panels with this card open. */
  showCard(id: string): void
  /** Refit the card after switching between Messages and Voice tabs. */
  refitCard?(id: string): void
  /** Hide the panels and go back to driving (captures the cursor on a desktop). */
  drive(): void
  /** True while the sidebar is showing. */
  panelsOpen(): boolean
  /** Show or clear this player's personal mute confirmation. */
  muteNotice(id: number, message?: string): void
}

export interface ChatCardOptions {
  channel: ChatChannel
  input: { typing: boolean }
  /** True while playing and not paused: Y opens chat only then. */
  canOpen(): boolean
}

/** The card's id in the stack. */
export const CHAT_CARD = 'chat'
/** Newest lines shown in the strip over the game. */
const STRIP_LINES = 3
/** A line stays in the strip this long, ms, then fades. */
const STRIP_MS = 8000
/** A speaker's vehicle label stays lit this long, ms. */
const SPEAKING_MS = 3500
/** Key that opens chat: Y, the usual "say" key (Enter fires). */
export const CHAT_KEY = 'KeyY'

// The name tint and its contrast rule live with the bot mark (playerMarks.ts); re-exported for
// the tests and callers that know them as chat's.
export { CHAT_NAME_CONTRAST, CHAT_NAME_SURFACE, contrastRatio, legibleTint } from '../playerMarks'

export type ChatTab = 'messages' | 'voice'

export interface ChatTabSummaryOptions {
  tab: ChatTab
  unread: number
  hasVoice: boolean
  voiceSummary?: string
}

/**
 * The card's summary shows the unread count while lines wait. A line is read once the card
 * is open with the panels showing and the log scrolled to its end (readIfSeen).
 */
export function chatSummary(unread: number): string {
  return unread > 0 ? `${unread > 99 ? '99+' : unread} unread` : ''
}

/**
 * Collapsed Chat header summary: shows the active tab selection on the right edge when room
 * voice is present, along with unread chat count and live voice state.
 */
export function chatTabSummary({ tab, unread, hasVoice, voiceSummary = '' }: ChatTabSummaryOptions): string {
  const unreadText = chatSummary(unread)
  if (!hasVoice) return unreadText
  const voice = voiceSummary.trim()
  if (tab === 'voice') return ['Voice', voice, unreadText].filter(Boolean).join(' · ')
  const activeVoice = voice && voice !== 'Off' && voice !== 'Off in this room' ? `Voice ${voice.toLowerCase()}` : ''
  return ['Messages', unreadText, activeVoice].filter(Boolean).join(' · ')
}

function voiceLiveState(voiceSummary: string): 'off' | 'on' | 'muted' {
  const text = voiceSummary.trim()
  if (!text || text === 'Off' || text === 'Off in this room') return 'off'
  if (text.startsWith('Mic muted')) return 'muted'
  return 'on'
}

const timeOf = (wall: number) => new Date(wall).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })

export class ChatCard {
  /** The card in the stack. */
  readonly card: HTMLElement
  private readonly body = document.createElement('div')
  private readonly strip = document.createElement('div')
  private readonly menu = document.createElement('div')
  private readonly live = document.createElement('div')
  private readonly headToggle: HTMLButtonElement
  private readonly headSum: HTMLElement
  private readonly tabsBar: HTMLElement
  private readonly messagesTab: HTMLButtonElement
  private readonly voiceTab: HTMLButtonElement
  private readonly tabCount: HTMLElement
  private readonly messagesPane: HTMLElement
  private readonly voicePane: HTMLElement
  private readonly log: HTMLOListElement
  private readonly field: HTMLTextAreaElement
  private readonly measure: HTMLTextAreaElement
  private readonly send: HTMLButtonElement
  private composing = false
  private shiftReturn = false
  private readonly form: HTMLFormElement
  private readonly status: HTMLElement
  /** Lines the room did not take, back in the box and not touched since (#989). */
  private handedBack: string[] = []
  private activeTab: ChatTab = 'messages'
  private hasVoice = false
  private voiceSummary: (() => string) | null = null
  private unread = 0
  /** The log was scrolled to its newest line when last looked at. */
  private pinned = true
  private unreadPerson: ChatLine | null = null
  private menuAnchor: HTMLElement | null = null
  private readonly unsubscribe: (() => void)[] = []
  private readonly abort = new AbortController()
  private readonly stripTimer: ReturnType<typeof setInterval>
  private readonly speaking = new Map<number, ReturnType<typeof setTimeout>>()
  private focusScrollTimer: ReturnType<typeof setTimeout> | undefined
  private keyboardOff?: () => void

  constructor(private readonly host: ChatHost, private readonly options: ChatCardOptions) {
    this.body.className = 'chat-body'
    this.body.innerHTML = `
      <div class="chat-pane chat-pane-messages" id="chat-panel-messages" role="tabpanel" aria-labelledby="chat-tab-messages">
        <ol class="chat-log" tabindex="0" aria-label="Chat log" data-card-grow></ol>
        <p class="chat-status" hidden></p>
        <form class="chat-form" autocomplete="off">
          <textarea class="chat-field" rows="1" enterkeyhint="send" autocomplete="off" autocorrect="on" spellcheck="true" aria-label="Chat" placeholder="Say something nice" maxlength="${MAX_CHAT_LENGTH}"></textarea>
          <textarea class="chat-measure" rows="1" aria-hidden="true" tabindex="-1" readonly></textarea>
          <button type="submit" class="chat-send" disabled>Send</button>
        </form>
      </div>
      <div class="chat-pane chat-pane-voice" id="chat-panel-voice" role="tabpanel" aria-labelledby="chat-tab-voice" data-scroll-header-body hidden></div>`
    const q = <T extends HTMLElement>(s: string) => this.body.querySelector<T>(s)!
    this.messagesPane = q('.chat-pane-messages'); this.voicePane = q('.chat-pane-voice')
    this.log = q<HTMLOListElement>('.chat-log'); this.field = q<HTMLTextAreaElement>('.chat-field'); this.form = q<HTMLFormElement>('.chat-form')
    this.measure = q('.chat-measure'); this.send = q('.chat-send')
    this.status = q('.chat-status')
    this.strip.className = 'chat-strip'; this.strip.setAttribute('aria-hidden', 'true')
    this.menu.className = 'chat-menu'; this.menu.setAttribute('role', 'menu'); this.menu.hidden = true
    this.menu.dataset.glassSurface = 'scroll'
    this.live.className = 'chat-live'; this.live.setAttribute('aria-live', 'polite'); this.live.setAttribute('aria-atomic', 'false')
    // Its own place, apart from the controls help (chat.css): upper right on a desktop while
    // driving (the owner, 25 November 2026), where nothing else is drawn then.
    host.element.append(this.strip)
    host.element.append(this.menu, this.live)
    this.card = host.addCard(CHAT_CARD, 'Chat', this.body, () => this.summary())
    this.card.dataset.aliases = 'messages voice microphone mic mute talk'
    const oldHead = this.card.querySelector(':scope > .wi-head')!
    const head = document.createElement('div')
    head.className = 'wi-head chat-head'
    head.innerHTML = `
      <button type="button" class="wi-head-toggle" data-wi="toggle" aria-expanded="false">
        <h3>Chat</h3>
        <span class="wi-sum"></span>
      </button>
      <div class="chat-tabs wi-seg" role="tablist" aria-label="Chat sections" hidden>
        <button type="button" role="tab" class="chat-tab is-on" id="chat-tab-messages" data-chat-tab="messages" aria-selected="true" aria-controls="chat-panel-messages" tabindex="0">Messages<span class="chat-tab-count" hidden></span></button>
        <button type="button" role="tab" class="chat-tab" id="chat-tab-voice" data-chat-tab="voice" aria-selected="false" aria-controls="chat-panel-voice" tabindex="-1">Voice<span class="chat-tab-dot" aria-hidden="true"></span></button>
      </div>
      <span class="wi-chev" aria-hidden="true"></span>`
    oldHead.replaceWith(head)
    this.headToggle = head.querySelector<HTMLButtonElement>('.wi-head-toggle')!
    this.headSum = head.querySelector<HTMLElement>('.wi-sum')!
    this.headToggle.setAttribute('aria-expanded', String(this.card.classList.contains('is-open')))
    this.tabsBar = head.querySelector<HTMLElement>('.chat-tabs')!
    this.messagesTab = head.querySelector<HTMLButtonElement>('#chat-tab-messages')!
    this.voiceTab = head.querySelector<HTMLButtonElement>('#chat-tab-voice')!
    this.tabCount = head.querySelector<HTMLElement>('.chat-tab-count')!

    const signal = this.abort.signal
    head.addEventListener('click', (e) => {
      const target = e.target as Element | null
      if (!target || target.closest('.chat-tabs, .wi-head-toggle')) return
      this.headToggle.click()
    }, { signal })
    this.tabsBar.addEventListener('click', (e) => {
      e.stopPropagation()
      const button = (e.target as Element).closest<HTMLButtonElement>('[data-chat-tab]')
      if (button) this.setTab(button.dataset.chatTab as ChatTab)
    }, { signal })
    this.tabsBar.addEventListener('keydown', (e) => {
      const tabs = [this.messagesTab, this.voiceTab]
      const at = tabs.indexOf(document.activeElement as HTMLButtonElement)
      let next = -1
      if (e.key === 'ArrowRight') next = at < 0 ? 0 : (at + 1) % tabs.length
      else if (e.key === 'ArrowLeft') next = at < 0 ? tabs.length - 1 : (at - 1 + tabs.length) % tabs.length
      else if (e.key === 'Home') next = 0
      else if (e.key === 'End') next = tabs.length - 1
      if (next >= 0) {
        e.preventDefault()
        e.stopPropagation()
        const target = tabs[next]!
        target.focus()
        this.setTab(target.dataset.chatTab as ChatTab)
        return
      }
      if (e.key === 'Enter' || e.key === ' ') e.stopPropagation()
    }, { signal })
    this.form.addEventListener('submit', (e) => { e.preventDefault(); this.submit() }, { signal })
    this.field.addEventListener('focus', () => { options.input.typing = true; this.followKeyboard(true) }, { signal })
    this.field.addEventListener('blur', () => {
      options.input.typing = false
      this.shiftReturn = false
      this.followKeyboard(false)
    }, { signal })
    this.field.addEventListener('input', () => { this.handedBack = []; this.resizeComposer(); this.syncSend() }, { signal })
    this.field.addEventListener('compositionstart', () => { this.composing = true }, { signal })
    this.field.addEventListener('compositionend', () => { this.composing = false; this.resizeComposer(); this.syncSend() }, { signal })
    this.field.addEventListener('keydown', (e) => {
      // The field owns the draft keys, including Enter and the game shortcuts.
      e.stopPropagation()
      if (e.isComposing || this.composing || e.keyCode === 229) return
      if (e.key === 'Escape') { e.preventDefault(); this.leave() }
      if (e.key !== 'Enter') return
      this.shiftReturn = e.shiftKey
      if (e.shiftKey) return
      e.preventDefault()
      if (!e.repeat) this.form.requestSubmit()
    }, { signal })
    this.field.addEventListener('keyup', (e) => { if (e.key === 'Enter') this.shiftReturn = false }, { signal })
    this.field.addEventListener('beforeinput', (e) => {
      // Some mobile keyboards report Return as an edit without a keydown.
      if (!['insertLineBreak', 'insertParagraph'].includes(e.inputType) || e.isComposing || this.composing || this.shiftReturn || !e.cancelable) return
      e.preventDefault()
      this.form.requestSubmit()
    }, { signal })
    if (typeof ResizeObserver !== 'undefined') {
      const composerWatch = new ResizeObserver(() => this.resizeComposer())
      composerWatch.observe(this.form)
      const stack = this.card.closest('.wi-cards')
      if (stack) composerWatch.observe(stack)
      signal.addEventListener('abort', () => composerWatch.disconnect())
    }
    void document.fonts?.ready?.then(() => { if (!signal.aborted) this.resizeComposer() })

    // Pinned to the newest line until the player scrolls away from it themselves: a scroll the
    // card's own resizing causes (the stack easing its height) must not unpin it.
    let handled = 0
    for (const type of ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const) this.log.addEventListener(type, () => { handled = performance.now() }, { signal, passive: true })
    this.log.addEventListener('scroll', () => {
      if (this.atBottom()) this.pinned = true
      else if (performance.now() - handled < 1000) this.pinned = false
      this.readIfSeen()
    }, { signal, passive: true })
    // The card grows and shrinks with the room the stack gives it (inspector/cardFit.ts): a log
    // that was showing its newest line keeps showing it.
    if (typeof ResizeObserver !== 'undefined') {
      const keep = new ResizeObserver(() => { if (this.pinned) this.log.scrollTop = this.log.scrollHeight; this.readIfSeen() })
      keep.observe(this.log); signal.addEventListener('abort', () => keep.disconnect())
    }
    this.log.addEventListener('click', (e) => this.onLogClick(e), { signal })
    window.addEventListener('keydown', (e) => this.onKey(e), { signal, capture: true })
    // The speaker's vehicle label (src/ui/nameplates) lights up for a moment with a speech mark.
    window.addEventListener(CHAT_SPEAK_EVENT, (e) => this.markSpeaker((e as CustomEvent<{ id: number }>).detail.id), { signal })
    const closeOutside = (e: Event) => {
      if (!this.menu.hidden && !this.menu.contains(e.target as Node)) this.closeMenu(false)
    }
    window.addEventListener('pointerdown', closeOutside, { signal, capture: true })
    window.addEventListener('focusin', closeOutside, { signal })
    // The card opening, closing or coming into view: draw the log, and the lines count as read.
    const watch = new MutationObserver(() => this.onShown())
    watch.observe(this.card, { attributes: true, attributeFilter: ['class'] })
    watch.observe(this.body, { attributes: true, attributeFilter: ['hidden', 'inert'] })
    const panel = this.card.closest('.world-inspector')
    if (panel) watch.observe(panel, { attributes: true, attributeFilter: ['hidden', 'inert'] })
    signal.addEventListener('abort', () => watch.disconnect())

    const { channel } = options
    this.unsubscribe.push(channel.onShow((line) => this.onLine(line)))
    this.unsubscribe.push(channel.onChange(() => this.redraw()))
    // A line the room did not take comes back to be sent again. Something new being typed stays as it is:
    // a note repeats the line instead, one for each, so its words are not lost (#1116).
    this.unsubscribe.push(channel.onReturned((text) => {
      if (this.field.value.trim() && !this.handedBack.length) { channel.note(`Your line was not kept: "${text}"`); return }
      this.handedBack.push(text)
      this.showHandedBack()
    }))
    // The room had it after all: it leaves the box, so it is not sent twice. Edited text is left alone.
    this.unsubscribe.push(channel.onDelivered((text) => {
      const at = this.handedBack.indexOf(text)
      if (at < 0) return
      this.handedBack.splice(at, 1)
      this.showHandedBack()
    }))
    // "Show new chat over the game" (shared/chat.ts) is switched in the Me card's Interface
    // group. Off, lines go only into the log and the unread count.
    this.unsubscribe.push(restoreChatOverlay())
    this.unsubscribe.push(params.onChange((id) => {
      if (id === chatOverlay.def.id) this.renderStrip()
      if (id === chatShow.def.id || id === chatHideBots.def.id || id === chatOn.def.id) this.redraw()
      if (id === leftHanded.def.id) this.syncHand()
    }))
    // The left column's Chat row, and anything else, opens chat through the link.
    chatLink.setOpener(() => this.openAndFocus())
    chatLink.setPersonMenu((id, anchor, name) => this.showMenu(id, anchor, name))
    chatLink.setEscape(() => this.escape())
    this.stripTimer = setInterval(() => {
      this.fadeStrip()
      // Nothing else tells the card that the room is back after a drop (#989). Only ever turned on from
      // here: turned off, the box would lose the caret under someone typing.
      if (channel.canSend().ok) this.syncStatus()
    }, 1000)
    this.syncHand()
    this.syncTabs()
    this.syncSend()
    this.redraw()
    this.onShown()
  }

  /** The card is open and the panels are showing: the log is in front of the player. */
  get isOpen(): boolean { return this.card.classList.contains('is-open') && !this.body.hidden && !this.body.inert && this.host.panelsOpen() }
  get isMessagesVisible(): boolean { return this.isOpen && this.activeTab === 'messages' }
  get currentTab(): ChatTab { return this.activeTab }
  get unreadCount(): number { return this.unread }

  /** Switch between Messages and Voice tabs inside the Chat card. */
  setTab(tab: ChatTab): void {
    if (tab === 'voice' && !this.hasVoice) tab = 'messages'
    if (this.activeTab === tab) return
    if (tab !== 'messages') {
      this.endTyping()
      this.closeMenu(false)
    }
    this.activeTab = tab
    this.syncTabs()
    if (tab === 'messages' && this.isOpen) {
      this.renderLog()
      if (this.pinned) this.log.scrollTop = this.log.scrollHeight
      this.syncStatus()
      this.resizeComposer()
      this.readIfSeen()
    }
    this.syncSummary()
    this.host.refitCard?.(CHAT_CARD)
  }

  /** Mount room voice inside the Chat card's Voice tab; returns an update callback for state changes. */
  attachVoice(body: HTMLElement, summary: () => string): () => void {
    this.voiceSummary = summary
    this.hasVoice = true
    chatLink.voice = () => {
      if (!this.hasVoice || !chatShow.value) return
      this.setTab('voice')
      this.host.showCard(CHAT_CARD)
      this.voiceTab.focus({ preventScroll: true })
    }
    this.voicePane.replaceChildren(body)
    this.card.classList.add('has-voice')
    this.syncTabs()
    this.syncSummary()
    this.host.refitCard?.(CHAT_CARD)
    return () => {
      this.syncTabCues()
      this.syncSummary()
    }
  }

  /** Remove room voice from the Chat card and return to the Messages tab. */
  detachVoice(): void {
    this.hasVoice = false
    chatLink.voice = null
    this.voiceSummary = null
    this.voicePane.replaceChildren()
    this.card.classList.remove('has-voice')
    this.activeTab = 'messages'
    this.syncTabs()
    this.syncSummary()
    if (this.isOpen) {
      this.renderLog()
      if (this.pinned) this.log.scrollTop = this.log.scrollHeight
      this.syncStatus()
      this.resizeComposer()
      this.readIfSeen()
    }
    this.host.refitCard?.(CHAT_CARD)
  }

  /** Show the panels on the Chat card (Messages tab) and put the caret in the field. */
  openAndFocus(): void {
    if (!chatShow.value) return
    this.setTab('messages')
    this.host.showCard(CHAT_CARD)
    // Refresh disabled state synchronously before focusing so the very first Y press or tap
    // after connecting focuses the composer inside the user gesture (required for mobile keyboards).
    this.syncStatus()
    // Focus now, inside the key press or tap, or a phone will not raise its keyboard. The card
    // eases open; bring the field into view once it has.
    this.field.focus({ preventScroll: true })
    clearTimeout(this.focusScrollTimer)
    this.focusScrollTimer = setTimeout(() => {
      this.focusScrollTimer = undefined
      if (!this.abort.signal.aborted && document.activeElement === this.field) this.field.scrollIntoView({ block: 'nearest' })
    }, 320)
  }

  /** Release composer focus and typing lock whenever the field is hidden or left. */
  private endTyping(): void {
    if (document.activeElement === this.field) this.field.blur()
    this.options.input.typing = false
    this.shiftReturn = false
    this.followKeyboard(false)
  }

  /** Leave the field and go back to driving. */
  private leave(): void {
    this.endTyping()
    this.host.drive()
  }

  private closeMenu(restoreFocus: boolean): void {
    if (this.menu.hidden) return
    this.menu.hidden = true
    const anchor = this.menuAnchor
    this.menuAnchor = null
    anchor?.setAttribute('aria-expanded', 'false')
    if (restoreFocus && anchor?.isConnected) anchor.focus()
  }

  /** Dismiss the per-player mute menu on Escape and restore focus; true when consumed. */
  escape(): boolean {
    if (this.menu.hidden) return false
    this.closeMenu(true)
    return true
  }

  dispose(): void {
    chatLink.setOpener(null)
    chatLink.voice = null
    chatLink.setPersonMenu(null)
    chatLink.setEscape(null)
    for (const t of this.speaking.values()) clearTimeout(t)
    this.speaking.clear()
    clearTimeout(this.focusScrollTimer)
    this.focusScrollTimer = undefined
    this.keyboardOff?.()
    this.abort.abort()
    for (const u of this.unsubscribe) u()
    clearInterval(this.stripTimer)
    this.options.input.typing = false
    this.strip.remove(); this.menu.remove(); this.live.remove()
  }

  /** The closed card's summary, kept current here; the stack also refreshes it while open. */
  private syncSummary(): void {
    const text = this.summary()
    if (this.headSum.textContent !== text) this.headSum.textContent = text
  }

  private summary(): string {
    return chatTabSummary({
      tab: this.activeTab,
      unread: this.unread,
      hasVoice: this.hasVoice,
      voiceSummary: this.voiceSummary?.() ?? '',
    })
  }

  private syncTabs(): void {
    const cardOpen = this.card.classList.contains('is-open')
    this.tabsBar.hidden = !this.hasVoice || !cardOpen
    const messagesOn = this.activeTab === 'messages' || !this.hasVoice
    this.messagesTab.classList.toggle('is-on', messagesOn)
    this.messagesTab.setAttribute('aria-selected', String(messagesOn))
    this.messagesTab.tabIndex = messagesOn ? 0 : -1
    const voiceOn = this.hasVoice && !messagesOn
    this.voiceTab.classList.toggle('is-on', voiceOn)
    this.voiceTab.setAttribute('aria-selected', String(voiceOn))
    this.voiceTab.tabIndex = voiceOn ? 0 : -1
    this.messagesPane.hidden = !messagesOn
    this.voicePane.hidden = !voiceOn
    this.syncTabCues()
  }

  private syncTabCues(): void {
    const showUnread = this.unread > 0 && this.activeTab !== 'messages'
    if (this.tabCount.hidden !== !showUnread) this.tabCount.hidden = !showUnread
    const countText = showUnread ? (this.unread > 99 ? '99+' : String(this.unread)) : ''
    if (this.tabCount.textContent !== countText) this.tabCount.textContent = countText
    const msgLabel = showUnread ? `Messages, ${chatSummary(this.unread)}` : 'Messages'
    if (this.messagesTab.getAttribute('aria-label') !== msgLabel) this.messagesTab.setAttribute('aria-label', msgLabel)
    const voiceText = this.voiceSummary?.().trim() ?? ''
    const liveState = this.hasVoice && this.activeTab !== 'voice' ? voiceLiveState(voiceText) : 'off'
    this.voiceTab.classList.toggle('is-voice-live', liveState !== 'off')
    if (liveState === 'off') { if ('voiceState' in this.voiceTab.dataset) delete this.voiceTab.dataset.voiceState }
    else if (this.voiceTab.dataset.voiceState !== liveState) this.voiceTab.dataset.voiceState = liveState
    const voiceLabel = liveState !== 'off' ? `Voice, ${voiceText}` : 'Voice'
    if (this.voiceTab.getAttribute('aria-label') !== voiceLabel) this.voiceTab.setAttribute('aria-label', voiceLabel)
  }

  private wasOpen = false
  private onShown(): void {
    this.syncTabs()
    // Only a change between closed and open matters; the stack toggles other classes as it eases.
    const open = this.isOpen
    if (!open) {
      this.endTyping()
      this.closeMenu(false)
    }
    if (open === this.wasOpen) return
    this.wasOpen = open
    this.renderStrip()
    if (!open) return
    if (this.activeTab === 'messages') {
      this.renderLog()
      this.log.scrollTop = this.log.scrollHeight
      this.syncStatus()
      this.resizeComposer()
      this.readIfSeen()
    }
  }

  private resizeComposer(): void {
    if (!this.form.clientWidth) return
    const field = this.field, form = this.form
    const fieldStyle = getComputedStyle(field)
    const rawLineHeight = parseFloat(fieldStyle.lineHeight)
    const lineHeight = Number.isFinite(rawLineHeight) && rawLineHeight > 0
      ? rawLineHeight
      : (parseFloat(fieldStyle.fontSize) || 14) * 1.4
    const formWidth = form.clientWidth
    const gap = parseFloat(getComputedStyle(form).columnGap) || 0
    const sendStyle = getComputedStyle(this.send)
    const label = document.createRange()
    label.selectNodeContents(this.send)
    const sendWidth = Math.ceil((label.getBoundingClientRect().width || 0)
      + (parseFloat(sendStyle.paddingLeft) || 0) + (parseFloat(sendStyle.paddingRight) || 0)
      + (parseFloat(sendStyle.borderLeftWidth) || 0) + (parseFloat(sendStyle.borderRightWidth) || 0))

    // Always classify the draft at the width beside Send. Once expanded, require a little
    // clearance before returning to one row so rounding and tiny resizes cannot flip it.
    const wasMultiline = form.classList.contains('is-multiline')
    this.measure.value = field.value
    const countLines = (width: number) => {
      this.measure.style.width = `${Math.max(1, width)}px`
      return Math.round(this.measure.scrollHeight / lineHeight)
    }
    const multiline = !!field.value && countLines(formWidth - sendWidth - gap - (wasMultiline ? 4 : 0)) > 1
    form.classList.toggle('is-multiline', multiline)
    if (!multiline) {
      field.style.removeProperty('height')
      return
    }

    // In a short landscape viewport, keep Send beside the scrolling draft and leave
    // one message visible. Measure wrapping at the narrower width in that layout.
    const compact = form.classList.contains('is-compact')
    const viewport = window.visualViewport
    const visibleTop = viewport?.offsetTop ?? 0
    const visibleBottom = visibleTop + (viewport?.height ?? window.innerHeight)
    const stack = this.card.closest('.wi-cards')?.getBoundingClientRect()
    const bottom = Math.min(visibleBottom, stack?.bottom ?? visibleBottom)
    const top = Math.max(visibleTop, this.body.getBoundingClientRect().top)
    const padding = (parseFloat(fieldStyle.paddingTop) || 0) + (parseFloat(fieldStyle.paddingBottom) || 0)
    // Keep room for Send, the divider and some history before giving more lines to the draft.
    const historyFloor = compact ? 32 : 72 // One line with padding, or the inspector's usual minimum.
    const room = compact
      ? this.messagesPane.clientHeight - gap - 1 - historyFloor - padding
      : bottom - top - this.send.offsetHeight - 2 * gap - historyFloor - padding
    const cap = Math.max(compact ? 1 : 3, Math.min(5, Math.floor(room / lineHeight)))
    const lines = Math.min(cap, Math.max(2, countLines(compact ? formWidth - sendWidth - gap : formWidth)))
    field.style.height = `${Math.ceil(lines * lineHeight + padding)}px`
    if (document.activeElement === field && field.selectionStart === field.value.length) {
      field.scrollTop = field.scrollHeight
    }
  }

  /**
   * While the field has focus on a phone, keep the panel's foot above the on-screen keyboard:
   * the layout viewport does not shrink for it on every phone, the visual viewport does. The
   * panel's height gives way, the stack scrolls, and the field is brought back into view.
   */
  private followKeyboard(on: boolean): void {
    this.keyboardOff?.(); this.keyboardOff = undefined
    const panel = this.card.closest<HTMLElement>('.world-inspector')
    const reset = () => {
      panel?.style.removeProperty?.('max-height')
      this.form.classList.remove('is-compact')
      this.resizeComposer()
    }
    const vv = window.visualViewport
    if (!on || !vv || !panel) return reset()
    // On the Pixel in #1228 the keyboard began 24 CSS px above Chrome's reported
    // bottom. Leave the usual 8 px gap alone outside Android Chrome.
    const clearance = 8 + (/\bAndroid\b.*\bChrome\//.test(navigator.userAgent) ? 24 : 0)
    const sync = () => {
      const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))
      if (!covered) return reset()
      const top = panel.getBoundingClientRect().top
      panel.style.maxHeight = `${Math.max(120, vv.offsetTop + vv.height - top - clearance)}px`
      // A stacked three-line draft, Send and one log entry need about 175 px.
      this.form.classList.toggle('is-compact', panel.classList.contains('is-single') && this.messagesPane.clientHeight < 175)
      this.resizeComposer()
      this.form.scrollIntoView({ block: 'nearest' })
    }
    vv.addEventListener('resize', sync); vv.addEventListener('scroll', sync)
    this.keyboardOff = () => { vv.removeEventListener('resize', sync); vv.removeEventListener('scroll', sync) }
    sync()
  }

  private markSpeaker(id: number): void {
    if (!chatOverlay.value) return
    const plate = document.querySelector<HTMLElement>(`.vehicle-nameplate[data-vehicle="${id}"]`)
    clearTimeout(this.speaking.get(id))
    if (!plate) return
    plate.classList.remove('is-speaking'); void plate.offsetWidth; plate.classList.add('is-speaking')
    this.speaking.set(id, setTimeout(() => { plate.classList.remove('is-speaking'); this.speaking.delete(id) }, SPEAKING_MS))
  }

  private onKey(e: KeyboardEvent): void {
    if (!this.menu.hidden && e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation()
      this.closeMenu(true)
      return
    }
    if (e.code !== CHAT_KEY || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return
    const t = e.target
    if (t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return
    if (!chatShow.value || !this.options.canOpen()) return
    e.preventDefault(); e.stopImmediatePropagation()
    this.openAndFocus()
  }

  private showHandedBack(): void {
    this.field.value = this.handedBack.join(' ')
    this.resizeComposer(); this.syncSend()
  }

  private submit(): void {
    const text = this.field.value
    // Enter on an empty field is the way back to driving, as Escape is.
    if (!text.trim()) { this.leave(); return }
    if (this.options.channel.send(text)) { this.field.value = ''; this.handedBack = []; this.resizeComposer() }
    this.syncStatus()
  }

  private onLine(line: ChatLine): void {
    if (line.system || !line.bot) this.announce(line)
    if (this.isMessagesVisible) {
      const stick = this.atBottom()
      this.log.querySelector('.chat-empty')?.remove()
      this.log.append(this.lineElement(line, true))
      while (this.log.children.length > 120) this.log.firstElementChild!.remove()
      if (stick || line.mine) this.log.scrollTop = this.log.scrollHeight
      else this.addUnread(line)
    } else {
      this.addUnread(line)
      this.renderStrip()
    }
    this.syncSummary()
  }

  /** Screen readers hear people's lines and notes; bot chatter is in the log for those who look. */
  private announce(line: ChatLine): void {
    const p = document.createElement('p')
    p.textContent = line.system ? line.text : `${line.mine ? 'You' : line.name}: ${line.text}`
    this.live.append(p)
    while (this.live.children.length > 3) this.live.firstElementChild!.remove()
  }

  private addUnread(line: ChatLine): void {
    if (line.mine || line.system) return
    this.unread++
    if (!line.bot) this.unreadPerson = line
    this.publishUnread()
  }

  /** The log is open and its newest lines are in view: they have been read. */
  private readIfSeen(): void {
    if (!this.unread || !this.isMessagesVisible || !this.atBottom()) return
    this.unread = 0; this.unreadPerson = null
    this.publishUnread()
  }

  /** One source for the unread count: the card's summary, tab pill and left column's row. */
  private publishUnread(): void {
    chatLink.setUnread(this.unread, !!this.unreadPerson)
    this.syncSummary()
    this.syncTabCues()
    this.card.classList.toggle('has-unread', this.unread > 0)
    const who = this.unreadPerson ? `, including one from ${this.unreadPerson.name}` : ''
    this.headToggle.setAttribute('aria-label', this.unread ? `Chat, ${this.unread} unread${who}` : 'Chat')
  }

  private atBottom(): boolean {
    return this.log.scrollHeight - this.log.scrollTop - this.log.clientHeight < 24
  }

  private redraw(): void {
    // "Show chat" off: the card and the strip go, and the field cannot be reached.
    this.card.classList.toggle('is-off', !chatShow.value)
    if (!chatShow.value) {
      this.endTyping()
      this.closeMenu(false)
    }
    // Lines now hidden (a mute, bots hidden) stop counting as unread.
    const visible = this.options.channel.visible()
    const shown = new Set(visible.map((l) => l.seq))
    if (this.unreadPerson && !shown.has(this.unreadPerson.seq)) this.unreadPerson = null
    if (this.unread) this.unread = Math.min(this.unread, visible.filter((l) => !l.mine && !l.system).length)
    this.publishUnread()
    this.renderStrip()
    if (this.isMessagesVisible) { this.renderLog(); this.syncStatus() }
  }

  private renderLog(): void {
    this.log.replaceChildren(...this.options.channel.visible().map((l) => this.lineElement(l, false)))
    if (!this.log.children.length) {
      const empty = document.createElement('li'); empty.className = 'chat-empty'
      // A touch screen has no Y key: the field below is the way in there (the owner's iPhone review).
      if (this.host.element.classList.contains('has-touch')) empty.textContent = 'Nothing said yet. Say hello below.'
      else empty.append('Nothing said yet. Press ', keycap('Y'), ' to say hello.')
      this.log.append(empty)
    }
  }

  private renderStrip(): void {
    if (this.isOpen || !chatOverlay.value || !chatShow.value) { if (this.strip.childElementCount > 0) this.strip.replaceChildren(); return }
    const now = performance.now()
    const recent = this.options.channel.visible().filter((l) => now - l.at < STRIP_MS).slice(-STRIP_LINES)
    const keep = new Set<string>()
    for (let i = 0; i < recent.length; i++) keep.add(String(recent[i].seq))
    const children = this.strip.children
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i] as HTMLElement
      if (!keep.has(child.dataset.seq!)) child.remove()
    }
    for (let i = 0; i < recent.length; i++) {
      const l = recent[i]
      if (!this.strip.querySelector(`[data-seq="${l.seq}"]`)) this.strip.append(this.lineElement(l, true, 'div'))
    }
  }

  private fadeStrip(): void {
    const children = this.strip.children
    if (this.isOpen || children.length === 0) { this.strip.classList.remove('is-yielding'); return }
    // Step back when a vehicle's name label or a readout passes behind the strip.
    const box = this.strip.getBoundingClientRect()
    let under = false
    const blockers = document.querySelectorAll<HTMLElement>('.mira-nametags > *, .fh-read')
    for (let i = 0; i < blockers.length; i++) {
      const el = blockers[i]
      if (el.style.display === 'none') continue
      const r = el.getBoundingClientRect()
      if (r.width > 0 && r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom) { under = true; break }
    }
    this.strip.classList.toggle('is-yielding', under)
    const now = performance.now()
    const lines = this.options.channel.lines
    for (let i = children.length - 1; i >= 0; i--) {
      const child = children[i] as HTMLElement
      const seq = child.dataset.seq
      const line = lines.find((l) => String(l.seq) === seq)
      if (!line || now - line.at > STRIP_MS) child.classList.add('is-leaving')
      if (!line || now - line.at > STRIP_MS + 700) child.remove()
    }
  }

  private lineElement(line: ChatLine, fresh: boolean, tag: 'li' | 'div' = 'li'): HTMLElement {
    const row = document.createElement(tag)
    row.className = `chat-line${line.system ? ' is-system' : ''}${line.bot ? ' is-bot' : ''}${line.mine ? ' is-mine' : ''}${fresh ? ' is-new' : ''}`
    row.dataset.seq = String(line.seq)
    const inLog = tag === 'li'
    const content = document.createElement('div')
    content.className = inLog ? 'chat-message' : 'chat-bubble-content'
    row.append(content)
    if (line.system) { content.textContent = line.text; return row }
    // In the log the name opens the mute menu; over the game (the strip) it is plain text, as
    // the strip takes no touches.
    const name = document.createElement(inLog ? 'button' : 'span')
    if (name instanceof HTMLButtonElement) {
      name.type = 'button'; name.title = line.mine ? '' : `Options for ${line.name}`
      if (line.mine) name.disabled = true
      else { name.setAttribute('aria-haspopup', 'menu'); name.setAttribute('aria-expanded', 'false') }
    }
    name.className = 'chat-name'; name.dataset.from = String(line.from); name.dataset.name = line.name
    name.style.color = legibleTint(line.color)
    // A bot's name leads with the bot mark (playerMarks.ts), the creator's with the creator mark,
    // in the same colour; screen readers hear "Bot" or "Creator".
    name.append(...markedName({ name: line.name, bot: line.bot, color: line.color, role: line.role }, line.mine ? 'You' : line.name))
    content.append(name)
    const text = document.createElement('span'); text.className = 'chat-text'; text.textContent = line.text
    content.append(text)
    if (!inLog) return row
    const safeDate = Number.isFinite(line.wall) ? new Date(line.wall) : new Date(0)
    const validWall = !Number.isNaN(safeDate.getTime())
    const formattedTime = validWall ? timeOf(safeDate.getTime()) : ''
    const time = document.createElement('time'); time.className = 'chat-time'
    if (validWall) time.dateTime = safeDate.toISOString()
    time.textContent = formattedTime
    row.append(time)
    return row
  }

  private onLogClick(e: MouseEvent): void {
    const target = e.target as HTMLElement
    const name = target.closest<HTMLButtonElement>('.chat-name')
    if (name && !name.disabled) { this.showMenu(Number(name.dataset.from), name, name.dataset.name ?? ''); return }
    // A tap on a line shows its time (hover does on a desktop).
    target.closest('.chat-line')?.classList.toggle('show-time')
  }

  /** Mute or unmute one player's lines, on this screen only, for this visit. */
  private showMenu(id: number, anchor: HTMLElement, label: string): void {
    this.closeMenu(false)
    const muted = this.options.channel.muted.has(id)
    const item = document.createElement('button'); item.type = 'button'; item.setAttribute('role', 'menuitem')
    item.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${muted ? SPEAKER_ICON : SPEAKER_MUTED_ICON}"/></svg>`
    const action = document.createElement('span')
    action.textContent = muted ? `Unmute ${label}` : `Mute ${label}`
    item.append(action)
    item.addEventListener('click', () => {
      this.closeMenu(false)
      this.options.channel.mute(id, !muted)
      this.host.muteNotice(id, muted ? undefined : `${label} muted. You can unmute them in the Players card.`)
      // Muting rebuilds the log and removes the name that opened the menu.
      const target = anchor.isConnected ? anchor : this.log
      target.focus({ preventScroll: true })
    })
    this.menu.replaceChildren(item)
    this.menuAnchor = anchor
    anchor.setAttribute('aria-expanded', 'true')
    this.menu.setAttribute('aria-label', `Options for ${label}`)
    const box = anchor.getBoundingClientRect()
    this.menu.hidden = false
    const menuBox = this.menu.getBoundingClientRect()
    const pad = 8
    const vw = typeof innerWidth === 'number' && innerWidth > 0 ? innerWidth : 1024
    const vh = typeof innerHeight === 'number' && innerHeight > 0 ? innerHeight : 768
    const menuW = menuBox.width > 0 ? menuBox.width : 180
    const menuH = menuBox.height > 0 ? menuBox.height : 40
    const left = Math.max(pad, Math.min(vw - menuW - pad, box.left))
    const below = box.bottom + 4
    const top = below + menuH <= vh - pad
      ? Math.max(pad, below)
      : Math.max(pad, Math.min(vh - menuH - pad, box.top - menuH - 4))
    this.menu.style.left = `${Math.round(left)}px`
    this.menu.style.top = `${Math.round(top)}px`
    item.focus({ preventScroll: true })
  }

  private syncSend(): void {
    this.send.disabled = !this.options.channel.canSend().ok || !this.field.value.trim()
  }

  private syncStatus(): void {
    const can = this.options.channel.canSend()
    this.status.hidden = can.ok
    this.status.textContent = can.ok ? '' : can.why
    this.field.disabled = !can.ok
    this.syncSend()
  }

  private syncHand(): void {
    this.strip.classList.toggle('is-left-hand', Boolean(leftHanded.value))
  }
}
