import * as THREE from 'three/webgpu'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { drumStage, harpStage } from '../../src/audio/song/harpStage'
import { createYetiCamp } from '../../src/world/yetiCamp'
import { DRUM } from '../../src/world/yetiCamp/drumSite'
import { roomSeconds } from '../../src/core/clock'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { entryFarAway } from '../../src/core/quality'
import { createGlacialResidents } from '../../src/world/creatures/glacialFauna'
import { HARP_REACH, harpGesture, newHarpGesture } from '../../src/world/creatures/glacialFauna/yetiHarpPlay'
import { FROST_AHEAD, harpPoint, harpStayAt, type HarpStay } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { Keepsakes } from '../../src/world/creatures/keepsakes'
import { createIceHarp } from '../../src/world/yetiCamp/iceHarp'
import { campSolids } from '../../src/world/yetiCamp/solids'
import { harpWorld } from './harpWorld'

// The bugs this file would catch: a mallet that stops in the air or sinks into the blade as the note sounds, an
// arm that snaps when the mallet is taken up or laid down, a harp one drives through and frost one drives into, and
// swept ice that is drawn before the shader an entry left for later has come (#1477).

beforeAll(initPhysics)
afterAll(() => setDayClock(roomSeconds))

// One world where the old Yeti plays, and one where the grown one does. No other can be chosen (yetiHarpWalk.ts).
describe.each([[526290, 8], [5, 9]])('playing the ice harp on %i', (seed, index) => {
  const { data, sampler, plants } = harpWorld(seed)
  const camera = new THREE.PerspectiveCamera()
  const game = { scene: new THREE.Scene(), camera, add() {}, remove() {} } as unknown as Parameters<typeof createGlacialResidents>[0]['game']
  let now = 1_800_000_000, frame = 0
  const clock = () => now
  setDayClock(clock)
  // Both worlds are built before either is tested, and each has a clock of its own.
  beforeAll(() => setDayClock(clock))
  const family = createGlacialResidents({ game, data, sampler, plants, liquidHeightAt: () => 0 })
  const site = family.plans.harp!, group = family.plans.yetiPlan.groups[0]
  camera.position.set(site.x, site.y + 2, site.z)
  const stays = new Map<number, HarpStay>()
  for (let t = now; t < now + group.cycle; t += 3) {
    const stay = harpStayAt(group, site, t)
    if (stay && stay.from > now) stays.set(stay.from, stay)
  }
  const stay = [...stays.values()][0]

  it('strikes every blade where the ice is, at the moment it sounds', () => {
    expect(stay.player.index).toBe(index)
    const head = new THREE.Vector3(), { harp } = family
    now = stay.from + 4
    family.update(frame += 100)
    expect(harp!.turn.playing).toBe(true)
    const notes = harp!.turn.notes.map(n => ({ ...n }))
    expect(notes.length).toBeGreaterThan(4)
    const off = notes.map((note, i) => {
      now = note.time
      family.update(frame += 100)
      expect(harp!.held).toBe(true)
      if (i) expect(note.hand).not.toBe(notes[i - 1].hand)
      const hand = harp!.hands[note.hand]
      head.copy(hand.at).addScaledVector(hand.along, HARP_REACH.shaft)
      return head.distanceTo(HARP_REACH.strikes[note.blade]) - HARP_REACH.felt
    })
    console.info(`player ${index}: felt to ice at ${notes.length} strokes, cm: ${off.map(d => (d * 100).toFixed(1)).join(' ')}`)
    for (const d of off) {
      expect(d).toBeGreaterThan(-.01)
      expect(d).toBeLessThan(.01)
    }
  })

  it('publishes only drawn contacts, using the struck blade and the centre or rim under the felt', () => {
    const camp = createYetiCamp({ game, data, sampler, plants, liquidHeightAt: () => 0 }, family)
    const drum = family.drum!, harp = family.harp!
    const sample = (time: number) => {
      now = time
      family.update(frame += 100)
      camp.update(frame)
    }
    try {
      sample(stay.from + 1)
      expect(harpStage.part).toBeUndefined()
      expect(drumStage.part).toBeUndefined()
      sample(stay.from + 4)
      const turn = harp.turn
      expect(turn.drums.length).toBeGreaterThan(0)
      const events = [...turn.notes, ...turn.drums].sort((a, b) => a.time - b.time)
      for (const note of events) {
        sample(note.time)
        const ice = 'until' in note
        const part = (ice ? harpStage : drumStage).part!
        expect(part.time).toBe(note.time)
        expect(part.notes).toBe(ice ? turn.notes : turn.drums)
        const hand = (ice ? harp : drum).hands[note.hand]
        const head = hand.at.clone().addScaledVector(hand.along, ice ? HARP_REACH.shaft : DRUM.shaft)
        expect(hand.lift).toBe(0)
        if (ice) {
          const target = HARP_REACH.strikes[note.blade]
          expect(head.distanceTo(target)).toBeCloseTo(HARP_REACH.felt, 2)
          expect(Math.abs(head.x - target.x)).toBeLessThan(.01)
        } else {
          expect(head.y - DRUM.felt).toBeCloseTo(DRUM.head, 2)
          expect(Math.hypot(head.x, head.z) > DRUM.headRadius / 2).toBe(note.blade === 1)
        }
      }
      sample(stay.to + 1)
      expect(harpStage.part).toBeUndefined()
      expect(drumStage.part).toBeUndefined()
    } finally { camp.dispose() }
  })

  it('takes the mallet from its rest and lays it back without a jump', () => {
    const { harp } = family, was = new THREE.Vector3(), dt = 1 / 60
    const gesture = newHarpGesture()
    let fastest = 0, taken = NaN, laid = NaN, arm = 0, jump = 0
    for (const [from, to] of [[stay.from, stay.from + 7], [stay.to - 7, stay.to + .5]]) {
      now = from - .5
      family.update(frame += 100)
      let held = harp!.held
      was.copy(harp!.at)
      arm = harpGesture(harp!.turn, HARP_REACH, now, gesture).arm
      for (; now < to; now += dt) {
        family.update(frame += dt)
        if (harp!.held && held) fastest = Math.max(fastest, harp!.at.distanceTo(was) / dt)
        if (harp!.held && !held) taken = harp!.at.distanceTo(HARP_REACH.rest.at)
        if (!harp!.held && held) laid = was.distanceTo(HARP_REACH.rest.at)
        held = harp!.held; was.copy(harp!.at)
        const given = harpGesture(harp!.turn, HARP_REACH, now, gesture).arm
        jump = Math.max(jump, Math.abs(given - arm)); arm = given
      }
    }
    console.info(`player ${index}: the hand's fastest ${fastest.toFixed(1)} m/s, off the rest when taken ${(taken * 100).toFixed(1)} cm, when laid ${(laid * 100).toFixed(1)} cm`)
    expect(taken).toBeLessThan(.05)
    expect(laid).toBeLessThan(.05)
    expect(fastest).toBeLessThan(6)
    // The arm is given over to the harp and taken back over many frames, from the first on.
    expect(jump).toBeGreaterThan(0)
    expect(jump).toBeLessThan(.05)
  })

  it('shows only the scheduled harp taps and frost, even on a retake or a silent take', () => {
    const player = family.harp!
    const harp = createIceHarp({ harp: site, seed: family.plans.gathering!.seed, mobile: false, size: data.size,
      cell: data.cell, heightAt: (x, z) => sampler.heightAt(x, z) })
    const first = stay.from - 12
    const notes = [
      { time: first, hand: 'L', blade: 4, force: .65 },
      { time: first + .09, hand: 'R', blade: 0, force: .9 },
      { time: first + .18, hand: 'L', blade: 1, force: .55 },
      { time: first + .26, hand: 'R', blade: 3, force: .7 },
    ] as const
    const sample = (t: number) => {
      now = t
      family.update(frame += 100)
      harp.update(now, camera.position, player)
      return harp.glow
    }
    try {
      player.setSchedule([...notes].reverse())
      expect(sample(first - .01).active).toBe(0)
      expect(harp.glow.frost).toBe(0)
      expect(player.turn.notes).toMatchObject(notes)
      for (const { time, hand, blade, force } of [...notes, notes[0]]) {
        sample(time - .01)
        expect(player.hands[hand].lift).toBeGreaterThan(0)
        const glow = sample(time)
        expect(player.held).toBe(true)
        expect(player.hands[hand].lift).toBe(0)
        expect(player.hands[hand === 'L' ? 'R' : 'L'].lift).toBeGreaterThan(0)
        expect(glow.blades[blade]).toBeCloseTo(force)
        expect(glow.frost).toBeCloseTo(force)
        const pair = harp.meshes.find(m => m.visible && m instanceof THREE.InstancedMesh) as THREE.InstancedMesh
        expect(pair.count).toBe(2)
        const matrix = new THREE.Matrix4()
        pair.getMatrixAt(hand === 'L' ? 0 : 1, matrix)
        const tip = new THREE.Vector3(HARP_REACH.shaft, 0, 0).applyMatrix4(matrix)
        expect(tip.distanceTo(HARP_REACH.strikes[blade])).toBeCloseTo(HARP_REACH.felt, 5)
        sample(time + .01)
        expect(player.hands[hand].lift).toBeGreaterThan(0)
      }
      player.setSchedule([])
      const silent = sample(stay.from + 4)
      expect(silent.active).toBe(0)
      expect(silent.frost).toBe(0)
      expect(player.turn.notes).toEqual([])
      expect(player.held).toBe(false)
      player.clearSchedule()
      sample(stay.from + 4)
      expect(player.turn.playing).toBe(true)
      expect(new Set(player.turn.notes.map(n => n.hand))).toEqual(new Set(['L', 'R']))
    } finally {
      player.clearSchedule()
      harp.dispose()
    }
  })

  it('is one wall to a vehicle, and nothing before it is solid', () => {
    const world = createWorld(9.81)
    const solids = campSolids(world, family.plans.gathering!, data.size, (x, z) => sampler.heightAt(x, z), site)
    const driver = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(site.x + 12 * site.hx, site.y + 1, site.z + 12 * site.hz))
    try {
      solids.syncColliders(driver, [])
      world.step()
      const solid = (x: number, z: number) => {
        let touched = false
        const at = harpPoint(site, x, z), ball = new RAPIER.Ball(.05)
        world.forEachCollider(c => { touched ||= !c.parent() && c.isEnabled() && c.intersectsShape(ball, { x: at.x, y: site.y + 1, z: at.z }, { x: 0, y: 0, z: 0, w: 1 }) })
        return touched
      }
      for (const x of [-1.1, 0, 1.1]) expect(solid(x, 0)).toBe(true)
      for (const x of [-2, 0, 2]) for (const z of [-1, -FROST_AHEAD, -5]) expect(solid(x, z)).toBe(false)
      expect(solids.obstacles!.some(o => Math.hypot(o.x - site.x, o.z - site.z) < .01)).toBe(true)
    } finally { solids.dispose() }
  })

  it('refits the frost without rebuilding the harp or its materials in view', () => {
    const keep = new Keepsakes()
    const build = (rise: number) => keep.make('camp', () => createIceHarp({
      harp: site, seed: family.plans.gathering!.seed, mobile: false, size: data.size, cell: data.cell,
      heightAt: (x, z) => sampler.heightAt(x, z) + rise,
    }))
    try {
      const first = build(0)
      const meshes = [...first.meshes]
      const materials = meshes.map(m => m.material)
      const frost = meshes.find(m => m.name === 'Ice harp frost')!
      const before = frost.geometry.getAttribute('position').getY(0)
      first.dispose()
      const next = build(.25)
      try {
        expect(next.meshes).toHaveLength(meshes.length)
        next.meshes.forEach((mesh, i) => {
          expect(mesh).toBe(meshes[i])
          expect(mesh.material).toBe(materials[i])
        })
        expect(frost.geometry.getAttribute('position').getY(0) - before).toBeCloseTo(.25)
      } finally { next.dispose() }
    } finally { keep.dispose() }
  })

  it('leaves its swept ice for later only where nobody can see it, and shows it only once its shader has come', () => {
    const fault = vi.spyOn(console, 'error').mockImplementation(() => {})
    const harp = createIceHarp({ harp: site, seed: family.plans.gathering!.seed, mobile: true, size: data.size, cell: data.cell, heightAt: (x, z) => sampler.heightAt(x, z) })
    const at = (metres: number) => new THREE.Vector3(site.x + metres, site.y, site.z)
    const shown = (metres: number) => {
      harp.update(now, at(metres), family.harp!)
      return harp.meshes.filter(m => m.visible).map(m => m.name)
    }
    try {
      // A small thing is due only where it is first drawn, a solid one from 120 m: both leave the same way to drive until then (farGroup.ts).
      const due = entryFarAway.value - (120 - harp.far['close'])
      for (const metres of [0, 60, 87, due - 1]) expect(harp.far.unseenFrom([at(metres)]), `${metres} m`).toBe(false)
      for (const metres of [due + 1, 300]) expect(harp.far.unseenFrom([at(metres)]), `${metres} m`).toBe(true)
      expect(shown(80), 'waited for: there at once').toContain('Ice harp frost')
      let come = () => {}
      harp.far.leave((_meshes, ready) => { come = ready; return () => {} })
      expect(shown(300)).toEqual(['Ice harp sled 0', 'Ice harp blades 0'])
      come()
      expect(shown(80)).toEqual(['Ice harp sled 0', 'Ice harp blades 0', 'Ice harp frost'])
      expect(fault).not.toHaveBeenCalled()
      // Nobody drives that far in the second it takes. Somebody who is there all the same sees it a moment late.
      harp.far.leave((_meshes, ready) => { come = ready; return () => {} })
      expect(shown(80)).toEqual(['Ice harp sled 0', 'Ice harp blades 0'])
      expect(fault).toHaveBeenCalledOnce()
      come()
      expect(shown(80)).toContain('Ice harp frost')
    } finally { harp.dispose(); fault.mockRestore() }
  })

  it('keeps to its budget of draws and triangles, and lets go of everything', () => {
    const harp = createIceHarp({ harp: site, seed: family.plans.gathering!.seed, mobile: false, size: data.size, cell: data.cell, heightAt: (x, z) => sampler.heightAt(x, z) })
    try {
      harp.update(now, camera.position, family.harp!)
      expect(harp.meshes.filter(m => m.visible).length).toBeLessThanOrEqual(4)
      console.info('[ice harp] triangles', harp.triangles)
      expect(harp.triangles.harp + harp.triangles.patch).toBeLessThanOrEqual(3300)
    } finally { harp.dispose() }
    expect(harp.root.parent).toBeNull()
    family.dispose()
  })
})
