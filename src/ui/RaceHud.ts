import { setLiveText } from './liveText'
import type { RaceState } from '../../shared/protocol'
import { raceDirection, raceView, type RacePosition, type RaceRole } from './raceModel'
import { distanceText } from './units'
export type { RaceRole } from './raceModel'
const text = setLiveText
/**
 * render() and update() run every frame during a race. Chrome counts a same-value write of an
 * attribute as a change, and .race-hud:has(.race-arrow:not([hidden])) and the shell's other
 * :has([hidden]) rules then restyle the whole page, so attributes are written only on a change.
 */
const hide = (element: HTMLElement, hidden: boolean) => { if (element.hidden !== hidden) element.hidden = hidden }
const attribute = (element: HTMLElement, name: string, value: string) => { if (element.getAttribute(name) !== value) element.setAttribute(name, value) }

/** Presentation of canonical snapshots only. No countdown timers, input capture or audio. */
export class RaceHud {
  readonly element = document.createElement('aside')
  private snapshot: Readonly<RaceState> | null = null
  private role: Readonly<RaceRole> = { id: 0, host: false, connected: false }
  private roomNow = () => 0
  private collapsed = false
  private lastCollapsed: boolean | null = null
  private wasHidden = true
  private hasRaceClass = false
  private lastCaptured = false
  private lastArrowDeg = NaN
  private lastDetailRole = ''
  private lastDetailDist = -1
  private readonly status = document.createElement('strong')
  private readonly destination = document.createElement('span')
  private readonly detail = document.createElement('span')
  private readonly arrow = document.createElement('span')
  private readonly controls = document.createElement('div')
  private readonly leave = document.createElement('button')
  private readonly cancel = document.createElement('button')
  private readonly hide = document.createElement('button')
  private readonly abort = new AbortController()

  constructor(private readonly parent: HTMLElement, actions: { leave(): void; cancel(): void }) {
    this.element.className = 'race-hud'; this.element.hidden = true
    this.element.setAttribute('aria-label', 'Landmark race')
    this.status.className = 'race-status'
    this.destination.className = 'race-destination'; this.detail.className = 'race-detail'
    this.arrow.className = 'race-arrow'; this.arrow.textContent = '↑'; this.arrow.setAttribute('aria-hidden', 'true')
    this.controls.className = 'race-controls'
    this.leave.textContent = 'Leave race'; this.cancel.textContent = 'Cancel race'; this.hide.textContent = 'Hide'
    for (const button of [this.leave, this.cancel, this.hide]) { button.type = 'button'; button.className = 'panel-action' }
    const signal = this.abort.signal
    this.leave.addEventListener('click', () => { if (this.view()?.leave) actions.leave() }, { signal })
    this.cancel.addEventListener('click', () => { if (this.view()?.cancel) actions.cancel() }, { signal })
    this.hide.addEventListener('click', () => { this.collapsed = !this.collapsed; this.render() }, { signal })
    this.controls.append(this.leave, this.cancel, this.hide)
    this.element.append(this.arrow, this.status, this.destination, this.detail, this.controls)
    parent.append(this.element)
  }
  setState(snapshot: Readonly<RaceState> | null, roomNow: () => number, role: Readonly<RaceRole>): void {
    if (snapshot?.id !== this.snapshot?.id) this.collapsed = false
    this.snapshot = snapshot; this.roomNow = roomNow; this.role = { ...role }
    this.render()
  }
  private view() { return this.snapshot ? raceView(this.snapshot, this.role, this.roomNow()) : null }
  private render(view = this.view()): void {
    if (!view || !this.snapshot) return
    // Keep countdown updates quiet and avoid replacing unchanged text every frame.
    text(this.status, view.status)
    text(this.destination, this.snapshot.destination.label)
    hide(this.leave, this.collapsed || !view.leave); hide(this.cancel, this.collapsed || !view.cancel)
    if (this.lastCollapsed !== this.collapsed) {
      this.lastCollapsed = this.collapsed
      text(this.hide, this.collapsed ? 'Show race' : 'Hide')
      attribute(this.hide, 'aria-expanded', this.collapsed ? 'false' : 'true')
      this.element.classList.toggle('is-collapsed', this.collapsed)
    }
  }
  update(visible: boolean, captured: boolean, self?: RacePosition, size = 0): void {
    // Written only on a change: Chrome counts a same-value write as an attribute change, and the
    // shell's :has([hidden]) rules then restyle the whole page (about 10 ms a frame on a phone).
    const hidden = !visible || !this.role.connected || !this.snapshot
    if (hidden) {
      if (!this.wasHidden) {
        this.wasHidden = true
        hide(this.element, true)
        if (this.hasRaceClass) {
          this.hasRaceClass = false
          this.parent.classList.remove('has-landmark-race')
        }
      }
      return
    }
    if (this.wasHidden) {
      this.wasHidden = false
      hide(this.element, false)
    }
    if (!this.hasRaceClass) {
      this.hasRaceClass = true
      this.parent.classList.add('has-landmark-race')
    }
    const view = this.view()
    if (!view) return
    this.render(view)
    if (this.lastCaptured !== captured) {
      this.lastCaptured = captured
      this.element.classList.toggle('is-captured', captured)
    }
    const validPose = self
      && Number.isFinite(size) && size > 0
      && Number.isFinite(self.x) && Number.isFinite(self.z) && Number.isFinite(self.heading)
      && Number.isFinite(this.snapshot!.destination.x) && Number.isFinite(this.snapshot!.destination.z)
    const rawDirection = validPose && view.active ? raceDirection(this.snapshot!, self, size) : null
    const direction = rawDirection && Number.isFinite(rawDirection.degrees) && Number.isFinite(rawDirection.metres) ? rawDirection : null
    hide(this.arrow, !direction)
    if (direction) {
      if (direction.degrees !== this.lastArrowDeg) {
        this.lastArrowDeg = direction.degrees
        this.arrow.style.transform = `rotate(${direction.degrees}deg)`
      }
    } else {
      this.lastArrowDeg = NaN
    }
    const distKey = direction ? Math.round(direction.metres * 10) : -1
    if (view.role !== this.lastDetailRole || distKey !== this.lastDetailDist) {
      this.lastDetailRole = view.role
      this.lastDetailDist = distKey
      text(this.detail, direction ? `${view.role} · ${distanceText(direction.metres)}` : view.role)
    }
  }
  dispose(): void { this.abort.abort(); this.parent.classList.remove('has-landmark-race'); this.element.remove() }
}
