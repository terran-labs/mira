/**
 * The Murmur (issue #1094): every player in a room sees the same drawing.
 *
 * The bug this catches: a player who joins late, or whose phone draws three times slower,
 * sees the flock doing something different from the rest of the room. The shader moves every
 * bird from the frame alone, so two clients with equal frames draw equal flocks.
 */
import { expect, it } from 'vitest'
import { murmurFrame, newMurmurFrame, type MurmurPerson } from '../../src/world/murmur/score'

const home = { seed: 1094, x: 0, y: 60, z: 0 }
const options = { ground: (x: number, z: number) => 4 * Math.sin(x * 0.01) + 3 * Math.cos(z * 0.013), target: { x: 900, z: -400 } }

/** Two people driving, as every client would see them at `clock`. */
function room(clock: number): MurmurPerson[] {
  const turn = (id: number, yaw: number, x: number, z: number): MurmurPerson => ({
    id, x, y: 2, z, vx: -Math.sin(yaw) * 12, vy: 0, vz: -Math.cos(yaw) * 12,
    qx: 0, qy: Math.sin(yaw / 2), qz: 0, qw: Math.cos(yaw / 2),
    view: { yaw, pitch: 0.1 * Math.sin(clock * 0.2), scale: 0.7 + 0.3 * Math.cos(clock * 0.11) },
  })
  // Listed in a different order on purpose: the turn order must not depend on it.
  return [
    turn(7, 0.4 * Math.sin(clock * 0.3), 120 + 40 * Math.sin(clock * 0.05), -80),
    turn(3, 1.1, -60, 200 * Math.cos(clock * 0.02)),
  ]
}

it('gives a late, slow client the same finite frame as one there from the start', () => {
  const early = newMurmurFrame(), late = newMurmurFrame(), stray = newMurmurFrame()
  let compared = 0
  // Sixty steps a second from 90 s, across two changes of turn. The late client joins at
  // 107 s and steps twenty times a second; other calls are made in between, as a second
  // flock or a second world would.
  for (let i = 0; i <= 60 * 60; i++) {
    const clock = 90 + i / 60
    murmurFrame(home, clock, room(clock), options, early)
    murmurFrame({ ...home, seed: 5 }, clock * 1.7, room(clock * 0.3).reverse(), {}, stray)
    if (i % 3 !== 0 || clock < 107) continue
    murmurFrame(home, clock, room(clock).reverse(), options, late)
    expect(late).toEqual(early)
    const numbers = [late.turn, late.u, late.come, late.near, late.right, late.arrow, late.scale, ...late.centre, ...late.anchor,
      ...late.velocity, ...late.attitude, ...late.arrowAttitude, ...late.slow, ...late.flap]
    expect(numbers.every(Number.isFinite)).toBe(true)
    compared++
  }
  // Every third step from 107 s to 150 s.
  expect(compared).toBe(861)
})
