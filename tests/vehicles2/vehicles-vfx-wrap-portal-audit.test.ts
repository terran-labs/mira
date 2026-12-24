import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game, System } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { cyberSolarArray } from '../../src/vehicles/cyber/solarTonneau'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { attachVehicleEffects } from '../../src/vehicles/effects'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { dustSprite } from '../../src/vehicles/effects/sprites'
import { tyreMarkStrength } from '../../src/vehicles/effects/markParams'
import { params } from '../../shared/params'

beforeAll(initPhysics)

const TILE = 2048

function wideHarness() {
  const world = createWorld(9.81)
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(2500, 0.5, 2500)
      .setTranslation(0, -0.5, 0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
  )
  const systems: System[] = []
  const camera = new THREE.PerspectiveCamera()
  const game = {
    world,
    scene: new THREE.Scene(),
    camera,
    renderer: { toneMappingExposure: 1 },
    input: { state: emptyInput() },
    time: 0,
    frames: 0,
    systems,
    add(s: System) { systems.push(s); return s },
    remove(s: System) {
      const i = systems.indexOf(s)
      if (i >= 0) systems.splice(i, 1)
      s.dispose?.()
    },
  } as unknown as Game
  const terrain = {
    size: TILE,
    wrapSize: TILE,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    spawnPoint: () => ({ position: new THREE.Vector3(0, 2, 0), heading: 0 }),
    dispose() {},
  } as unknown as Terrain
  world.step()
  return {
    world,
    game,
    terrain,
    systems,
    step(vehicle: Vehicle, n = 1) {
      for (let i = 0; i < n; i++) {
        vehicle.fixedUpdate(FIXED_DT)
        world.step()
        vehicle.postPhysics(FIXED_DT)
      }
    },
  }
}

function maxRibbonQuadLength(batch: RibbonBatch): number {
  const pos = batch.mesh.geometry.attributes.position as THREE.InterleavedBufferAttribute
  let longest = 0
  for (let q = 0; q < batch.used; q++) {
    const i0 = q * 4
    const ax = (pos.getX(i0) + pos.getX(i0 + 1)) * 0.5
    const ay = (pos.getY(i0) + pos.getY(i0 + 1)) * 0.5
    const az = (pos.getZ(i0) + pos.getZ(i0 + 1)) * 0.5
    const bx = (pos.getX(i0 + 2) + pos.getX(i0 + 3)) * 0.5
    const by = (pos.getY(i0 + 2) + pos.getY(i0 + 3)) * 0.5
    const bz = (pos.getZ(i0 + 2) + pos.getZ(i0 + 3)) * 0.5
    longest = Math.max(longest, Math.hypot(bx - ax, by - ay, bz - az))
  }
  return longest
}

function allRibbonPositionsFinite(batch: RibbonBatch): boolean {
  const pos = batch.mesh.geometry.attributes.position as THREE.InterleavedBufferAttribute
  for (let i = 0; i < batch.used * 4; i++) {
    if (!Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i))) return false
  }
  return true
}

function allPoseFinite(v: Vehicle): boolean {
  const p = v.body.translation()
  const r = v.body.rotation()
  const lv = v.body.linvel()
  const av = v.body.angvel()
  return Number.isFinite(
    p.x + p.y + p.z +
    r.x + r.y + r.z + r.w +
    lv.x + lv.y + lv.z +
    av.x + av.y + av.z +
    v.object.position.x + v.object.position.y + v.object.position.z +
    v.object.quaternion.x + v.object.quaternion.y + v.object.quaternion.z + v.object.quaternion.w,
  )
}

function getEffectWorld(systems: System[]): {
  marks: RibbonBatch
  trails: RibbonBatch
  dust: ParticleBatch
  clock: number
  update(dt: number): void
} {
  return systems.find(
    (s): s is System & { marks: RibbonBatch; trails: RibbonBatch; dust: ParticleBatch; clock: number; update(dt: number): void } =>
      typeof s === 'object' && s !== null && 'marks' in s && 'trails' in s && 'dust' in s,
  )!
}

describe('vehicles and VehicleEffects toroidal wrap-seam continuity', () => {
  for (const kind of ['buggy', 'cyber', 'omega'] as const) {
    it(`${kind}: shiftBy shifts cached wheelEffects.point so tyre marks and dust stay unbroken on the immediate render frame`, () => {
      const h = wideHarness()
      const origStrength = tyreMarkStrength.value
      params.set(tyreMarkStrength.def.id, 1)
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(1020, 2, 0), -Math.PI / 2)
      v.isLocal = false
      const detach = attachVehicleEffects(h.game, h.terrain, v, { local: true })
      const ew = getEffectWorld(h.systems)
      try {
        // Settle wheels onto the ground and roll along +X to establish live tyre marks.
        h.step(v, 50)
        v.input.y = 1
        for (let i = 0; i < 16; i++) {
          h.step(v, 2)
          v.update(FIXED_DT, 1)
          h.game.camera.position.copy(v.object.position)
          ew.update(FIXED_DT)
        }
        const beforeEffects = v.getWheelEffects?.() ?? []
        const groundedBefore = beforeEffects.filter(e => e.grounded)
        expect(groundedBefore.length).toBeGreaterThan(0)
        const preShiftXs = groundedBefore.map(e => e.point.x)
        const marksBefore = ew.marks.used
        expect(marksBefore).toBeGreaterThan(0)

        // Wrap across the +1024 -> -1024 seam BEFORE the next physics step, matching Terrain.keepSeam order.
        v.shiftBy(-TILE, 0)
        const postShiftXs = groundedBefore.map(e => e.point.x)
        for (let i = 0; i < preShiftXs.length; i++) {
          expect(postShiftXs[i]).toBeCloseTo(preShiftXs[i] - TILE, 4)
        }

        // Run a render frame immediately after shiftBy (no intervening fixedUpdate).
        h.game.camera.position.copy(v.object.position)
        ew.update(FIXED_DT)

        // Every tyre mark quad must stay near the shifted vehicle (~-1020), with zero 2048 m streak or old-tile anchor.
        expect(maxRibbonQuadLength(ew.marks)).toBeLessThan(4)
        const pos = ew.marks.mesh.geometry.attributes.position as THREE.InterleavedBufferAttribute
        for (let i = 0; i < ew.marks.used * 4; i++) {
          expect(pos.getX(i)).toBeLessThan(-900)
        }
        // Dust emitted on this post-shift frame must also be in the shifted tile, never back at +1020.
        const dustOrigin = ew.dust.mesh.geometry.attributes.fxOrigin as THREE.InterleavedBufferAttribute
        for (let i = 0; i < Math.min(ew.dust.emitted, ew.dust.capacity); i++) {
          expect(dustOrigin.getX(i)).toBeLessThan(-900)
        }
        expect(allPoseFinite(v)).toBe(true)
      } finally {
        detach()
        v.dispose()
        h.world.free()
        params.set(tyreMarkStrength.def.id, origStrength)
      }
    })
  }

  it('Cyber Leviathan solar canopy does not slam shut on shiftBy across the wrap seam', () => {
    const h = wideHarness()
    const origSolar = cyberSolarArray.value
    params.set(cyberSolarArray.def.id, 1)
    const cyber = createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(1024, 2, 0), 0, CYBER_CONFIG.leviathan) as Cyber
    cyber.isLocal = false
    try {
      h.step(cyber, 60)
      cyber.update(FIXED_DT, 1)
      // Prime lastPos and park until solar canopy deploys.
      cyber.solarDeploy(FIXED_DT)
      cyber.parkedTime = 5
      expect(cyber.solarDeploy(FIXED_DT)).toBe(true)

      // Wrap across the seam: solarDeploy must NOT see a 2048/dt velocity spike.
      cyber.shiftBy(-TILE, 0)
      expect(cyber.solarDeploy(FIXED_DT)).toBe(true)
      expect(cyber.parkedTime).toBeGreaterThanOrEqual(5)
    } finally {
      cyber.dispose()
      h.world.free()
      params.set(cyberSolarArray.def.id, origSolar)
    }
  })

  it('remote Hovercraft subPlaneView does not spike velocity on shiftBy or teleportPose', () => {
    const h = wideHarness()
    const hover = createVehicle(h.game, h.terrain, 'hovercraft', new THREE.Vector3(1024, 2, 0), 0) as Hovercraft
    hover.isLocal = false
    try {
      h.step(hover, 10)
      hover.update(FIXED_DT, 1)
      hover.update(FIXED_DT, 1)
      hover.shiftBy(-TILE, 0)
      hover.update(FIXED_DT, 1)
      const vel = (hover as unknown as { planeViewVel: THREE.Vector3 }).planeViewVel
      expect(vel.length()).toBeLessThan(10)

      // Portal jump resets planeView tracker cleanly too.
      hover.teleportPose(
        new THREE.Vector3(-200, 10, 400),
        new THREE.Quaternion(),
        new THREE.Vector3(0, 0, -25),
        new THREE.Vector3(),
      )
      hover.update(FIXED_DT, 1)
      expect(vel.length()).toBeLessThan(10)
    } finally {
      hover.dispose()
      h.world.free()
    }
  })

  it('local tileshift detaches non-local vehicles live ribbon handles before shifting shared buffers', () => {
    const h = wideHarness()
    const origStrength = tyreMarkStrength.value
    params.set(tyreMarkStrength.def.id, 1)
    const localV = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(1022, 2, 0), -Math.PI / 2)
    const otherV = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(-1010, 2, 5), -Math.PI / 2)
    localV.isLocal = false
    otherV.isLocal = false
    const detachLocal = attachVehicleEffects(h.game, h.terrain, localV, { local: true })
    const detachOther = attachVehicleEffects(h.game, h.terrain, otherV, { local: false })
    const ew = getEffectWorld(h.systems)
    try {
      h.step(localV, 40)
      h.step(otherV, 40)
      localV.input.y = 1
      otherV.input.y = 1
      for (let i = 0; i < 10; i++) {
        h.step(localV, 2)
        h.step(otherV, 2)
        localV.update(FIXED_DT, 1)
        otherV.update(FIXED_DT, 1)
        h.game.camera.position.copy(localV.object.position)
        ew.update(FIXED_DT)
      }
      // Now local wraps -2048 while other stays at -1010 (already near local's new position -1026).
      localV.shiftBy(-TILE, 0)
      for (let i = 0; i < 4; i++) {
        h.step(localV, 1)
        h.step(otherV, 1)
        localV.update(FIXED_DT, 1)
        otherV.update(FIXED_DT, 1)
        h.game.camera.position.copy(localV.object.position)
        ew.update(FIXED_DT)
      }
      expect(maxRibbonQuadLength(ew.marks)).toBeLessThan(6)
      expect(allRibbonPositionsFinite(ew.marks)).toBe(true)
    } finally {
      detachOther()
      detachLocal()
      otherV.dispose()
      localV.dispose()
      h.world.free()
      params.set(tyreMarkStrength.def.id, origStrength)
    }
  })

  it('Jet wingtip trails stay continuous across ±1024 m shiftBy with zero streak quads', () => {
    const h = wideHarness()
    const jet = createVehicle(h.game, h.terrain, 'jet', new THREE.Vector3(1018, 60, 0), -Math.PI / 2)
    jet.isLocal = false
    jet.input.special = true
    jet.input.z = 1
    const detach = attachVehicleEffects(h.game, h.terrain, jet, { local: true })
    const ew = getEffectWorld(h.systems)
    try {
      jet.body.setLinvel({ x: 55, y: 0, z: 0 }, true)
      for (let i = 0; i < 10; i++) {
        jet.body.setLinvel({ x: 55, y: 0, z: 0 }, true)
        h.step(jet, 1)
        jet.update(FIXED_DT, 1)
        h.game.camera.position.copy(jet.object.position)
        ew.update(FIXED_DT)
      }
      expect(ew.trails.used).toBeGreaterThan(0)
      jet.shiftBy(-TILE, 0)
      for (let i = 0; i < 10; i++) {
        jet.body.setLinvel({ x: 55, y: 0, z: 0 }, true)
        h.step(jet, 1)
        jet.update(FIXED_DT, 1)
        h.game.camera.position.copy(jet.object.position)
        ew.update(FIXED_DT)
      }
      expect(maxRibbonQuadLength(ew.trails)).toBeLessThan(10)
      expect(allRibbonPositionsFinite(ew.trails)).toBe(true)
      expect(allPoseFinite(jet)).toBe(true)
    } finally {
      detach()
      jet.dispose()
      h.world.free()
    }
  })
})

describe('portal transit (teleportPose) VFX and physics hygiene', () => {
  for (const kind of ['buggy', 'cyber', 'omega'] as const) {
    it(`${kind}: teleportPose clears stale wheelEffects so no tyre mark or dust leaks at Portal A on the exit frame`, () => {
      const h = wideHarness()
      const origStrength = tyreMarkStrength.value
      params.set(tyreMarkStrength.def.id, 1)
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(50, 2, 0), 0)
      v.isLocal = false
      const detach = attachVehicleEffects(h.game, h.terrain, v, { local: true })
      const ew = getEffectWorld(h.systems)
      try {
        h.step(v, 50)
        v.input.y = 1
        for (let i = 0; i < 12; i++) {
          h.step(v, 2)
          v.update(FIXED_DT, 1)
          h.game.camera.position.copy(v.object.position)
          ew.update(FIXED_DT)
        }
        expect((v.getWheelEffects?.() ?? []).some(e => e.grounded)).toBe(true)

        // Portal transit from (50, *, 0) to (-300, 12, 240) with rotated exit velocity.
        v.teleportPose(
          new THREE.Vector3(-300, 12, 240),
          new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI),
          new THREE.Vector3(0, 4, 28),
          new THREE.Vector3(0, 0, 0),
        )
        // Stale grounded wheel contacts from Portal A must be cleared immediately.
        expect((v.getWheelEffects?.() ?? []).every(e => !e.grounded)).toBe(true)
        const marksAtExit = ew.marks.used
        const dustAtExit = ew.dust.emitted

        // Render frame right after portal exit (before next physics step).
        h.game.camera.position.copy(v.object.position)
        ew.update(FIXED_DT)

        expect(ew.marks.used).toBe(marksAtExit)
        expect(ew.dust.emitted).toBe(dustAtExit)
        expect(maxRibbonQuadLength(ew.marks)).toBeLessThan(6)
      } finally {
        detach()
        v.dispose()
        h.world.free()
        params.set(tyreMarkStrength.def.id, origStrength)
      }
    })
  }

  it('Zorbed vehicle transiting a velocity-reversing portal does not trigger a fake collision impact', () => {
    const h = wideHarness()
    const v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, 15, 0), 0)
    v.isLocal = false
    v.input.zorb = true
    try {
      h.step(v, 90)
      expect(v.zorbed).toBe(true)
      v.body.setLinvel({ x: 0, y: 0, z: -30 }, true)
      h.step(v, 1)
      const impactsBefore = v.zorb.impacts

      // 180-degree portal reversal: velocity flips from -30 Z to +30 Z (60 m/s delta!).
      v.teleportPose(
        new THREE.Vector3(120, 25, -80),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI),
        new THREE.Vector3(0, 0, 30),
        new THREE.Vector3(0, 0, 0),
      )
      h.step(v, 1)
      expect(v.zorb.impacts).toBe(impactsBefore)
      expect(v.zorb.takeImpact()).toBe(0)
      expect(allPoseFinite(v)).toBe(true)
    } finally {
      v.dispose()
      h.world.free()
    }
  })

  it('Jet high-speed portal transit breaks wingtip trails cleanly with zero streak quad across portals', () => {
    const h = wideHarness()
    const jet = createVehicle(h.game, h.terrain, 'jet', new THREE.Vector3(0, 50, 0), 0)
    jet.isLocal = false
    jet.input.special = true
    jet.input.z = 1
    const detach = attachVehicleEffects(h.game, h.terrain, jet, { local: true })
    const ew = getEffectWorld(h.systems)
    try {
      for (let i = 0; i < 8; i++) {
        jet.body.setLinvel({ x: 0, y: 0, z: -60 }, true)
        h.step(jet, 1)
        jet.update(FIXED_DT, 1)
        h.game.camera.position.copy(jet.object.position)
        ew.update(FIXED_DT)
      }
      expect(ew.trails.used).toBeGreaterThan(0)

      // Portal jump 25 m away with 90-degree heading rotation.
      jet.teleportPose(
        new THREE.Vector3(20, 55, -18),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI * 0.5),
        new THREE.Vector3(-60, 0, 0),
        new THREE.Vector3(),
      )
      for (let i = 0; i < 6; i++) {
        jet.body.setLinvel({ x: -60, y: 0, z: 0 }, true)
        h.step(jet, 1)
        jet.update(FIXED_DT, 1)
        h.game.camera.position.copy(jet.object.position)
        ew.update(FIXED_DT)
      }
      expect(maxRibbonQuadLength(ew.trails)).toBeLessThan(10)
      expect(allRibbonPositionsFinite(ew.trails)).toBe(true)
    } finally {
      detach()
      jet.dispose()
      h.world.free()
    }
  })
})

describe('non-finite dt, input, wind, shiftBy, teleportPose, and batch guards', () => {
  const kinds: VehicleKind[] = ['buggy', 'jet', 'hovercraft', 'cyber', 'omega', 'rey']

  it('all vehicles stay finite under non-finite dt, input axes, wind, shiftBy, teleport, and teleportPose', () => {
    for (const kind of kinds) {
      const h = wideHarness()
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 5, 0), 0)
      v.isLocal = false
      const detach = attachVehicleEffects(h.game, h.terrain, v, { local: true })
      const ew = getEffectWorld(h.systems)
      try {
        h.step(v, 5)
        // Hostile non-finite input, wind, dt, alpha, shiftBy, teleportPose.
        v.input.x = Number.NaN
        v.input.y = Number.POSITIVE_INFINITY
        v.input.z = Number.NEGATIVE_INFINITY
        v.input.w = Number.NaN
        v.wind.set(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY)

        v.fixedUpdate(Number.NaN)
        v.fixedUpdate(0)
        v.fixedUpdate(-0.02)
        v.fixedUpdate(FIXED_DT)
        h.world.step()
        v.postPhysics(Number.NaN)
        v.postPhysics(0)
        v.postPhysics(FIXED_DT)
        v.update(Number.NaN, Number.NaN)
        v.update(-1, Number.POSITIVE_INFINITY)
        v.shiftBy(Number.NaN, 0)
        v.shiftBy(0, Number.POSITIVE_INFINITY)
        v.teleport(new THREE.Vector3(Number.NaN, 5, 0), Number.NaN)
        v.teleportPose(
          new THREE.Vector3(Number.NaN, 5, 0),
          new THREE.Quaternion(Number.NaN, 0, 0, 1),
          new THREE.Vector3(Number.NaN, Number.POSITIVE_INFINITY, 0),
          new THREE.Vector3(Number.NEGATIVE_INFINITY, 0, Number.NaN),
        )
        // Valid position with non-finite linvel/angvel must sanitize velocity to 0 and stay finite.
        v.teleportPose(
          new THREE.Vector3(10, 6, 10),
          new THREE.Quaternion(0, 0, 0, 0),
          new THREE.Vector3(Number.NaN, Number.POSITIVE_INFINITY, 12),
          new THREE.Vector3(Number.NaN, 1, Number.NEGATIVE_INFINITY),
        )
        ew.update(Number.NaN)
        ew.update(-0.5)
        ew.update(FIXED_DT)

        expect(Number.isFinite(ew.clock), `${kind} effect clock`).toBe(true)
        expect(allPoseFinite(v), `${kind} pose finite`).toBe(true)
        expect(v.body.linvel().x).toBe(0)
        expect(v.body.linvel().y).toBe(0)
        expect(v.body.linvel().z).toBeCloseTo(12, 3)
      } finally {
        detach()
        v.dispose()
        h.world.free()
      }
    }
  })

  it('ParticleBatch and RibbonBatch reject non-finite emits, marks, and shifts', () => {
    const p = new ParticleBatch(8, dustSprite)
    const r = new RibbonBatch(8)
    try {
      const ok = new THREE.Vector3(1, 2, 3)
      const nanVec = new THREE.Vector3(Number.NaN, 1, 2)
      const c = new THREE.Color(1, 1, 1)

      p.emit(nanVec, ok, 1, 0.5, 1, c)
      p.emit(ok, nanVec, 1, 0.5, 1, c)
      p.emit(ok, ok, Number.NaN, 0.5, 1, c)
      p.emit(ok, ok, 0, 0.5, 1, c)
      p.emit(ok, ok, 1, -1, 1, c)
      expect(p.emitted).toBe(0)

      p.emit(ok, new THREE.Vector3(0, 1, 0), 1, 0.5, 1, c)
      expect(p.emitted).toBe(1)
      p.shift(Number.NaN, 0)
      p.shift(0, Number.POSITIVE_INFINITY)
      const origin = p.mesh.geometry.attributes.fxOrigin as THREE.InterleavedBufferAttribute
      expect(Number.isFinite(origin.getX(0) + origin.getY(0) + origin.getZ(0))).toBe(true)

      expect(r.mark(ok, new THREE.Vector3(2, 2, 3), nanVec, 0.5, 10, 0.5, 0.5, c, c)).toBe(-1)
      expect(r.used).toBe(0)
      expect(r.add(ok, new THREE.Vector3(2, 2, 3), new THREE.Vector3(0, 0, 1), 0.5, 10, 0.5, c)).toBeGreaterThanOrEqual(0)
      r.shift(Number.NaN, 0)
      expect(allRibbonPositionsFinite(r)).toBe(true)
    } finally {
      r.dispose()
      p.dispose()
    }
  })
})
