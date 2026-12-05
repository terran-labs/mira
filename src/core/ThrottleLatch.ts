import { defineParam } from '../../shared/params'
import type { Input, InputState } from './Input'

export const jetDoubleTap = defineParam<number>({ id: 'jet.doubleTap', label: 'Throttle latch double-tap window (s)', group: 'Input', scope: 'client', default: .3, min: .15, max: .6, step: .01 })

export class ThrottleLatch {
  value: 0 | 1 | null = null
  private eventAt = -Infinity
  private eventDirection = 0
  private held = 0
  private previous = 0
  private remaining = 0
  private revision = 0
  private special = false

  reset(): void {
    this.eventAt = -Infinity
    this.value = null
    this.held = this.previous = this.remaining = 0
  }

  apply(input: Input, command: InputState, jet: boolean, dt: number): void {
    if (this.revision !== input.throttleRevision || this.special !== command.special) this.reset()
    this.revision = input.throttleRevision
    this.special = command.special
    const up = input.held?.('KeyE') ?? false
    const down = input.held?.('KeyQ') ?? false
    if (up || down) command.w = 0
    const axis = Math.max(-1, Math.min(1, command.z + Number(up) - Number(down)))
    if (jet) command.z = axis
    // On a ground vehicle two full strokes of the drive stick or trigger are two taps.
    const manual = !jet && (input.held?.('KeyW') || input.held?.('KeyS') || input.held?.('ArrowUp') || input.held?.('ArrowDown'))
    const gesture = !jet && !manual && command.y ? command.y : axis
    const direction = Math.abs(gesture) >= .75 ? Math.sign(gesture) : 0
    const presses = input.takeThrottlePresses?.()
    const digitalHeld = input.takeThrottlePresses !== undefined && (up || down || input.held('KeyR') || input.held('KeyF') || input.external.z)
    if (presses) {
      for (const press of presses) {
        const double = press.direction === this.eventDirection && press.at - this.eventAt <= jetDoubleTap.value
        this.value = double ? (press.direction > 0 ? 1 : 0) : null
        this.eventAt = double ? -Infinity : press.at
        this.eventDirection = press.direction
        this.previous = 0
      }
    }
    this.remaining -= dt
    if (command.brakes || (!jet && manual) || (up && down)) {
      this.reset()
    } else if (!digitalHeld && direction && direction !== this.held) {
      const double = direction === this.previous && this.remaining >= 0
      this.value = double ? (direction > 0 ? 1 : 0) : null
      this.previous = double ? 0 : direction
      this.remaining = jetDoubleTap.value
    } else if (!this.held && gesture && !direction) {
      this.value = null
    }
    if (direction || gesture === 0) this.held = direction
    if (this.value === null) return
    if (jet) command.z = this.value === 0 && !command.special ? -1 : this.value
    else command.y = this.value
  }
}
