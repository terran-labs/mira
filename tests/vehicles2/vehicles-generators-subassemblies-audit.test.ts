/**
 * Regression invariants from the procedural vehicle generators, sub-assemblies, and drivers audit:
 *   - WebGPU `retire()` & `InstancedMesh.dispose()` teardown on Rey sub-assemblies, CyberLinkages,
 *     and ExpeditionTank (prevents RenderObject and instanceMatrix GPU buffer leaks on swap/reset).
 *   - Non-finite (`NaN`/`Infinity`) and division-by-zero resilience across Omega, Cyber, Jet,
 *     Hovercraft, Tank, and Rey sub-assemblies so one bad frame never permanently poisons eased
 *     animation state or writes `NaN` into GPU buffers/uniforms.
 */
import { describe, expect, it, vi } from 'vitest'
import * as T from 'three/webgpu'
import { clearRetired } from '../../src/core/retire'
import { CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CyberLinkages } from '../../src/vehicles/cyber/cyberLinkages'
import { sampleTrackLoop } from '../../src/vehicles/cyber/cyberWheels'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { CYBER_SHAPE } from '../../src/vehicles/cyber/shape'
import { SolarTonneau, coverFrame } from '../../src/vehicles/cyber/solarTonneau'
import { HERITAGE_DESIGNS } from '../../src/vehicles/hovergen/heritage'
import { HeritageHover } from '../../src/vehicles/hovergen/HeritageHover'
import { HOVER_DESIGNS } from '../../src/vehicles/hovergen/designs'
import { NextHover } from '../../src/vehicles/hovergen/NextHover'
import { GameJet } from '../../src/vehicles/jetgen/GameJet'
import { JetPlume } from '../../src/vehicles/jetgen/JetPlume'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { MK2_FITTINGS, SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { OmegaLinkage } from '../../src/vehicles/omega/omegaLinkage'
import { secondsToSubmerge, shouldSealAhead } from '../../src/vehicles/omega/omegaSeal'
import { OmegaWheels, beltAt } from '../../src/vehicles/omega/omegaWheels'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { ReyDrape } from '../../src/vehicles/rey/drape'
import { EnergyHoverboard } from '../../src/vehicles/rey/hoverboard'
import {
  PersonalShieldVisual,
  deflectProjectileVelocity,
  evaluateShieldIntercept,
  shieldReachForSpeed,
} from '../../src/vehicles/rey/shield'
import {
  computeMaglevLandingCushion,
  computePrecipiceGlide,
  computeWakeboardCarve,
  sampleCraftWake,
} from '../../src/vehicles/rey/wakeboarding'
import { ExpeditionTank, panelHull } from '../../src/vehicles/tank/kit'
import { round7 } from '../../src/vehicles/tankDesigns/round7'

function allFinite(values: ArrayLike<number>): boolean {
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) return false
  return true
}

function allFiniteColor(c: T.Color): boolean {
  return Number.isFinite(c.r) && Number.isFinite(c.g) && Number.isFinite(c.b)
}

describe('Vehicle generators, sub-assemblies & drivers audit invariants', () => {
  describe('WebGPU retire() and InstancedMesh GPU buffer disposal', () => {
    it('retires ReyRig, sculpts, head mesh, drape, EnergyHoverboard, and PersonalShieldVisual on dispose', () => {
      clearRetired()
      const scene = new T.Scene()
      const rig = new ReyRig()
      const board = new EnergyHoverboard('#49e6ff')
      const shield = new PersonalShieldVisual('#49e6ff')
      scene.add(rig.object, board.object, shield.mesh)

      const retiredObjects = new Set<T.Object3D>()
      const track = (root: T.Object3D) => {
        root.traverse(o => {
          o.addEventListener('dispose', () => retiredObjects.add(o))
        })
      }
      track(rig.object)
      track(board.object)
      track(shield.mesh)

      const sculptHead = rig.head.getObjectByName('rey-sculpt-head')
      expect(sculptHead).toBeDefined()

      rig.dispose()
      board.dispose()
      shield.dispose()

      expect(rig.object.parent).toBeNull()
      expect(board.object.parent).toBeNull()
      expect(shield.mesh.parent).toBeNull()

      clearRetired()
      expect(retiredObjects.has(rig.object)).toBe(true)
      expect(retiredObjects.has(sculptHead!)).toBe(true)
      expect(retiredObjects.has(board.object)).toBe(true)
      expect(retiredObjects.has(shield.mesh)).toBe(true)
    })

    it('disposes all InstancedMesh GPU buffers in CyberLinkages.dispose() and ExpeditionTank.dispose()', () => {
      const mat = new T.MeshStandardMaterial()
      const linkages = new CyberLinkages(
        CYBER_WHEELS,
        { wall: 0.54, restHubY: 0.45, ground: CYBER_SHAPE.ground, joint: 0.1 },
        { arm: mat, shock: mat, spring: mat, shaft: mat },
      )
      const linkageMeshes: T.InstancedMesh[] = []
      linkages.object.traverse(o => { if (o instanceof T.InstancedMesh) linkageMeshes.push(o) })
      expect(linkageMeshes.length).toBe(4)
      const linkageSpies = linkageMeshes.map(m => vi.spyOn(m, 'dispose'))
      linkages.dispose()
      for (const spy of linkageSpies) expect(spy).toHaveBeenCalledTimes(1)
      mat.dispose()

      const tank = new ExpeditionTank(panelHull(round7[0].spec), '#3b6ea5', '#ff9922')
      tank.setLevel(1)
      const tankInstanced: T.InstancedMesh[] = []
      tank.object.traverse(o => { if (o instanceof T.InstancedMesh) tankInstanced.push(o) })
      expect(tankInstanced.length).toBeGreaterThanOrEqual(6)
      const tankSpies = tankInstanced.map(m => vi.spyOn(m, 'dispose'))
      tank.dispose()
      for (const spy of tankSpies) expect(spy).toHaveBeenCalledTimes(1)
    })
  })

  describe('Omega sub-assemblies non-finite & division-by-zero resilience', () => {
    it('keeps OmegaLinkage vertex buffers finite when fed non-finite wheel data', () => {
      const linkage = new OmegaLinkage(4)
      linkage.set(0, -1, { x: -0.9, y: -0.45, z: -1.6, restY: -0.48 })
      linkage.set(0, -1, { x: NaN, y: Infinity, z: -1.6, restY: NaN })
      linkage.set(1, NaN, { x: 0.9, y: -0.45, z: -1.6, restY: -0.48 })
      linkage.commit()
      expect(allFinite(linkage.mesh.geometry.attributes.position.array)).toBe(true)
      expect(allFinite(linkage.mesh.geometry.attributes.normal.array)).toBe(true)
      linkage.dispose()
    })

    it('guards beltAt, OmegaWheels.set(), and treadReach() against zero size and non-finite inputs', () => {
      const place = beltAt(NaN, { y: 0, z: 0, turn: 0 })
      expect(Number.isFinite(place.y) && Number.isFinite(place.z) && Number.isFinite(place.turn)).toBe(true)

      const tracks = new OmegaWheels('tracks', 4)
      tracks.set(0, -0.9, -0.5, -1.6, 0, 0, 1, 1, 2.5)
      tracks.set(0, -0.9, -0.5, -1.6, NaN, 0, 0, 1, 5)
      tracks.set(1, NaN, -0.5, 1.6, 0, 0, 1, 0, NaN)
      tracks.commit()
      for (const mesh of tracks.meshes) {
        if (mesh instanceof T.InstancedMesh) expect(allFinite(mesh.instanceMatrix.array)).toBe(true)
        else expect(allFinite(mesh.geometry.attributes.position.array)).toBe(true)
      }
      expect(tracks.treadReach(0, new T.Vector3(0, 1, 0), -0.9, 0, 0, 0, 1, 2)).toBeNull()
      tracks.dispose()
    })

    it('keeps OmegaBody roof visibility and lamp emissives finite under NaN inputs', () => {
      const body = new OmegaBody()
      body.setRoofOpen(NaN)
      expect(body.roof.open).toBe(0)
      const farRoof = body.object.getObjectByName('omega-lod1-roof')
      expect(farRoof?.visible).toBe(true)

      body.setLights(false, true, NaN, NaN)
      body.object.traverse(o => {
        if (o instanceof T.Mesh && o.material instanceof T.MeshStandardMaterial) {
          expect(allFiniteColor(o.material.emissive)).toBe(true)
        }
      })
      body.dispose()
    })

    it('handles non-finite samples/lookahead in secondsToSubmerge and non-finite params in shouldSealAhead', () => {
      const terrain = { heightAt: () => 0, liquidHeightAt: () => 5, liquidKindAt: () => 'water' as const }
      const path = { x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, grounded: true, gravity: 9.8, restHeight: 1, sillY: -0.2 }
      expect(secondsToSubmerge(path, terrain, 2, NaN)).toBe(0)
      expect(secondsToSubmerge(path, terrain, 2, Infinity)).toBe(0)
      expect(secondsToSubmerge(path, terrain, Infinity, 8)).toBe(Infinity)
      expect(shouldSealAhead(0, NaN, NaN, NaN)).toBe(true)
    })
  })

  describe('Cyber sub-assemblies non-finite & division-by-zero resilience', () => {
    it('prevents NaN dt or pose from poisoning SolarTonneau fold and InstancedMesh matrices', () => {
      const mat = new T.MeshStandardMaterial()
      const solar = new SolarTonneau(coverFrame(true), CYBER_SHAPE.ground, {
        frame: mat, cell: mat, tonneau: mat, liner: mat, strut: mat,
      })
      solar.setEnabled(true)
      solar.update(true, 0.2)
      const before = solar.fold
      expect(before).toBeGreaterThan(0)

      solar.update(true, NaN)
      solar.update(true, -1)
      expect(solar.fold).toBe(before)

      solar.pose(NaN)
      expect(solar.fold).toBe(0)
      solar.object.traverse(o => {
        if (o instanceof T.InstancedMesh) expect(allFinite(o.instanceMatrix.array)).toBe(true)
      })
      solar.dispose()
      mat.dispose()
    })

    it('guards sampleTrackLoop, CyberLinkages.setWheel, and CyberSkin setters against non-finite values', () => {
      expect(sampleTrackLoop([], [], 0, NaN)).toEqual({ y: 0, z: 0, angle: 0 })
      const loop: [number, number][] = [[0, 0], [0, 1]]
      const s = sampleTrackLoop(loop, [1, 1], 0, NaN)
      expect(Number.isFinite(s.y) && Number.isFinite(s.z) && Number.isFinite(s.angle)).toBe(true)

      const skin = new CyberSkin(CYBER_WHEELS, CYBER_SHAPE, CYBER_CONFIG.standard)
      skin.setWheel(0, new T.Vector3(NaN, 0, -1.8), NaN, NaN)
      skin.setPodRock(0, NaN)
      skin.setTyreScale(0, NaN)
      skin.setLights(false, true, NaN, NaN)
      skin.setThrusters({ belly: NaN, boost: NaN, retro: NaN, pitch: NaN, roll: NaN, yaw: NaN }, NaN)
      skin.setThrusters({ belly: 0, boost: 0.8, retro: 0, pitch: 0, roll: 0, yaw: 0 }, 0.1)
      expect(allFiniteColor(skin.headGlow)).toBe(true)
      expect(allFiniteColor(skin.tailGlow)).toBe(true)
      skin.object.traverse(o => {
        if (o instanceof T.InstancedMesh) expect(allFinite(o.instanceMatrix.array)).toBe(true)
      })
      skin.dispose()
    })
  })

  describe('Jet, Hovercraft & Tank non-finite resilience', () => {
    it('prevents NaN inputs from poisoning JetPlume, NextJet, and GameJet eased states', () => {
      const plume = new JetPlume(MK2_FITTINGS)
      plume.set(NaN, true, NaN, false, NaN)
      plume.setWater({ liquidKindAt: () => 'water', liquidHeightAt: () => 5 }, NaN)
      plume.setLevels(NaN, NaN, NaN, NaN, NaN, NaN)
      plume.setPortPush(NaN, NaN, NaN, NaN)
      plume.setVector(NaN, NaN, NaN)
      expect(allFinite(plume.levels)).toBe(true)
      expect(allFinite(plume.width)).toBe(true)
      plume.set(0.7, false, 0.016)
      expect(allFinite(plume.levels)).toBe(true)
      expect(plume.levels[0]).toBeGreaterThan(0)
      plume.dispose()

      const jet = new NextJet(SHIPPED_JET, 0.4, { tail: true, ribbon: true })
      jet.setGear(NaN)
      jet.setVector(NaN, NaN, NaN, NaN, NaN)
      jet.setControls(NaN, NaN, NaN, NaN)
      jet.setThrottle(NaN)
      jet.setHeadlampLevel(NaN)
      expect(Number.isFinite(jet.gearAmount)).toBe(true)
      expect(Number.isFinite(jet.vector.x) && Number.isFinite(jet.vector.y)).toBe(true)
      expect(Number.isFinite(jet.controls.x) && Number.isFinite(jet.controls.y) && Number.isFinite(jet.controls.z)).toBe(true)
      jet.dispose()

      const gameJet = new GameJet()
      gameJet.update(NaN, NaN, new T.Vector3(NaN, NaN, NaN), false, NaN, false, { pitch: NaN, rollYaw: NaN, lift: NaN }, NaN, NaN)
      gameJet.update(0, 0.8, new T.Vector3(0.5, -0.2, 0.3), false, 0.016)
      expect(allFinite(gameJet.plume.levels)).toBe(true)
      expect(Number.isFinite(gameJet.near.vector.x)).toBe(true)
      gameJet.dispose()
    })

    it('guards NextHover, HeritageHover, and ExpeditionTank against non-finite steering, throttle, pod, and light inputs', () => {
      const nextHover = new NextHover(HOVER_DESIGNS[0], 0.3)
      nextHover.setVector(NaN)
      nextHover.setThrottle(NaN)
      expect(Number.isFinite(nextHover.thruster.rotation.y)).toBe(true)
      expect(Number.isFinite((nextHover.materials.glow as T.MeshBasicMaterial).opacity)).toBe(true)
      nextHover.dispose()

      const heritage = new HeritageHover(HERITAGE_DESIGNS[0], 0)
      heritage.setVector(NaN)
      heritage.setThrottle(NaN)
      expect(Number.isFinite(heritage.thruster.rotation.y)).toBe(true)
      heritage.dispose()

      const tank = new ExpeditionTank(panelHull(round7[0].spec), '#3b6ea5', '#ff9922')
      tank.setPod(0, NaN, NaN, NaN)
      tank.setPod(-1, 0, 0, 0)
      tank.setPod(99, 0, 0, 0)
      tank.pose()
      tank.setLights(false, true, NaN, NaN)
      tank.object.traverse(o => {
        if (o instanceof T.InstancedMesh) expect(allFinite(o.instanceMatrix.array)).toBe(true)
      })
      tank.dispose()
    })
  })

  describe('Rey animation, drape, shield & wakeboarding non-finite resilience', () => {
    it('keeps ReyRig, ReyMotion, and ReyDrape completely finite under NaN pose and syncPose inputs', () => {
      const rig = new ReyRig()
      rig.syncPose(NaN, NaN, NaN)
      rig.update({
        dt: NaN, speed: NaN, forwardSpeed: NaN, lateralSpeed: NaN, verticalSpeed: NaN,
        steer: NaN, grounded: true, boardBlend: NaN, bankRad: NaN, glideBlend: NaN,
        towed: true, towDirection: new T.Vector3(NaN, NaN, NaN), crouch: NaN,
      })
      rig.object.traverse(o => {
        expect(Number.isFinite(o.position.x) && Number.isFinite(o.position.y) && Number.isFinite(o.position.z)).toBe(true)
        expect(Number.isFinite(o.quaternion.x) && Number.isFinite(o.quaternion.y) && Number.isFinite(o.quaternion.z) && Number.isFinite(o.quaternion.w)).toBe(true)
        if (o instanceof T.Mesh && o.name === 'rey-drape') {
          expect(allFinite(o.geometry.attributes.position.array)).toBe(true)
          expect(allFinite(o.geometry.attributes.normal.array)).toBe(true)
        }
      })

      const drape = new ReyDrape(rig, 0)
      drape.update({
        dt: NaN, speed: NaN, forwardSpeed: NaN, lateralSpeed: NaN, verticalSpeed: NaN,
        steer: NaN, grounded: false, boardBlend: NaN, bankRad: NaN, glideBlend: NaN, towed: false, crouch: NaN,
      }, NaN, NaN)
      expect(allFinite(drape.object.geometry.attributes.position.array)).toBe(true)
      drape.dispose()
      rig.dispose()
    })

    it('keeps shield interception, projectile deflection, visual pulse/update, and wakeboarding helpers finite', () => {
      expect(shieldReachForSpeed(20, NaN, NaN, NaN)).toBe(0)
      const hit = evaluateShieldIntercept(0, 0, -2, NaN, 0, 10, NaN, {
        threshold: 5, baseRange: 1, velGain: 0.2, deflect: NaN,
      })
      expect(Number.isFinite(hit.closingSpeed) && Number.isFinite(hit.deflectSpeed) && Number.isFinite(hit.reach)).toBe(true)

      const refl = deflectProjectileVelocity(0, 0, 10, NaN, 0, -1)
      expect(allFinite(refl)).toBe(true)

      const visual = new PersonalShieldVisual('#49e6ff')
      visual.pulse(NaN, 0, -1, 0.9, new T.Quaternion())
      visual.pulse(0, 0, -1, 0.9, new T.Quaternion(0, 0, 0, 0))
      visual.update(NaN, NaN)
      expect(allFinite(visual.bundle.hitDir.value.toArray())).toBe(true)
      expect(allFinite(visual.mesh.scale.toArray())).toBe(true)
      visual.dispose()

      const inactive = { gap: 0, across: 0, rightX: 0, rightZ: 0, height: 0, rampBoost: 0, inWake: false, lateralOffset: 0 }
      expect(sampleCraftWake(NaN, 0, NaN, 0, 0, 0, 10, 0)).toEqual(inactive)
      expect(sampleCraftWake(0, 12, 0, 0, 0, 0, 0, 0)).toEqual(inactive)
      expect(sampleCraftWake(3, -10, 0, 0, 0, 0, 0, -10)).toEqual({ ...inactive, lateralOffset: 3 })
      const max = Number.MAX_VALUE
      expect(sampleCraftWake(max, 12, 0, 0, -max, 0, 0, -10)).toEqual(inactive)
      expect(sampleCraftWake(0, 0, max, max, 10, -10, 10, -10)).toEqual(inactive)

      const glide = computePrecipiceGlide(NaN, NaN, NaN, true, NaN, NaN, NaN)
      expect(glide).toEqual({ gliding: false, liftAccel: 0, forwardAccel: 0, poseBlend: 0 })

      const cushion = computeMaglevLandingCushion(NaN, NaN, NaN, NaN, true)
      expect(cushion).toEqual({ active: false, upwardAccel: 0, flare: 0 })

      const carve = computeWakeboardCarve(NaN, NaN, NaN, NaN, NaN)
      expect(carve).toEqual({ lateralAccel: 0, bankRad: 0, yawRate: 0 })
    })
  })
})
