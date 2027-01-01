/**
 * The owner's six notes from his first ride as Rey (31 December 2026, #1753): Space jumps and
 * Z toggles the board, the glider's board lies across the travel, the glow under the board
 * follows the ground, he turns faster in the air and tucks, the grapple reels faster and he
 * levels out before he meets the ground.
 *
 * Bugs these catch: Space still switching the board (or switching the wings off for a buggy),
 * a wing held lengthwise or a hand off its rail, a glow that passes through a crest, a rider
 * who comes down on his head after letting go of a flip, a flip that never tucks, a body moved
 * by hand to level it, and a reel setting the cord does not read.
 */
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { Input } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { grappleReelMultiplier } from '../../src/gear/bungee/Bungee'
import { helpEntries } from '../../src/ui/ContextHelp'
import { accessoriesOf } from '../../src/vehicles/accessories'
import { Rey } from '../../src/vehicles/rey/Rey'
import { GLIDER_GRIP_SPAN, gliderGrip } from '../../src/vehicles/rey/boardGlider'
import { LEVEL_ASSIST_WINDOW, LEVEL_RATE, airTuck, levelAssist, levelLead } from '../../src/vehicles/rey/boardPhysics'
import { EnergyHoverboard, GLOW_GROUND_MARGIN, GLOW_MAX_LIFT } from '../../src/vehicles/rey/hoverboard'
import { reyGrappleReelMult, reyHoverAirSpin } from '../../src/vehicles/rey/params'
import { harness } from './harness'

beforeAll(initPhysics)

const DT = FIXED_DT

function spawn(y = 1.6) {
  const h = harness(9.81)
  const rey = new Rey(h.game, h.terrain, new Vector3(0, y, 0), 0)
  const input = h.game.input.state
  onTestFinished(() => {
    for (const p of params.all()) params.set(p.def.id, p.def.default)
    rey.dispose()
    h.world.free()
  })
  // The body may only ever be moved by pushes.
  const writes = [vi.spyOn(rey.body, 'setTranslation'), vi.spyOn(rey.body, 'setRotation'), vi.spyOn(rey, 'teleport')]
  const tick = (n = 1) => { for (let i = 0; i < n; i++) { h.step(rey); rey.update(DT, 1) } }
  const upY = () => { const r = rey.body.rotation(); return 1 - 2 * (r.x * r.x + r.z * r.z) }
  return { rey, input, tick, upY, writes }
}

describe('Space jumps and Z is the board, for Rey alone', () => {
  afterEach(() => { vi.unstubAllGlobals() })
  const keyboard = () => {
    const target = new EventTarget() as unknown as Window
    vi.stubGlobal('navigator', {})
    const input = new Input(target)
    const key = (type: 'keydown' | 'keyup', code: string, repeat = false) =>
      target.dispatchEvent(Object.assign(new Event(type), { code, repeat, preventDefault() {} }))
    return { input, key }
  }

  it('leaves every other vehicle as it was: Space switches, Shift brakes', () => {
    const { input, key } = keyboard()
    key('keydown', 'Space')
    expect(input.poll().special).toBe(true)
    expect(input.poll().brakes).toBe(false)
    key('keyup', 'Space')
    key('keydown', 'ShiftLeft')
    expect(input.poll().brakes).toBe(true)
    expect(input.poll().special).toBe(true)
    key('keyup', 'ShiftLeft')
    expect(input.poll().brakes).toBe(false)
  })

  it('holds Space to jump, Shift to sprint and C to tuck', () => {
    const { input, key } = keyboard()
    input.jumpOnSpace = true
    key('keydown', 'Space')
    expect(input.poll().brakes).toBe(true)
    expect(input.poll().special).toBe(false)
    key('keyup', 'Space')
    expect(input.poll().brakes).toBe(false)
    key('keydown', 'ShiftLeft')
    expect(input.poll()).toMatchObject({ sprint: true, special: false, brakes: false })
    key('keyup', 'ShiftLeft')
    key('keydown', 'KeyC')
    expect(input.poll()).toMatchObject({ sprint: false, z: -1 })
    key('keyup', 'KeyC')
    expect(input.poll().z).toBe(0)
  })

  it('shares Z with the thumb slot and restores the ball for the next vehicle', () => {
    const { input, key } = keyboard()
    key('keydown', 'KeyZ')
    expect(input.poll().zorb).toBe(true)
    key('keyup', 'KeyZ')
    input.jumpOnSpace = true
    expect(input.poll().zorb).toBe(false)
    key('keydown', 'KeyZ')
    key('keydown', 'KeyZ', true)
    expect(input.poll()).toMatchObject({ special: true, zorb: false })
    input.toggleZorb()
    expect(input.poll()).toMatchObject({ special: false, zorb: false })
    input.jumpOnSpace = false
    input.toggleZorb()
    expect(input.poll().zorb).toBe(true)
  })

  it('names the keys the same way in the left column and in the help', () => {
    const board = accessoriesOf('rey').find(a => a.id === 'hoverboard')!
    expect(board.cap).toBe('Z')
    expect(board.code).toBe('KeyZ')
    for (const other of ['buggy', 'jet', 'omega'] as const) expect(accessoriesOf(other).some(a => a.cap === 'Shift')).toBe(false)
    const text = (flight: boolean) => helpEntries({
      kind: 'rey', touch: false, locked: false, zorbed: false, flight, canFlip: false, sunk: null, liftOff: false, jetIntro: false,
    }).map(row => `${row.caps.join(' ')}: ${row.text}`).join('\n')
    expect(text(false)).toMatch(/Space: Jump, tap again to flip/)
    expect(text(false)).toMatch(/Z: Hoverboard/)
    expect(text(true)).toMatch(/Hold Space: Crouch, let go to ollie/)
    expect(text(true)).toMatch(/Z: Step off the board/)
    for (const flight of [false, true]) {
      expect(text(flight)).toMatch(/Hold Space: Overhead glider while falling/)
      expect(text(flight)).not.toMatch(/Hold Shift/)
    }
  })
})

describe('the glider holds the board across the travel, like a small wing', () => {
  it('turns the board a quarter and puts both hands on its trailing rail', () => {
    const { rey, input, tick, writes } = spawn(40)
    tick(20)
    input.brakes = true
    tick(Math.round(2 / DT))
    expect(rey.gliderSwing).toBe(1)
    const { boardAnchor, leftArm, rightArm } = rey.rig
    rey.object.updateMatrixWorld(true)
    const axis = (object: { matrixWorld: { elements: ArrayLike<number> } }, column: number) =>
      new Vector3().fromArray(object.matrixWorld.elements as number[], column * 4).normalize()
    const length = axis(boardAnchor, 2), side = axis(rey.object, 0), ahead = axis(rey.object, 2).negate()
    // The board's length lies along his shoulders, not along his nose.
    expect(Math.abs(length.dot(side))).toBeGreaterThan(0.95)
    expect(Math.abs(length.dot(ahead))).toBeLessThan(0.2)
    const cuffs = ([[leftArm, -1], [rightArm, 1]] as const).map(([arm, hand]) => {
      const cuff = boardAnchor.worldToLocal(arm.wrist.getWorldPosition(new Vector3()))
      expect(cuff.distanceTo(gliderGrip(hand, new Vector3()))).toBeLessThan(0.04)
      // Each hand on its own side of the middle of the span, both on the one rail.
      expect(cuff.z * hand).toBeGreaterThan(GLIDER_GRIP_SPAN - 0.06)
      expect(cuff.x).toBeLessThan(-0.15)
      return arm.wrist.getWorldPosition(new Vector3())
    })
    // The left hand is on his left: the arms do not cross.
    expect(cuffs[1].clone().sub(cuffs[0]).dot(side)).toBeGreaterThan(0.3)
    // The trailing rail is behind the wing's middle.
    const middle = boardAnchor.getWorldPosition(new Vector3())
    expect(middle.clone().sub(cuffs[0].clone().add(cuffs[1]).multiplyScalar(0.5)).dot(ahead)).toBeGreaterThan(0.1)
    for (const write of writes) expect(write).not.toHaveBeenCalled()
  })
})

describe('the glow under the board follows the ground', () => {
  it('bends over a crest and across a slope without ever going under, and lies flat again above open ground', () => {
    const board = new EnergyHoverboard()
    onTestFinished(() => board.dispose())
    // Out and drawn, as under a rider: a stowed board asks nothing of the ground.
    board.object.visible = true
    board.object.position.set(3, 1, -2)
    board.object.rotation.set(0.12, 0.7, -0.08)
    board.object.updateMatrixWorld(true)
    const wave = board.waveMesh, position = wave.geometry.getAttribute('position')
    const flat = Float32Array.from(position.array as Float32Array)
    const p = new Vector3()
    /** The least height of the glow above the ground, over every corner of it. */
    const clear = (groundAt: (x: number, z: number) => number) => {
      let least = Infinity
      for (let i = 0; i < position.count; i++) {
        p.fromBufferAttribute(position, i).applyMatrix4(wave.matrixWorld)
        expect(Number.isFinite(p.x + p.y + p.z)).toBe(true)
        least = Math.min(least, p.y - groundAt(p.x, p.z))
      }
      return least
    }
    const lowest = (groundAt: (x: number, z: number) => number) => { board.conformGlow(groundAt); return clear(groundAt) }
    // A slope that rises through the board, and a crest across its middle.
    const slope = (x: number, z: number) => 0.9 + 0.35 * (x - 3) - 0.2 * (z + 2)
    const along = (x: number, z: number) => (x - 3) * 0.64 + (z + 2) * 0.77
    const crest = (x: number, z: number) => 1.05 - 0.5 * along(x, z) ** 2
    // Left flat, each of them cuts the glow: the fault the owner saw.
    expect(clear(slope)).toBeLessThan(-0.05)
    expect(clear(crest)).toBeLessThan(-0.05)
    // Every corner is set by the ground under it: a plane, a rounded crest and a hard ridge alike.
    expect(lowest(slope)).toBeGreaterThan(GLOW_GROUND_MARGIN - 0.005)
    expect(lowest(crest)).toBeGreaterThan(GLOW_GROUND_MARGIN - 0.005)
    // The hardest ridge a board crosses, a kink of 1.2 m in 0.7 m, wherever it falls between the asked places.
    for (const at of [0, 0.05, 0.09, 0.14, 0.31]) {
      const ridge = (x: number, z: number) => 1.02 - 0.86 * Math.abs(along(x, z) - at)
      board.conformGlow(undefined)
      expect(clear(ridge)).toBeLessThan(-0.05)
      expect(lowest(ridge)).toBeGreaterThan(GLOW_GROUND_MARGIN - 0.005)
    }
    // A wall taller than the glow may be lifted stays a wall: the lift has an end, and the numbers stay finite.
    board.conformGlow(() => 9)
    let most = 0
    for (let i = 0; i < position.count; i++) most = Math.max(most, Math.hypot(position.getX(i) - flat[i * 3], position.getY(i) - flat[i * 3 + 1], position.getZ(i) - flat[i * 3 + 2]))
    expect(most).toBeGreaterThan(GLOW_MAX_LIFT * 0.9)
    expect(most).toBeLessThan(GLOW_MAX_LIFT * 1.1)
    // Above open ground it is the flat ribbon again, to the last number.
    board.conformGlow(() => -50)
    expect(Array.from(position.array as Float32Array)).toEqual(Array.from(flat))
    // A stowed board is left alone.
    board.object.visible = false
    board.conformGlow(slope)
    expect(Array.from(position.array as Float32Array)).toEqual(Array.from(flat))
    board.object.visible = true
    // A ground that is not known lifts nothing and breaks nothing.
    board.conformGlow(() => NaN)
    expect(Array.from(position.array as Float32Array)).toEqual(Array.from(flat))
  })
})

describe('turning, tucking and levelling in the air', () => {
  it('starts the levelling earlier the further the deck is from level, and leaves a held spin alone', () => {
    expect(levelLead(0)).toBe(LEVEL_ASSIST_WINDOW)
    expect(levelLead(Math.PI)).toBeCloseTo(LEVEL_ASSIST_WINDOW + Math.PI / LEVEL_RATE, 9)
    // Upside down with the time it takes to come round still in hand: full strength.
    expect(levelAssist(Math.PI / LEVEL_RATE, 0, Math.PI)).toBe(1)
    expect(levelAssist(levelLead(Math.PI) * 0.99, 0, Math.PI)).toBeGreaterThan(0)
    expect(levelAssist(levelLead(Math.PI) * 1.01, 0, Math.PI)).toBe(0)
    // Level already, it is the old late trim.
    expect(levelAssist(LEVEL_ASSIST_WINDOW * 0.5, 0, 0)).toBeCloseTo(0.5, 9)
    // The rider who holds the spin keeps it until the last moment.
    expect(levelAssist(0.4, 1, Math.PI)).toBe(0)
    expect(levelAssist(0, 1, Math.PI)).toBeLessThan(0.5)
    for (const bad of [NaN, Infinity]) expect(levelAssist(bad, 0, 1)).toBe(0)
    expect(levelAssist(0.1, 0, NaN)).toBeGreaterThan(0)
  })

  it('tucks while the board turns fast or a grab is held, and opens for the landing', () => {
    expect(airTuck(0, 6, 0, 1)).toBe(0)
    expect(airTuck(6, 6, 0, 1)).toBe(1)
    expect(airTuck(1, 6, 1, 1)).toBeCloseTo(0.6, 9)
    expect(airTuck(6, 6, 0, 0)).toBe(0)
    expect(airTuck(6, 6, 0, 0.11)).toBeCloseTo(0.5, 9)
    for (const bad of [NaN, Infinity]) expect(airTuck(bad, 6, 0, 1)).toBe(0)
  })

  /** A live board dropped from a height; `air` is called every step until he is down. */
  const flight = (air: (t: number, s: ReturnType<typeof spawn>) => void) => {
    const s = spawn(12)
    const { rey, input, tick } = s
    input.special = true
    tick(6)
    expect(rey.wheelsGrounded).toBe(0)
    let t = 0, landedUp = NaN
    for (let i = 0; i < 6 / DT; i++) {
      air(t, s)
      tick()
      t += DT
      if (rey.wheelsGrounded) { landedUp = s.upY(); break }
    }
    input.x = input.y = input.w = 0
    return { ...s, landedUp, airTime: t }
  }

  it('spins faster than the old board did', () => {
    let fastest = 0
    const { writes } = flight((t, { input, rey }) => {
      input.x = t > 0.1 && t < 0.7 ? 1 : 0
      fastest = Math.max(fastest, Math.abs(rey.body.angvel().y))
    })
    // The old setting was 270 degrees a second, of which the spin took 85 per cent.
    const old = 270 * 0.85 * Math.PI / 180
    expect(reyHoverAirSpin.def.default).toBeGreaterThan(270)
    expect(fastest).toBeGreaterThan(old * 1.25)
    for (const write of writes) expect(write).not.toHaveBeenCalled()
  })

  it('tucks through a flip, comes round and is level before he meets the ground', () => {
    let tucked = 0, lowest = 1
    const run = flight((t, { input, rey, upY }) => {
      // Stick back for the first part of the flight, then hands off.
      input.y = t > 0.1 && t < 0.6 ? -1 : 0
      tucked = Math.max(tucked, rey.airTucked)
      lowest = Math.min(lowest, upY())
    })
    // He really was upside down or close to it, and tucked on the way round.
    expect(lowest).toBeLessThan(0)
    expect(tucked).toBeGreaterThan(0.6)
    // Level at the touch, by an angular velocity alone.
    expect(run.landedUp).toBeGreaterThan(0.9)
    for (const write of run.writes) expect(write).not.toHaveBeenCalled()
    run.tick(60)
    expect(run.rey.airTucked).toBeLessThan(0.05)
    expect(run.upY()).toBeGreaterThan(0.9)
    expect(run.rey.lastLanding).not.toBe('slam')
  })
})

describe('the grapple reels faster', () => {
  it('reads the raised setting for Rey and nothing for anyone else', () => {
    expect(reyGrappleReelMult.def.default).toBe(3)
    expect(grappleReelMultiplier('rey')).toBe(3)
    expect(grappleReelMultiplier('buggy')).toBe(1)
    for (const bad of [-4, 99]) {
      params.set(reyGrappleReelMult.def.id, bad)
      const got = grappleReelMultiplier('rey')
      expect(got).toBeGreaterThanOrEqual(2)
      expect(got).toBeLessThanOrEqual(4)
    }
    params.set(reyGrappleReelMult.def.id, reyGrappleReelMult.def.default)
  })
})
