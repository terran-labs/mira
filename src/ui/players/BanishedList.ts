import { formatInt } from '../formatNumber'
/**
 * Banished (N): the room's active banishes, for whoever may moderate, at the foot of the
 * Players card above Invite and Welcome. Folded by default and absent when there are none, so
 * it is quiet. Each line: the name they had when ejected, the time left, and Lift.
 */

export interface Banish {
  /** The server's handle for this banish, passed back to lift it. */
  id: string
  /** The name they had when ejected. */
  name: string
  /** When it ends, ms since the epoch; null for permanent. */
  until: number | null
}

/** "22 min left", "3 h left", "Permanently"; "Ending" in the last few seconds. */
export function timeLeft(until: number | null, now = Date.now()): string {
  if (until === null || !Number.isFinite(until)) return 'Permanently'
  const safeNow = Number.isFinite(now) ? now : Date.now()
  const seconds = Math.max(0, Math.round((until - safeNow) / 1000))
  if (seconds < 60) return seconds > 5 ? '1 min left' : 'Ending'
  const minutes = Math.ceil(seconds / 60)
  if (minutes < 60) return `${formatInt(minutes)} min left`
  const hours = Math.ceil(minutes / 60)
  return `${formatInt(hours)} h left`
}

export class BanishedList {
  private readonly details = document.createElement('details')
  private readonly summary = document.createElement('summary')
  private readonly list = document.createElement('ul')
  private items: readonly Banish[] = []
  private timed: Array<{ el: HTMLSpanElement; until: number }> = []
  private timer = 0

  constructor(private readonly host: HTMLElement) {
    this.details.className = 'banished'
    this.list.className = 'banished-list'
    this.details.append(this.summary, this.list)
    host.append(this.details)
    host.hidden = true
  }

  /** Show `list` with Lift buttons, or hide the whole fold when it is empty or `lift` is null. */
  set(list: readonly Banish[], lift: ((id: string) => void) | null): void {
    this.items = lift ? list : []
    this.host.hidden = !this.items.length
    this.summary.textContent = `Banished (${formatInt(this.items.length)})`
    const frag = document.createDocumentFragment()
    const timed: Array<{ el: HTMLSpanElement; until: number }> = []
    const now = Date.now()
    for (let i = 0; i < this.items.length; i++) {
      const banish = this.items[i]
      const li = document.createElement('li')
      const name = document.createElement('span')
      name.className = 'banished-name'
      name.textContent = banish.name
      const left = document.createElement('span')
      left.className = 'banished-left'
      left.textContent = timeLeft(banish.until, now)
      if (banish.until === null) {
        left.dataset.until = ''
      } else {
        left.dataset.until = String(banish.until)
        timed.push({ el: left, until: banish.until })
      }
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'panel-action banished-lift'
      b.textContent = 'Lift'
      b.setAttribute('aria-label', `Lift the banish on ${banish.name}`)
      b.addEventListener('click', () => lift?.(banish.id))
      li.append(name, left, b)
      frag.append(li)
    }
    this.timed = timed
    this.list.replaceChildren(frag)
    // Times left tick once a minute while anything is listed.
    clearInterval(this.timer)
    this.timer = timed.length > 0 ? window.setInterval(() => this.tick(), 30_000) : 0
  }

  private tick(): void {
    const now = Date.now()
    for (let i = 0; i < this.timed.length; i++) {
      const entry = this.timed[i]
      const next = timeLeft(entry.until, now)
      if (entry.el.textContent !== next) entry.el.textContent = next
    }
  }

  dispose(): void {
    clearInterval(this.timer)
    this.timer = 0
    this.timed = []
    this.details.remove()
  }
}
