/**
 * Editing a world moves nobody (#542; AGENTS.md, "nothing but physics moves a player for where
 * they drove"). The bugs these hold off, found in review of the build branch:
 *  - a vehicle parked on its own pad was put on the ground under the deck by one brush stroke
 *    anywhere in the world, its speed zeroed and its attitude flattened;
 *  - a jet in the air was put on the ground by a stroke;
 *  - undo brought a removed dome back around the vehicle standing where it had been;
 *  - a ramp could be laid through the vehicle, and a foundation skirt could appear around it
 *    well past the piece's own radius;
 *  - a column of a deck came down on a vehicle parked two storeys below it, when the deck was set there or when the
 *    floor in between was taken away, and a pillar of a bridge on one parked far under it.
 */
import { describe, expect, it, vi } from 'vitest'
import { settleAfterReshape } from '../../src/core/worldEntry'
import { STOREY, parseSave, pieceRadius, type BuildPiece } from '../../src/build/playerBase'
import { VEHICLE_MARGIN, blockedByVehicle, floorsToKeep, piecesToHold, solidReach } from '../../src/build/vehicleGuard'

/** A vehicle whose every change of pose or motion is recorded. */
function vehicle(y: number, rest = 0.9) {
  const calls = { snapPose: vi.fn(), teleport: vi.fn(), setLinvel: vi.fn(), setAngvel: vi.fn(), wakeUp: vi.fn() }
  return {
    calls,
    body: {
      translation: () => ({ x: 40, y, z: -25 }), rotation: () => ({ x: 0.1, y: 0.2, z: 0.3, w: 0.9 }),
      setLinvel: calls.setLinvel, setAngvel: calls.setAngvel, wakeUp: calls.wakeUp,
    },
    restHeight: () => rest, snapPose: calls.snapPose, teleport: calls.teleport,
  }
}
const ground = (height: number, rise: number) => ({ heightAt: () => height, groundRiseAt: () => rise })
const untouched = (v: ReturnType<typeof vehicle>) => {
  expect(v.calls.snapPose).not.toHaveBeenCalled()
  expect(v.calls.teleport).not.toHaveBeenCalled()
  expect(v.calls.setLinvel).not.toHaveBeenCalled()
  expect(v.calls.setAngvel).not.toHaveBeenCalled()
}

describe('a reshape of the same world moves nobody', () => {
  it('leaves a vehicle parked on its own pad alone when a stroke lands far away', () => {
    // On a deck 12 m above ground that did not change under it.
    const v = vehicle(30 + 12 + 0.9)
    expect(settleAfterReshape(v as never, ground(30, 0))).toBe(false)
    untouched(v)
  })

  it('leaves a vehicle on a deck alone even when the ground under the deck rose, short of it', () => {
    const v = vehicle(30 + 12 + 0.9)
    expect(settleAfterReshape(v as never, ground(36, 6))).toBe(false)
    untouched(v)
  })

  it('leaves a jet in the air in the air', () => {
    const v = vehicle(180)
    expect(settleAfterReshape(v as never, ground(60, 25))).toBe(false)
    untouched(v)
  })

  it('leaves a vehicle alone where the ground fell away: it drops by physics', () => {
    const v = vehicle(30.8)
    expect(settleAfterReshape(v as never, ground(22, -8))).toBe(false)
    untouched(v)
  })

  it('lifts a vehicle just clear of ground that rose through it, keeping its motion and attitude', () => {
    // Resting 0.8 m above ground at 30; the ground rose 5 m.
    const v = vehicle(30.8)
    expect(settleAfterReshape(v as never, ground(35, 5))).toBe(true)
    expect(v.calls.snapPose).toHaveBeenCalledTimes(1)
    const [position, rotation] = v.calls.snapPose.mock.calls[0]
    expect([position.x, position.z]).toEqual([40, -25])
    expect(position.y).toBeCloseTo(35.8, 6)
    expect([rotation.x, rotation.y, rotation.z, rotation.w]).toEqual([0.1, 0.2, 0.3, 0.9])
    expect(v.calls.teleport).not.toHaveBeenCalled()
    expect(v.calls.setLinvel).not.toHaveBeenCalled()
    expect(v.calls.setAngvel).not.toHaveBeenCalled()
  })

  it('lifts a vehicle on its roof no higher than it lay, and never above its rest height', () => {
    const roof = vehicle(30.4)
    settleAfterReshape(roof as never, ground(33, 3))
    expect(roof.calls.snapPose.mock.calls[0][0].y).toBeCloseTo(33.4, 6)
    // Three metres up when the hill rose to within half a metre of it: just clear, not three metres clear.
    const low = vehicle(33)
    settleAfterReshape(low as never, ground(32.5, 2.5))
    expect(low.calls.snapPose.mock.calls[0][0].y).toBeCloseTo(33.4, 6)
  })

  it('wakes a parked body so it finds the new ground', () => {
    const v = vehicle(30.8)
    settleAfterReshape(v as never, ground(30, 0))
    expect(v.calls.wakeUp).toHaveBeenCalled()
  })
})

/** A saved piece as the game reads it. parseSave brings it into the tile of a world `size` across (the current world's by default). */
const piece = (raw: Record<string, unknown>, size?: number): BuildPiece => parseSave({ v: 1, pieces: [raw] }, size).pieces[0]
const flat = () => 30

describe('no solid appears around a vehicle', () => {
  const dome = piece({ id: 1, k: 'dome', x: 100, y: 30, z: 100, r: 0, s: 1, g: 1 })
  const inside = [{ x: 102, y: 30.9, z: 101 }]
  const away = [{ x: 400, y: 30.9, z: 400 }]

  it('keeps a dome that undo brings back out of the world while the vehicle stands where it goes', () => {
    // Now: the dome is gone. Undo would bring it back.
    expect([...piecesToHold([], [dome], inside, 0, flat)]).toEqual([dome.id])
    expect(piecesToHold([], [dome], away, 0, flat).size).toBe(0)
    // A piece already standing never waits: the vehicle may be parked on its own pad.
    expect(piecesToHold([dome], [dome], inside, 0, flat).size).toBe(0)
  })

  it('counts a ramp or bridge along its whole length', () => {
    const span = piece({ id: 2, k: 'span', x: 0, y: 30, z: 0, r: 0, s: 1, g: 1, x2: 60, y2: 40, z2: 0, g2: 0 })
    expect(blockedByVehicle(span, [{ x: 30, y: 35, z: 1 }], 0, flat)).toBe(true)
    expect(blockedByVehicle(span, [{ x: 30, y: 35, z: 30 }], 0, flat)).toBe(false)
    // Far under a high bridge only its middle line is an obstacle, where its pillars come down, and not where a floor is under it.
    const bridge = piece({ id: 3, k: 'span', x: 0, y: 80, z: 0, r: 0, s: 1, g: 0, x2: 60, y2: 80, z2: 0, g2: 0 })
    const plaza = piece({ id: 4, k: 'plaza', x: 30, y: 30, z: 0, r: 0, s: 1, g: 1 })
    expect(blockedByVehicle(bridge, [{ x: 30, y: 30.9, z: 0 }], 0, flat)).toBe(true)
    expect(blockedByVehicle(bridge, [{ x: 30, y: 30.9, z: 5 }], 0, flat)).toBe(false)
    expect(blockedByVehicle(bridge, [{ x: 30, y: 30.9, z: 0 }], 0, flat, [plaza, bridge])).toBe(false)
  })

  it('counts a deck on columns down to the floor they stand on, and keeps that floor while a vehicle is under it', () => {
    const floor = 30.25
    const plaza = piece({ id: 1, k: 'plaza', x: 0, y: 30, z: 0, r: 0, s: 1, g: 1 })
    const first = piece({ id: 2, k: 'terrace', x: 0, y: floor, z: 0, r: 0, s: 1, g: 0 })
    /** On the first one, `x` to the side of it. */
    const second = (x: number) => piece({ id: 3, k: 'terrace', x, y: floor + STOREY, z: 0, r: 0, s: 1, g: 0 })
    const parked = (x: number, y = floor) => [{ x, y: y + 0.7, z: 0 }]
    const there = [plaza, first]
    // Straight over the first, its columns stop there. Hung out past it, they go down to the plaza.
    expect(blockedByVehicle(second(0), parked(8), 0, flat, [...there, second(0)])).toBe(false)
    expect(blockedByVehicle(second(9), parked(18), 0, flat, [...there, second(9)])).toBe(true)
    expect([...piecesToHold(there, [...there, second(9)], parked(18), 0, flat)]).toEqual([3])
    expect(piecesToHold(there, [...there, second(9)], parked(-20), 0, flat).size).toBe(0)

    const tower = [plaza, first, second(0)], without = [plaza, second(0)]
    expect(floorsToKeep(tower, without, parked(8), 0)).toEqual([first])
    expect(floorsToKeep(tower, without, parked(24), 0), 'beside the tower').toEqual([])
    expect(floorsToKeep(tower, without, parked(8, floor + STOREY), 0), 'on the floor that goes').toEqual([])
    expect(floorsToKeep(tower, there, parked(8), 0), 'the upper one goes').toEqual([])
    expect(floorsToKeep(tower, tower, parked(8), 0)).toEqual([])
    // A hangar's hall is wider than its roof counts as, and the columns of a deck on the roof stand past that.
    const hangar = piece({ id: 4, k: 'hangar', x: 0, y: 30, z: 0, r: 0, s: 1, g: 1 }), roof = piece({ id: 5, k: 'terrace', x: 0, y: 30 + STOREY, z: 0, r: 0, s: 1, g: 0 })
    expect(floorsToKeep([hangar, roof], [roof], [{ x: -2.9, y: 31.05, z: 8.9 }], 0)).toEqual([hangar])
    expect(floorsToKeep([hangar, roof], [roof], [{ x: -2.9, y: 31.05, z: 40 }], 0)).toEqual([])
  })

  it('counts a foundation skirt out to its foot on the downhill side, and not the uphill side', () => {
    // A 40 percent slope falling toward +x.
    const slope = (x: number) => 30 - (x - 100) * 0.4
    const pad = piece({ id: 4, k: 'pad', x: 100, y: slope(100 - 14) , z: 100, r: 0, s: 1, g: 1 })
    const r = pieceRadius(pad)
    expect(solidReach(pad, slope)).toBeGreaterThan(r + 8)
    // Downhill, 8 m past the old 3 m margin, on the ground: inside the skirt.
    const downhill = r + VEHICLE_MARGIN + 8
    expect(blockedByVehicle(pad, [{ x: 100 + downhill, y: slope(100 + downhill) + 0.9, z: 100 }], 0, slope)).toBe(true)
    // Uphill at the same distance the vehicle stands above the pad's level: the skirt is under the hill.
    expect(blockedByVehicle(pad, [{ x: 100 - downhill, y: slope(100 - downhill) + 0.9, z: 100 }], 0, slope)).toBe(false)
  })

  it('sees a vehicle across the edge of the wrapping world', () => {
    // A dome 8 m inside the east edge of a world 4096 m across, read as a save of that world,
    // and a vehicle 4 m inside the west edge: 12 m apart the short way round.
    const size = 4096
    const edge = piece({ id: 5, k: 'dome', x: 2040, y: 30, z: 0, r: 0, s: 1, g: 1 }, size)
    expect(edge.x).toBe(2040)
    expect(blockedByVehicle(edge, [{ x: -2044, y: 30.9, z: 0 }], size, flat)).toBe(true)
    // The same piece saved from the far side of the seam is the same place.
    const image = piece({ id: 6, k: 'dome', x: 2040 - size, y: 30, z: 0, r: 0, s: 1, g: 1 }, size)
    expect(blockedByVehicle(image, [{ x: -2044, y: 30.9, z: 0 }], size, flat)).toBe(true)
    // Without the wrap they are a world apart: this is what the guard would miss.
    expect(blockedByVehicle(edge, [{ x: -2044, y: 30.9, z: 0 }], 0, flat)).toBe(false)
  })
})
