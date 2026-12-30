import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { roomSeconds } from '../../src/core/clock'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { harpStayAt } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { DRUM, DRUM_STYLES, drumFeet, drumSpec, setDrumStyle } from '../../src/world/yetiCamp/drumSite'
import { campX, campZ, drumShape } from '../../src/world/yetiCamp/drumShape'
import { createIceHarp } from '../../src/world/yetiCamp/iceHarp'
import { HarpAnswer } from '../../src/world/yetiCamp/life/harpAnswer'
import { harpWorld } from './harpWorld'

afterEach(() => {
  setDrumStyle(null)
  setDayClock(roomSeconds)
})

describe('Yeti Ceremonial Drum & Gong procedural concepts (#1669)', () => {
  const slope = (x: number, z: number) => .14 * x - .10 * z

  it.each(DRUM_STYLES)('builds grounded, finite, lane-clear geometry with strike recoil for %s', style => {
    for (const mobile of [false, true]) {
      for (const detail of [2, 1, 0] as const) {
        const { geometry, shake } = drumShape(slope, detail, mobile, style)
        try {
          const p = geometry.getAttribute('position')
          const uv = geometry.getAttribute('uv')
          expect(p.count).toBeGreaterThan(20)
          expect(uv.count).toBe(p.count)
          expect(Array.from(p.array).every(Number.isFinite)).toBe(true)

          const feet = drumFeet.map(f => ({ x: campX(f.x, f.z), z: campZ(f.x, f.z), low: Infinity }))
          for (let i = 0; i < p.count; i++) {
            const x = p.getX(i), z = p.getZ(i)
            expect(Math.hypot(x, z)).toBeGreaterThan(1.6)
            expect(x).toBeLessThan(-1.1)
            for (const foot of feet) {
              if (Math.hypot(x - foot.x, z - foot.z) < .16) {
                foot.low = Math.min(foot.low, p.getY(i) - slope(x, z))
              }
            }
          }
          for (const f of feet) expect(f.low, `${style} detail=${detail}`).toBeLessThan(-.08)

          const restX = p.getX(0), restY = p.getY(0), restZ = p.getZ(0)
          shake(0, 1)
          const moved = Math.hypot(p.getX(0) - restX, p.getY(0) - restY, p.getZ(0) - restZ)
          expect(moved, `${style} must recoil on strike`).toBeGreaterThan(.005)
          for (const t of [.02, .1, .3, .5, Infinity]) {
            shake(t, 1)
            expect(Array.from(p.array).every(Number.isFinite)).toBe(true)
          }
          expect(p.getX(0)).toBeCloseTo(restX, 6)
          expect(p.getY(0)).toBeCloseTo(restY, 6)
          expect(p.getZ(0)).toBeCloseTo(restZ, 6)
        } finally {
          geometry.dispose()
        }
      }
    }
  })

  it.each(DRUM_STYLES)('places the Yeti beater cleanly at the strike surface for %s', style => {
    setDrumStyle(style)
    const { data, sampler, plants } = harpWorld(526290)
    const camera = new THREE.PerspectiveCamera()
    const game = { scene: new THREE.Scene(), camera, add() {}, remove() {} } as unknown as Parameters<typeof createGlacialResidents>[0]['game']
    let now = 1_800_000_000, frame = 0
    setDayClock(() => now)
    const family = createGlacialResidents({ game, data, sampler, plants, liquidHeightAt: () => 0 })
    try {
      const drum = family.drum!, harp = family.plans.harp!, group = family.plans.yetiPlan.groups[0]
      camera.position.set(drum.site.x, drum.site.y + 2, drum.site.z + 10)
      let first = NaN
      for (let t = now; t < now + group.cycle; t += 3) {
        const stay = harpStayAt(group, harp, t)
        if (stay) { first = stay.from + 6; break }
      }
      expect(Number.isFinite(first)).toBe(true)
      drum.cue(first)
      now = drum.part.notes.length ? drum.part.notes[0].time : first
      family.update(frame += 100)
      const note = drum.part.notes[0]
      now = note.time
      family.update(frame += 100)
      expect(drum.gesture.held).toBe(true)
      expect(drum.at.distanceTo(drum.gesture.grip)).toBeLessThan(.02)
      const spec = drumSpec(style)
      const hit = drum.at.clone().addScaledVector(drum.along, DRUM.shaft)
      expect(hit.distanceTo(new THREE.Vector3(...spec.sweet))).toBeLessThan(.02)
    } finally {
      family.dispose()
    }
  })
})

describe('Yeti Ice Harp active-player glow gating & campfire jam-session proximity (#1670)', () => {
  it('emits zero crystal glow and zero frost shimmer when unmanned (even if vehicles/horns trigger answers), and lights up only when a Yeti actively strikes', () => {
    const { data, sampler, plants } = harpWorld(526290)
    const camera = new THREE.PerspectiveCamera()
    const game = { scene: new THREE.Scene(), camera, add() {}, remove() {} } as unknown as Parameters<typeof createGlacialResidents>[0]['game']
    let now = 1_800_000_000, frame = 0
    setDayClock(() => now)
    const family = createGlacialResidents({ game, data, sampler, plants, liquidHeightAt: () => 0 })
    const site = family.plans.harp!, group = family.plans.yetiPlan.groups[0]
    const harp = createIceHarp({
      harp: site, seed: family.plans.gathering!.seed, mobile: false, size: data.size, cell: data.cell,
      heightAt: (x, z) => sampler.heightAt(x, z),
    })
    try {
      const eye = new THREE.Vector3(site.x + 4, site.y + 1.8, site.z + 4)
      camera.position.copy(eye)

      // 1. Unmanned harp (no Yeti playing): even if a horn/vehicle creates HarpAnswer notes, glow and frost stay strictly zero.
      const answer = new HarpAnswer(site, data.size)
      answer.horn({ x: site.x, y: site.y, z: site.z })
      answer.update(now, [], false)
      answer.update(now + .5, [], false)
      answer.update(now + 1.0, [], false)
      expect(answer.notes.length).toBeGreaterThan(0)

      family.update(frame += 100)
      expect(family.harp!.turn.playing).toBe(false)
      harp.update(now + 1.0, eye, family.harp!, answer.notes)
      expect(harp.glow.active).toBe(0)
      expect(harp.glow.blades).toEqual([0, 0, 0, 0, 0])
      expect(harp.glow.frost).toBe(0)

      // 2. Active Yeti standing at the harp and striking a blade: crystal glow and frost come alive.
      let stay = harpStayAt(group, site, now)
      for (let t = now; !stay && t < now + group.cycle; t += 3) stay = harpStayAt(group, site, t)
      expect(stay).toBeDefined()
      now = stay!.from + 4
      family.update(frame += 100)
      expect(family.harp!.turn.playing).toBe(true)
      const firstNote = family.harp!.turn.notes[0]
      now = firstNote.time + .08
      family.update(frame += 100)
      expect(family.harp!.held).toBe(true)
      harp.update(now, eye, family.harp!)
      expect(harp.glow.active).toBe(1)
      expect(harp.glow.blades[firstNote.blade]).toBeGreaterThan(.1)
      harp.update(now + .25, eye, family.harp!)
      expect(harp.glow.frost).toBeGreaterThan(0)

      // 3. After the Yeti finishes and walks away: glow and frost immediately drop back to zero.
      now = stay!.to + 5
      family.update(frame += 100)
      expect(family.harp!.turn.playing).toBe(false)
      harp.update(now, eye, family.harp!, answer.notes)
      expect(harp.glow.active).toBe(0)
      expect(harp.glow.blades).toEqual([0, 0, 0, 0, 0])
      expect(harp.glow.frost).toBe(0)
    } finally {
      harp.dispose()
      family.dispose()
    }
  })

  it.each([526290, 5])('groups the Ice Harp and Ceremonial Drum beside each other at the hearth jam stage on seed %i', seed => {
    const { data, sampler, plants } = harpWorld(seed)
    const camera = new THREE.PerspectiveCamera()
    const game = { scene: new THREE.Scene(), camera, add() {}, remove() {} } as unknown as Parameters<typeof createGlacialResidents>[0]['game']
    const family = createGlacialResidents({ game, data, sampler, plants, liquidHeightAt: () => 0 })
    try {
      const drum = family.drum!.site
      const harp = family.plans.harp!
      const hearth = family.plans.gathering!.hearth
      const drumToHarp = Math.hypot(drum.x - harp.x, drum.z - harp.z)
      const harpToHearth = Math.hypot(harp.x - hearth.x, harp.z - hearth.z)
      // Previously 9.58 m apart on opposite sides of the camp; now grouped beside each other on the hearth's left jam arc.
      expect(drumToHarp).toBeGreaterThan(3)
      expect(drumToHarp).toBeLessThan(5.6)
      expect(harpToHearth).toBeLessThan(7.0)
    } finally {
      family.dispose()
    }
  })
})
