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
})
