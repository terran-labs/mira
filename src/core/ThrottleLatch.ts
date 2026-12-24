import { defineParam } from '../../shared/params'
import type { Input, InputState } from './Input'

export const jetDoubleTap = defineParam<number>({ id: 'jet.doubleTap', label: 'Throttle latch double-tap window (s)', group: 'Input', scope: 'client', default: .3, min: .15, max: .6, step: .01 })

export class ThrottleLatch {
  value: 0 | 1 | null = null
  private firstAt = -Infinity
  private firstSource = ''
  private firstDirection = 0
  private revision = 0
  private special = false

  reset(): void {
    this.firstAt = -Infinity
    this.value = null
  }

  apply(input: Input, command: InputState, jet: boolean, _dt: number, ownsQE = false): void {
    if (this.revision !== input.throttleRevision || this.special !== command.special) this.reset()
    this.revision = input.throttleRevision
    this.special = command.special
    if (!ownsQE) {
      const up = input.held?.('KeyE') ?? false
      const down = input.held?.('KeyQ') ?? false
      if (up || down) command.w = 0
      if (jet && !input.hoverSubTrim) command.z = Math.max(-1, Math.min(1, command.z + Number(up) - Number(down)))
    }

    const edges = input.takeThrottlePresses?.()
    const manualDrive = !jet && (input.held?.('KeyW') || input.held?.('KeyS') || input.held?.('ArrowUp') || input.held?.('ArrowDown'))
    if (manualDrive || command.brakes || command.zorb || input.typing || input.suspended || input.throttleBlocked || (!ownsQE && input.conflictingThrottle?.(jet))) {
      this.reset()
      return
    }
    if (edges) for (const edge of edges) {
      if (!Number.isFinite(edge.at)) continue
      // Vehicles with dedicated Q/E actions (Cyber thrusters, Omega crab-walk) reserve Q/E exclusively;
      // ThrottleLatch still responds to R/F and gamepad controls on those vehicles.
      if (ownsQE && (edge.source === 'KeyE' || edge.source === 'KeyQ' || edge.source === 'touchUp' || edge.source === 'touchDown')) continue
      if (edge.source === 'disconnectedPad') {
        if (this.firstSource === 'triggers' || this.firstSource === 'dpad' ||
            this.firstSource === 'rightStick' || this.firstSource === 'driveStick') this.reset()
        continue
      }
      // A jet uses its left stick for pitch. RT/LT keep their normal y axis, but
      // two full trigger strokes also operate the shared throttle latch.
      if (jet && (edge.source === 'driveStick' || edge.source === 'touchDrive' || edge.source === 'driveKeys')) continue
      if (edge.kind === 'release') {
        // A short Jet touch press gets the full gap between taps. Long holds and releases
        // after an already-latched pair leave the pending timestamp alone.
        const held = edge.at - this.firstAt
        if (jet && edge.source === this.firstSource && edge.direction === this.firstDirection &&
          held >= 0 && held <= jetDoubleTap.value) this.firstAt = edge.at
        continue
      }
      if (edge.kind === 'cancel' || input.conflictingThrottle?.(jet, edge.source)) {
        this.reset()
      } else if (edge.kind === 'move') {
        this.value = null
        if (edge.source !== this.firstSource || edge.direction !== this.firstDirection) this.firstAt = -Infinity
      } else {
        const elapsed = edge.at - this.firstAt
        const double = edge.source === this.firstSource && edge.direction === this.firstDirection
          && elapsed >= 0 && elapsed <= jetDoubleTap.value
        this.value = double ? (edge.direction > 0 ? 1 : 0) : null
        this.firstAt = double ? -Infinity : edge.at
        this.firstSource = edge.source
        this.firstDirection = edge.direction
      }
    }
    if (this.value === null) return
    if (jet) command.z = this.value === 0 && !command.special ? -1 : this.value
    else command.y = this.value
  }
}
