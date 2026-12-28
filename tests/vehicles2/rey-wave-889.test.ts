/**
 * Rey's wave (#889). The bugs these would catch: a wave that does not raise the hand, one that
 * never comes down, one that bends the other arm or produces a non-finite joint, a wave row
 * that does not ask the input, and a wave that does not survive the trip to another screen.
 */
import { describe, expect, it, onTestFinished } from 'vitest'
import * as T from 'three/webgpu'
import type { Input } from '../../src/core/Input'
import { Input as RealInput, WAVE_REQUEST_MS } from '../../src/core/Input'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { ReyMotion } from '../../src/vehicles/rey/motion'
import { accessoriesOf, newAccessoryState } from '../../src/vehicles/accessories'
import { decodeState, encodeState } from '../../shared/protocol'

const basePose: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function fixture() {
  const rig = new ReyRig()
  onTestFinished(() => rig.dispose())
  const motion = new ReyMotion()
  const run = (seconds: number, pose: Partial<ReyPoseInput>) => {
    for (let t = 0; t < seconds; t += 1 / 60) motion.update({ ...basePose, ...pose }, rig)
    rig.object.updateMatrixWorld(true)
  }
  /** How far the right elbow sits above the right shoulder, metres. */
  const lift = () => rig.rightArm.elbow.getWorldPosition(new T.Vector3()).y
    - rig.rightArm.shoulder.getWorldPosition(new T.Vector3()).y
  return { rig, run, lift }
}

describe('the wave is a pose of the right arm', () => {
  it.each([{ boardBlend: 0 }, { boardBlend: 1, boardActive: true, speed: 8, forwardSpeed: 8 }])('raises the hand and brings it back down (%o)', (pose) => {
    const { rig, run, lift } = fixture()
    run(0.5, pose)
    const resting = lift()
    expect(resting).toBeLessThan(0)
    run(0.6, { ...pose, waving: true })
    expect(lift()).toBeGreaterThan(0.05)
    rig.object.traverse(node => {
      expect(Number.isFinite(node.quaternion.x + node.quaternion.y + node.quaternion.z + node.quaternion.w)).toBe(true)
    })
    run(1.5, pose)
    expect(lift()).toBeCloseTo(resting, 2)
  })

  it('leaves the left arm and the legs as they were', () => {
    const plain = fixture(), waving = fixture()
    plain.run(1, {})
    waving.run(1, { waving: true })
    for (const part of ['leftArm', 'leftLeg', 'rightLeg'] as const) {
      for (const joint of Object.keys(plain.rig[part]) as (keyof typeof plain.rig[typeof part])[]) {
        const a = (plain.rig[part][joint] as T.Object3D).quaternion, b = (waving.rig[part][joint] as T.Object3D).quaternion
        expect(a.angleTo(b)).toBeLessThan(1e-6)
      }
    }
  })

  it('keeps both hands on the line while towed', () => {
    const { run, lift } = fixture()
    run(0.8, { towed: true, waving: true })
    const towedLift = lift()
    const other = fixture()
    other.run(0.8, { towed: true })
    expect(towedLift).toBeCloseTo(other.lift(), 4)
  })
})

describe('asking for a wave', () => {
  it('Rey has a Wave row that asks the input, and the input hands it over once', () => {
    const wave = accessoriesOf('rey').find(a => a.id === 'wave')!
    expect(wave).toBeDefined()
    let asked = 0
    wave.toggle({ requestWave: () => { asked++ } } as unknown as Input)
    expect(asked).toBe(1)
    const out = newAccessoryState()
    const state = { zorb: false } as Parameters<typeof wave.read>[1]
    expect(wave.read({ kind: 'rey', waving: true }, state, out).on).toBe(true)
    expect(wave.read({ kind: 'rey' }, state, out).on).toBe(false)
    // No other vehicle is offered a wave.
    for (const kind of ['buggy', 'jet', 'omega', 'cyber', 'hovercraft', 'tank']) {
      expect(accessoriesOf(kind).some(a => a.id === 'wave')).toBe(false)
    }
  })

  it('a wave asked for where it could not act does not fire later', () => {
    const input = new RealInput(new EventTarget() as unknown as Window)
    // Taken at once: a wave.
    input.requestWave(1000)
    expect(input.takeWave(1016)).toBe(true)
    expect(input.takeWave(1032)).toBe(false)
    // Pressed in another vehicle or inside the Zorb, then taken seconds later by Rey: nothing.
    input.requestWave(2000)
    expect(input.takeWave(2000 + WAVE_REQUEST_MS + 1)).toBe(false)
    // And the stale press is gone, not waiting for a luckier moment.
    expect(input.takeWave(2000 + WAVE_REQUEST_MS + 2)).toBe(false)
  })

  it('no two of Rey\'s rows share a key', () => {
    // Except Flip upright and Lift me out, which share U on purpose: one press does whichever the
    // vehicle can do, flipping first (Vehicle.takeFlip, held by lift-me-out-542.test.ts).
    const codes = accessoriesOf('rey').filter(a => a.id !== 'lift').map(a => a.code)
    expect(new Set(codes).size).toBe(codes.length)
  })
})

describe('the wave reaches another screen', () => {
  it('rides the state packet\'s kind bit there and back', () => {
    const state = {
      id: 3, t: 1, p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
      input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false, zorb: false },
    } as Parameters<typeof encodeState>[0]
    expect(decodeState(encodeState({ ...state, hoverSub: true }))?.hoverSub).toBe(true)
    expect(decodeState(encodeState(state))?.hoverSub).toBeUndefined()
  })
})
