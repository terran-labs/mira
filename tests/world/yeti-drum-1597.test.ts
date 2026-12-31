import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { drumImpulse, drumPhrase, DRUM_RATE } from '../../src/audio/song/drumVoice'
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
    for (const note of drum.part.notes) {
      const hit = sample(note.time)
      expect(Math.abs(hit.y - DRUM.felt - DRUM.head)).toBeLessThan(.01)
      expect(Math.hypot(hit.x, hit.z)).toBeLessThan(DRUM.radius / 2)
    }
    console.info('Drum tuning', seed, drum.part.hz, 'first', first)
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
