/**
 * What a player built, on ground that has moved since (#542, seating.ts). Improved terrain goes to
 * every world, saved ones included (#1054), so each of these is what somebody would find on opening
 * their base in the next version of the game:
 *  - a floor buried in a hill that grew, or left standing in the air over one that went;
 *  - a tower that came off its deck, or a bridge that no longer meets it;
 *  - a base that creeps upward each time a slider is moved up and back;
 *  - the lower of two gates up in the air over one spot jumping into the upper one.
 */
import { describe, expect, it } from 'vitest'
import { liftedPiece, type WirePiece } from '../../shared/buildState'
import { BUILD_RAMP_TAN, STOREY, type BuildPiece } from '../../src/build/playerBase'
import { MOVED, brushwork, carriedBy, reseated, reseatedToo, seatHeight, takeSeats } from '../../src/build/seating'

type Ground = (x: number, z: number) => number
let id = 0
const piece = (k: string, x: number, y: number, more: Partial<BuildPiece> = {}): BuildPiece => ({ id: ++id, k, x, y, z: 0, r: 0, s: 1, g: 1, ...more })
const flat: Ground = () => 30
/** The pieces after the ground went from `was` to `now`, in the same order. */
const after = (pieces: BuildPiece[], was: Ground, now: Ground): BuildPiece[] => {
  const moved = reseated(pieces, takeSeats(pieces, null, '', was), now)
  return pieces.map(p => moved.get(p) ?? p)
}
const heights = (pieces: BuildPiece[]) => pieces.map(p => p.y)

/** A pad with a terrace on it, a spire on the terrace, a bridge from the terrace to another one on its own pad, and a ramp up from the ground. */
const village = (): BuildPiece[] => [
  piece('pad', 0, 30), piece('terrace', 0, 30.25, { g: 0 }), piece('spire', 0, 30.25 + STOREY, { g: 0 }),
  piece('pad', 100, 30), piece('terrace', 100, 30.25, { g: 0 }),
  piece('span', 12.5, 30.25 + STOREY, { g: 0, x2: 87.5, y2: 30.25 + STOREY, z2: 0, g2: 0 }),
  piece('span', -70, 30, { g: 1, x2: -12.5, y2: 30.25 + STOREY, z2: 0, g2: 0 }),
]

it('sets a floor clear of every hummock under it, wherever in it that is', () => {
  // Grass came up through the middle of a landing pad: the ground was read at its centre and round one ring only.
  for (const radius of [14, 26, 47]) for (let d = 0; d < radius * 0.95; d += 1.5) for (const turn of [0.2, 1.7, 4.1]) {
    const hx = Math.cos(turn) * d, hz = Math.sin(turn) * d
    const hummock: Ground = (x, z) => 30 + 0.8 * (1 + Math.cos(Math.PI * Math.min(1, Math.hypot(x - hx, z - hz) / 7)))
    // The paving is a quarter of a metre above where a piece is set.
    expect(seatHeight(0, 0, radius, false, hummock) + 0.25, `${radius} m, hummock ${d} m out`).toBeGreaterThanOrEqual(31.6)
  }
  expect(seatHeight(0, 0, 14, false, x => 30 + x * 0.1)).toBeCloseTo(31.33, 1)
})

describe('a base on ground that has moved', () => {
  it('stands where it stood when the ground has not moved, or by less than a wheel notices', () => {
    const base = village()
    expect(after(base, flat, flat)).toEqual(base)
    expect(after(base, flat, () => 30 + MOVED * 0.9)).toEqual(base)
  })

  it('goes up or down whole, by as much as the ground did', () => {
    const base = village()
    for (const by of [6, -11]) expect(after(base, flat, () => 30 + by).map((p, i) => [p.y - base[i].y, (p.y2 ?? 0) - (base[i].y2 ?? 0)]))
      .toEqual(base.map(p => [by, p.y2 === undefined ? 0 : by]))
  })

  it('is buried nowhere, and holds together, when the ground rises under one end of it', () => {
    const base = village(), now: Ground = x => 30 + Math.max(0, Math.min(8, (x - 40) / 5))
    const moved = after(base, flat, now)
    for (const p of moved.filter(p => p.g && p.k === 'pad')) expect(p.y).toBeGreaterThanOrEqual(seatHeight(p.x, p.z, 14, false, now) - 0.01)
    // Everything on the decks, and the bridge between them, moved with them.
    expect(new Set(moved.slice(0, 6).map((p, i) => Math.round((p.y - base[i].y) * 100)))).toEqual(new Set([800]))
    // The ramp still meets the deck and its foot is still on the ground, which did not move there.
    expect([moved[6].y, moved[6].y2! - base[6].y2!]).toEqual([30, 8])
  })

  it('takes whoever is on it with it, and nobody it only passes over', () => {
    // Six metres higher from the foot of the ramp eastward, so its foot stays and its head goes up.
    const base = village(), ground: Ground = x => x > -60 ? 36 : 30
    const moved = reseated(base, takeSeats(base, null, '', flat), ground), by = (x: number, y: number) => carriedBy({ x, y, z: 0 }, moved, base.map(p => moved.get(p) ?? p), 0)
    expect(by(3, 31.2), 'on the pad').toBe(6)
    expect(by(50, 30.25 + STOREY + 0.9), 'halfway over the bridge').toBe(6)
    expect(by(50, 30.9), 'on the ground under the bridge').toBe(0)
    expect(by(-41.25, 30 + STOREY / 2 + 1), 'halfway up the ramp').toBeCloseTo(3, 1)
    expect(by(300, 31), 'nowhere near').toBe(0)
  })

  it('goes by the floor under the wheels, whatever moved below it', () => {
    const low = piece('pad', 0, 30), high = piece('pad', 0, 40, { g: 0 }), at = { x: 3, y: 41.2, z: 0 }
    const up = (p: BuildPiece, by: number) => ({ ...p, y: p.y + by })
    // The deck they were on stayed, and the one beneath it rose.
    expect(carriedBy(at, new Map([[low, up(low, 5)]]), [up(low, 5), high], 0)).toBe(0)
    // The same said by a room, whose pieces are other objects under other numbers: the floor that went up is still the one that did.
    const room = (p: BuildPiece) => ({ ...p, id: p.id + 900 })
    expect(carriedBy(at, new Map([[low, up(low, 5)]]), [room(up(low, 5)), room(high)], 0)).toBe(0)
    expect(carriedBy({ ...at, y: 47 }, new Map([[low, up(low, 5)], [high, up(high, 5)]]), [room(up(low, 5)), room(up(high, 5))], 0)).toBe(5)
    // Both moved, the lower one further.
    expect(carriedBy(at, new Map([[low, up(low, 5)], [high, up(high, 2)]]), [], 0)).toBe(2)
  })

  it('does not make a ramp too steep to drive to keep its foot down', () => {
    const base = [...village().slice(0, 2), piece('span', -40, 30, { g: 1, x2: -12.5, y2: 30.25 + STOREY, z2: 0, g2: 0 })]
    const ramp = after(base, flat, x => x > -20 ? 38 : 30)[2]
    expect((ramp.y2! - ramp.y) / 27.5).toBeLessThanOrEqual(BUILD_RAMP_TAN)
    expect(ramp.y2).toBe(38.25 + STOREY)
  })

  it('keeps the height it was lifted to over the ground, and what stands on other pieces only stays put', () => {
    const base = [piece('pad', 0, 34), piece('terrace', 400, 60, { g: 0 })]
    expect(heights(after(base, flat, () => 20))).toEqual([24, 60])
  })

  it('comes back down when the ground goes back, however often', () => {
    const base = village(), hill: Ground = x => 30 + (x > 50 ? 12 : 2), seats = takeSeats(base, null, '', flat)
    let now = base
    for (let i = 0; i < 6; i++) { const moved = reseated(now, seats, i % 2 ? flat : hill); now = now.map(p => moved.get(p) ?? p) }
    expect(heights(now)).toEqual(heights(base))
  })
})

describe('two of a kind over one spot', () => {
  const pair = (more: Partial<BuildPiece>[]) => [piece('gate', 0, 30, more[0]), piece('gate', 0, 55, more[1])]

  it('each keep their own height over the ground', () => {
    const gates = pair([{ seed: 1 }, { seed: 2 }])
    for (const order of [gates, [...gates].reverse()]) {
      expect(after(order, flat, flat)).toEqual(order)
      expect(heights(after(order, flat, () => 42))).toEqual(order.map(p => p.y + 12))
    }
  })

  it('stay where they are when a save from before seeds cannot tell them apart', () => {
    const gates = pair([{}, {}])
    expect(heights(after(gates, flat, flat))).toEqual([30, 55])
    expect(heights(after(gates, flat, () => 42))).toEqual([30, 55])
    // With one of them gone the other is nobody else's, and goes with the ground again.
    const left = [gates[1]], seats = takeSeats(left, takeSeats(gates, null, '', flat), '', flat)
    expect(reseated(left, seats, () => 42).get(gates[1])?.y).toBe(67)
  })
})

it('what was taken away goes with what it stood on, and by its own ground where that is gone too', () => {
  const [pad, terrace, spire] = village(), lone = piece('pad', 300, 33)
  const seats = takeSeats([pad, terrace, spire, lone], null, '', flat), hill: Ground = x => x > 200 ? 25 : 41
  const standing = [pad, terrace], moved = reseated(standing, seats, hill)
  const too = reseatedToo([spire, lone], standing, moved, seats, hill)
  expect([too.get(spire)?.y, too.get(lone)?.y]).toEqual([spire.y + 11, 28])
})

it('a seabed dome goes with the sea\'s floor, which rises under water that has not', () => {
  const sea = (bed: number) => (_x: number, _z: number, under?: boolean) => under ? bed : 30
  expect(heights(after([piece('seabed', 0, 8)], sea(8), sea(11)))).toEqual([11])
})

it('one\'s own brush, and nothing else, makes other ground of it', () => {
  const none = { v: 1 as const, r: [], s: [] }, hill = { t: 0 as const, x: 5, z: 5, r: 20, a: 4 }
  expect(brushwork([], none)).toBe(brushwork([], none))
  expect(brushwork([hill], none)).not.toBe(brushwork([], none))
  expect(brushwork([], { ...none, r: [[0, 0, 50, 0]] })).not.toBe(brushwork([], none))
})

it('a lift that is not one is refused, and one that is changes only the height', () => {
  const pad: WirePiece = { id: 4, k: 'pad', x: 1, y: 30, z: 2, r: 1, s: 1.2, g: 1, seed: 9 }
  const ramp: WirePiece = { id: 5, k: 'span', x: 0, y: 30, z: 0, r: 0, s: 1, g: 1, x2: 40, y2: 38, z2: 0, g2: 0 }
  expect(liftedPiece(pad, [4, 36.5])).toEqual({ ...pad, y: 36.5 })
  expect(liftedPiece(ramp, [5, 34, 40])).toEqual({ ...ramp, y: 34, y2: 40 })
  for (const bad of [[4], [4, NaN], [4, 1e9], [4, '9'], [4, 30, 30]]) expect(liftedPiece(pad, bad)).toBeUndefined()
  for (const bad of [[5, 30], [5, 30, 90]]) expect(liftedPiece(ramp, bad)).toBeUndefined()
})
