/**
 * "In this world" (#1155): browse categories in place of the sidebar cards or type to
 * see world matches alongside filtered settings. Picking a row guides the player there.
 */
import { FIND_CHIPS, asksCreature, asksWayOut, isBelow, offsetTo, toGo, whereWord, type FindGroup, type WorldFind } from '../../world/guide/worldIndex'
import { setLiveText } from '../liveText'
import { botMark } from '../playerMarks'
import { distanceText } from '../units'
import './world-finder.css'

export interface FinderSource {
  /** What answers to `query`, or a whole category, nearest first. */
  find(query: string, groups?: readonly FindGroup[]): WorldFind[]
  /** Where the player is, or null outside a world. */
  from(): { x: number; y: number; z: number } | null
  size(): number
  /** The camera's heading, which the rows' arrows turn against. */
  heading(): number
  pinned(): WorldFind | null
  isPinned(find: WorldFind): boolean
  pick(find: WorldFind): void
  /** Bring a listed animal's place up to date. */
  follow(find: WorldFind): void
}

/** A bot takes the mark it has everywhere else (playerMarks.ts). */
const ICONS: Record<Exclude<FindGroup, 'driver'>, string> = {
  creature: 'M12 12c-2.600 0-4.700 2.400-4.700 4.500 0 1.500 1.100 2.500 2.500 2.500.9 0 1.400-.4 2.200-.4s1.300.4 2.200.4c1.400 0 2.500-1 2.500-2.500 0-2.100-2.100-4.500-4.700-4.500ZM4.500 10a1.300 1.700 0 1 0 2.600 0 1.300 1.700 0 1 0-2.600 0ZM8.200 6.500a1.300 1.700 0 1 0 2.600 0 1.300 1.700 0 1 0-2.600 0ZM13.200 6.500a1.300 1.700 0 1 0 2.600 0 1.300 1.700 0 1 0-2.600 0ZM16.900 10a1.300 1.700 0 1 0 2.600 0 1.300 1.700 0 1 0-2.600 0Z',
  cave: 'M3 19c0-9 4-14 9-14s9 5 9 14h-5c0-5-1.500-8-4-8s-4 3-4 8Z',
  peak: 'M2.500 19 9 7l3.500 6L15 9l6.500 10ZM7 11l2 1.500 2-1.500',
  base: 'M4 19v-5a8 8 0 0 1 16 0v5ZM12 6V3M4 14h16M10 19v-3h4v3',
  water: 'M3 9c3-3 6 3 9 0s6 3 9 0M3 15c3-3 6 3 9 0s6 3 9 0',
  landmark: 'M12 21c-5-6-7-8.500-7-12a7 7 0 0 1 14 0c0 3.500-2 6-7 12Zm0-9.500a2.500 2.500 0 1 0 0-5 2.500 2.500 0 0 0 0 5Z',
  exit: 'M10 4H5v16h5M13 8l4 4-4 4M17 12H9',
}
const glyph = (path: string, name: string) => `<svg class="${name}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${path}"/></svg>`
/** Points up; turned toward the target. */
export const GUIDE_DART = 'M12 3 19 20 12 16 5 20Z'

/** Screen turn, in degrees, of an arrow toward a world offset for a camera facing `heading`. */
export function dartTurn(dx: number, dz: number, heading: number): number {
  const turn = Math.atan2(dx, -dz) + heading
  return Math.round(Math.atan2(Math.sin(turn), Math.cos(turn)) * 180 / Math.PI)
}

/** The same, or straight down the screen for a place below. */
export const guideTurn = (below: boolean, dx: number, dz: number, heading: number): number => below ? 180 : dartTurn(dx, dz, heading)

/** Seconds between the rows' distance updates. */
const REFRESH = 0.25

interface Row { find: WorldFind; activity?: HTMLElement; button: HTMLButtonElement; where: HTMLElement; dart: HTMLElement; turn: number; below: boolean }

export class WorldFinder {
  readonly element = document.createElement('section')
  private readonly chips = document.createElement('div')
  private readonly list = document.createElement('div')
  private readonly note = document.createElement('p')
  private rows: Row[] = []
  private chip = ''
  private query = ''
  private focused = false
  private since = 0
  private wayOutShown = false

  constructor(private readonly input: HTMLInputElement, private readonly source: FinderSource, signal: AbortSignal) {
    this.element.className = 'world-finder wi-glass'; this.element.hidden = true
    this.element.setAttribute('aria-label', 'In this world')
    const title = document.createElement('h3'); title.textContent = 'In this world'
    this.chips.className = 'finder-chips'; this.chips.setAttribute('role', 'group'); this.chips.setAttribute('aria-label', 'Find by kind')
    for (const { id, label } of FIND_CHIPS) {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'finder-chip'
      button.dataset.chip = id; button.textContent = label; button.setAttribute('aria-pressed', 'false')
      button.addEventListener('click', () => { this.chip = this.chip === id ? '' : id; this.refresh() }, { signal })
      this.chips.append(button)
    }
    this.list.className = 'finder-list'
    this.note.className = 'finder-note'; this.note.setAttribute('role', 'status')
    this.element.append(title, this.chips, this.list, this.note)

    // A press in the card keeps the field focused, so the keyboard stays and the card does not close under it.
    this.element.addEventListener('pointerdown', event => { if (event.pointerType !== 'touch') event.preventDefault() }, { signal })
    const within = (node: EventTarget | null) => node instanceof Node && (node === input || this.element.contains(node))
    const enter = () => { if (!this.focused) { this.focused = true; this.refresh() } }
    const leave = (event: FocusEvent) => {
      // A touch on the card's bare glass focuses nothing; the card's own `outside` below closes it.
      if (within(event.relatedTarget) || !event.relatedTarget && this.pressed) return
      this.blur()
    }
    input.addEventListener('focus', enter, { signal }); this.element.addEventListener('focusin', enter, { signal })
    input.addEventListener('blur', leave, { signal }); this.element.addEventListener('focusout', leave, { signal })
    window.addEventListener('pointerdown', event => {
      this.pressed = within(event.target)
      if (!this.pressed && this.focused) this.blur()
    }, { capture: true, signal })
    // A completed press must not swallow a later Escape, blur or waypoint pick. Safari takes the focus
    // from the field after a touch's pointerup and before its click, so a touch is held until the click.
    const release = () => { this.pressed = false }
    window.addEventListener('pointerup', event => { if (event.pointerType !== 'touch') release() }, { capture: true, signal })
    window.addEventListener('pointercancel', release, { capture: true, signal })
    window.addEventListener('click', release, { capture: true, signal })
    input.addEventListener('input', () => this.search(input.value), { signal })
    input.addEventListener('search', () => this.search(input.value), { signal })
    input.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || this.element.hidden || !this.rows.length) return
      if (event.key === 'ArrowDown') { event.preventDefault(); this.rows[0].button.focus() }
      else if (event.key === 'Enter' && !event.repeat) { event.preventDefault(); this.pick(this.rows[0].find) }
    }, { signal })
    this.list.addEventListener('keydown', event => {
      const at = this.rows.findIndex(row => row.button === document.activeElement)
      if (at < 0 || event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
      event.preventDefault(); event.stopPropagation()
      if (event.key === 'ArrowUp' && at === 0) input.focus()
      else this.rows[Math.min(this.rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))].button.focus()
    }, { signal })
  }
  private pressed = false
  private shown = false

  /** True while the player is looking for something: the deep sea is surveyed then. */
  get active(): boolean { return this.shown && !this.element.hidden }

  search(query: string): void {
    const next = query.trim()
    if (next === this.query) return
    this.query = next
    if (next) this.chip = ''
    this.refresh()
  }

  /** Escape empties the field without an input event (Inspector), so its text is read again here. */
  private blur(): void { this.focused = false; this.chip = ''; this.query = this.input.value.trim(); this.refresh() }

  private pick(find: WorldFind): void {
    this.source.pick(find)
    // Touch and keyboard can focus a result instead of the field that Shell blurs.
    const active = document.activeElement
    if (active instanceof HTMLElement && this.list.contains(active)) active.blur()
    this.sync()
  }

  /** Look again: the query or the category changed, or more of the world is known. */
  refresh(): void {
    const from = this.source.from()
    const open = !!from && (this.query !== '' || this.focused)
    const chip = FIND_CHIPS.find(c => c.id === this.chip)
    let finds: WorldFind[] = []
    if (open) {
      this.wayOutShown = this.source.find('', ['exit']).length > 0
      const pinned = this.source.pinned()
      finds = this.query ? this.source.find(this.query) : chip ? this.source.find('', chip.groups) : pinned ? [pinned] : []
    }
    this.element.classList.toggle('is-browsing', open && !this.query)
    this.chips.hidden = this.query !== ''
    for (const button of this.chips.children as HTMLCollectionOf<HTMLButtonElement>) {
      button.setAttribute('aria-pressed', String(button.dataset.chip === this.chip))
      if (button.dataset.chip === 'exit') button.hidden = !this.wayOutShown
    }
    const note = chip && !finds.length ? `No ${chip.label.toLowerCase()} here right now.`
      : this.query && !this.wayOutShown && asksWayOut(this.query) ? 'You are out in the open already.'
        : !finds.length && asksCreature(this.query) ? 'None of those here right now.' : ''
    // Nothing here by that name: the settings below may still answer, so the card steps aside.
    this.show(open && (!this.query || finds.length > 0 || note !== ''))
    this.note.hidden = !note; setLiveText(this.note, note)
    this.build(finds)
  }

  private show(on: boolean): void { if (this.element.hidden === on) this.element.hidden = !on }

  private build(finds: readonly WorldFind[]): void {
    const held = this.rows.find(row => row.button === document.activeElement)?.find.id
    this.rows = finds.map(find => {
      const button = document.createElement('button'); button.type = 'button'; button.className = 'finder-row'
      button.innerHTML = `${find.group === 'driver' ? '' : glyph(ICONS[find.group], 'finder-icon')}<span class="finder-name"></span><span class="finder-where"></span>${glyph(GUIDE_DART, 'finder-dart')}`
      if (find.group === 'driver') { const mark = botMark(); mark.classList.add('finder-icon'); button.prepend(mark) }
      const name = button.querySelector<HTMLElement>('.finder-name')!
      name.textContent = find.name
      const activity = find.activity ? document.createElement('small') : undefined
      if (activity) name.append(activity)
      else if (find.kind !== find.name && find.group !== 'creature') { const kind = document.createElement('small'); kind.textContent = find.kind; name.append(kind) }
      button.addEventListener('click', () => this.pick(find))
      return { find, button, activity, where: button.querySelector<HTMLElement>('.finder-where')!, dart: button.querySelector<HTMLElement>('.finder-dart')!, turn: NaN, below: false }
    })
    this.list.replaceChildren(...this.rows.map(row => row.button))
    this.list.hidden = !this.rows.length
    this.sync()
    if (held) this.rows.find(row => row.find.id === held)?.button.focus()
  }

  /** Distances, bearings and which row is being guided to. The order stays until the next search. */
  private sync(): void {
    const from = this.source.from(); if (!from) return
    const size = this.source.size(), heading = this.source.heading()
    for (const row of this.rows) {
      const { find } = row
      this.source.follow(find)
      if (row.activity && find.activity) setLiveText(row.activity, find.activity())
      const to = offsetTo(from, find, size), rise = find.y - from.y
      row.below = isBelow(find, to.distance, rise, row.below)
      setLiveText(row.where, `${distanceText(toGo(find, to.distance, rise))} ${whereWord(row.below, to.x, to.z)}`)
      const turn = guideTurn(row.below, to.x, to.z, heading)
      if (turn !== row.turn) { row.turn = turn; row.dart.style.rotate = `${turn}deg` }
      const pressed = String(this.source.isPinned(find))
      if (row.button.getAttribute('aria-pressed') !== pressed) row.button.setAttribute('aria-pressed', pressed)
    }
  }

  /** `shown`: the sidebar is open. Opened again with a query still in the field, it looks afresh. */
  update(dt: number, shown: boolean): void {
    const opened = shown && !this.shown
    this.shown = shown
    if (!shown || this.element.hidden) return
    if (opened) { this.refresh(); return }
    this.since += dt
    if (this.since < REFRESH) return
    this.since = 0
    this.sync()
  }
}
