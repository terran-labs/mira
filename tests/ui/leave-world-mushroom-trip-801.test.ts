import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { mushroomTripMax, mushroomTripMin } from '../../shared/previewParams'
import { Shell } from '../../src/ui/Shell'
import {
  clearMushroomTrips,
  localMushroomTrip,
  mushroomTripFor,
  stepMushroomTrip,
  triggerMushroomTrip,
} from '../../src/world/terrain/sanctuaryVisit'

// A one second trip is at full strength at its middle, the 0.5 s stepped below.
beforeEach(() => {
  params.set(mushroomTripMin.def.id, 1)
  params.set(mushroomTripMax.def.id, 1)
})

afterEach(() => {
  clearMushroomTrips()
  vi.restoreAllMocks()
  params.set(mushroomTripMin.def.id, mushroomTripMin.def.default)
  params.set(mushroomTripMax.def.id, mushroomTripMax.def.default)
})

function makeShellStub() {
  const focus = vi.fn()
  const exitConfirm = { hidden: false }
  const element = {
    querySelector: (selector: string) => (selector === '.exit-confirm' ? exitConfirm : { focus }),
    classList: { toggle: vi.fn(), remove: vi.fn(), add: vi.fn() },
  }
  const ascent = vi.fn(async () => {})
  const onLeaveWorld = vi.fn()
  const leaveWorld = vi.fn()
  const shell: any = Object.assign(Object.create(Shell.prototype), {
    started: true,
    roomInput: { value: '' },
    menuVisible: false,
    userPaused: false,
    inviteOpen: false,
    exitAsking: true,
    leftWorld: false,
    element,
    game: { input: { suspended: true, mouseFire: false } },
    setExitAsking(asking: boolean) { this.exitAsking = asking },
    sessionNet: () => ({ leaveWorld }),
    onLeaveWorld,
    ascent,
  })
  return { shell, ascent, onLeaveWorld, leaveWorld, focus }
}

describe('Leave world clears active #801 mushroom trip', () => {
  it('immediately clears active mushroom trip state on answerExit(true) before ascent runs', () => {
    const { shell, ascent, onLeaveWorld, leaveWorld } = makeShellStub()
    const handle = 42
    stepMushroomTrip(handle, 0.016, true)
    triggerMushroomTrip(handle)
    stepMushroomTrip(handle, 0.5, true)
    expect(localMushroomTrip.strength).toBeGreaterThan(0.9)
    expect(mushroomTripFor(handle)?.active).toBe(true)

    let strengthDuringAscent = -1
    ascent.mockImplementation(async () => {
      strengthDuringAscent = localMushroomTrip.strength
    })

    shell.answerExit(true)

    expect(localMushroomTrip.strength).toBe(0)
    expect(localMushroomTrip.elapsed).toBe(0)
    expect(mushroomTripFor(handle)).toBeUndefined()
    expect(strengthDuringAscent).toBe(0)
    expect(onLeaveWorld).toHaveBeenCalledTimes(1)
    expect(leaveWorld).toHaveBeenCalledTimes(1)
    expect(ascent).toHaveBeenCalledTimes(1)
  })

  it('preserves an active mushroom trip when the player chooses Stay (answerExit(false))', () => {
    const { shell, ascent, focus } = makeShellStub()
    const handle = 77
    stepMushroomTrip(handle, 0.016, true)
    triggerMushroomTrip(handle)
    stepMushroomTrip(handle, 0.5, true)
    const strengthBefore = localMushroomTrip.strength
    expect(strengthBefore).toBeGreaterThan(0.9)

    shell.answerExit(false)

    expect(localMushroomTrip.strength).toBe(strengthBefore)
    expect(mushroomTripFor(handle)?.active).toBe(true)
    expect(ascent).not.toHaveBeenCalled()
    expect(focus).toHaveBeenCalledTimes(1)
  })
})
