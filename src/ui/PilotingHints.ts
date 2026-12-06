import type { InputState } from '../core/Input'

export type PilotingAction = 'lift' | 'latch' | 'pitch' | 'move' | 'turn' | 'bank' | 'brake' | 'mode' | 'trim'

/** Learn from the vehicle's accepted controls. An arrival, automatic surfacing or initial
 * flight mode does not demonstrate a mode switch. */
export class PilotingHints {
  readonly performed = new Set<PilotingAction>()
  private special: boolean | undefined
  private sub = false

  reset(): void {
    this.performed.clear()
    this.suspend()
  }

  suspend(): void { this.special = undefined }

  observe(kind: string, input: InputState, latch: 0 | 1 | null, sub: boolean): void {
    const switched = this.special !== undefined && this.special !== input.special
    if (kind === 'jet') {
      if (switched) this.performed.add('mode')
      if (input.special) {
        if (latch !== null) this.performed.add('latch')
        if (input.y < -.1) this.performed.add('pitch')
      } else {
        if (Math.abs(input.z) > .1) this.performed.add('lift')
        if (Math.abs(input.y) > .1) this.performed.add('move')
      }
      if (Math.abs(input.x) > .1) this.performed.add(input.special ? 'bank' : 'turn')
      if (input.brakes) this.performed.add('brake')
    } else if (kind === 'hovercraft') {
      if (switched && this.sub !== sub) this.performed.add('mode')
      if (sub && Math.abs(input.z) > .1) this.performed.add('trim')
    }
    this.special = input.special
    this.sub = sub
  }
}
