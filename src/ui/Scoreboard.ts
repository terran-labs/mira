import { formatInt } from './formatNumber'
import { setLiveText } from './liveText'
import { pausedNote } from './pausedNote'
import { chatLink } from './chat/chatLink'
import { markedName, type MarkedPlayer } from './playerMarks'
import { labelLevel, rowLabels, type PlayerWhereabouts } from './players/rowLabel'
import { mutedIcon, slottedName, vehicleIcon } from './players/icons'
export interface ScoreRow { name: string; score: number; self: boolean; it: boolean; flags: string }
/** Preserve networking's text API; parse only its explicit row markers and score column. */
export function parseScoreRow(line: string): ScoreRow | null {
  const match = /^([ >])\s+(.+?)\s+(-?\d+)\s{2,}((?:(?:\[IT\]|\[KING\]|\(you\)|\(host\)|\(out\)|\(stuck\)|\(paused\)|\(not responding\))\s*)*)$/.exec(line)
  if (!match) return null
  return { name: match[2].trim(), score: Number(match[3]), self: match[4].includes('(you)'), it: match[1] === '>' || match[4].includes('[IT]'), flags: match[4].trim() }
}
/** Everyone in the room as their names are shown (main.ts, from the room's roster). */
export interface RosterPlayer extends MarkedPlayer, PlayerWhereabouts {
  id: number
  /** The vehicle they drive (shared/protocol.ts WireVehicleKind). */
  kind?: string
  /** Muted for everyone by a moderator: the room's mute, shown to all. */
  mutedForAll?: boolean
  /** Mira's creator (feat/creator-badge). */
  role?: 'creator'
}
export type PlayerRoster = () => readonly RosterPlayer[]

export interface SessionPlayer extends RosterPlayer {
  score: number
  self: boolean
  host: boolean
  it: boolean
  king: boolean
  paused: boolean
  /** Their microphone is open to the room; undefined when nobody can say (pausedNote.ts). */
  micOpen?: boolean
  /** Muted for me: this screen hides their chat (src/net/chat.ts). Only the muter sees it. */
  muted: boolean
}

/**
 * The Players card's richer rows (ui/player-panel): each row opens the player panel,
 * and carries the device and place label, the muted speaker and the vehicle silhouette. The
 * HUD's boards share this class without it.
 */
export interface RowPanel {
  /** Restore this player's chat on this screen only. */
  unmute(id: number): void
  /** A row was clicked, tapped or pressed: open, pin or close that player's panel. */
  pick(id: number, button: HTMLButtonElement, keyboard: boolean): void
  /** The mouse rests on a row (the desktop tooltip). */
  hoverRow(id: number, button: HTMLButtonElement): void
  /** The mouse left a row. */
  leave(): void
  /** The player whose panel is open, for aria-expanded. */
  openId(): number | null
}

interface DisplayRow extends ScoreRow {
  player?: RosterPlayer
  paused: boolean
  micOpen?: boolean
  muted: boolean
  mutedForAll: boolean
}

interface RowEntry {
  element: HTMLElement
  label: string
  rich: boolean
  nameEl: HTMLElement
  flagsEl: HTMLElement
  scoreEl: HTMLElement
  metaEl?: HTMLElement
  mutedEl?: HTMLElement
}

/** True for a player or mode event line that should trigger a live toast notification, excluding static status headers. */
export function isToastEventLine(line: string): boolean {
  return !/^(net:|host:|mode:|hill:)/.test(line) && /joined|left|tagged| is it|locked|unlocked|(opened|closed) building|who builds in it/i.test(line)
}

export class Scoreboard {
  private detailSignature: string | undefined
  private rowLines: string | undefined
  private players?: readonly SessionPlayer[]
  private previousEvents = new Set<string>()
  private rows = new Map<string, RowEntry>()

  private fitQueued = 0
  private readonly abort = new AbortController()
  private readonly resize?: ResizeObserver
  private readonly measure = document.createElement('canvas').getContext('2d')

  constructor(private readonly host: HTMLElement, private readonly notify: (text: string) => void, private readonly panel?: RowPanel) {
    const signal = this.abort.signal
    host.addEventListener('click', (event) => {
      if (panel) {
        // Anywhere on a player's row opens their panel; the name is the row's real button.
        const row = (event.target as Element).closest<HTMLElement>('.score-row.is-rich')
        const button = row?.querySelector<HTMLButtonElement>('button.score-name')
        if (button && (event.target as Element).closest('.score-unmute')) {
          panel.unmute(Number(button.dataset.id))
          button.focus({ preventScroll: true })
          return
        }
        // detail 0: Enter or Space on the focused name, not a pointer.
        if (button) panel.pick(Number(button.dataset.id), button, (event as MouseEvent).detail === 0)
        return
      }
      // The local text mute menu, from a name on a board without the panel.
      const name = (event.target as Element).closest<HTMLButtonElement>('button.score-name')
      if (name) chatLink.openPersonMenu(Number(name.dataset.id), name, name.dataset.name ?? '')
    }, { signal })
    if (panel) {
      host.addEventListener('pointerover', event => {
        if (event.pointerType !== 'mouse') return
        const button = (event.target as Element).closest('.score-row.is-rich')?.querySelector<HTMLButtonElement>('button.score-name')
        if (button) panel.hoverRow(Number(button.dataset.id), button)
      }, { signal })
      host.addEventListener('pointerout', event => {
        if (event.pointerType !== 'mouse') return
        const from = (event.target as Element).closest('.score-row.is-rich')
        if (from && !from.contains(event.relatedTarget as Node | null)) panel.leave()
      }, { signal })
    }
    // The sidebar is resizable: the label is chosen by the width each row actually has.
    if (panel && typeof ResizeObserver !== 'undefined') {
      this.resize = new ResizeObserver(() => this.queueFit())
      this.resize.observe(host)
    }
  }

  /** The name button of a player's row in this board, if shown. */
  nameButton(id: number): HTMLButtonElement | null {
    return this.host.querySelector<HTMLButtonElement>(`.score-row.is-rich > button.score-name[data-id="${id}"]`)
  }

  /** aria-expanded follows the open panel (PlayerPanel calls this as it opens and closes). */
  syncExpanded(): void {
    const open = this.panel?.openId() ?? null
    for (const button of this.host.querySelectorAll<HTMLButtonElement>('.score-row.is-rich > button.score-name')) {
      const expanded = String(Number(button.dataset.id) === open)
      if (button.getAttribute('aria-expanded') !== expanded) button.setAttribute('aria-expanded', expanded)
    }
  }

  setStatus(lines: readonly string[], players?: readonly SessionPlayer[], details = true): void {
    const signature = (details || !players) && lines.length ? lines.join('\n') : ''
    if (players !== this.players || (!players && signature !== this.rowLines)) {
      this.players = players
      this.rowLines = players ? undefined : signature
      this.updateRows(lines, players)
    }
    const detailSignature = details ? signature : ''
    if (detailSignature === this.detailSignature) return
    this.detailSignature = detailSignature
    this.updateDetails(details ? lines : [])
  }

  private updateRows(lines: readonly string[], players?: readonly SessionPlayer[]): void {
    const display: DisplayRow[] = []
    if (players) {
      // Room identities are the source of the roster. Display names need not be unique.
      for (const player of players) display.push({
        player, name: player.name, score: player.score, self: player.self, it: player.it,
        paused: player.paused, micOpen: player.micOpen, muted: player.muted, mutedForAll: Boolean(player.mutedForAll),
        flags: [player.king ? '[KING]' : '', player.host ? '(host)' : ''].join(' '),
      })
    } else {
      for (const line of lines) {
        const row = parseScoreRow(line)
        if (row) display.push({ ...row, paused: row.flags.includes('(paused)'), muted: false, mutedForAll: false })
      }
    }

    const next = new Map<string, RowEntry>()
    const ordered: RowEntry[] = new Array(display.length)
    for (let index = 0; index < display.length; index++) {
      const row = display[index]
      const { player, name, self } = row
      const key = player ? `player-${player.id}` : `text-${index}`
      const label = `${name}\0${self ? 1 : 0}\0${player?.bot ? 1 : 0}\0${player?.color ?? ''}\0${player?.kind ?? ''}\0${player?.role ?? ''}`
      const previous = this.rows.get(key)
      const entry = previous?.label === label ? previous : this.rowEntry(row, label)
      this.updateRow(entry, row)
      next.set(key, entry)
      ordered[index] = entry
    }
    for (const [key, old] of this.rows) if (next.get(key) !== old) old.element.remove()
    let anchor: Element | null = this.host.querySelector(':scope > .score-detail[data-after-rows]')
    for (let i = ordered.length - 1; i >= 0; i--) {
      const element = ordered[i].element
      if (element.parentNode !== this.host || element.nextSibling !== anchor) this.host.insertBefore(element, anchor)
      anchor = element
    }
    this.rows = next
    if (this.panel) { this.syncExpanded(); this.queueFit() }
  }

  private updateDetails(lines: readonly string[]): void {
    const events = new Set<string>()
    const before: HTMLElement[] = [], after: HTMLElement[] = []
    const first = lines.findIndex(line => parseScoreRow(line))
    lines.forEach((line, index) => {
      if (parseScoreRow(line)) return
      const element = document.createElement('div')
      element.className = `score-detail${/^(net:|host:)/.test(line) ? ' is-developer' : ''}`
      element.textContent = line
      // Static status headers (net:, host:, mode:, hill:) render in the Players card only and never fire event toasts.
      if (isToastEventLine(line)) {
        events.add(line); if (!this.previousEvents.has(line)) this.notify(line)
      }
      if (first >= 0 && index > first) { element.dataset.afterRows = ''; after.push(element) }
      else before.push(element)
    })
    this.previousEvents = events
    for (const old of this.host.querySelectorAll(':scope > .score-detail')) old.remove()
    this.host.prepend(...before); this.host.append(...after)
  }

  private rowEntry(row: DisplayRow, label: string): RowEntry {
    const { player } = row
    if (this.panel && player) return this.richRowEntry(row, player, label)
    const element = document.createElement('div')
    element.className = 'score-row'
    const name = document.createElement(player && !row.self ? 'button' : 'span')
    name.className = 'score-name'; name.append(...markedName(player ?? { name: row.name, bot: false })); name.title = row.name
    if (player) element.dataset.playerId = String(player.id)
    if (name instanceof HTMLButtonElement && player) {
      name.type = 'button'; name.dataset.id = String(player.id); name.dataset.name = row.name
      name.title = `Options for ${row.name}`
    }
    const flagsEl = document.createElement('small')
    const scoreEl = document.createElement('strong')
    element.append(name, flagsEl, scoreEl)
    return { element, label, rich: false, nameEl: name, flagsEl, scoreEl }
  }

  private updateRow(entry: RowEntry, row: DisplayRow): void {
    const { element, rich, flagsEl, scoreEl } = entry
    element.classList.toggle('is-it', row.it)
    element.classList.toggle('is-self', row.self)
    let label = row.flags.includes('[KING]') ? 'KING' : row.it ? 'IT' : ''
    if (row.self) label = label ? `${label} · YOU` : 'YOU'
    if (row.flags.includes('(host)')) label = label ? `${label} · HOST` : 'HOST'
    // The rich row shows muting as the crossed speaker instead of the word.
    if (row.paused) label = label ? `${label} · ${pausedNote(row.micOpen)}` : pausedNote(row.micOpen)
    if (row.muted && !rich) label = label ? `${label} · MUTED` : 'MUTED'
    setLiveText(flagsEl, label)
    setLiveText(scoreEl, formatInt(row.score))
    if (rich && row.player) this.updateRich(entry, row, row.player)
  }

  /**
   * A row in the Players card: the name is a real button that opens the player panel;
   * after the name, flags and score (whose places other code relies on) come the device and place
   * label, the muted speaker, and the vehicle silhouette, which CSS pins to the far edge.
   */
  private richRowEntry(row: DisplayRow, player: RosterPlayer, label: string): RowEntry {
    const element = document.createElement('div')
    element.className = 'score-row is-rich'
    element.dataset.playerId = String(player.id)
    const name = document.createElement('button')
    name.type = 'button'; name.className = 'score-name'
    name.dataset.id = String(player.id); name.dataset.name = row.name
    name.setAttribute('aria-expanded', 'false'); name.setAttribute('aria-controls', 'player-panel')
    name.setAttribute('aria-haspopup', 'dialog')
    name.append(...slottedName(player)); name.title = row.self ? 'What others see about you' : `About ${row.name}`
    const flagsEl = document.createElement('small')
    const scoreEl = document.createElement('strong')
    const meta = document.createElement('span'); meta.className = 'score-meta'
    const muted = document.createElement('span'); muted.className = 'score-muted'
    const vehicle = document.createElement('span'); vehicle.className = 'score-vehicle'
    const icon = vehicleIcon(player.kind); if (icon) vehicle.append(icon)
    element.append(name, flagsEl, scoreEl, meta, muted, vehicle)
    return { element, label, rich: true, nameEl: name, flagsEl, scoreEl, metaEl: meta, mutedEl: muted }
  }

  private updateRich(entry: RowEntry, row: DisplayRow, player: RosterPlayer): void {
    const meta = entry.metaEl!
    // Bots have no device or place; a person's label is chosen by width (fit).
    const labels = player.bot ? [] : rowLabels(player)
    const key = labels.join('\n')
    if (meta.dataset.labels !== key) { meta.dataset.labels = key; meta.dataset.level = ''; this.queueFit() }
    // Local and room mutes can coexist. Only the local one offers a shortcut.
    const local = row.muted && !row.self
    const state = row.mutedForAll ? (local ? 'both' : 'all') : local ? 'me' : ''
    const muted = entry.mutedEl!
    if (muted.dataset.state !== state) {
      muted.dataset.state = state
      muted.replaceChildren()
      if (row.mutedForAll) muted.append(mutedIcon('Muted for everyone'))
      if (local) {
        const button = document.createElement('button')
        button.type = 'button'; button.className = 'score-unmute'
        button.setAttribute('aria-label', `Unmute ${player.name} for me`)
        if (!row.mutedForAll) button.append(mutedIcon('Muted for you'))
        button.append('Unmute')
        muted.append(button)
      }
    }
  }

  private queueFit(): void {
    if (this.fitQueued || this.abort.signal.aborted || typeof requestAnimationFrame === 'undefined') return
    this.fitQueued = requestAnimationFrame(() => { this.fitQueued = 0; if (!this.abort.signal.aborted) this.fit() })
  }

  dispose(): void {
    if (this.fitQueued) { cancelAnimationFrame(this.fitQueued); this.fitQueued = 0 }
    this.resize?.disconnect()
    this.abort.abort()
    this.rows.clear()
    this.previousEvents.clear()
  }

  /**
   * Choose each row's label level by the room it has: full, then device and country, then
   * nothing, so the name is never cut to make room (labelLevel). Reads layout once per row and
   * writes only when a level changes.
   */
  private fit(): void {
    for (const row of this.host.querySelectorAll<HTMLElement>(':scope > .score-row.is-rich')) {
      const meta = row.querySelector<HTMLElement>('.score-meta')!
      const labels = meta.dataset.labels ? meta.dataset.labels.split('\n') : []
      let level = -1
      if (labels.length && row.offsetParent) {
        const name = row.querySelector<HTMLElement>('.score-name')!
        const style = getComputedStyle(row)
        const gap = parseFloat(style.columnGap) || 0
        const inner = row.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0)
        let fixed = 0, shown = 0
        for (const child of row.children as unknown as Iterable<HTMLElement>) {
          // Empty parts still take a flex gap; parts hidden by CSS take nothing.
          if (child === name || child === meta || getComputedStyle(child).display === 'none') continue
          fixed += child.offsetWidth; shown++
        }
        fixed += gap * shown
        // The name's whole width even while the flex box squeezes it.
        const nameWidth = Math.max(name.scrollWidth, name.offsetWidth)
        const font = getComputedStyle(meta).font
        if (this.measure) this.measure.font = font
        const widths = labels.map(text => Math.ceil(this.measure?.measureText(text).width ?? text.length * 7))
        level = labelLevel(inner, nameWidth, fixed, widths, gap)
      }
      const text = level >= 0 ? labels[level] : ''
      if (meta.textContent !== text) meta.textContent = text
      // Only a change is written: fit runs after every change to the board's rows, and Chrome
      // treats rewriting an attribute with its own value as a change that needs styling again.
      if (meta.dataset.level !== String(level)) meta.dataset.level = String(level)
    }
  }
}
