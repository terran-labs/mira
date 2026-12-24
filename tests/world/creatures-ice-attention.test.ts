/**
 * Bug caught (24 December 2026): an animal's notice of a visitor was applied only while the visitor
 * was there, so a narwhal beside you jumped back to its round, and a penguin's head snapped forward,
 * in the frame you drove off.
 */
import { expect, it } from 'vitest'
import { approach, glance, newAttention } from '../../src/world/creatures/iceFauna/attention'

const DT = 1 / 60

it('a head turns to a visitor and back without a snap, whoever comes and goes', () => {
  const a = newAttention()
  let was = 0, most = 0
  for (let i = 0; i < 1200; i++) {
    // Someone on the right, then at once someone on the left, then nobody.
    glance(a, i < 400 ? 1.2 : i < 800 ? -1.2 : undefined, DT)
    const yaw = a.yaw * a.interest
    if (i === 399) expect(yaw).toBeGreaterThan(1)
    if (i === 799) expect(yaw).toBeLessThan(-1)
    most = Math.max(most, Math.abs(yaw - was)); was = yaw
  }
  expect(Math.abs(was)).toBeLessThan(0.01)
  // Under ten radians a second at the worst, a brisk turn of the head; the snap was 72.
  expect(most / DT).toBeLessThan(10)
})

it('a narwhal comes over to a visitor and goes home at a swim when they leave or the water shoals', () => {
  const a = newAttention()
  let was = 0, most = 0, reached = 0
  for (let i = 0; i < 3600; i++) {
    const who = i < 1500 ? { x: 14, z: 0 } : undefined
    approach(a, 0, 0, 0, who, () => i < 1000 || i > 1100, DT)
    const x = a.x * a.lean
    reached = Math.max(reached, x)
    most = Math.max(most, Math.abs(x - was)); was = x
  }
  expect(reached).toBeGreaterThan(3)
  expect(Math.abs(was)).toBeLessThan(0.05)
  // Ten metres a second leaves room to retune how fast it comes over; the jump was 180.
  expect(most / DT).toBeLessThan(10)
})

it('a narwhal turns to face a visitor and never flips as they pass behind it', () => {
  const a = newAttention()
  let was = 0, most = 0, facing = 0
  for (let i = 0; i < 2400; i++) {
    // It swims a slow circle, so someone waiting still passes behind its heading again and again.
    const yaw = i * DT * 0.9
    approach(a, 0, 0, yaw, i < 1500 ? { x: -9, z: 0.01 } : undefined, () => true, DT)
    const step = a.turn - was
    most = Math.max(most, Math.abs(Math.atan2(Math.sin(step), Math.cos(step)))); was = a.turn
    if (i === 1499) facing = a.turn
  }
  expect(Math.abs(facing)).toBeGreaterThan(0.1)
  expect(Math.abs(was)).toBeLessThan(0.05)
  // Room to retune the turn; the flip was three radians in a frame, 180 a second.
  expect(most / DT).toBeLessThan(10)
})

it('holds still while no time passes', () => {
  const a = newAttention()
  for (let i = 0; i < 60; i++) { glance(a, 1, DT); approach(a, 0, 0, 0, { x: 14, z: 0 }, () => true, DT) }
  const held = { ...a }
  glance(a, -1, 0); approach(a, 0, 0, 0, undefined, () => true, 0)
  expect(a).toEqual(held)
})
