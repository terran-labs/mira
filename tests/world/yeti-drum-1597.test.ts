import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { drumImpulse, drumPhrase, DRUM_OPENING, DRUM_RATE } from '../../src/audio/song/drumVoice'
import { roomSeconds } from '../../src/core/clock'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { misses } from '../../src/world/creatures/glacialFauna/yetiForage'
import { harpStayAt } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { DRUM, drumFeet } from '../../src/world/yetiCamp/drumSite'
import { campX, campZ, drumShape, strikerShape } from '../../src/world/yetiCamp/drumShape'
import { harpWorld } from './harpWorld'

it('plants each timber on sloping snow and leaves the hearth and driving lane open', () => {
  const ground = (x: number, z: number) => .16 * x - .12 * z
  for (const mobile of [false, true]) {
    const striker = strikerShape(mobile)
    for (const detail of [2, 1, 0] as const) {
      const { geometry, shake } = drumShape(ground, detail, mobile)
      const p = geometry.getAttribute('position')
      const feet = drumFeet.map(f => ({ x: campX(f.x, f.z), z: campZ(f.x, f.z), low: Infinity }))
      for (let i = 0; i < p.count; i++) {
        const x = p.getX(i), z = p.getZ(i)
        if (Math.hypot(x, z) <= 1.6 || x >= -1.1) throw Error('Drum obstructs the fire or lane at ' + [x, z])
        for (const foot of feet) if (Math.hypot(x - foot.x, z - foot.z) < .13) {
          foot.low = Math.min(foot.low, p.getY(i) - ground(x, z))
        }
      }
      for (const f of feet) expect(f.low).toBeLessThan(-.1)
      const rest = p.getY(0)
      shake(0, 1)
      expect(p.getY(0)).toBeLessThan(rest)
      for (const t of [.02, .1, .3, .5, Infinity]) {
        shake(t, 1)
        expect(p.array.every(Number.isFinite)).toBe(true)
      }
      expect(p.getY(0)).toBe(rest)
      console.info('Drum triangles', { mobile, detail, drum: geometry.index!.count / 3, striker: detail ? striker.index!.count / 3 : 0 })
      geometry.dispose()
    }
    striker.dispose()
  }
})

it.each([526290, 5])('keeps the felt in the hand and on the skin at every downbeat on %i', seed => {
  const { data, sampler, plants } = harpWorld(seed)
  const camera = new THREE.PerspectiveCamera()
  const game = { scene: new THREE.Scene(), camera, add() {}, remove() {} } as unknown as Parameters<typeof createGlacialResidents>[0]['game']
  let now = 1_800_000_000, frame = 0
  setDayClock(() => now)
  const family = createGlacialResidents({ game, data, sampler, plants, liquidHeightAt: () => 0 })
  try {
    const drum = family.drum!, harp = family.plans.harp!, group = family.plans.yetiPlan.groups[0]
    const { x, y, z } = drum.site
    // With no world occupants the rig treats the eye as a parked vehicle.
    camera.position.set(x, y + 2, z + 10)
    expect(Math.hypot(x - harp.x, z - harp.z)).toBeGreaterThan(DRUM.radius + 1.24)
    const seat = family.plans.gathering!.seats[DRUM.player]
    for (const other of family.plans.gathering!.seats) {
      expect(Math.hypot(x - other.x, z - other.z)).toBeGreaterThan(DRUM.radius + .74)
    }
    for (const member of group.members) for (const { path } of member.legs) {
      expect(misses(path, drum.site, DRUM.radius + member.spec.scale * member.spec.species.radius)).toBe(true)
    }
    let first = NaN
    for (let t = now; t < now + group.cycle; t += 3) {
      const stay = harpStayAt(group, harp, t)
      if (stay) { first = stay.from + 6; break }
    }
    expect(Number.isFinite(first)).toBe(true)
    drum.cue(first)
    const sample = (t: number) => {
      now = t
      family.update(frame += 100)
      const pose = family.residents.yeti[DRUM.player].pose
      expect(Math.hypot(pose.x - seat.x, pose.z - seat.z)).toBeLessThan(.08)
      expect(drum.gesture.held).toBe(true)
      const miss = drum.at.distanceTo(drum.gesture.grip)
      if (miss > .001) console.info('Grip miss', t, miss, drum.gesture.grip, drum.at, drum.along)
      expect(miss).toBeLessThan(.01)
      expect(drum.along.dot(drum.gesture.along)).toBeGreaterThan(.999)
      return drum.at.clone().addScaledVector(drum.along, DRUM.shaft)
    }
    const lifted = sample(first - .17)
    expect(lifted.y).toBeGreaterThan(DRUM.head + DRUM.felt)
    for (const [i, note] of drum.part.notes.entries()) {
      const hit = sample(note.time)
      const hand = i < DRUM_OPENING || (i - DRUM_OPENING) % 2 ? 'R' : 'L'
      expect(note.hand).toBe(hand)
      expect(drum.hands[hand].lift).toBe(0)
      expect(drum.hands[hand === 'R' ? 'L' : 'R'].lift).toBeGreaterThan(0)
      expect(Math.abs(hit.y - DRUM.felt - DRUM.head)).toBeLessThan(.01)
      expect(Math.hypot(hit.x, hit.z)).toBeLessThan(DRUM.radius / 2)
    }
    // The next wind-up starts before contact. Seek in both directions, as in a retake.
    const hits = [
      { time: first, hand: 'L', force: .4 },
      { time: first + .18, hand: 'R', force: 1 },
      { time: first + .32, hand: 'L', force: .8 },
      { time: first + .45, hand: 'L', force: .5 },
      { time: first + 4, hand: 'R', force: .6 },
    ] as const
    drum.setSchedule([...hits].reverse())
    drum.cue(first + 2)
    const clearance = (hand: 'L' | 'R') => {
      const m = drum.hands[hand]
      expect(m.gesture.held).toBe(true)
      expect(m.at.distanceTo(m.gesture.grip)).toBeLessThan(.001)
      return m.at.y + m.along.y * DRUM.shaft - DRUM.head - DRUM.felt
    }
    for (const { time, hand, force } of [...hits, hits[0]]) {
      sample(time - .01)
      expect(clearance(hand)).toBeGreaterThan(0)
      sample(time)
      expect(drum.age).toBe(0)
      expect(drum.strength).toBe(force)
      expect(clearance(hand)).toBeCloseTo(0, 6)
      expect(clearance(hand === 'L' ? 'R' : 'L')).toBeGreaterThan(0)
      sample(time + .01)
      expect(clearance(hand)).toBeGreaterThan(0)
    }
    sample(first + 2)
    expect(drum.age).toBeCloseTo(2 - .45)
    expect(clearance('R')).toBeGreaterThan(0)
    expect(clearance('L')).toBeGreaterThan(0)
    expect(drum.part.notes.map(({ time, hand, force }) => ({ time, hand, force }))).toEqual(hits)
    drum.setSchedule([{ time: first, hand: 'L' }, { time: first, hand: 'R', force: .3 }])
    sample(first - .17)
    expect(clearance('L')).toBeGreaterThan(clearance('R'))
    sample(first)
    expect(clearance('L')).toBeCloseTo(0, 6)
    expect(clearance('R')).toBeCloseTo(0, 6)
    drum.setSchedule([])
    now = first
    family.update(frame += 100)
    expect(drum.part.notes).toEqual([])
    expect(drum.age).toBe(Infinity)
    expect(drum.gesture.held).toBe(false)
    drum.clearSchedule()
    family.update(frame += 100)
    expect(drum.scheduled).toBe(false)
    expect(new Set(drum.part.notes.map(n => n.hand))).toEqual(new Set(['L', 'R']))
  } finally {
    family.dispose()
    setDayClock(roomSeconds)
  }
})

it('mixes the opening calls and pulse without clipping or a discontinuous tail', () => {
  for (const hz of [65, 82, 98]) {
    const wave = drumImpulse(hz), mix = new Float32Array(DRUM_RATE * 16)
    for (const { time, force } of drumPhrase(.5)) {
      const start = Math.round(time * DRUM_RATE)
      for (let i = 0; i < wave.length; i++) mix[start + i] += force * wave[i]
    }
    expect(wave[0]).toBe(0)
    expect(Math.abs(wave[wave.length - 1])).toBeLessThan(.001)
    const peak = mix.reduce((m, v) => Math.max(m, Math.abs(v)), 0)
    expect(peak).toBeGreaterThan(0)
    expect(peak).toBeLessThan(1)
  }
})
