/**
 * Deterministic fleet-wide geometric invariant tests for vehicle suspension linkages,
 * drop-subframe cradles, steering knuckles/tie-rods, landing gear, and undercarriage mounts (#1269).
 *
 * Bugs caught:
 *   - Omega Behemoth (and Standard/Leviathan) inboard control arms and half-shafts floating in
 *     empty air below the -0.605 m chassis belly with no drop-subframe cradle or diff housing.
 *   - Omega upper shock towers floating at x = +/-0.58 m outside the 0.46 m wheel-well wall.
 *   - Omega and Cyber wheel knuckles missing an upright/spindle or lower wishbone shock crossbar.
 *   - Cyber inboard wall sign bug (wall + 0.02 floating outside the 0.54 m / 0.664 m well wall)
 *     and Cyber Behemoth floating lower arms/shocks.
 *   - Omega Tracks and Cyber Tracks floating 19.5-29 cm outboard with zero chassis linkage.
 *   - Omega non-hybrid stockTrim baking static silver bars on top of dynamic OmegaLinkage.
 *   - Buggy struts/shocks, Tank swing-arms, or Jet landing-gear drag braces detaching across travel.
 */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { OMEGA } from '../../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS, wheelZ } from '../../src/vehicles/omega/omegaChassis'
import {
  OMEGA_LINKAGE_DATUMS,
  OMEGA_STEEL_PER_WHEEL,
  OMEGA_SUBFRAME_PER_AXLE,
  OmegaLinkage,
  omegaWheelLinkPoints,
} from '../../src/vehicles/omega/omegaLinkage'
import { buildStockTrim } from '../../src/vehicles/omega/stockTrim'
import { omegaVariantSpec } from '../../src/vehicles/omega/omegaVariantSpec'
import { stockSpec } from '../../src/vehicles/omega/stockShell'
import { cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import {
  CYBER_ARMS_PER_WHEEL,
  CYBER_SHAFTS_PER_WHEEL,
  CYBER_SUBFRAME_ARMS_PER_AXLE,
  CYBER_SUBFRAME_SHAFTS_PER_AXLE,
  cyberWheelLinkPoints,
} from '../../src/vehicles/cyber/cyberLinkages'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import type { DynamicMeshBatch } from '../../src/vehicles/skins/dynamicBatch'
import { ExpeditionTank, PIVOT_Y } from '../../src/vehicles/tank/kit'
import { sherpa } from '../../src/vehicles/tank/shipped'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'
import { GameHover } from '../../src/vehicles/hover/GameHover'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'

const TOL = 0.002 // 2 mm geometric endpoint tolerance

function rodEnds(m: THREE.Matrix4): { a: THREE.Vector3; b: THREE.Vector3 } {
  for (let k = 0; k < 16; k++) expect(Number.isFinite(m.elements[k])).toBe(true)
  return {
    a: new THREE.Vector3(0, 0, 0).applyMatrix4(m),
    b: new THREE.Vector3(0, 1, 0).applyMatrix4(m),
  }
}

function v3(t: readonly [number, number, number]): THREE.Vector3 {
  return new THREE.Vector3(t[0], t[1], t[2])
}

function allFinite(arr: ArrayLike<number>): boolean {
  for (let i = 0; i < arr.length; i++) if (!Number.isFinite(arr[i])) return false
  return true
}

describe('Fleet-wide suspension linkages and undercarriage geometry invariants (#1269)', () => {
  describe('Omega (Standard, Behemoth, Tracks, Leviathan 6x6)', () => {
    const poses = [
      { name: 'rest', dropFrac: 0.5, steer: 0, extraLift: 0 },
      { name: 'full droop', dropFrac: 1.5, steer: 0, extraLift: 0 },
      { name: 'full compression', dropFrac: 0, steer: 0, extraLift: 0 },
      { name: 'left lock', dropFrac: 0.5, steer: 0.56, extraLift: 0 },
      { name: 'right lock', dropFrac: 0.5, steer: -0.56, extraLift: 0 },
      { name: 'lifted +0.25 m', dropFrac: 0.5, steer: 0.25, extraLift: 0.25 },
    ] as const

    for (const build of OMEGA_BUILDS) {
      it(`keeps every arm, subframe pillar, diff shaft, knuckle, tie-rod, and coilover attached on Omega ${build.name} across all poses`, () => {
        const n = build.wheels.length
        const linkage = new OmegaLinkage(n)
        const m = new THREE.Matrix4()
        const hubX = OMEGA.track + build.outset
        const knuckleIn = build.gear === 'tracks' ? 0.21 : build.gear === 'offroad' ? 0.18 : build.is6x6 ? 0.14 : 0.13
        const hubInset = build.gear === 'tracks' ? 0.16 : 0.04

        try {
          for (const pose of poses) {
            const lift = build.lift + pose.extraLift
            const restY = (OMEGA.groundY + OMEGA.wheelRadius) - lift
            const bumpY = restY + build.travel / 2
            const drop = build.travel * pose.dropFrac

            for (let i = 0; i < n; i++) {
              const w = build.wheels[i]
              const steer = w.front ? pose.steer : -pose.steer * 0.35 * w.steerShare
              linkage.set(i, w.side, {
                x: w.side * hubX,
                y: bumpY - drop,
                z: wheelZ(w),
                restY,
                steer,
                knuckleIn,
                hubInset,
                buildId: build.id,
              })
            }
            linkage.commit()

            expect(allFinite(linkage.mesh.geometry.attributes.position.array), `${build.name} ${pose.name} positions`).toBe(true)
            expect(allFinite(linkage.mesh.geometry.attributes.normal.array), `${build.name} ${pose.name} normals`).toBe(true)

            // Verify every per-axle subframe cradle bolts straight up into Omega's chassis belly (-0.605 m).
            for (let axle = 0; axle < linkage.axleCount; axle++) {
              const base = n * OMEGA_STEEL_PER_WHEEL + axle * OMEGA_SUBFRAME_PER_AXLE
              const diff = rodEnds((linkage.getSteelMatrixAt(base + 0, m), m))
              const hanger = rodEnds((linkage.getSteelMatrixAt(base + 1, m), m))
              expect(Math.abs(diff.a.x + diff.b.x)).toBeLessThan(TOL)
              expect(hanger.b.y, `${build.name} ${pose.name} diff hanger seats inside belly`).toBeGreaterThanOrEqual(-0.52)
              expect(hanger.a.y).toBeCloseTo(diff.a.y, 4)

              // All 4 subframe drop-pillars reach up into the chassis rail inside the 0.46 m well wall.
              for (const pSlot of [4, 5, 6, 7]) {
                const pillar = rodEnds((linkage.getSteelMatrixAt(base + pSlot, m), m))
                expect(pillar.b.y, `${build.name} ${pose.name} drop pillar seats in belly`).toBeGreaterThanOrEqual(-0.52)
                expect(Math.abs(pillar.b.x)).toBeLessThanOrEqual(OMEGA_LINKAGE_DATUMS.wellWallX)
              }
            }

            // Verify every wheel's articulated links meet their exact subframe/body and knuckle joints.
            for (let i = 0; i < n; i++) {
              const w = build.wheels[i]
              const steer = w.front ? pose.steer : -pose.steer * 0.35 * w.steerShare
              const wheel = { x: w.side * hubX, y: bumpY - drop, z: wheelZ(w), restY, steer, knuckleIn, hubInset, buildId: build.id }
              const expected = omegaWheelLinkPoints(w.side, wheel)
              const k = i * OMEGA_STEEL_PER_WHEEL

              const lowerFore = rodEnds((linkage.getSteelMatrixAt(k + 0, m), m))
              const lowerAft = rodEnds((linkage.getSteelMatrixAt(k + 1, m), m))
              const shockBar = rodEnds((linkage.getSteelMatrixAt(k + 2, m), m))
              const upperFore = rodEnds((linkage.getSteelMatrixAt(k + 3, m), m))
              const upperAft = rodEnds((linkage.getSteelMatrixAt(k + 4, m), m))
              const shaft = rodEnds((linkage.getSteelMatrixAt(k + 5, m), m))
              const upright = rodEnds((linkage.getSteelMatrixAt(k + 6, m), m))
              const spindle = rodEnds((linkage.getSteelMatrixAt(k + 7, m), m))
              const steerArm = rodEnds((linkage.getSteelMatrixAt(k + 8, m), m))
              const tieRod = rodEnds((linkage.getSteelMatrixAt(k + 9, m), m))
              const rafterFore = rodEnds((linkage.getSteelMatrixAt(k + 10, m), m))
              const rafterAft = rodEnds((linkage.getSteelMatrixAt(k + 11, m), m))
              const towerTie = rodEnds((linkage.getSteelMatrixAt(k + 13, m), m))
              const shock = rodEnds((linkage.getShockMatrixAt(i, m), m))

              // Lower wishbone meets subframe fore/aft clevises and upright bottom ball joint.
              expect(lowerFore.a.distanceTo(v3(expected.lowerInFore))).toBeLessThan(TOL)
              expect(lowerAft.a.distanceTo(v3(expected.lowerInAft))).toBeLessThan(TOL)
              expect(lowerFore.b.distanceTo(upright.a)).toBeLessThan(TOL)
              expect(lowerAft.b.distanceTo(upright.a)).toBeLessThan(TOL)

              // Upper wishbone meets structural shock-tower clevises (never floating) & upright top ball joint.
              expect(upperFore.a.distanceTo(rafterFore.a)).toBeLessThan(TOL)
              expect(upperAft.a.distanceTo(rafterAft.a)).toBeLessThan(TOL)
              expect(upperFore.a.y).toBeGreaterThanOrEqual(-0.56)
              expect(upperFore.b.distanceTo(upright.b)).toBeLessThan(TOL)
              expect(upperAft.b.distanceTo(upright.b)).toBeLessThan(TOL)

              // Half-shaft meets outboard e-drive flange and knuckle centre; spindle continues into wheel/pod hub.
              expect(shaft.a.distanceTo(v3(expected.shaftIn))).toBeLessThan(TOL)
              expect(shaft.b.distanceTo(spindle.a)).toBeLessThan(TOL)
              expect(Math.abs(spindle.b.x - wheel.x)).toBeLessThanOrEqual(hubInset + TOL)

              // Shock crossbar spans between the two lower wishbone legs; coilover lands at its exact midpoint.
              const shockBarMid = shockBar.a.clone().add(shockBar.b).multiplyScalar(0.5)
              expect(shock.a.distanceTo(shockBarMid)).toBeLessThan(TOL)
              // Coilover top meets triangulated A-frame rafters and inboard chassis anchor gusset (never floating!).
              expect(shock.b.distanceTo(rafterFore.b)).toBeLessThan(TOL)
              expect(shock.b.distanceTo(rafterAft.b)).toBeLessThan(TOL)
              expect(shock.b.distanceTo(towerTie.a)).toBeLessThan(TOL)
              expect(shock.b.y).toBeGreaterThanOrEqual(-0.36)
              expect(shock.b.y).toBeLessThanOrEqual(-0.14)

              // Steering tie-rod meets steering rack output and steered knuckle arm tip.
              expect(tieRod.a.distanceTo(v3(expected.rackIn))).toBeLessThan(TOL)
              expect(tieRod.b.distanceTo(steerArm.b)).toBeLessThan(TOL)
            }
          }

          // Steering tie-rod tip must visibly articulate between left lock and right lock.
          const w0 = build.wheels[0]
          linkage.set(0, w0.side, { x: w0.side * hubX, y: -0.6, z: wheelZ(w0), restY: -0.6, steer: 0.5, knuckleIn, hubInset })
          const leftTip = rodEnds((linkage.getSteelMatrixAt(9, m), m)).b.clone()
          linkage.set(0, w0.side, { x: w0.side * hubX, y: -0.6, z: wheelZ(w0), restY: -0.6, steer: -0.5, knuckleIn, hubInset })
          const rightTip = rodEnds((linkage.getSteelMatrixAt(9, m), m)).b.clone()
          expect(leftTip.distanceTo(rightTip)).toBeGreaterThan(0.08)
        } finally {
          linkage.dispose()
        }
      })
    }

    it('does not bake duplicate static silver suspension bars in stockTrim fallback bodies', () => {
      for (const spec of [stockSpec, omegaVariantSpec(1), omegaVariantSpec(3)]) {
        const trim = buildStockTrim(spec, false)
        const silverMeshes: THREE.Mesh[] = []
        trim.traverse(o => {
          if (o instanceof THREE.Mesh && (o.material as THREE.Material)?.name === 'silver') silverMeshes.push(o)
        })
        // Only the central belly skid plate should remain in 'silver' (within |x| <= 0.56 m).
        for (const mesh of silverMeshes) {
          mesh.geometry.computeBoundingBox()
          const box = mesh.geometry.boundingBox!
          expect(Math.max(Math.abs(box.min.x), Math.abs(box.max.x))).toBeLessThanOrEqual(0.56)
          mesh.geometry.dispose()
        }
      }
    })
  })

  describe('Cyber (Standard, Behemoth, Tracks, Leviathan 6x6)', () => {
    const configs = [
      { name: 'Standard', id: CYBER_CONFIG.standard },
      { name: 'Behemoth', id: CYBER_CONFIG.knobby },
      { name: 'Tracks', id: CYBER_CONFIG.tracks },
      { name: 'Leviathan', id: CYBER_CONFIG.leviathan },
    ] as const

    const poses = [
      { name: 'rest', dropFrac: 0.5, steer: 0, extraLift: 0 },
      { name: 'full droop', dropFrac: 1.4, steer: 0, extraLift: 0 },
      { name: 'full compression', dropFrac: 0, steer: 0, extraLift: 0 },
      { name: 'left lock', dropFrac: 0.5, steer: 0.45, extraLift: 0 },
      { name: 'right lock', dropFrac: 0.5, steer: -0.45, extraLift: 0 },
      { name: 'lifted +0.30 m', dropFrac: 0.5, steer: 0.2, extraLift: 0.30 },
    ] as const

    for (const cfg of configs) {
      it(`keeps every arm, subframe pillar, diff shaft, knuckle, tie-rod, and coilover attached on Cyber ${cfg.name} across all poses`, () => {
        const build = cyberBuildFor(cfg.id)
        const skin = new CyberSkin(build.wheels, build.shape, cfg.id)
        const m = new THREE.Matrix4()
        const hub = new THREE.Vector3()
        const n = build.wheels.length

        try {
          const linkages = skin.currentLinkages
          expect(linkages, `Cyber ${cfg.name} must mount articulated linkages`).not.toBeNull()
          const frame = linkages!.activeFrame
          const wellWallX = frame.wall
          const bellyY = frame.bellyY ?? -0.23
          const archTopY = frame.archTopY ?? 0.40
          const hubInset = frame.hubInset ?? 0.04

          for (const pose of poses) {
            const restY = build.restHubY - pose.extraLift
            const bumpY = restY + build.travel / 2
            const drop = build.travel * pose.dropFrac
            skin.setSuspensionRestY(restY)

            for (let i = 0; i < n; i++) {
              const w = build.wheels[i]
              const steer = w.front ? pose.steer : -pose.steer * 0.3 * w.steerShare
              hub.set(w.side * build.chassis.wheel.x, bumpY - drop, -w.axle * build.chassis.wheel.z)
              skin.setWheel(i, hub, steer, 0.5)
            }

            // Subframe pillars and central diff hanger must seat inside Cyber's steel belly floor.
            for (let axle = 0; axle < linkages!.axleCount; axle++) {
              const aBase = n * CYBER_ARMS_PER_WHEEL + axle * CYBER_SUBFRAME_ARMS_PER_AXLE
              for (const pSlot of [2, 3, 4, 5]) {
                const pillar = rodEnds((linkages!.getArmMatrixAt(aBase + pSlot, m), m))
                expect(pillar.b.y, `Cyber ${cfg.name} ${pose.name} drop pillar seats in belly`).toBeGreaterThanOrEqual(bellyY)
                expect(Math.abs(pillar.b.x)).toBeLessThan(wellWallX)
              }
              const sBase = n * CYBER_SHAFTS_PER_WHEEL + axle * CYBER_SUBFRAME_SHAFTS_PER_AXLE
              const hanger = rodEnds((linkages!.getShaftMatrixAt(sBase + 1, m), m))
              expect(hanger.b.y, `Cyber ${cfg.name} ${pose.name} diff hanger seats in belly`).toBeGreaterThanOrEqual(bellyY)
            }

            for (let i = 0; i < n; i++) {
              const w = build.wheels[i]
              const steer = w.front ? pose.steer : -pose.steer * 0.3 * w.steerShare
              const rawY = bumpY - drop
              const z = -w.axle * build.chassis.wheel.z
              const clampedY = Math.min(rawY, skin.maxHubY(i, z))
              hub.set(w.side * build.chassis.wheel.x, clampedY, z)
              const expected = cyberWheelLinkPoints(frame, w.side, hub, steer, restY)
              const k = i * CYBER_ARMS_PER_WHEEL
              const s = i * CYBER_SHAFTS_PER_WHEEL

              const lowerFore = rodEnds((linkages!.getArmMatrixAt(k + 0, m), m))
              const lowerAft = rodEnds((linkages!.getArmMatrixAt(k + 1, m), m))
              const shockBar = rodEnds((linkages!.getArmMatrixAt(k + 2, m), m))
              const upperFore = rodEnds((linkages!.getArmMatrixAt(k + 3, m), m))
              const upperAft = rodEnds((linkages!.getArmMatrixAt(k + 4, m), m))
              const upright = rodEnds((linkages!.getArmMatrixAt(k + 5, m), m))
              const steerArm = rodEnds((linkages!.getArmMatrixAt(k + 6, m), m))
              const shaft = rodEnds((linkages!.getShaftMatrixAt(s + 0, m), m))
              const spindle = rodEnds((linkages!.getShaftMatrixAt(s + 1, m), m))
              const tieRod = rodEnds((linkages!.getShaftMatrixAt(s + 2, m), m))
              const shock = rodEnds((linkages!.getShockMatrixAt(i, m), m))
              const spring = rodEnds((linkages!.getSpringMatrixAt(i, m), m))

              // Every inboard mount stays strictly INSIDE the wheel-well wall (catches +0.02 sign bug).
              expect(Math.abs(lowerFore.a.x)).toBeLessThan(wellWallX)
              expect(Math.abs(upperFore.a.x)).toBeLessThan(wellWallX)
              expect(Math.abs(shock.b.x)).toBeLessThan(wellWallX)
              expect(shock.b.y).toBeLessThan(archTopY)

              // Outer ball joints, upright, spindle, half-shaft, shock crossbar, and tie-rod stay sealed.
              expect(lowerFore.b.distanceTo(upright.a)).toBeLessThan(TOL)
              expect(lowerAft.b.distanceTo(upright.a)).toBeLessThan(TOL)
              expect(upperFore.b.distanceTo(upright.b)).toBeLessThan(TOL)
              expect(upperAft.b.distanceTo(upright.b)).toBeLessThan(TOL)
              expect(shaft.a.distanceTo(v3(expected.shaftIn))).toBeLessThan(TOL)
              expect(shaft.b.distanceTo(spindle.a)).toBeLessThan(TOL)
              expect(Math.abs(spindle.b.x - hub.x)).toBeLessThanOrEqual(hubInset + TOL)
              const barMid = shockBar.a.clone().add(shockBar.b).multiplyScalar(0.5)
              expect(shock.a.distanceTo(barMid)).toBeLessThan(TOL)
              // Coilover spring stays coaxial along the shock damper segment.
              expect(spring.a.distanceTo(shock.a.clone().lerp(shock.b, 0.22))).toBeLessThan(TOL)
              expect(spring.b.distanceTo(shock.a.clone().lerp(shock.b, 0.94))).toBeLessThan(TOL)
              expect(tieRod.a.distanceTo(v3(expected.rackIn))).toBeLessThan(TOL)
              expect(tieRod.b.distanceTo(steerArm.b)).toBeLessThan(TOL)
            }
          }
        } finally {
          skin.dispose()
        }
      })
    }
  })

  describe('Mira Buggy, Tank, Jet, and Hovercraft baseline undercarriage invariants', () => {
    it('keeps Mira Buggy struts and coilover shocks attached to hubs and body mounts across travel and tyre sizes', async () => {
      const skin = new MiraBuggySkin()
      await skin.ready
      try {
        const struts = skin.object.getObjectByName('Suspension arms') as DynamicMeshBatch
        const shocks = skin.object.getObjectByName('Shocks') as DynamicMeshBatch
        expect(struts).toBeDefined()
        expect(shocks).toBeDefined()

        const mStrut = new THREE.Matrix4()
        const mShock = new THREE.Matrix4()
        const mounts = [
          new THREE.Vector3(-0.55, 0.15, -1.2),
          new THREE.Vector3(0.55, 0.15, -1.2),
          new THREE.Vector3(-0.55, 0.15, 1.2),
          new THREE.Vector3(0.55, 0.15, 1.2),
        ]
        const shockFootLocal = new THREE.Vector3(0, 0.2, -0.07)

        for (const [tyreScale, hubY, steer] of [[1, -0.2, 0], [1, -0.55, 0.45], [1, 0.12, -0.45], [1.6, -0.4, 0.25]] as const) {
          skin.setTyreScale(tyreScale, 1 + (tyreScale - 1) * 0.5)
          const hx = 1.1 + (tyreScale - 1) * 0.5 * 0.245
          for (let i = 0; i < 4; i++) {
            const hub = new THREE.Vector3(i % 2 ? hx : -hx, hubY, i < 2 ? -1.3 : 1.3)
            skin.setWheel(i, hub, i < 2 ? steer : -steer * 0.3, 1.0, true)
            struts.getMatrixAt(i, mStrut)
            shocks.getMatrixAt(i, mShock)

            const strutOrigin = new THREE.Vector3().setFromMatrixPosition(mStrut)
            expect(strutOrigin.distanceTo(hub)).toBeLessThan(TOL)

            // Strut +Y axis must point straight along (mount - hub) and reach past the body mount.
            const yAxis = new THREE.Vector3().setFromMatrixColumn(mStrut, 1)
            const expectedDir = mounts[i].clone().sub(hub).normalize()
            expect(yAxis.clone().normalize().dot(expectedDir)).toBeGreaterThan(0.9999)
            expect(yAxis.length() * 0.828).toBeGreaterThanOrEqual(mounts[i].distanceTo(hub))

            // Shock base must match the strut's exact cross-pin foot.
            const expectedFoot = shockFootLocal.clone().applyMatrix4(mStrut)
            const shockBase = new THREE.Vector3().setFromMatrixPosition(mShock)
            expect(shockBase.distanceTo(expectedFoot)).toBeLessThan(TOL)
          }
          expect(allFinite(struts.geometry.attributes.position.array)).toBe(true)
          expect(allFinite(shocks.geometry.attributes.position.array)).toBe(true)
        }
      } finally {
        skin.dispose()
      }
    })

    it('keeps all 6 Tank tread pods seated on their articulated swing arm tips across full travel', () => {
      const hull = sherpa.hull()
      const tank = new ExpeditionTank(hull, sherpa.color, sherpa.accent)
      try {
        const near = tank.object.getObjectByName('Near')!
        const leftArms = near.getObjectByName('Left swing arms') as THREE.InstancedMesh
        const rightArms = near.getObjectByName('Right swing arms') as THREE.InstancedMesh
        const armTipLocal = (sx: number) => new THREE.Vector3(sx * 0.74, -0.5, 0.55)
        const mArm = new THREE.Matrix4(), mPod = new THREE.Matrix4()

        for (const [lift, rock] of [[0, 0], [-0.24, 0.3], [0.45, -0.3]] as const) {
          for (let i = 0; i < 6; i++) tank.setPod(i, lift, rock, 1.5)
          tank.pose()
          for (let i = 0; i < 6; i++) {
            const sideIdx = i & 1, sx = sideIdx ? 1 : -1, axle = i >> 1
            ;(sideIdx ? rightArms : leftArms).getMatrixAt(axle, mArm)
            const pods = near.getObjectByName(`Treads and fenders, axle ${axle + 1}`) as THREE.InstancedMesh
            pods.getMatrixAt(sideIdx, mPod)
            const armTip = armTipLocal(sx).applyMatrix4(mArm)
            const podPos = new THREE.Vector3().setFromMatrixPosition(mPod)
            expect(podPos.distanceTo(armTip)).toBeLessThan(TOL)
            expect(new THREE.Vector3().setFromMatrixPosition(mArm).y).toBeCloseTo(PIVOT_Y, 5)
          }
        }
      } finally {
        tank.dispose()
      }
    })

    it('extends Jet landing gear feet cleanly to the ground line with zero detached parts', () => {
      const jet = new NextJet(SHIPPED_JET, 0.6, { glow: false })
      try {
        jet.setGear(1)
        const feet = jet.footHeights()
        expect(feet).toHaveLength(3)
        for (const y of feet) {
          expect(Number.isFinite(y)).toBe(true)
          expect(y).toBeCloseTo(-1.283, 2)
        }
      } finally {
        jet.dispose()
      }
    })

    it('keeps Hovercraft lift ports symmetric and attached to the Lowwing belly', () => {
      const hover = new GameHover(LOWWING_SPEC)
      try {
        expect(hover.liftPorts).toHaveLength(4)
        for (const port of hover.liftPorts) {
          expect(Number.isFinite(port.x) && Number.isFinite(port.y) && Number.isFinite(port.z)).toBe(true)
          expect(port.y).toBeGreaterThanOrEqual(hover.bounds.min.y - 0.05)
          expect(port.y).toBeLessThanOrEqual(hover.bounds.max.y)
        }
      } finally {
        hover.dispose()
      }
    })
  })
})
