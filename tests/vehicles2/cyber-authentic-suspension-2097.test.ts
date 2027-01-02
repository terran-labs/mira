/**
 * Authentic Tesla Cybertruck underbody & suspension geometric and rendering invariants (issue #2097):
 *   - Flush structural battery pack belly pan, front/rear angled aluminum bash skid shields,
 *     and cast-aluminum Gigacasting upper subframe pockets merge into `cyber-lod0` with 0 extra draws.
 *   - Front forged double wishbones + steer-by-wire rack, rear broad cast-aluminum H-arms +
 *     electromechanical rear-wheel-steering actuator, dual-bellows CV half-shafts, and adaptive
 *     black cylindrical air-spring struts pack into ONE single `cyber-linkages:packed` draw call.
 *   - Zero detachment, NaN, inverted basis, or wheel-well escape across full bump, full droop
 *     (floating on water / mid-air jump), and full steering lock on all 4 Cyber configurations.
 */
import { describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { countStats } from '../../src/dev/vehicleLab/logic'
import { cyberBuildFor } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { loadCyberShape } from '../../src/vehicles/cyber/stockBase'
import {
  CYBER_ARMS_PER_WHEEL,
  CYBER_SHAFTS_PER_WHEEL,
  CYBER_SUBFRAME_ARMS_PER_AXLE,
  CYBER_SUBFRAME_SHAFTS_PER_AXLE,
  cyberWheelLinkPoints,
} from '../../src/vehicles/cyber/cyberLinkages'
import { LINK_SURFACE } from '../../src/vehicles/cyber/cyberLinkageShapes'
import { cyberUnderbodyZones } from '../../src/vehicles/cyber/cyberUnderbody'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { roleOf } from '../../src/vehicles/skins/showroom'
import { loadTrackPod } from '../../src/vehicles/trackPod'

const TOL = 0.002

function rodEnds(m: T.Matrix4): { a: T.Vector3; b: T.Vector3; det: number } {
  for (let k = 0; k < 16; k++) expect(Number.isFinite(m.elements[k])).toBe(true)
  return {
    a: new T.Vector3(0, 0, 0).applyMatrix4(m),
    b: new T.Vector3(0, 1, 0).applyMatrix4(m),
    det: m.determinant(),
  }
}

describe('Authentic Cybertruck underbody & suspension architecture (#2097)', () => {
  const configs = [
    { name: 'Standard', id: CYBER_CONFIG.standard, expectAir: true, maxTris: 35000 },
    { name: 'Behemoth', id: CYBER_CONFIG.knobby, expectAir: false, maxTris: 35000 },
    { name: 'Tracks', id: CYBER_CONFIG.tracks, expectAir: true, maxTris: 35000 },
    { name: 'Leviathan 6x6', id: CYBER_CONFIG.leviathan, expectAir: true, maxTris: 40000 },
  ] as const

  it.each(configs)(
    'mounts packed single-draw authentic suspension & merged static underbody on $name within draw & triangle budgets',
    async ({ name, id, expectAir, maxTris }) => {
      const spec = cyberBuildFor(id)
      const [[base, delta, wheelSource], pod] = await Promise.all([
        loadCyberShape(id),
        id === CYBER_CONFIG.tracks ? loadTrackPod() : null,
      ])
      const skin = new CyberSkin(spec.wheels, spec.shape, id)
      try {
        skin.attachGlbAssets(base, pod ?? wheelSource!, delta)
        const linkages = skin.currentLinkages!
        expect(linkages, `${name} linkages`).not.toBeNull()
        expect(linkages.isAirSuspension).toBe(expectAir)

        // Entire articulated suspension packs into ONE single draw call (saving 3 draws over old InstancedMeshes).
        const linkageMeshes: T.Mesh[] = []
        linkages.object.traverse(o => { if (o instanceof T.Mesh) linkageMeshes.push(o) })
        expect(linkageMeshes).toHaveLength(1)
        expect(linkageMeshes[0].name).toBe('cyber-linkages:packed')

        // Packed suspension carries authentic multi-material finish slots (cast alum, forged alum, elastomer, steel, chrome, accent).
        const surfaces = mergedSurfaces.get(linkageMeshes[0].material as T.Material)
        expect(surfaces).toBeDefined()
        expect(surfaces!.length).toBe(6)
        expect(surfaces![LINK_SURFACE.castAlum].color.r).toBeGreaterThan(0.55)
        expect(surfaces![LINK_SURFACE.castAlum].metalness).toBeGreaterThan(0.7)
        expect(surfaces![LINK_SURFACE.forgedAlum].color.r).toBeGreaterThan(0.7)
        expect(surfaces![LINK_SURFACE.elastomer].roughness).toBeGreaterThan(0.8)
        expect(surfaces![LINK_SURFACE.elastomer].metalness).toBeLessThan(0.1)
        for (const mat of surfaces!) expect(roleOf(mat)).toBeTruthy()

        // Verify all surfaceIds on the packed linkage mesh are valid palette indices and include cast aluminum, forged aluminum, and elastomer.
        const sidAttr = linkageMeshes[0].geometry.getAttribute('surfaceId') as T.BufferAttribute
        const usedIds = new Set<number>()
        for (let i = 0; i < sidAttr.count; i++) usedIds.add(Math.round(sidAttr.getX(i)))
        expect(usedIds.has(LINK_SURFACE.castAlum), `${name} uses cast aluminum`).toBe(true)
        expect(usedIds.has(LINK_SURFACE.forgedAlum), `${name} uses forged aluminum`).toBe(true)
        expect(usedIds.has(LINK_SURFACE.elastomer), `${name} uses elastomer bellows/boots`).toBe(true)
        expect(usedIds.has(LINK_SURFACE.steelDark), `${name} uses dark structural steel`).toBe(true)
        expect(usedIds.has(LINK_SURFACE.damperChrome), `${name} uses polished damper/rotor chrome`).toBe(true)
        // Standard, Tracks, and Leviathan use black adaptive air-spring bellows (zero red coil springs).
        expect(usedIds.has(LINK_SURFACE.accent)).toBe(!expectAir)

        // Merged static body (with flush battery pan, aluminum skids, and Gigacasting pockets) stays <= 16 palette slots.
        const lod0 = skin.object.getObjectByName('cyber-lod0')!
        const mergedBody = lod0.children.find(
          o => o instanceof T.Mesh && mergedSurfaces.has(o.material as T.Material),
        ) as T.Mesh | undefined
        expect(mergedBody).toBeDefined()
        const bodySurfaces = mergedSurfaces.get(mergedBody!.material as T.Material)!
        expect(bodySurfaces.length).toBeLessThanOrEqual(16)
        expect(bodySurfaces.some(s => s.name === 'cyber-cast-alum')).toBe(true)

        // Total LOD0 draw calls stay strictly inside <= 8 (well below the 10-draw budget) and within triangle budget.
        const stats = countStats(skin.object)
        expect(stats.drawCalls).toBeLessThanOrEqual(8)
        expect(stats.triangles).toBeGreaterThan(6000)
        expect(stats.triangles).toBeLessThanOrEqual(maxTris)
      } finally {
        skin.dispose()
      }
    },
  )

  it.each(configs)(
    'maintains zero detachment, positive right-handed bases, and articulating front/rear steer on $name across bump, full underwater droop, and lock',
    ({ name, id }) => {
      const spec = cyberBuildFor(id)
      const skin = new CyberSkin(spec.wheels, spec.shape, id)
      const linkages = skin.currentLinkages!
      const frame = linkages.activeFrame
      const m = new T.Matrix4()
      const hub = new T.Vector3()
      const n = spec.wheels.length

      try {
        const poses = [
          { label: 'rest', dropFrac: 0.5, steer: 0 },
          { label: 'full bump', dropFrac: 0.0, steer: 0.35 },
          { label: 'underwater full droop', dropFrac: 1.5, steer: 0 },
          { label: 'full droop + full lock', dropFrac: 1.45, steer: 0.52 },
          { label: 'opposite lock', dropFrac: 0.6, steer: -0.52 },
        ] as const

        for (const pose of poses) {
          const restY = spec.restHubY
          const bumpY = restY + spec.travel / 2
          const drop = spec.travel * pose.dropFrac
          skin.setSuspensionRestY(restY)

          for (let i = 0; i < n; i++) {
            const w = spec.wheels[i]
            const steer = w.front ? pose.steer : -pose.steer * 0.32 * w.steerShare
            hub.set(w.side * spec.chassis.wheel.x, bumpY - drop, -w.axle * spec.chassis.wheel.z)
            skin.setWheel(i, hub, steer, 0.4)
          }

          // Check every per-axle Gigacasting cradle, EDM, front steer-by-wire rack, and rear RWS actuator.
          for (let a = 0; a < linkages.axleCount; a++) {
            const aBase = n * CYBER_ARMS_PER_WHEEL + a * CYBER_SUBFRAME_ARMS_PER_AXLE
            for (let s = 0; s < CYBER_SUBFRAME_ARMS_PER_AXLE; s++) {
              const info = rodEnds((linkages.getArmMatrixAt(aBase + s, m), m))
              expect(info.det, `${name} ${pose.label} axle ${a} subframe ${s} det > 0`).toBeGreaterThan(0)
            }
            const sBase = n * CYBER_SHAFTS_PER_WHEEL + a * CYBER_SUBFRAME_SHAFTS_PER_AXLE
            for (let s = 0; s < CYBER_SUBFRAME_SHAFTS_PER_AXLE; s++) {
              const info = rodEnds((linkages.getShaftMatrixAt(sBase + s, m), m))
              expect(info.det, `${name} ${pose.label} axle ${a} drive/rack ${s} det > 0`).toBeGreaterThan(0)
            }
          }

          // Check every wheel corner (front wishbone + rear H-arm web + knuckle + CV shaft + air strut + tie-rod).
          for (let i = 0; i < n; i++) {
            const w = spec.wheels[i]
            const steer = w.front ? pose.steer : -pose.steer * 0.32 * w.steerShare
            const z = -w.axle * spec.chassis.wheel.z
            const clampedY = Math.min(bumpY - drop, skin.maxHubY(i, z))
            hub.set(w.side * spec.chassis.wheel.x, clampedY, z)
            const expected = cyberWheelLinkPoints(frame, w.side, hub, steer, restY)
            const k = i * CYBER_ARMS_PER_WHEEL
            const s = i * CYBER_SHAFTS_PER_WHEEL

            for (let slot = 0; slot < CYBER_ARMS_PER_WHEEL; slot++) {
              const info = rodEnds((linkages.getArmMatrixAt(k + slot, m), m))
              expect(info.det, `${name} ${pose.label} wheel ${i} arm ${slot} det > 0`).toBeGreaterThan(0)
            }
            // Rear H-arm central cast web stays strictly coplanar with the lower H-arm triangle and sealed to shock foot.
            if (!w.front) {
              linkages.getArmMatrixAt(k + 2, m)
              const hEnds = rodEnds(m)
              const mid = hEnds.a.clone().add(hEnds.b).multiplyScalar(0.5)
              const strut = rodEnds((linkages.getShockMatrixAt(i, m), m))
              expect(mid.distanceTo(strut.a), `${name} ${pose.label} rear H-arm meets air-strut foot`).toBeLessThan(TOL)
              // Local +Z axis of H-arm web must point upward (normal to H-arm plane, never inverted).
              const webUp = new T.Vector3().setFromMatrixColumn(m, 2)
              expect(webUp.y).toBeGreaterThan(0)
            }

            // Air-spring bellows / coilover stays coaxial along the damper across full droop & bump.
            const shock = rodEnds((linkages.getShockMatrixAt(i, m), m))
            const bellows = rodEnds((linkages.getSpringMatrixAt(i, m), m))
            expect(bellows.a.distanceTo(shock.a.clone().lerp(shock.b, 0.22))).toBeLessThan(TOL)
            expect(bellows.b.distanceTo(shock.a.clone().lerp(shock.b, 0.94))).toBeLessThan(TOL)

            // CV half-shaft stays seated between EDM output flange and knuckle CV hub.
            const cv = rodEnds((linkages.getShaftMatrixAt(s + 0, m), m))
            expect(cv.a.distanceTo(new T.Vector3(...expected.shaftIn))).toBeLessThan(TOL)
            expect(cv.b.distanceTo(new T.Vector3(...expected.shaftOut))).toBeLessThan(TOL)
          }
        }

        // Verify both front tie-rods AND rear toe-links physically articulate when front & rear wheels steer.
        const rearIdx = n - 1
        const frontHub = new T.Vector3(spec.wheels[0].side * spec.chassis.wheel.x, spec.restHubY, -spec.wheels[0].axle * spec.chassis.wheel.z)
        const rearHub = new T.Vector3(spec.wheels[rearIdx].side * spec.chassis.wheel.x, spec.restHubY, -spec.wheels[rearIdx].axle * spec.chassis.wheel.z)
        skin.setWheel(0, frontHub, 0.45, 0)
        skin.setWheel(rearIdx, rearHub, -0.18, 0)
        const fLeft = rodEnds((linkages.getShaftMatrixAt(0 * CYBER_SHAFTS_PER_WHEEL + 2, m), m)).b.clone()
        const rLeft = rodEnds((linkages.getShaftMatrixAt(rearIdx * CYBER_SHAFTS_PER_WHEEL + 2, m), m)).b.clone()
        skin.setWheel(0, frontHub, -0.45, 0)
        skin.setWheel(rearIdx, rearHub, 0.18, 0)
        const fRight = rodEnds((linkages.getShaftMatrixAt(0 * CYBER_SHAFTS_PER_WHEEL + 2, m), m)).b.clone()
        const rRight = rodEnds((linkages.getShaftMatrixAt(rearIdx * CYBER_SHAFTS_PER_WHEEL + 2, m), m)).b.clone()
        expect(fLeft.distanceTo(fRight), `${name} front tie-rod articulates`).toBeGreaterThan(0.08)
        expect(rLeft.distanceTo(rRight), `${name} rear toe-link articulates`).toBeGreaterThan(0.03)

        // All packed vertex positions and normals stay finite after full articulation.
        const posArr = linkages.mesh.geometry.getAttribute('position').array
        const norArr = linkages.mesh.geometry.getAttribute('normal').array
        for (let i = 0; i < posArr.length; i++) expect(Number.isFinite(posArr[i])).toBe(true)
        for (let i = 0; i < norArr.length; i++) expect(Number.isFinite(norArr[i])).toBe(true)
      } finally {
        skin.dispose()
      }
    },
  )

  it.each(configs)(
    'clears front/rear skid plates and battery belly pan with zero interpenetration on $name across (compression, ride, full droop) x (straight, full left/right lock)',
    async ({ name, id }) => {
      const spec = cyberBuildFor(id)
      const [[base, delta, wheelSource], pod] = await Promise.all([
        loadCyberShape(id),
        id === CYBER_CONFIG.tracks ? loadTrackPod() : null,
      ])
      const skin = new CyberSkin(spec.wheels, spec.shape, id)
      try {
        skin.attachGlbAssets(base, pod ?? wheelSource!, delta)
        const linkages = skin.currentLinkages!
        const frame = linkages.activeFrame
        const zones = cyberUnderbodyZones(id, spec.shape.ground, frame)
        const lod0 = skin.object.getObjectByName('cyber-lod0')!
        lod0.updateWorldMatrix(true, true)

        // Every wheel corner has a dedicated cast-aluminum upper shock tower dome welded into the wheel-well roof.
        expect(zones.shockTowers).toHaveLength(spec.wheels.length)

        const segmentHitsBox = (a: T.Vector3, b: T.Vector3, box: T.Box3, pad = 0): boolean => {
          const expanded = box.clone().expandByScalar(pad)
          const dir = b.clone().sub(a)
          const len = dir.length()
          if (len < 1e-6) return expanded.containsPoint(a)
          dir.multiplyScalar(1 / len)
          const ray = new T.Ray(a, dir)
          const hit = ray.intersectBox(expanded, new T.Vector3())
          return hit !== null && hit.distanceTo(a) <= len
        }

        const maxFrontRad = T.MathUtils.degToRad(spec.maxSteerDeg)
        const maxRearRad = T.MathUtils.degToRad(spec.rearSteerDeg)
        const drops = [
          { label: 'compression', frac: 0.0 },
          { label: 'ride', frac: 0.5 },
          { label: 'full droop', frac: 1.5 },
        ] as const
        const locks = [
          { label: 'straight', sign: 0 },
          { label: 'left lock', sign: 1 },
          { label: 'right lock', sign: -1 },
        ] as const

        const m = new T.Matrix4()
        const hub = new T.Vector3()
        const n = spec.wheels.length

        for (const d of drops) {
          for (const lk of locks) {
            const restY = spec.restHubY
            const bumpY = restY + spec.travel / 2
            const drop = spec.travel * d.frac
            skin.setSuspensionRestY(restY)

            for (let i = 0; i < n; i++) {
              const w = spec.wheels[i]
              const steer = w.front ? lk.sign * maxFrontRad : -lk.sign * maxRearRad * w.steerShare
              const z = -w.axle * spec.chassis.wheel.z
              const clampedY = Math.min(bumpY - drop, skin.maxHubY(i, z))
              hub.set(w.side * spec.chassis.wheel.x, clampedY, z)
              skin.setWheel(i, hub, steer, 0)

              const k = i * CYBER_ARMS_PER_WHEEL
              const s = i * CYBER_SHAFTS_PER_WHEEL
              const lowerFore = rodEnds((linkages.getArmMatrixAt(k + 0, m), m))
              const lowerAft = rodEnds((linkages.getArmMatrixAt(k + 1, m), m))
              const shockBar = rodEnds((linkages.getArmMatrixAt(k + 2, m), m))
              const upperFore = rodEnds((linkages.getArmMatrixAt(k + 3, m), m))
              const upperAft = rodEnds((linkages.getArmMatrixAt(k + 4, m), m))
              const cvShaft = rodEnds((linkages.getShaftMatrixAt(s + 0, m), m))
              const tieRod = rodEnds((linkages.getShaftMatrixAt(s + 2, m), m))
              const strut = rodEnds((linkages.getShockMatrixAt(i, m), m))
              const tag = `${name} ${d.label} ${lk.label} wheel ${i}`

              const links = [
                ['lowerFore', lowerFore],
                ['lowerAft', lowerAft],
                ['shockBar', shockBar],
                ['upperFore', upperFore],
                ['upperAft', upperAft],
                ['cvShaft', cvShaft],
                ['tieRod', tieRod],
                ['strut', strut],
              ] as const

              // Zero intersection with front aluminum bash skid, rear bash skid, or structural battery belly pan.
              for (const [partName, seg] of links) {
                expect(segmentHitsBox(seg.a, seg.b, zones.frontSkid), `${tag} ${partName} vs frontSkid`).toBe(false)
                expect(segmentHitsBox(seg.a, seg.b, zones.rearSkid), `${tag} ${partName} vs rearSkid`).toBe(false)
                expect(segmentHitsBox(seg.a, seg.b, zones.batteryPan), `${tag} ${partName} vs batteryPan`).toBe(false)
              }

              // Steering rack/RWS actuator & EDM sit cleanly below the recessed axle-bay ceiling (never buried inside the belly floor).
              const expected = cyberWheelLinkPoints(frame, w.side, hub, steer, restY)
              expect(expected.axle.lowerInY, `${tag} lowerInY below bay ceiling`).toBeLessThan(zones.bayCeilingY - 0.04)
              expect(expected.axle.diffY, `${tag} EDM below bay ceiling`).toBeLessThan(zones.bayCeilingY - 0.01)
              expect(expected.axle.rackY, `${tag} rack/RWS below bay ceiling`).toBeLessThan(zones.bayCeilingY - 0.015)

              // Upper shock/air-strut top-hat seats cleanly inside its engineered cast-aluminum upper shock tower
              // (zero rods poking into an unmounted empty black void, especially on Leviathan's tandem rear wells).
              const towerHit = zones.shockTowers.some(box => box.containsPoint(strut.b))
              expect(towerHit, `${tag} strut top-hat seats inside upper shock tower`).toBe(true)
              // Lower shock clevis seats directly onto the lower control-arm / H-arm clevis saddle midpoint.
              const saddleMid = shockBar.a.clone().add(shockBar.b).multiplyScalar(0.5)
              expect(strut.a.distanceTo(saddleMid), `${tag} lower shock clevis meets lower arm saddle`).toBeLessThan(TOL)

              // Live raycast against the assembled `cyber-lod0` body mesh on procedural variants
              // (Behemoth, Tracks, Leviathan 6x6) proves zero clipping through skid plates or belly pan:
              // - At full droop (floating/underwater), the full exposed link span clears every hull triangle.
              // - At ride & compression, everything outboard of the inner wheel-tub wall clears every hull triangle.
              if (id !== CYBER_CONFIG.standard) {
                const tubLimit = frame.wall + 0.02
                for (const [partName, seg] of [['lowerFore', lowerFore], ['lowerAft', lowerAft], ['cvShaft', cvShaft], ['tieRod', tieRod]] as const) {
                  let tStart = 0.12
                  if (d.label !== 'full droop') {
                    const ax = Math.abs(seg.a.x), bx = Math.abs(seg.b.x)
                    if (bx <= tubLimit) continue
                    if (ax < tubLimit) tStart = Math.max(tStart, (tubLimit - ax) / (bx - ax) + 0.02)
                  }
                  if (tStart >= 0.88) continue
                  const p0 = seg.a.clone().lerp(seg.b, tStart)
                  const p1 = seg.a.clone().lerp(seg.b, 0.90)
                  const dir = p1.clone().sub(p0)
                  const len = dir.length()
                  if (len < 1e-4) continue
                  const hits = new T.Raycaster(p0, dir.multiplyScalar(1 / len), 0, len).intersectObject(lod0, true)
                  expect(hits, `${tag} ${partName} raycast vs mounted cyber-lod0 body`).toHaveLength(0)
                }
              }
            }
          }
        }
      } finally {
        skin.dispose()
      }
    },
  )
})
