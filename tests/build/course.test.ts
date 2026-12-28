/**
 * A course of race gates (#542). What must stay true:
 *  - a gate counts only a drive through its opening, from either side, whatever way it is turned;
 *  - gates are taken in the order they were placed, the first starts the clock and the last stops it;
 *  - a jump across the world, or fewer than two gates, never starts or scores a run.
 */
import { describe, expect, it } from 'vitest'
import { CourseRun, courseTime, gatesOf, passes, type Gate } from '../../src/build/course'
import type { BuildPiece } from '../../src/build/playerBase'

const gate = (id: number, x: number, z: number, r = 0): BuildPiece => ({ id, k: 'gate', x, y: 10, z, r, s: 1, g: 1 })

describe('a course of race gates', () => {
  it('counts a drive through the opening, from either side, at any turn', () => {
    const straight: Gate = { x: 0, y: 10, z: 0, r: 0, half: 7 }
    expect(passes(straight, 0, 11, 5, 0, 11, -5)).toBe(true)
    expect(passes(straight, 3, 11, -5, 3, 11, 5)).toBe(true)
    // Past the post, over the top, or alongside is not through.
    expect(passes(straight, 12, 11, 5, 12, 11, -5)).toBe(false)
    expect(passes(straight, 0, 40, 5, 0, 40, -5)).toBe(false)
    expect(passes(straight, -5, 11, 3, 5, 11, 3)).toBe(false)
    // Turned a quarter, the way through is along x.
    const turned: Gate = { ...straight, r: Math.PI / 2 }
    expect(passes(turned, -5, 11, 0, 5, 11, 0)).toBe(true)
    expect(passes(turned, 0, 11, 5, 0, 11, -5)).toBe(false)
  })

  it('runs the gates in the order placed and times first to last', () => {
    const gates = gatesOf([gate(7, 0, 0), gate(2, 0, -50), gate(5, 0, -100), { id: 9, k: 'pad', x: 0, y: 0, z: 0, r: 0, s: 1, g: 1 }])
    expect(gates.map(g => g.z)).toEqual([0, -50, -100])
    const run = new CourseRun()
    const events: string[] = []
    let now = 0
    for (let z = 20; z >= -120; z -= 4) {
      now += 100
      const e = run.step(gates, 0, 11, z, now)
      if (e) events.push(e.kind)
    }
    expect(events).toEqual(['start', 'gate', 'finish'])
    expect(run.best).toBeGreaterThan(0)
    expect(run.best).toBeLessThan(10)
    expect(run.running).toBe(false)
  })

  it('does not count a gate out of order, a jump across the world, or a lone gate', () => {
    const gates = gatesOf([gate(1, 0, 0), gate(2, 0, -50), gate(3, 0, -100)])
    const run = new CourseRun()
    // Straight through the last gate without starting: nothing.
    run.step(gates, 0, 11, -95, 0)
    expect(run.step(gates, 0, 11, -105, 100)).toBeNull()
    // Start, then skip the second gate: the third does not count.
    run.step(gates, 0, 11, 5, 200)
    expect(run.step(gates, 0, 11, -5, 300)?.kind).toBe('start')
    run.step(gates, 30, 11, -95, 400)
    expect(run.step(gates, 30, 11, -105, 500)).toBeNull()
    expect(run.taken).toBe(1)
    // A position 500 m away in one step is a new place, not a drive.
    const far = new CourseRun()
    far.step(gates, 0, 11, 300, 0)
    expect(far.step(gates, 0, 11, -300, 100)).toBeNull()
    const lone = new CourseRun()
    lone.step([gates[0]], 0, 11, 5, 0)
    expect(lone.step([gates[0]], 0, 11, -5, 100)).toBeNull()
    expect(courseTime(71.26)).toBe('1:11.3')
    expect(courseTime(9.04)).toBe('0:09.0')
  })
})
