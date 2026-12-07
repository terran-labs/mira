import type { InputState } from '../core/Input'

export type PilotingAction = 'lift' | 'latch' | 'pitch' | 'move' | 'turn' | 'bank' | 'brake' | 'mode' | 'trim'

const BIT_LIFT = 1
const BIT_LATCH = 2
const BIT_PITCH = 4
const BIT_MOVE = 8
const BIT_TURN = 16
const BIT_BANK = 32
const BIT_BRAKE = 64
const BIT_MODE = 128
const BIT_TRIM = 256
const JET_ALL = BIT_LIFT | BIT_LATCH | BIT_PITCH | BIT_MOVE | BIT_TURN | BIT_BANK | BIT_BRAKE | BIT_MODE
const HOVER_ALL = BIT_MODE | BIT_TRIM

/** Learn from the vehicle's accepted controls. An arrival, automatic surfacing or initial
 * flight mode does not demonstrate a mode switch. */
export class PilotingHints {
  readonly performed = new Set<PilotingAction>()
  private performedMask = 0
  private special: boolean | undefined
  private sub = false

  reset(): void {
    this.performed.clear()
    this.performedMask = 0
    this.suspend()
  }

  suspend(): void { this.special = undefined }

  private mark(bit: number, action: PilotingAction): void {
    if ((this.performedMask & bit) === 0) {
      this.performedMask |= bit
      this.performed.add(action)
    }
  }

  observe(kind: string, input: InputState, latch: 0 | 1 | null, sub: boolean): void {
    if (this.performedMask !== 0 && this.performed.size === 0) this.performedMask = 0
    const switched = this.special !== undefined && this.special !== input.special
    if (kind === 'jet') {
      if ((this.performedMask & JET_ALL) !== JET_ALL) {
        if (switched) this.mark(BIT_MODE, 'mode')
        if (input.special) {
          if (latch !== null) this.mark(BIT_LATCH, 'latch')
          if (input.y < -.1) this.mark(BIT_PITCH, 'pitch')
        } else {
          if (input.z > .1 || input.z < -.1) this.mark(BIT_LIFT, 'lift')
          if (input.y > .1 || input.y < -.1) this.mark(BIT_MOVE, 'move')
        }
        if (input.x > .1 || input.x < -.1) {
          if (input.special) this.mark(BIT_BANK, 'bank')
          else this.mark(BIT_TURN, 'turn')
        }
        if (input.brakes) this.mark(BIT_BRAKE, 'brake')
      }
    } else if (kind === 'hovercraft') {
      if ((this.performedMask & HOVER_ALL) !== HOVER_ALL) {
        if (switched && this.sub !== sub) this.mark(BIT_MODE, 'mode')
        if (sub && (input.z > .1 || input.z < -.1)) this.mark(BIT_TRIM, 'trim')
      }
    }
    this.special = input.special
    this.sub = sub
  }
}
