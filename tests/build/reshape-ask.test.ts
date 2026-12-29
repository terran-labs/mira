/**
 * When a change to the build in a room asks the world to regenerate (#542, src/build/reshapeAsk.ts).
 *
 * The bugs this catches: a covered rebuild of the world on every screen for every piece set down
 * in a room, meadow or not; a tree left standing through a deck because nothing asked; a host
 * and a guest deciding differently, so one of them drives round a tree the other does not have; and the
 * same after a deck is taken out of a wood, where whoever comes later has its trees again.
 */
import { describe, expect, it } from 'vitest'
import { MADE_WITH_NOTHING, mark, reshapeAsk, type MadeWith } from '../../src/build/reshapeAsk'
import { pieceFootprint, type BuildPiece } from '../../src/build/playerBase'
import type { TerrainData } from '../../src/world/terrain/generate'
import { keepInView, pieceMissed } from '../../src/world/terrain/madeGround'

const pad = (id: number, x: number, z: number): BuildPiece => ({ id, k: 'pad', x, y: 0, z, r: 0, s: 1, g: 1 })
/** A wood round (500, 500); meadow everywhere else. */
const treeIn = (f: { x: number; z: number; r: number }) => Math.hypot(f.x - 500, f.z - 500) < f.r + 40
const GROUND = 'ground-1'

/** Run a list of builds through the rule as one screen would see them, counting the asks. */
function asks(builds: readonly (readonly BuildPiece[])[], own = false): number {
  let made: MadeWith = { ground: GROUND, pieces: new Map() }
  let count = 0
  for (const standing of builds) {
    const result = reshapeAsk(made, GROUND, standing, treeIn, false, own)
    made = result.made
    if (result.ask !== 'no') count++
  }
  return count
}

describe('asking the world to regenerate for a room\'s build', () => {
  it('a piece set down in a meadow asks for nothing', () => {
    expect(asks([[pad(1, 0, 0)], [pad(1, 0, 0), pad(2, 80, 0)]])).toBe(0)
  })

  it('a piece set down among trees asks exactly once, and not again while it stands', () => {
    const wooded = pad(2, 500, 500)
    expect(asks([[pad(1, 0, 0)], [pad(1, 0, 0), wooded], [pad(1, 0, 0), wooded], [pad(1, 0, 0), wooded, pad(3, 80, 0)]])).toBe(1)
  })

  it('a piece taken away from a meadow asks for nothing, one taken out of a wood once', () => {
    expect(asks([[pad(1, 0, 0), pad(2, 80, 0)], [pad(1, 0, 0)]])).toBe(0)
    // The first ask is for the piece going up in the wood.
    expect(asks([[pad(1, 0, 0), pad(2, 500, 500)], [pad(1, 0, 0)], [pad(1, 0, 0)]])).toBe(2)
  })

  it('says of each footprint whether its piece is there or gone', () => {
    const asked: [number, boolean][] = []
    const last: MadeWith = { ground: GROUND, pieces: new Map([[mark(pad(1, 0, 0)), pad(1, 0, 0)]]) }
    reshapeAsk(last, GROUND, [pad(2, 80, 0)], (f, gone) => { asked.push([f.x, gone]); return false })
    expect(asked).toEqual([[80, false], [0, true]])
  })

  it('the host and a guest decide alike: the same pieces as new objects, with other ids, give the same answer', () => {
    const host = [[pad(1, 0, 0)], [pad(1, 0, 0), pad(2, 500, 500)]]
    const guest = [[pad(7, 0, 0)], [pad(8, 0, 0), pad(9, 500, 500)]]
    expect(asks(host, true)).toBe(asks(guest))
  })

  it('shaped ground, paths or plants changing asks at once for a guest; the host\'s own has already asked', () => {
    const last: MadeWith = { ground: GROUND, pieces: new Map() }
    expect(reshapeAsk(last, 'ground-2', [], treeIn).ask).toBe('now')
    expect(reshapeAsk(last, 'ground-2', [], treeIn, false, true).ask).toBe('no')
    // The host's own piece among trees waits out the brush's pause like any edit of theirs.
    expect(reshapeAsk(last, GROUND, [pad(1, 500, 500)], treeIn, false, true).ask).toBe('soon')
  })

  it('another world, or no room carrying builds, asks as it always did', () => {
    expect(reshapeAsk(MADE_WITH_NOTHING, GROUND, [pad(1, 0, 0)], treeIn, true).ask).toBe('now')
    expect(reshapeAsk(MADE_WITH_NOTHING, GROUND, [], undefined, true).ask).toBe('now')
  })
})

describe('a piece set down while the world is still being made again', () => {
  // The bug this catches: an animal walking through a deck. The piece was asked about while the old herd was
  // still shown, and the herd that took its place had been planned before the piece was there.
  const foot = (p: BuildPiece) => pieceFootprint(p)!
  const herdAt = (x: number, z: number, built: readonly BuildPiece[]) => {
    const data = { size: 2048, seed: 1, trees: new Float32Array(0), built: built.map(foot) } as unknown as TerrainData
    keepInView(data, 'herd', k => Math.hypot(k.x - x, k.z - z) < k.r + 10)
    return data
  }

  it('is asked about again once the new animals stand, and only when it is in their way', () => {
    const world = herdAt(500, 500, [pad(1, 0, 0)])
    expect(pieceMissed(world, [pad(1, 0, 0), pad(2, 500, 500)].map(foot))).toBe(true)
    expect(pieceMissed(world, [pad(1, 0, 0), pad(2, 80, 0)].map(foot))).toBe(false)
  })

  it('is asked about when it was taken away meanwhile, so the herd that went round it comes home', () => {
    expect(pieceMissed(herdAt(500, 500, [pad(1, 500, 500)]), [])).toBe(true)
  })

  it('never asks twice: a world made with the pieces that stand has missed none', () => {
    expect(pieceMissed(herdAt(500, 500, [pad(1, 500, 500)]), [foot(pad(9, 500, 500))])).toBe(false)
    expect(pieceMissed(herdAt(500, 500, []), [])).toBe(false)
  })
})
