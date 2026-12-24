import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { faunaRange } from '../../shared/faunaParams'
import type { System } from '../../src/core/Game'
import { CAST, createCast } from '../../src/world/creatures/cast'
import { GLACIAL_RESIDENTS_RECIPE, type GlacialResidentsHandle } from '../../src/world/creatures/glacialFauna'
import type { WorldFaunaContext } from '../../src/world/creatures/worldFauna'
import * as people from '../../src/world/people'
import * as sky from '../../src/world/sky/dayCycle'
import { LOOK_GLACIAL } from '../../src/world/terrain/glacialFields'
import { YETI_CAMP_FAMILY } from '../../src/world/yetiCamp'
import * as fire from '../../src/world/yetiCamp/fire'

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
  return { group, plans, shownSeconds: NaN, residents: { yeti: [] }, update() {}, dispose() {} } as unknown as GlacialResidentsHandle
}

afterEach(() => { vi.restoreAllMocks() })

describe('Glacial camp and residents', () => {
  it('leaves no orphan camp without the family, a home or a safe gathering place', () => {
    const { game, ctx } = scene()
    const group = new THREE.Group()
    for (const glacial of [undefined, residents(group, { gathering }), residents(group, { yeti: hearth })]) {
      const member = YETI_CAMP_FAMILY.create(ctx, { glacial })
      member.update(1)
      expect(game.scene.children).toHaveLength(0)
      member.dispose()
    }
    expect(game.add).not.toHaveBeenCalled()
  })

  it('shares the home across the seam, freezes on pause and hides without replacing warmed materials', () => {
    const { game, ctx } = scene()
    const group = new THREE.Group(), coat = new THREE.MeshStandardNodeMaterial()
    const walker = new THREE.Mesh(new THREE.BufferGeometry(), coat)
    game.scene.add(group.add(walker))
    const family = residents(group, { yeti: hearth, gathering })
    vi.spyOn(GLACIAL_RESIDENTS_RECIPE, 'create').mockReturnValue(family)
    const driver = { id: 1, ...hearth }, parked = { ...driver }
    vi.spyOn(people, 'worldPeople').mockReturnValue([driver])
    vi.spyOn(people, 'worldVehicles').mockReturnValue([driver])
    const bounce = vi.spyOn(people, 'deflectVehicle').mockReturnValue(false)
    const clock = vi.spyOn(sky, 'dayNow').mockReturnValue(100)
    const create = vi.spyOn(fire, 'createCampFire')
    const cast = createCast(ctx, CAST.filter(f => f === GLACIAL_RESIDENTS_RECIPE || f === YETI_CAMP_FAMILY))!
    expect(cast.ids).toContain(YETI_CAMP_FAMILY.id)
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
    cast.update(1)
    game.isPaused = true
    clock.mockReturnValue(120)
    cast.update(2)
    expect(frames.at(-1)).toEqual({ room: 101, visible: true })

    // Hiding the parent alone leaves the light on the resident's coat. The
    // fire must receive the hidden state even if poses and time are frozen.
    const range = faunaRange.value
    try {
      faunaRange.value = 0
      cast.update(3)
    } finally { faunaRange.value = range }
    expect(frames.at(-1)?.visible).toBe(false)
    expect(walker.material).toBe(warmed)
    game.isPaused = false
    cast.update(4)
    expect(frames.at(-1)).toEqual({ room: 120, visible: true })
    expect(walker.material).toBe(warmed)
    expect(driver).toEqual(parked)
    expect(bounce).not.toHaveBeenCalled()
    expect(game.world.createCollider).not.toHaveBeenCalled()
    expect(game.world.createRigidBody).not.toHaveBeenCalled()

    cast.dispose()
    expect(camp.parent).toBeNull()
    expect(walker.material).toBe(coat)
    expect(game.remove.mock.calls.some(([system]) => system === warm)).toBe(true)
    walker.geometry.dispose()
    coat.dispose()
  })
})
