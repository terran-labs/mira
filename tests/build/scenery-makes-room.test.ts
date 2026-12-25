/**
 * What grows and lies on the ground makes room for a piece the player builds there (#542).
 *
 * The bug this catches: only trees did. A giant plant's solid stem went on standing through the floor
 * of a plaza set down on it, and a boulder came up through a landing pad.
 */
import { describe, expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { makesRoom } from '../../src/world/terrain/madeGround'
import { changedGround } from '../../src/world/terrain/groundTiles'
import { pieceGap, type KeepOut } from '../../src/world/terrain/scatter'
import { key, planted, world, type Spot } from './planted'

/** Whole wrecks stand, fish swim, crabs and herds walk, and bubbles are air: none of them is planted. */
const STAYS = ['wrecks', 'fish', 'space crabs', 'herd homes', 'lake bubbles']
const WIDE = 12

describe.each(PLANETS.map(p => p.id))('pieces built on %s', id => {
  it('have nothing left standing in them, and nothing gone from round them', () => {
    const plain = world(id), before = planted(plain)
    const kinds = Object.entries(before).filter(([name]) => !STAYS.includes(name))
    // A cliff or a crag wider than the piece stays: it was built against it.
    const small = (o: Spot) => ((o as { radius?: number }).radius ?? 0) <= WIDE
    const pieces: KeepOut[] = kinds.flatMap(([, list]) => {
      const first = list.find(small)
      return first ? [{ x: first.x, z: first.z, x2: first.x, z2: first.z, r: WIDE }] : []
    })
    const nearest = (o: Spot) => Math.min(...pieces.map(k => pieceGap(k, o.x, o.z, plain.size)))
    for (const piece of pieces) expect(makesRoom(plain, piece), 'build mode sees something in the way').toBe(true)
    const all = kinds.flatMap(([, list]) => list), open = { x: 0, z: 0, x2: 0, z2: 0, r: WIDE }
    for (let i = 0; i < 4000 && all.some(o => pieceGap(open, o.x, o.z, plain.size) < 60); i++) {
      open.x = open.x2 = ((i * .618034) % 1 - .5) * plain.size; open.z = open.z2 = ((i * .381966) % 1 - .5) * plain.size
    }
    if (!all.some(o => pieceGap(open, o.x, o.z, plain.size) < 60)) expect(makesRoom(plain, open), 'an open meadow').toBe(false)

    const built = world(id, { scatterKeepOut: pieces }), after = planted(built), wrong: string[] = []
    for (const [name, list] of kinds) {
      const inside = after[name].filter(o => small(o) && nearest(o) < WIDE).length
      if (inside) wrong.push(`${name}: ${inside} stand in a piece`)
      const clear = (o: Spot) => nearest(o) > WIDE + 24
      const was = new Set(list.filter(clear).map(key)), now = new Set(after[name].filter(clear).map(key))
      const gone = [...was].filter(k => !now.has(k)).length, come = [...now].filter(k => !was.has(k)).length
      if (gone || come) wrong.push(`${name}: ${gone} gone and ${come} new away from every piece`)
    }
    expect(wrong).toEqual([])
    // What stands on the ground is remade under a piece, and stays where there is none.
    const changed = changedGround(plain, built)!
    for (const piece of pieces) expect(changed.touches(piece.x, piece.z, 1)).toBe(true)
    if (pieces.length && nearest(open) > 100) expect(changed.touches(open.x, open.z, 1)).toBe(false)
  }, 60_000)
})
