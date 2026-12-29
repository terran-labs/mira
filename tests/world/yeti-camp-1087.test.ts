import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import type { System } from '../../src/core/Game'
import type { GlacialResidentsHandle } from '../../src/world/creatures/glacialFauna'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import * as people from '../../src/world/people'
import * as sky from '../../src/world/sky/dayCycle'
import * as solar from '../../src/world/sky/hourWhere'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { createYetiCamp, yetiCampSteps } from '../../src/world/yetiCamp'
import { onYetiGathering } from '../../src/world/yetiCamp/gathering'
import * as fire from '../../src/world/yetiCamp/fire'
import { createYetiSpeechCue } from '../../src/world/yetiCamp/language'
import { onYetiPhrase, type YetiPhrase } from '../../src/world/yetiSpeech'

const size = 2048, hearth = { x: size / 2 - 2, y: 15, z: 4 }
const gathering = { seed: 526290, phase: 0, hearth, approach: { x: 1, z: 0 }, seats: [] }

function scene() {
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(-size / 2 + 1, hearth.y + 2, hearth.z)
  const world = { createCollider: vi.fn(), createRigidBody: vi.fn() }
  const game = {
    scene: new THREE.Scene(), camera, world, isPaused: false,
    add: vi.fn((system: System) => system), remove: vi.fn(),
  }
  const ctx = { game, data: { size, settings: { look: LOOK_GLACIAL } }, sampler: { heightAt: () => hearth.y } }
  return { game, ctx: ctx as unknown as WorldFaunaContext }
}

// Stand in for the already mounted walkers. A culled family has no current pose.
function residents(group: THREE.Group, plans: object) {
  return { group, plans, shownSeconds: NaN, gatheringState: 'present', gatheringMargin: Infinity, residents: { yeti: [] }, update() {}, dispose() {} } as unknown as GlacialResidentsHandle
}

afterEach(() => { vi.restoreAllMocks() })

describe('Glacial camp and residents', () => {
  it('leaves no orphan camp without the family, a home or a safe gathering place', () => {
    const { game, ctx } = scene()
    const group = new THREE.Group()
    for (const glacial of [undefined, residents(group, { gathering }), residents(group, { yeti: hearth })]) {
      const member = createYetiCamp(ctx, glacial)
      member.update(1)
      expect(game.scene.children).toHaveLength(0)
      member.dispose()
    }
    expect(game.add).not.toHaveBeenCalled()
  })

  it('takes a half built camp back with the crossing and leaves just one fire on a retry', () => {
    const { game, ctx } = scene()
    const family = residents(new THREE.Group(), { yeti: hearth, gathering })
    const create = vi.spyOn(fire, 'createCampFire')
    const partial = yetiCampSteps({ ...ctx, crossingAt: hearth }, family)
    while (!create.mock.calls.length) {
      if (partial.next().done) throw Error('Camp finished before the crossing could be cancelled')
    }
    const { stones } = create.mock.results[0].value as ReturnType<typeof fire.createCampFire>
    const freed = vi.fn()
    stones.addEventListener('dispose', freed)
    partial.return({ update() {}, dispose() {} })
    expect(freed).toHaveBeenCalledOnce()
    expect(game.scene.children).toHaveLength(0)
    expect(game.add).not.toHaveBeenCalled()
    const retry = createYetiCamp(ctx, family)
    expect(game.scene.children.filter(c => c.name === 'Yeti camp')).toHaveLength(1)
    retry.dispose()
  })

  it('speaks once from the visible jaw and stops when the speaker leaves the seat or disappears', () => {
    const { ctx } = scene()
    vi.spyOn(solar, 'hourWhere').mockReturnValue(20)
    const seat = { ...hearth, x: hearth.x - 4 }
    const pose = { ...seat, moving: false }
    const mouth = { x: seat.x - size, y: seat.y + 1, z: seat.z }
    let drawn = true, acting = false
    const speech = { ...createYetiSpeechCue(), seed: gathering.seed, speaker: 0, slot: 1,
      meaning: 'visitor' as const, elapsed: -.2, duration: .7 }
    const family = residents(new THREE.Group(), { yeti: hearth, gathering: { ...gathering, seats: [seat] } })
    Object.assign(family, {
      shownSeconds: 10, residents: { yeti: [{ pose }] },
      mouth(index: number, out: THREE.Vector3) {
        out.set(mouth.x, mouth.y, mouth.z)
        return drawn && index === speech.speaker
      },
    })
    Object.defineProperty(family, 'speech', { get: () => acting ? speech : undefined })
    const heard: YetiPhrase[] = [], stopped: number[] = []
    const camp = createYetiCamp(ctx, family)
    const off = onYetiPhrase({ phrase: p => heard.push({ ...p }), cancel: i => stopped.push(i) })
    try {
      acting = true
      camp.update(1)
      camp.update(1.1)
      expect(heard).toHaveLength(1)
      expect(heard[0]).toMatchObject({ ...mouth, speaker: 0, slot: speech.slot,
        meaning: speech.meaning, elapsed: speech.elapsed })
      drawn = false
      camp.update(2)
      expect(stopped).toEqual([0])
      drawn = true
      camp.update(3)
      expect(heard).toHaveLength(1)
      speech.slot++
      camp.update(4)
      expect(heard).toHaveLength(2)
      pose.x = hearth.x
      camp.update(5)
      expect(stopped).toEqual([0, 0])
      pose.x = seat.x
      speech.slot++
      camp.update(6)
      acting = false
      camp.update(7)
      expect(stopped).toEqual([0, 0, 0])
    } finally {
      camp.dispose()
      off()
    }
  })

  it('keeps seats visible between words but withdraws stale poses', () => {
    const { ctx, game } = scene()
    const hour = vi.spyOn(solar, 'hourWhere').mockReturnValue(20)
    const pose = { ...hearth, moving: false }
    const plan = { ...gathering, seats: [hearth] }
    const family = residents(new THREE.Group(), { yeti: hearth, gathering: plan })
    Object.assign(family, { shownSeconds: 10, residents: { yeti: [{ pose }] } })
    const camp = createYetiCamp(ctx, family)
    const seen: ({ active: boolean; moving: boolean } | undefined)[] = []
    const off = onYetiGathering(frame => {
      if (frame) expect(frame.plan).toBe(plan)
      seen.push(frame && { active: frame.active, moving: frame.walkers[0].pose.moving })
    })
    try {
      // The listener arrived after mount. There is no speaker.
      expect(seen.at(-1)).toEqual({ active: true, moving: false })
      pose.moving = true
      camp.update(1)
      expect(seen.at(-1)?.moving).toBe(true)
      hour.mockReturnValue(12)
      camp.update(3)
      expect(seen.at(-1)?.active).toBe(false)
      hour.mockReturnValue(20)
      game.isPaused = true
      camp.update(4)
      expect(seen.at(-1)).toBeUndefined()
      game.isPaused = false
      camp.update(5)
      expect(seen.at(-1)?.active).toBe(true)
      Object.assign(family, { gatheringState: 'hidden' })
      camp.update(6)
      expect(seen.at(-1)).toBeUndefined()
      Object.assign(family, { gatheringState: 'present' })
      camp.update(7)
      expect(seen.at(-1)?.active).toBe(true)
      game.camera.position.y += size
      camp.update(8)
      expect(seen.at(-1)).toBeUndefined()
      game.camera.position.y -= size
      camp.update(9)
      expect(seen.at(-1)?.active).toBe(true)
      camp.dispose()
      expect(seen.at(-1)).toBeUndefined()
    } finally {
      off()
      camp.dispose()
    }
  })

  it('shares the home across the seam, freezes on pause and hides without replacing warmed materials', () => {
    const { game, ctx } = scene()
    const group = new THREE.Group(), coat = new THREE.MeshStandardNodeMaterial()
    const walker = new THREE.Mesh(new THREE.BufferGeometry(), coat)
    game.scene.add(group.add(walker))
    const family = residents(group, { yeti: hearth, gathering })
    const driver = { id: 1, ...hearth }, parked = { ...driver }
    vi.spyOn(people, 'worldPeople').mockReturnValue([driver])
    vi.spyOn(people, 'worldVehicles').mockReturnValue([driver])
    const bounce = vi.spyOn(people, 'deflectVehicle').mockReturnValue(false)
    const clock = vi.spyOn(sky, 'dayNow').mockReturnValue(100)
    const create = vi.spyOn(fire, 'createCampFire')
    const handle = createYetiCamp(ctx, family)
    expect(create).toHaveBeenCalledOnce()
    const flame = create.mock.results[0].value as ReturnType<typeof fire.createCampFire>
    const camp = flame.root.parent!
    expect(camp.parent).toBe(game.scene)
    expect(camp.position.toArray()).toEqual([hearth.x - size, hearth.y, hearth.z])
    const warm = game.add.mock.calls.map(([system]) => system).find(s => s.precompileMeshes)!
    const meshes = [...warm.precompileMeshes!()]
    const quality = new Set(warm.precompileQualityMeshes!())
    expect(meshes.some(m => !m.visible)).toBe(true)
    camp.traverse(o => {
      if (o instanceof THREE.Mesh) expect(meshes.includes(o) && quality.has(o)).toBe(true)
    })
    const warmed = walker.material
    expect(warmed).not.toBe(coat)

    const tick = flame.update
    const frames: { room: number; visible: boolean }[] = []
    vi.spyOn(flame, 'update').mockImplementation((...args) => {
      frames.push({ room: args[0], visible: camp.visible })
      tick(...args)
    })
    clock.mockReturnValue(101)
    handle.update(1)
    game.isPaused = true
    clock.mockReturnValue(120)
    handle.update(2)
    expect(frames.at(-1)).toEqual({ room: 101, visible: true })

    // Hiding the parent alone leaves the light on the resident's coat. The
    // fire must receive the hidden state even if poses and time are frozen.
    const range = faunaRange.value
    try {
      faunaRange.value = 0
      handle.update(3)
      expect(camp.visible).toBe(true)
      game.camera.position.z += 300
      handle.update(3)
      game.camera.position.z -= 300
    } finally { faunaRange.value = range }
    expect(frames.at(-1)?.visible).toBe(false)
    expect(walker.material).toBe(warmed)
    game.isPaused = false
    handle.update(4)
    expect(frames.at(-1)).toEqual({ room: 120, visible: true })
    expect(walker.material).toBe(warmed)
    expect(driver).toEqual(parked)
    expect(bounce).not.toHaveBeenCalled()
    expect(game.world.createCollider).not.toHaveBeenCalled()
    expect(game.world.createRigidBody).not.toHaveBeenCalled()

    handle.dispose()
    expect(camp.parent).toBeNull()
    expect(walker.material).toBe(coat)
    expect(game.remove.mock.calls.some(([system]) => system === warm)).toBe(true)
    walker.geometry.dispose()
    coat.dispose()
  })
})
