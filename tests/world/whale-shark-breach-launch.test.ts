/** A tail catch in open water with no reeling, throttle or jump input (#1989). */
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { onRescue } from '../../src/core/rescueLog'
import { Bungee } from '../../src/gear/bungee/Bungee'
import { noseWorld } from '../../src/gear/nose'
import { createVehicle } from '../../src/vehicles'
import { applyPlanet } from '../../src/world/planets'
import { seaLevel, snapSeaLevel } from '../../src/world/seaLevel'
import { seaFrozen } from '../../src/world/terrain/seaIce'
import { currentTerrainSettings, worldSeaKind } from '../../src/world/terrain/settings'
import { WhaleSharks, sharkKey } from '../../src/world/water/whaleSharks/WhaleSharks'
import { setActiveWhaleSharks } from '../../src/world/water/whaleSharks/active'
import { whaleSharkMovers } from '../../src/world/water/whaleSharks/movers'
import { DEFAULT_PLAN_OPTIONS, type WhaleSharkPlan } from '../../src/world/water/whaleSharks/plan'
import { newPose, whaleSharkPose } from '../../src/world/water/whaleSharks/pose'
import { planWorldWhaleSharks } from '../../src/world/water/whaleSharks/world'
import { harness } from '../vehicles2/harness'
import { sharedTerrain } from './sharedTerrain'

let plan: WhaleSharkPlan
beforeAll(async () => {
  await initPhysics()
  applyPlanet('archipelago', 7)
  snapSeaLevel()
  plan = planWorldWhaleSharks(sharedTerrain(7, currentTerrainSettings()),
    { sea: seaLevel(), seaKind: worldSeaKind.value, frozen: seaFrozen() }, DEFAULT_PLAN_OPTIONS)
})
afterEach(() => {
  setActiveWhaleSharks(null)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
afterAll(() => {
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

it.each(['rey', 'buggy', 'hovercraft', 'omega', 'jet', 'cyber'] as const)(
  'a breaching adult launches %s clear of the surface on a held grapple', (kind) => {
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const { game, terrain, world } = harness(9.81, false)
    Object.assign(game, { camera: new PerspectiveCamera(), canvas: {}, time: 0, renderer: { toneMappingExposure: 1 } })
    Object.assign(terrain, {
      size: plan.size, heightAt: () => plan.sea - 45,
      liquidKindAt: () => 'water', liquidHeightAt: () => plan.sea,
    })
    const fi = 0, mi = plan.families[fi].members.findIndex(m => m.adult)
    const start = whaleSharkPose(plan, fi, mi, 120, newPose())
    const eye = new Vector3(start.x + 26 * Math.sin(start.yaw), plan.sea + 1.4, start.z + 26 * Math.cos(start.yaw))
    const sharks: WhaleSharks = new WhaleSharks(game.scene, {
      game, plan: () => plan, roomTime: () => 120 + game.time,
      eye: out => out.copy(eye), selfId: () => 1, people: () => [{ id: 1, x: eye.x, y: eye.y, z: eye.z }],
      towed: () => sharks.interaction.towing,
    }, world)
    setActiveWhaleSharks(sharks)
    const rescues = vi.fn()
    const unsubscribe = onRescue(rescues)
    try {
      // Let the adult turn before spawning the test body. Otherwise a sinking
      // truck starts its tow on the seabed while a hovercraft starts afloat.
      sharks.update(0)
      sharks.fixedUpdate(FIXED_DT)
      world.step()
      expect(sharks.triggerGreeting(fi, mi)).toBe(true)
      for (let i = 0; i < 12 / FIXED_DT && !sharks.inviteActive; i++) {
        sharks.update(FIXED_DT)
        sharks.fixedUpdate(FIXED_DT)
        game.time += FIXED_DT
      }
      expect(sharks.inviteActive).toBe(true)
      const shark = sharks.encounterPose(fi, mi, newPose())!
      eye.set(shark.x - 18 * Math.sin(shark.yaw), plan.sea - 0.25, shark.z - 18 * Math.cos(shark.yaw))
      const craft = createVehicle(game, terrain, kind, eye.clone(), shark.yaw + Math.PI)
      craft.isLocal = true
      const body = craft.body
      const grapple = new Bungee(game, {
        self: () => 1, vehicleOf: id => id === 1 ? craft : undefined,
        idOfBody: handle => handle === body.handle ? 1 : null,
        owns: () => true, lagOf: () => 0, wrapSize: () => plan.size,
        now: () => game.time, inHand: () => true, movers: whaleSharkMovers,
      }, { addEventListener() {} } as unknown as Window)
      try {
        let lifted = false
        const step = () => {
          sharks.update(FIXED_DT)
          craft.fixedUpdate(FIXED_DT)
          sharks.fixedUpdate(FIXED_DT)
          const before = body.linvel()
          grapple.fixedUpdate(FIXED_DT)
          const after = body.linvel()
          const pull = grapple.mine?.pull ?? 0
          // Compare the whole velocity change with the radial pull. On a
          // shallow tow almost all the radial impulse is horizontal.
          const dv = Math.hypot(after.x - before.x, after.y - before.y, after.z - before.z)
          if (dv > pull * FIXED_DT / body.mass() + 1e-4) {
            expect(after.y).toBeGreaterThan(before.y)
            expect(sharks.interaction.breaching).toBe(true)
            expect(pull).toBeGreaterThan(0)
            lifted = true
          }
          world.step()
          craft.postPhysics(FIXED_DT)
          eye.copy(body.translation())
          game.time += FIXED_DT
        }
        step()
        const from = noseWorld(craft, new Vector3())
        expect(grapple.launch([shark.x - from.x, shark.y - from.y, shark.z - from.z])).toBe(true)
        for (let i = 0; i < 80 && !grapple.attached; i++) step()
        expect(grapple.mine?.mover?.key).toBe(sharkKey(fi, mi))

        const moved = vi.spyOn(body, 'setTranslation')
        const initialSeq = craft.teleportSeq
        let height = -Infinity, rise = 0, speed = 0
        for (let i = 0; i < 11 / FIXED_DT; i++) {
          step()
          const v = body.linvel(), w = body.angvel(), q = body.rotation()
          if (!Number.isFinite(eye.x + eye.y + eye.z + v.x + v.y + v.z + w.x + w.y + w.z + q.x + q.y + q.z + q.w)) {
            throw new Error('Non-finite body during tow')
          }
          speed = Math.max(speed, Math.hypot(v.x, v.y, v.z))
          if (sharks.interaction.breaching) {
            height = Math.max(height, eye.y - plan.sea)
            rise = Math.max(rise, v.y)
          }
        }
        // Clear a body length, even if the craft pitches up on the way out.
        const hull = craft.standingPlan()
        expect(lifted).toBe(true)
        expect(height).toBeGreaterThan(Math.max(hull.nose + hull.tail, 2 * hull.top))
        expect(rise).toBeGreaterThan(0)
        expect(speed).toBeLessThan(150)
        expect(grapple.attached).toBe(true)
        expect(moved).not.toHaveBeenCalled()
        expect(craft.teleportSeq).toBe(initialSeq)
        expect(rescues).not.toHaveBeenCalled()
      } finally {
        grapple.dispose()
        craft.dispose()
      }
    } finally {
      unsubscribe()
      sharks.dispose()
      world.free()
    }
  },
)
