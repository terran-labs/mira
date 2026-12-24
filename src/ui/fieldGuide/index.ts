/**
 * The Field guide, mounted (issue #885): the one thing the shell touches.
 *
 * `mountFieldGuide` adds a Field guide button to the pause screen's row of buttons (shown only
 * while the setting is on), opens the card from it, and returns an `update` the shell calls
 * each frame with where the player is. A first meeting saves the page and says so in a toast;
 * the page is read later, from the pause screen, so nothing interrupts the drive.
 *
 * With the setting off (its default) the button is hidden, `update` returns at once, and the
 * saved guide is never read: nothing is drawn, stored or computed.
 */
import { params } from '../../../shared/params'
import { FieldGuideCard } from './FieldGuideCard'
import { fieldGuideOn } from './setting'
import { FieldGuideStore, type GuideStorageLike } from './store'
import { FieldGuideWatch } from './watch'

/** An open book, drawn in the pause row's own stroke (pause-screen.css .pause-icon). */
const GUIDE_ICON = 'M12 6.6C10 5 7.4 4.6 4 4.8v13c3.4-.2 6 .2 8 1.8 2-1.6 4.6-2 8-1.8v-13c-3.4-.2-6 .2-8 1.8ZM12 6.6v13'

export interface FieldGuideMountOptions {
  /** The shell element (`.mira-shell`). */
  host: HTMLElement
  /** Where the button goes: the pause screen's utility row. */
  row: HTMLElement
  /** Say something in the shell's toast stack. */
  toast(text: string): void
  /** Called when the card opens or closes. */
  onVisibilityChange?(open: boolean): void
  signal: AbortSignal
  /** Storage override for tests; `null` for none. */
  storage?: GuideStorageLike | null
}

export interface FieldGuideHandle {
  /** The card, once it has been opened; it is not built before then. */
  readonly card: FieldGuideCard | null
  readonly button: HTMLButtonElement
  /** True while the card is open; the shell gives it the keyboard then. */
  readonly isOpen: boolean
  close(): void
  /** Each frame in a world: a forward-moving millisecond clock, the player's place, the world's wrap size. */
  update(now: number, x: number, y: number | undefined, z: number, wrapSize?: number): void
}

export function mountFieldGuide(options: FieldGuideMountOptions): FieldGuideHandle {
  const store = new FieldGuideStore(options.storage)
  let card: FieldGuideCard | null = null
  const open = (): void => {
    card ??= new FieldGuideCard({ host: options.host, store, onVisibilityChange: options.onVisibilityChange })
    card.open()
  }
  const watch = new FieldGuideWatch(store, page => options.toast(`Field guide: ${page.name}`))

  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'pause-guide liquid-glass'
  button.setAttribute('aria-haspopup', 'dialog')
  button.innerHTML = `<svg class="pause-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${GUIDE_ICON}"/></svg><span>Field guide</span>`
  button.hidden = !fieldGuideOn.value
  button.addEventListener('click', open, { signal: options.signal })
  options.row.append(button)

  const stop = params.onChange(id => {
    if (id !== fieldGuideOn.def.id) return
    button.hidden = !fieldGuideOn.value
    if (!fieldGuideOn.value) card?.close()
  })
  options.signal.addEventListener('abort', () => { stop(); card?.dispose(); button.remove() }, { once: true })

  return {
    get card() { return card }, button,
    get isOpen() { return card?.isOpen ?? false },
    close: () => card?.close(),
    update: (now, x, y, z, wrapSize) => watch.update(now, x, y, z, wrapSize),
  }
}
