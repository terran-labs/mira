/**
 * Deterministic fleet-wide full-articulation underbody & skid-plate clearance invariants (#2110).
 *
 * Audits Omega (Standard, Behemoth, Tracks, Leviathan 6x6), Mira Buggy, Tank (Sherpa), and Jet
 * (Hexring Mk2) across (full compression, ride height, full droop / airborne) x (straight, full
 * left/right steering lock), catching:
 *   1. Omega lower wishbones, half-shafts, steering tie-rods, e-drive housing, steering rack, or
 *      subframe crossmembers piercing the sculpted undertray or stock belly skid plate.
 *   2. Omega rear upper control arms or coilover shock towers breaching the rear cargo-bay tub wall.
 *   3. Omega front upper shock towers floating outboard of the inner wheel-well bulkhead without
 *      structural stanchions and inboard chassis tie-gussets.
 *   4. Mira Buggy suspension arms piercing the upturned chrome skid plate at full droop or
 *      overshooting past the body mount through the skid plate under compression, or clipping the
 *      steered tire carcass at full lock.
 *   5. Tank swing arms clipping back into the hull side panels or Jet landing gear struts/braces
 *      breaching upper boom/fuselage skins during retraction and extension.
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
  omegaRearTubOuterX,
  omegaUndertrayProfile,
  omegaWheelLinkPoints,
} from '../../src/vehicles/omega/omegaLinkage'
import { POD_RADIUS } from '../../src/vehicles/omega/omegaWheels'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import type { DynamicMeshBatch } from '../../src/vehicles/skins/dynamicBatch'
import { buildShock, buildStrut, STRUT } from '../../src/vehicles/buggygen/parts/suspension'
import { buggySkidSurfaceY } from '../../src/vehicles/buggygen/parts/sockets'
import { ExpeditionTank, PIVOT_Y } from '../../src/vehicles/tank/kit'
import { sherpa } from '../../src/vehicles/tank/shipped'
import { NextJet } from '../../src/vehicles/jetgen/NextJet'
import { SHIPPED_JET } from '../../src/vehicles/jetgen/shipped'

const SAMPLES = 9

function rodEnds(m: THREE.Matrix4): { a: THREE.Vector3; b: THREE.Vector3 } {
  for (let k = 0; k < 16; k++) expect(Number.isFinite(m.elements[k])).toBe(true)
  return {
    a: new THREE.Vector3(0, 0, 0).applyMatrix4(m),
    b: new THREE.Vector3(0, 1, 0).applyMatrix4(m),
  }
}

/** True if point (x, y, z) lies strictly inside the sculpted Omega undertray cross-section. */
function pointInsideOmegaUndertray(x: number, y: number, z: number, is6x6: boolean, margin = 0): boolean {
  const stretch = is6x6 ? 1.3 : 0
  if (z < -2.12 - margin || z > 2.325 + stretch + margin) return false
  const sec = omegaUndertrayProfile(z, is6x6)
  if (y < sec.bottomY - margin || y > sec.topY + margin) return false
  const ax = Math.abs(x)
  // Compute exact outer half-width at height y along the bevelled trapezoid section.
  let maxHalfX: number
  if (y <= sec.sideY) {
    const t = Math.max(0, Math.min(1, (y - sec.bottomY) / 0.060))
    maxHalfX = sec.bevelX + (sec.halfW - sec.bevelX) * t
  } else {
    const t = Math.max(0, Math.min(1, (y - sec.sideY) / 0.065))
    maxHalfX = sec.halfW - 0.028 * t
  }
  return ax < maxHalfX + margin
}

describe('Fleet-wide underbody & skid-plate full-articulation clearance audit (#2110)', () => {
  describe('Omega (Standard, Behemoth, Tracks, Leviathan 6x6)', () => {
    const travelStates = [
      { name: 'full compression', dropFrac: 0 },
      { name: 'ride height', dropFrac: 0.5 },
      { name: 'full droop', dropFrac: 1.0 },
      { name: 'airborne max droop', dropFrac: 1.5 },
    ] as const

    for (const build of OMEGA_BUILDS) {
      it(`maintains zero undertray, cargo-tub, ground, or tire clipping on Omega ${build.name} across full travel and full steering lock`, () => {
        const n = build.wheels.length
        const linkage = new OmegaLinkage(n)
        const m = new THREE.Matrix4()
        const p = new THREE.Vector3()
        const hubX = OMEGA.track + build.outset
        const knuckleIn = build.gear === 'tracks' ? 0.21 : build.gear === 'offroad' ? 0.18 : build.is6x6 ? 0.14 : 0.13
        const hubInset = build.gear === 'tracks' ? 0.16 : 0.04
        const wheelRadius = (build.gear === 'tracks' ? POD_RADIUS : OMEGA.wheelRadius) * build.tyre
        const frontMaxRad = ((build.maxSteerDeg ?? 48) * Math.PI) / 180
        const rearMaxRad = ((build.maxRearSteerDeg ?? 18) * Math.PI) / 180
        const steerStates = [
          { name: 'straight', dir: 0 },
          { name: 'full left lock', dir: 1 },
          { name: 'full right lock', dir: -1 },
        ] as const

        try {
          for (const travel of travelStates) {
            for (const steerState of steerStates) {
              const restY = (OMEGA.groundY + OMEGA.wheelRadius) - build.lift
              const bumpY = restY + build.travel / 2
              const drop = build.travel * travel.dropFrac

              for (let i = 0; i < n; i++) {
                const w = build.wheels[i]
                const steer = w.front
                  ? steerState.dir * frontMaxRad
                  : -steerState.dir * rearMaxRad * w.steerShare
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

              // 1. Subframe horizontal beams must sit strictly BELOW both the sculpted undertray
              //    and the stock -0.605 +/- 0.014 m belly plate, while clearing full-bump ground.
              const fullBumpGroundY = bumpY - wheelRadius
              for (let axle = 0; axle < linkage.axleCount; axle++) {
                const base = n * OMEGA_STEEL_PER_WHEEL + axle * OMEGA_SUBFRAME_PER_AXLE
                const diff = rodEnds((linkage.getSteelMatrixAt(base + 0, m), m))
                const foreCross = rodEnds((linkage.getSteelMatrixAt(base + 2, m), m))
                const aftCross = rodEnds((linkage.getSteelMatrixAt(base + 3, m), m))
                const rack = rodEnds((linkage.getSteelMatrixAt(base + 10, m), m))
                const axleTube = rodEnds((linkage.getSteelMatrixAt(base + 11, m), m))

                const undertrayAtAxle = omegaUndertrayProfile(diff.a.z, build.is6x6)
                const label = `Omega ${build.name} axle ${axle} ${travel.name} ${steerState.name}`
                // Top of central e-drive (r=0.050), axle tube (r=0.031), rack (r=0.022), crossmembers (r=0.028)
                // must remain strictly below the undertray floor.
                expect(diff.a.y + 0.050, `${label} e-drive clears undertray`).toBeLessThan(undertrayAtAxle.bottomY)
                expect(axleTube.a.y + 0.031, `${label} axle tube clears undertray`).toBeLessThan(undertrayAtAxle.bottomY)
                expect(rack.a.y + 0.022, `${label} steering rack clears undertray`).toBeLessThan(
                  omegaUndertrayProfile(rack.a.z, build.is6x6).bottomY,
                )
                expect(foreCross.a.y + 0.028, `${label} fore crossmember clears undertray`).toBeLessThan(
                  omegaUndertrayProfile(foreCross.a.z, build.is6x6).bottomY,
                )
                expect(aftCross.a.y + 0.028, `${label} aft crossmember clears undertray`).toBeLessThan(
                  omegaUndertrayProfile(aftCross.a.z, build.is6x6).bottomY,
                )
                // Generous ground clearance even at full bump-stop compression.
                expect(foreCross.a.y - 0.028 - fullBumpGroundY, `${label} full-bump ground clearance`).toBeGreaterThan(0.12)

                // Drop pillars bolt squarely into the flat belly (|x| <= bevelX) up to chassisSeatY.
                for (const pSlot of [4, 5, 6, 7]) {
                  const pillar = rodEnds((linkage.getSteelMatrixAt(base + pSlot, m), m))
                  const sec = omegaUndertrayProfile(pillar.b.z, build.is6x6)
                  expect(Math.abs(pillar.b.x), `${label} pillar inside flat belly`).toBeLessThan(sec.bevelX)
                  expect(pillar.b.y, `${label} pillar seated inside undertray`).toBeGreaterThanOrEqual(OMEGA_LINKAGE_DATUMS.chassisSeatY - 0.002)
                }
              }

              // 2. Every articulating suspension link & coilover must NEVER pierce the sculpted
              //    undertray and NEVER breach the rear cargo-bay inner tub wall.
              const articulatingSlots = [
                { slot: 0, name: 'lowerFore', r: 0.027 },
                { slot: 1, name: 'lowerAft', r: 0.027 },
                { slot: 2, name: 'shockBar', r: 0.023 },
                { slot: 3, name: 'upperFore', r: 0.022 },
                { slot: 4, name: 'upperAft', r: 0.022 },
                { slot: 5, name: 'halfShaft', r: 0.030 },
                { slot: 9, name: 'tieRod', r: 0.017 },
                { slot: 10, name: 'rafterFore', r: 0.022 },
                { slot: 11, name: 'rafterAft', r: 0.022 },
                { slot: 12, name: 'upperBridge', r: 0.022 },
              ] as const

              for (let i = 0; i < n; i++) {
                const w = build.wheels[i]
                const z = wheelZ(w)
                const steer = w.front
                  ? steerState.dir * frontMaxRad
                  : -steerState.dir * rearMaxRad * w.steerShare
                const pts = omegaWheelLinkPoints(w.side, {
                  x: w.side * hubX,
                  y: bumpY - drop,
                  z,
                  restY,
                  steer,
                  knuckleIn,
                  hubInset,
                  buildId: build.id,
                })
                const k = i * OMEGA_STEEL_PER_WHEEL
                const label = `Omega ${build.name} wheel ${i} ${travel.name} ${steerState.name}`

                for (const item of articulatingSlots) {
                  const ends = rodEnds((linkage.getSteelMatrixAt(k + item.slot, m), m))
                  for (let s = 0; s <= SAMPLES; s++) {
                    p.lerpVectors(ends.a, ends.b, s / SAMPLES)
                    expect(
                      pointInsideOmegaUndertray(p.x, p.y, p.z, build.is6x6, 0),
                      `${label} ${item.name} sample ${s} clips undertray at (${p.x.toFixed(3)}, ${p.y.toFixed(3)}, ${p.z.toFixed(3)})`,
                    ).toBe(false)
                    // Rear axles must never breach the visible inner cargo-bay wall (outerX - 0.027 m).
                    if (!w.front && p.y > -0.546) {
                      const innerCargoX = omegaRearTubOuterX(build.id, p.y) - 0.027
                      expect(
                        Math.abs(p.x),
                        `${label} ${item.name} breaches rear cargo tub`,
                      ).toBeGreaterThan(innerCargoX + 0.01)
                    }
                  }
                }

                // Coilover shock must never pierce undertray or rear cargo bay.
                const shock = rodEnds((linkage.getShockMatrixAt(i, m), m))
                for (let s = 0; s <= SAMPLES; s++) {
                  p.lerpVectors(shock.a, shock.b, s / SAMPLES)
                  expect(
                    pointInsideOmegaUndertray(p.x, p.y, p.z, build.is6x6, 0),
                    `${label} coilover sample ${s} clips undertray`,
                  ).toBe(false)
                  if (!w.front && p.y > -0.546) {
                    const innerCargoX = omegaRearTubOuterX(build.id, p.y) - 0.027
                    expect(Math.abs(p.x), `${label} coilover breaches rear cargo tub`).toBeGreaterThan(innerCargoX + 0.01)
                  }
                }

                // Shock-tower chassis anchor gusset must seat cleanly on the actual front inner
                // bulkhead or rear outer cargo-tub skin without piercing into the cargo bay.
                const towerTie = rodEnds((linkage.getSteelMatrixAt(k + 13, m), m))
                if (w.front) {
                  // Front innerBody wall at shockTopY sits around x = 0.25..0.30 m; anchor buries inboard of it.
                  expect(Math.abs(towerTie.b.x), `${label} front shock tower anchored into inner well wall`).toBeLessThan(0.28)
                } else {
                  const outerTubX = omegaRearTubOuterX(build.id, towerTie.b.y)
                  const innerTubX = outerTubX - 0.027
                  expect(Math.abs(towerTie.b.x), `${label} rear tower anchor seats into outer tub wall`).toBeLessThan(outerTubX)
                  expect(Math.abs(towerTie.b.x), `${label} rear tower anchor stays clear of inner cargo bay`).toBeGreaterThan(innerTubX + 0.01)
                }

                // Tie-rod stays vertically above the lower wishbone (zero cross-link clipping).
                expect(pts.rackIn[1]).toBeGreaterThan(pts.lowerInFore[1] + 0.03)
                expect(pts.tieOut[1]).toBeGreaterThan(pts.lowerOut[1] + 0.05)

                // Coilover shock top clears the steered tire/track inner sidewall at axle centerline.
                const halfWidth = build.gear === 'tracks' ? 0.195 : OMEGA.wheelWidth * build.width * 0.5
                const steeredInnerX = hubX - halfWidth / Math.cos(steer)
                expect(Math.abs(shock.b.x) + 0.048, `${label} shock top clears steered tyre`).toBeLessThan(steeredInnerX)
              }
            }
          }
        } finally {
          linkage.dispose()
        }
      })
    }
  })

  describe('Mira Buggy full-articulation skid-plate & tire clearance', () => {
    it('keeps every Buggy suspension arm and shock vertex strictly above the chrome skid plate across compression, ride, full droop, and full lock', async () => {
      const skin = new MiraBuggySkin()
      await skin.ready
      const strutPieces = buildStrut(0)
      const shockPieces = buildShock(0)
      try {
        const struts = skin.object.getObjectByName('Suspension arms') as DynamicMeshBatch
        const shocks = skin.object.getObjectByName('Shocks') as DynamicMeshBatch
        const mStrut = new THREE.Matrix4()
        const mShock = new THREE.Matrix4()
        const v = new THREE.Vector3()
        const mounts = [
          new THREE.Vector3(-0.55, 0.15, -1.2),
          new THREE.Vector3(0.55, 0.15, -1.2),
          new THREE.Vector3(-0.55, 0.15, 1.2),
          new THREE.Vector3(0.55, 0.15, 1.2),
        ]

        const poses = [
          { name: 'hard bump compression', hubY: 0.35, tyreScale: 1.0 },
          { name: 'normal compression', hubY: 0.15, tyreScale: 1.0 },
          { name: 'ride height', hubY: -0.20, tyreScale: 1.0 },
          { name: 'default full droop', hubY: -0.30, tyreScale: 1.0 },
          { name: 'max-travel droop', hubY: -0.50, tyreScale: 1.0 },
          { name: 'oversized tyre droop', hubY: -0.35, tyreScale: 1.6 },
        ] as const
        // Full driving lock is +/-26.57 deg (atan2(1/3, 2/3)); test up to +/-30 deg for tyre clearance
        // and +/-45 deg for skid-plate & mount-overshoot bounds.
        const steerAngles = [0, (30 * Math.PI) / 180, -(30 * Math.PI) / 180, (45 * Math.PI) / 180, -(45 * Math.PI) / 180] as const

        for (const pose of poses) {
          skin.setTyreScale(pose.tyreScale, 1 + (pose.tyreScale - 1) * 0.5)
          const hx = 1.1 + (pose.tyreScale - 1) * 0.5 * 0.245
          for (const steer of steerAngles) {
            for (let i = 0; i < 4; i++) {
              const hub = new THREE.Vector3(i % 2 ? hx : -hx, pose.hubY, i < 2 ? -1.3 : 1.3)
              const wSteer = i < 2 ? steer : -steer
              skin.setWheel(i, hub, wSteer, 0.4, true)
              struts.getMatrixAt(i, mStrut)
              shocks.getMatrixAt(i, mShock)

              // 1. Arm root seats cleanly inside the mount without stabbing 20+ cm past it.
              const rootPoint = new THREE.Vector3(0, STRUT.span, 0).applyMatrix4(mStrut)
              const overshoot = rootPoint.distanceTo(mounts[i])
              expect(overshoot, `Buggy corner ${i} ${pose.name} mount overshoot`).toBeGreaterThanOrEqual(0.03)
              expect(overshoot, `Buggy corner ${i} ${pose.name} mount overshoot`).toBeLessThanOrEqual(0.07)

              // 2. Every vertex of the suspension arm over the skid plate clears it cleanly.
              for (const piece of strutPieces) {
                const pos = piece.geometry.getAttribute('position')
                for (let k = 0; k < pos.count; k++) {
                  v.fromBufferAttribute(pos, k).applyMatrix4(mStrut)
                  const skidY = buggySkidSurfaceY(v.x, v.z)
                  if (skidY !== null) {
                    expect(
                      v.y - skidY,
                      `Buggy corner ${i} ${pose.name} strut clips skid at (${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)}) vs skid ${skidY.toFixed(3)}`,
                    ).toBeGreaterThan(0.015)
                  }
                }
              }

              // 3. Every vertex of the coilover shock over the skid plate clears it cleanly.
              for (const piece of shockPieces) {
                const pos = piece.geometry.getAttribute('position')
                for (let k = 0; k < pos.count; k++) {
                  v.fromBufferAttribute(pos, k).applyMatrix4(mShock)
                  const skidY = buggySkidSurfaceY(v.x, v.z)
                  if (skidY !== null) {
                    expect(
                      v.y - skidY,
                      `Buggy corner ${i} ${pose.name} shock clips skid at (${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)})`,
                    ).toBeGreaterThan(0.015)
                  }
                }
              }

              // 4. Steered tyre rubber & chrome rim clearance (exact BUGGY_TYRE_PROFILE + inner rim):
              //    chrome inner rim occupies |wx| <= 0.20, r in [0.345, 0.40];
              //    rubber tyre occupies |wx| <= 0.245, r in [rMin(|wx|), 0.52].
              //    Verify zero strut vertices penetrate the tyre/rim across full +/-30 deg driving lock.
              if (pose.tyreScale === 1.0 && Math.abs(wSteer) > 0.01 && Math.abs(wSteer) <= (30.5 * Math.PI) / 180) {
                const cos = Math.cos(-wSteer), sin = Math.sin(-wSteer)
                for (const piece of strutPieces) {
                  const pos = piece.geometry.getAttribute('position')
                  for (let k = 0; k < pos.count; k++) {
                    v.fromBufferAttribute(pos, k).applyMatrix4(mStrut).sub(hub)
                    const wx = v.x * cos + v.z * sin
                    const wz = -v.x * sin + v.z * cos
                    const wy = v.y
                    const ax = Math.abs(wx)
                    const r = Math.hypot(wy, wz)
                    if (ax <= 0.245 && r <= 0.52 && r >= 0.345) {
                      const rMin = ax <= 0.20 ? 0.345 : 0.40 + ((ax - 0.20) / 0.045) * 0.04
                      expect(
                        r < rMin,
                        `Buggy corner ${i} ${pose.name} steer ${wSteer.toFixed(2)} strut enters steered tyre/rim (wx=${wx.toFixed(3)}, r=${r.toFixed(3)} >= ${rMin.toFixed(3)})`,
                      ).toBe(true)
                    }
                  }
                }
              }
            }
          }
        }
      } finally {
        for (const p of strutPieces) p.geometry.dispose()
        for (const p of shockPieces) p.geometry.dispose()
        skin.dispose()
      }
    })
  })

  describe('Tank and Jet undercarriage articulation verification', () => {
    it('keeps Tank swing arms clear of the lower hull envelope across full droop and compression', () => {
      const hull = sherpa.hull()
      const tank = new ExpeditionTank(hull, sherpa.color, sherpa.accent)
      try {
        const near = tank.object.getObjectByName('Near')!
        const leftArms = near.getObjectByName('Left swing arms') as THREE.InstancedMesh
        const rightArms = near.getObjectByName('Right swing arms') as THREE.InstancedMesh
        const mArm = new THREE.Matrix4()
        const tip = new THREE.Vector3()
        const mid = new THREE.Vector3()

        for (const lift of [-0.24, 0, 0.5]) {
          for (let i = 0; i < 6; i++) tank.setPod(i, lift, 0, 0)
          tank.pose()
          for (let i = 0; i < 6; i++) {
            const sideIdx = i & 1, sx = sideIdx ? 1 : -1, axle = i >> 1
            ;(sideIdx ? rightArms : leftArms).getMatrixAt(axle, mArm)
            const origin = new THREE.Vector3().setFromMatrixPosition(mArm)
            expect(origin.y).toBeCloseTo(PIVOT_Y, 5)
            // Midpoint and outboard tip stay strictly outboard of the hull's max half-width (1.50 m).
            mid.set(sx * 0.45, -0.30, 0.33).applyMatrix4(mArm)
            tip.set(sx * 0.74, -0.50, 0.55).applyMatrix4(mArm)
            expect(Math.abs(mid.x)).toBeGreaterThan(1.50)
            expect(Math.abs(tip.x)).toBeGreaterThan(2.05)
          }
        }
      } finally {
        tank.dispose()
      }
    })

    it('keeps Jet landing gear legs, drag braces, and skids within hull bounds across full retraction/extension', () => {
      const jet = new NextJet(SHIPPED_JET, 0.6, { glow: false })
      try {
        const box = new THREE.Box3()
        for (const g of [0.05, 0.25, 0.5, 0.75, 1.0]) {
          jet.setGear(g)
          jet.object.updateMatrixWorld(true)
          box.setFromObject(jet.gear)
          expect(Number.isFinite(box.min.y) && Number.isFinite(box.max.y)).toBe(true)
          // Never pokes above the twin-boom ceiling (+0.21 m) during retraction or extension.
          expect(box.max.y, `Jet gear g=${g} stays below boom ceiling`).toBeLessThan(0.205)
        }
        jet.setGear(1)
        const feet = jet.footHeights()
        expect(feet).toHaveLength(3)
        for (const y of feet) expect(y).toBeCloseTo(-1.283, 2)
      } finally {
        jet.dispose()
      }
    })
  })
})
