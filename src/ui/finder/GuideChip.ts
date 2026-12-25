/** What the player is being guided to, how far it is, and the button that lets it go (#1155). In the bottom strip (bottom-stack.css). */
import type { Waypoint } from '../../world/guide/waypoint'
import { compassPoint } from '../../world/guide/worldIndex'
import { setLiveText } from '../liveText'
import { distanceText } from '../units'
import { GUIDE_DART, dartTurn } from './WorldFinder'

/** The compass point, or "below" and "above" for a place more down or up than along: a boat over a dive (#1089). */
function whereTo({ target, offset }: Waypoint): string {
  const rise = Math.abs(offset.y)
  return !target!.over && rise > 8 && rise > 1.5 * Math.hypot(offset.x, offset.z) ? (offset.y < 0 ? 'below' : 'above') : compassPoint(offset.x, offset.z)
}

export class GuideChip {
  readonly element = document.createElement('div')
  private readonly name: HTMLElement
  private readonly where: HTMLElement
  private readonly dart: HTMLElement
  private turn = NaN
  private opacity = NaN

  constructor(clear: () => void, signal: AbortSignal) {
    this.element.className = 'guide-chip'; this.element.hidden = true
    this.element.setAttribute('role', 'group'); this.element.setAttribute('aria-label', 'Guide')
    this.element.innerHTML = `<svg class="guide-dart" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${GUIDE_DART}"/></svg>
      <span class="guide-name" aria-live="polite"></span><span class="guide-where"></span>
      <button type="button" class="guide-clear" aria-label="Clear guide marker" data-tip="Clear guide marker"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M7 7l10 10M17 7 7 17"/></svg></button>`
    this.name = this.element.querySelector('.guide-name')!
    this.where = this.element.querySelector('.guide-where')!
    this.dart = this.element.querySelector('.guide-dart')!
    this.element.querySelector('button')!.addEventListener('click', event => { (event.currentTarget as HTMLElement).blur(); clear() }, { signal })
  }

  /** Every frame; writes only what changed (liveText.ts says why). */
  update(waypoint: Waypoint, heading: number, visible: boolean): void {
    const { target } = waypoint, on = visible && !!target && Number.isFinite(waypoint.distance)
    if (this.element.hidden === on) this.element.hidden = !on
    if (!on) return
    this.element.classList.toggle('is-there', waypoint.arrived)
    setLiveText(this.name, waypoint.arrived ? `Reached ${target!.name}` : target!.name)
    setLiveText(this.where, waypoint.arrived ? '' : `${distanceText(waypoint.distance)} ${whereTo(waypoint)}`)
    const turn = dartTurn(waypoint.offset.x, waypoint.offset.z, heading)
    if (turn !== this.turn) { this.turn = turn; this.dart.style.rotate = `${turn}deg` }
    // Whole for most of the fade, so the word "Reached" can be read.
    const opacity = Math.round(Math.min(1, waypoint.shown * 2.5) * 20) / 20
    if (opacity !== this.opacity) { this.opacity = opacity; this.element.style.opacity = opacity === 1 ? '' : String(opacity) }
  }
}
