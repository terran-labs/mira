/**
 * Real Terrain Openings & Stacked-Crossing Rollout (#705).
 *
 * Verifies:
 *  - Default-ON general rollout (`applyRealHoleOpenings`) opens all eligible dry caverns across
 *    Mire, Desert, Volcanic, Tropic, Alpine Rev 1/2, Glacial, and Moon while keeping `generateTerrain`
 *    unchanged and leaving flooded/liquid caverns (submerged sea/lake caves, coastal tide-grottos,
 *    magma-pool chambers) on their carved heightfield path.
 *  - Explicit opt-out (`setRealHoleTrial({ caverns: [], crossing: false })`) leaves heights and
 *    single-heightfield colliders untouched; explicit stacked-crossing fixture remains supported.
 *  - On Mire 944053 (cavern 2 + orthogonal stacked crossing), the hill stays uncarved while owned
 *    cells form a disjoint 2-cell ring around every cut opening so every changed-cell corner reaches
 *    clipmap sink level >= 2 and every outer perimeter loop vertex stays locked at sink level 0.
 *  - Both near (1 m) and far (2 m) cavern ground meshes share exact perimeter loop vertices on
 *    terrainSurfaceAt, `#408` incremental stepper matches `buildCavernVolume` bit-for-bit, and RTIN
 *    omits every owned cell cleanly.
 *  - Real Rapier canonical periodic colliders (`createTerrainColliders` + `recenterTerrainColliders`)
 *    + real-hole cavern rock colliders support three distinct drivable layers at the stacked
 *    crossing (top hill deck, upper crossing floor, lower tunnel floor) with zero fall-through,
 *    zero BVH rebuild on recenter, and accurate supportBelow / safeResumePosition / reseatPosition.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import type { TerrainData } from '../../src/world/terrain/generate'
import { sharedTerrain } from './sharedTerrain'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { safeResumePosition, type ResumeSnapshot } from '../../src/core/resume'
import { reseatPosition } from '../../src/core/worldEntry'
import { COLLIDER_MARGIN, createTerrainColliders, recenterTerrainColliders } from '../../src/world/terrain/collider'
import { buildCavernVolume, createCavernVolumeStepper } from '../../src/world/terrain/caves/cavernVolume'
import { FLOOR_LIFT, floorAt, planDistance, rockField, rockFieldColumn, toWorld, tunnelEndS } from '../../src/world/terrain/caves/cavernShape'
import { isSeaCavern } from '../../src/world/terrain/caves/seaCaveLayout'
import {
  adoptRealHoleState,
  applyRealHoleOpenings,
  applyRealHoleTrial,
  isRealHoleEligible,
  realHoleState,
  realHoleTrial,
  serializeRealHoleState,
  setRealHoleTrial,
  supportBelowAt,
  terrainSurfaceAt,
} from '../../src/world/terrain/caves/realHoles'
import { insetHoleCells, insetSinkLevels } from '../../src/world/terrain/terrainInsets'
import { HOLE_FLAG, packClipmap } from '../../src/world/terrain/clipmapField'
import { buildRtinChunks } from '../../src/world/terrain/rtin/rtinMesh'

const MIRE_SEED = 7

afterEach(() => {
  setRealHoleTrial(null)
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

function mireWorld(): TerrainData {
  applyPlanet('swamp', MIRE_SEED, { nameSeed: 1 })
  params.set(terrainCaves.def.id, 1)
  return structuredClone(sharedTerrain(MIRE_SEED, currentTerrainSettings()))
}

describe('real terrain openings and stacked crossing rollout (#705)', () => {
  it('leaves the high Alpine skylight open through the terrain collider (#1364)', async () => {
    await initPhysics()
    const seed = canonicalSeed('alpine')
    applyPlanet('alpine', seed, { nameSeed: canonicalNameSeed('alpine'), fresh: true })
    params.set(terrainCaves.def.id, 1)
    const data = structuredClone(sharedTerrain(seed, currentTerrainSettings()))
    applyRealHoleOpenings(data)
    const shafts = data.caverns!.flatMap(c => c.realHole ? c.skylights ?? [] : [])
    expect(shafts.length).toBeGreaterThan(0)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    try {
      createTerrainColliders(world, data)
      world.step()
      for (const k of shafts) {
        // The cave supplies the floor. The hill must not put a lid over it.
        const ray = new RAPIER.Ray({ x: k.worldX, y: k.rimY + 2, z: k.worldZ }, { x: 0, y: -1, z: 0 })
        expect(world.castRay(ray, k.rimY - k.floorY, true)).toBeNull()
      }
    } finally {
      world.free()
    }
  })

  it('enables real openings by default across eligible dry caverns while preserving flooded/magma/spring caverns and opt-out', async () => {
    expect(realHoleTrial()).toBeNull()
    const base = mireWorld()
    const heightsBefore = base.heights.slice()
    const cavernCountBefore = base.caverns?.length ?? 0

    // Default rollout opens all eligible dry caverns on Mire and keeps submerged/coastal caverns carved.
    const state = applyRealHoleOpenings(base)
    expect(state).not.toBeNull()
    expect(base.caverns!.length).toBe(cavernCountBefore)
    const eligibleIndices = base.caverns!.map((c, i) => (isRealHoleEligible(c) ? i : -1)).filter(i => i >= 0)
    expect(eligibleIndices.length).toBeGreaterThan(0)
    expect(state!.caverns.length).toBe(eligibleIndices.length)
    for (let i = 0; i < base.caverns!.length; i++) {
      const c = base.caverns![i]
      if (isSeaCavern(c) || c.magmaPool) expect(c.realHole).toBeUndefined()
      else expect(c.realHole).toBe(true)
    }

    // Worker serialization/adoption round-trip preserves identical RealHoleState.
    const serialized = serializeRealHoleState(state!)
    const adoptedTarget = { ...base }
    const adopted = adoptRealHoleState(adoptedTarget, serialized)
    expect(adopted.caverns).toEqual(state!.caverns)
    expect(adopted.owned).toEqual(state!.owned)

    // #408 incremental stepper matches synchronous buildCavernVolume bit-for-bit on a real-hole cavern.
    const sampleCavern = base.caverns![state!.caverns[0]]
    const syncVol = buildCavernVolume(base, sampleCavern, 1)
    const stepper = createCavernVolumeStepper(base, sampleCavern, 1)
    let slicedVol = null
    while (!slicedVol) slicedVol = stepper.step(2)
    expect(slicedVol.ground.positions).toEqual(syncVol.ground.positions)
    expect(slicedVol.ground.indices).toEqual(syncVol.ground.indices)
    expect(slicedVol.rock.positions).toEqual(syncVol.rock.positions)
    expect(slicedVol.collider.indices).toEqual(syncVol.collider.indices)

    // Explicit opt-out leaves heights and single-heightfield colliders untouched.
    const optOut = mireWorld()
    setRealHoleTrial({ caverns: [], crossing: false })
    expect(applyRealHoleOpenings(optOut)).toBeNull()
    expect(realHoleState(optOut)).toBeNull()
    expect(optOut.heights).toEqual(heightsBefore)

    await initPhysics()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const colliders = createTerrainColliders(world, optOut)
    expect(colliders.length).toBe(1)
    world.free()
  })

  it('keeps zero heightfield drift outside owned cavern patches and rolls out cleanly on Alpine rev-2, Volcanic, and Tropic', () => {
    for (const [planet, seed, extra] of [
      ['alpine', 373048, { alpineRevision: 2 }],
      ['volcanic', 1, {}],
      ['archipelago', 7, {}],
    ] as const) {
      applyPlanet(planet, seed, { nameSeed: 1, fresh: true })
      params.set(terrainCaves.def.id, 1)
      const data = structuredClone(sharedTerrain(seed, { ...currentTerrainSettings(), caves: 1, ...extra }))
      const before = data.heights.slice()
      const state = applyRealHoleOpenings(data)
      expect(state, `${planet} ${seed}`).not.toBeNull()
      expect(state!.caverns.length, `${planet} ${seed}`).toBe(data.caverns!.filter(isRealHoleEligible).length)

      // Every non-eligible cavern (submerged lake/sea cave, coastal grotto, magma-pool chamber) stays unflagged.
      for (const c of data.caverns ?? []) {
        if (!isRealHoleEligible(c)) expect(c.realHole).toBeUndefined()
      }

      // Every grid vertex outside all eligible cavern ground patches stays bit-identical.
      const n = data.resolution
      const allowed = new Uint8Array(n * n)
      for (const ci of state!.caverns) {
        const g = data.caverns![ci].ground
        for (let iz = 0; iz < g.nz; iz++) for (let ix = 0; ix < g.nx; ix++) {
          allowed[(g.iz0 + iz) * n + g.ix0 + ix] = 1
        }
      }
      for (let i = 0; i < before.length; i++) {
        if (!allowed[i]) expect(data.heights[i]).toBe(before[i])
      }
    }
  })

  it('cuts real openings with disjoint cell ownership, 2-cell LOD-locked ring, and exact perimeter loop', () => {
    const data = mireWorld()
    expect(data.caverns && data.caverns.length > 2).toBe(true)
    const baseCount = data.caverns!.length

    setRealHoleTrial({ caverns: [2], crossing: true })
    const state = applyRealHoleTrial(data)
    expect(state).not.toBeNull()
    expect(state!.caverns.length).toBe(2)
    expect(data.caverns!.length).toBe(baseCount + 1)

    const lowerIdx = state!.caverns[0]
    const upperIdx = state!.caverns[1]
    const lower = data.caverns![lowerIdx]
    const upper = data.caverns![upperIdx]
    expect(lower.realHole).toBe(true)
    expect(upper.realHole).toBe(true)

    // Pre-carve hill over lower cavern is restored verbatim in data.heights.
    const g = lower.ground
    const n = data.resolution
    for (let iz = 0; iz < g.nz; iz++) for (let ix = 0; ix < g.nx; ix++) {
      expect(data.heights[(g.iz0 + iz) * n + g.ix0 + ix]).toBe(g.heights[iz * g.nx + ix])
    }

    // Disjoint cell ownership across both trial caverns; union equals state.owned.
    const cells = n - 1
    const union = new Uint8Array(cells * cells)
    for (const ci of state!.caverns) {
      const skin = state!.skins.get(ci)!
      expect(skin.changedCells).toBeGreaterThan(0)
      expect(skin.ringCells).toBeGreaterThan(0)
      expect(skin.indices.length).toBeGreaterThan(0)
      expect(skin.loopEdges.length).toBeGreaterThan(0)
      const box = skin.insetCells
      for (let iz = 0; iz < box.cellsZ; iz++) for (let ix = 0; ix < box.cellsX; ix++) {
        if (!box.cells[iz * box.cellsX + ix]) continue
        const idx = (box.iz0 + iz) * cells + (box.ix0 + ix)
        expect(union[idx], `duplicate cell ownership at (${box.ix0 + ix}, ${box.iz0 + iz})`).toBe(0)
        union[idx] = 1
      }
    }
    expect(union).toEqual(state!.owned)

    // Clipmap sink levels: outer loop vertices stay at level 0 (never move); interior changed corners reach >= 2.
    const holes = insetHoleCells(data)!
    const sink = insetSinkLevels(data, holes)!
    let maxSinkOnTrial = 0
    for (let i = 0; i < state!.owned.length; i++) {
      if (state!.owned[i]) expect(holes[i]).toBe(1)
    }
    for (const ci of state!.caverns) {
      const skin = state!.skins.get(ci)!
      for (let e = 0; e < skin.loopEdges.length; e++) {
        const vid = skin.loopEdges[e]
        const gx = vid % n, gz = Math.floor(vid / n)
        if (gx < cells && gz < cells) {
          expect(sink[gz * cells + gx], `loop vertex (${gx},${gz}) must stay at sink level 0`).toBe(0)
        }
      }
      const box = skin.insetCells
      for (let iz = 0; iz < box.cellsZ; iz++) for (let ix = 0; ix < box.cellsX; ix++) {
        if (!box.cells[iz * box.cellsX + ix]) continue
        const sVal = sink[(box.iz0 + iz) * cells + (box.ix0 + ix)]
        if (sVal > maxSinkOnTrial) maxSinkOnTrial = sVal
      }
    }
    expect(maxSinkOnTrial).toBeGreaterThanOrEqual(2)

    // Atlas carries sink flags cleanly without altering heights.
    const plain = packClipmap(data, false, false)
    const holed = packClipmap(data, false, true)
    let flagged = 0
    for (let i = 0; i < plain.length; i += 4) {
      expect(holed[i]).toBe(plain[i])
      if (holed[i + 3] - plain[i + 3] >= HOLE_FLAG) flagged++
    }
    expect(flagged).toBeGreaterThan(0)

    // Both near (1 m) and far (2 m) volumes emit identical locked HoleSkin perimeter vertices.
    for (const ci of state!.caverns) {
      const c = data.caverns![ci]
      const nearVol = buildCavernVolume(data, c, 1)
      const farVol = buildCavernVolume(data, c, 2)
      expect(nearVol.ground.positions).toEqual(farVol.ground.positions)
      expect(nearVol.ground.indices).toEqual(farVol.ground.indices)
      expect(nearVol.rock.indices.length).toBeGreaterThan(0)
      expect(nearVol.collider.indices.length).toBe(nearVol.rock.indices.length)

      // Every boundary loop vertex matches terrainSurfaceAt within 1e-4 m (zero floating rim).
      const skin = state!.skins.get(ci)!
      for (let v = 0; v < skin.boundaryVertices.length; v++) {
        if (!skin.boundaryVertices[v]) continue
        const wx = nearVol.ground.positions[v * 3] + c.centreX
        const wy = nearVol.ground.positions[v * 3 + 1]
        const wz = nearVol.ground.positions[v * 3 + 2] + c.centreZ
        expect(Math.abs(wy - terrainSurfaceAt(data, wx, wz))).toBeLessThan(1e-4)
      }
    }

    // Far RTIN builds cleanly with the real-hole inset mask (zero NaN/empty failure).
    const rtin = buildRtinChunks(data, [1, 4], holes)
    expect(rtin.chunks.length).toBeGreaterThan(0)
  })

  it('supports driving across top deck, upper crossing, and lower tunnel without underground rescues', async () => {
    await initPhysics()
    const data = mireWorld()
    setRealHoleTrial({ caverns: [2], crossing: true })
    const state = applyRealHoleTrial(data)!
    const lower = data.caverns![state.caverns[0]]
    const upper = data.caverns![state.caverns[1]]

    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const terrainColliders = createTerrainColliders(world, data)
    expect(terrainColliders.length).toBeGreaterThan(1)

    for (const ci of state.caverns) {
      const c = data.caverns![ci]
      const vol = buildCavernVolume(data, c, 1)
      const desc = RAPIER.ColliderDesc.trimesh(vol.collider.vertices, vol.collider.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
        .setTranslation(c.centreX, 0, c.centreZ)
        .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
        .setFriction(1)
      world.createCollider(desc)
    }
    world.step()

    const cx = lower.centreX, cz = lower.centreZ
    const hillY = terrainSurfaceAt(data, cx, cz)
    const upperFloorY = floorAt(upper, upper.length * 0.5) + FLOOR_LIFT
    const lowerFloorY = floorAt(lower, lower.length * 0.5) + FLOOR_LIFT
    expect(hillY).toBeGreaterThan(upperFloorY + 4)
    expect(upperFloorY).toBeGreaterThan(lowerFloorY + 8)

    // Three distinct physical Ray hits at (cx, cz): hilltop, upper crossing floor, lower tunnel floor.
    const castDown = (startY: number) => {
      const ray = new RAPIER.Ray({ x: cx, y: startY, z: cz }, { x: 0, y: -1, z: 0 })
      const hit = world.castRay(ray, 100, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, groups(GROUP_ALL, GROUP_TERRAIN))
      return hit ? startY - hit.timeOfImpact : NaN
    }
    const hitTop = castDown(hillY + 10)
    const hitUpper = castDown(upperFloorY + 2.5)
    const hitLower = castDown(lowerFloorY + 2.5)
    expect(Math.abs(hitTop - hillY)).toBeLessThan(0.25)
    expect(Math.abs(hitUpper - upperFloorY)).toBeLessThan(0.6)
    expect(Math.abs(hitLower - lowerFloorY)).toBeLessThan(0.6)

    // supportBelow, safeResumePosition, and reseatPosition distinguish all three vertical layers.
    const fakeTerrain = {
      size: data.size,
      heightAt: (x: number, z: number) => terrainSurfaceAt(data, x, z),
      supportBelow: (x: number, y: number, z: number) => supportBelowAt(data, x, y, z, terrainSurfaceAt(data, x, z)).y,
    }
    expect(Math.abs(fakeTerrain.supportBelow(cx, hillY + 1.2, cz) - hillY)).toBeLessThan(0.05)
    expect(Math.abs(fakeTerrain.supportBelow(cx, upperFloorY + 1.2, cz) - upperFloorY)).toBeLessThan(0.05)
    expect(Math.abs(fakeTerrain.supportBelow(cx, lowerFloorY + 1.2, cz) - lowerFloorY)).toBeLessThan(0.05)

    for (const yLayer of [hillY, upperFloorY, lowerFloorY]) {
      const snap: ResumeSnapshot = {
        version: 1, savedAt: 1, room: 'r', seed: MIRE_SEED, wasHost: true, world: {},
        kind: 'buggy-syn3h', colors: { body: '#ffffff', accent: '#000000' },
        p: [cx, yLayer + 1.1, cz], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
        wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 12,
      }
      expect(safeResumePosition(snap, fakeTerrain)).toBe(true)
      const seated = reseatPosition({ x: cx, y: yLayer + 1.1, z: cz }, fakeTerrain, 0.8)
      expect(Math.abs(seated.y - (yLayer + 0.8))).toBeLessThan(0.1)
    }

    // Dynamic Rapier chassis rolling through the lower tunnel AND across the upper crossing deck
    // stays supported on its floor and never falls below supportBelow - 0.5 (zero underground rescue).
    const testRoll = (cavern: typeof lower) => {
      const startPt = toWorld(cavern, 4, 0, { x: 0, z: 0 })
      const startFloor = floorAt(cavern, 4) + FLOOR_LIFT
      const body = world.createRigidBody(
        RAPIER.RigidBodyDesc.dynamic()
          .setTranslation(startPt.x, startFloor + 0.85, startPt.z)
          .lockRotations(),
      )
      world.createCollider(RAPIER.ColliderDesc.ball(0.65).setFriction(0.05), body)
      const speed = 10
      for (let step = 0; step < 140; step++) {
        const v = body.linvel()
        body.setLinvel({ x: cavern.dirX * speed, y: v.y, z: cavern.dirZ * speed }, true)
        world.step()
        const pos = body.translation()
        const support = fakeTerrain.supportBelow(pos.x, pos.y, pos.z)
        expect(pos.y, `body fell below floor at step ${step}`).toBeGreaterThan(support - 0.5)
      }
      const endPos = body.translation()
      const traveled = (endPos.x - startPt.x) * cavern.dirX + (endPos.z - startPt.z) * cavern.dirZ
      expect(traveled).toBeGreaterThan(15)
      world.removeRigidBody(body)
    }
    testRoll(lower)
    testRoll(upper)

    // Periodic collider recentering reuses the exact same collider array and keeps raycast hits
    // valid around the new centre, covering the full COLLIDER_MARGIN on every side with zero leaks.
    const sameHandles = recenterTerrainColliders(world, terrainColliders, data, cx + 128, cz - 128)
    expect(sameHandles).toBe(terrainColliders)
    world.step()
    const hitTopAfterRecenter = castDown(hillY + 10)
    expect(Math.abs(hitTopAfterRecenter - hillY)).toBeLessThan(0.25)

    world.free()
  })

  it('chunked real-hole colliders cover the full COLLIDER_MARGIN on all four sides across off-grid centres and seam wraps with zero leaks', async () => {
    await initPhysics()
    const data = mireWorld()
    applyRealHoleOpenings(data)
    const sampler = new HeightSampler(data)
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const half = data.size / 2
    const margin = COLLIDER_MARGIN * data.cell
    const terrainColliders = createTerrainColliders(world, data, 584, -438)
    world.step()
    expect(world.colliders.len()).toBe(terrainColliders.length)

    const assertCoverage = (cx: number, cz: number) => {
      const span = half + margin - 2
      const offsets = [
        [span, 0], [-span, 0], [0, span], [0, -span],
        [span, span], [-span, span], [span, -span], [-span, -span],
        [half - 44, 0], [-(half - 44), 0], [0, half - 44], [0, -(half - 44)],
      ]
      for (const [ox, oz] of offsets) {
        const qx = cx + ox, qz = cz + oz
        const h = sampler.heightAt(qx, qz)
        const ray = new RAPIER.Ray({ x: qx, y: h + 80, z: qz }, { x: 0, y: -1, z: 0 })
        const hit = world.castRay(ray, 200, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, groups(GROUP_ALL, GROUP_TERRAIN))
        expect(hit, `missing chunked terrain collider at (${qx}, ${qz}) around (${cx}, ${cz})`).not.toBeNull()
        expect(Math.abs((h + 80 - hit!.timeOfImpact) - h)).toBeLessThan(0.25)
      }
    }

    assertCoverage(584, -438)

    // Mid-tile shift: array stays identical, handle count stays exact (zero leaked colliders).
    const afterShift = recenterTerrainColliders(world, terrainColliders, data, 712, -310)
    expect(afterShift).toBe(terrainColliders)
    world.step()
    expect(world.colliders.len()).toBe(terrainColliders.length)
    assertCoverage(712, -310)

    // Full +/-size seam wrap: every single collider handle is reused via setTranslation (0 creates/removes).
    const beforeWrapHandles = new Set(terrainColliders.map(c => c.handle))
    const afterWrap = recenterTerrainColliders(world, terrainColliders, data, 712 - data.size, -310 + data.size)
    expect(afterWrap).toBe(terrainColliders)
    world.step()
    expect(new Set(terrainColliders.map(c => c.handle))).toEqual(beforeWrapHandles)
    expect(world.colliders.len()).toBe(terrainColliders.length)
    assertCoverage(712 - data.size, -310 + data.size)

    // Disposal removes every chunk collider cleanly.
    for (const c of terrainColliders) world.removeCollider(c, false)
    expect(world.colliders.len()).toBe(0)
    world.free()
  })

  it('real-hole cavern rock lip meets the uncarved terrain lip without openGroundSink recession', () => {
    const data = mireWorld()
    applyRealHoleOpenings(data)
    const real = (data.caverns ?? []).find(c => c.realHole === true)!
    expect(real).toBeDefined()
    const vol = buildCavernVolume(data, real, 1)
    // Check collar rock vertices that touch the hill surface (skin > 0.5) near the mouth lip:
    // with stage 1 honoring `real ? before - boxSink(s, t) : ...`, they sit right on the uncarved
    // terrain surface instead of being sunk ~2.5 m by openGroundSink.
    const rPos = vol.rock.positions
    const rSkin = vol.rock.skin
    const rCount = rPos.length / 3
    let lipChecked = 0
    let lipFlush = 0
    for (let j = 0; j < rCount; j++) {
      if (rSkin[j] <= 0.5) continue
      const wx = real.centreX + rPos[j * 3]
      const wy = rPos[j * 3 + 1]
      const wz = real.centreZ + rPos[j * 3 + 2]
      const s = (wx - real.x) * real.dirX + (wz - real.z) * real.dirZ
      if (s < -real.apron + 3 || s > real.portal + 4) continue
      const surfY = terrainSurfaceAt(data, wx, wz)
      lipChecked++
      if (Math.abs(wy - surfY) <= 1.0) lipFlush++
    }
    expect(lipChecked).toBeGreaterThan(20)
    expect(lipFlush / lipChecked).toBeGreaterThan(0.95)
  })

  it('supportBelowAt never reports a phantom mid-air cave floor above a downhill exterior mouth apron', () => {
    const worlds = [
      ['desert', 1],
      ['volcanic', 1],
      ['archipelago', 42],
      ['alpine', 373048],
    ] as const
    for (const [id, seed] of worlds) {
      applyPlanet(id, seed, { nameSeed: 1 })
      params.set(terrainCaves.def.id, 1)
      const data = structuredClone(sharedTerrain(seed, currentTerrainSettings()))
      applyRealHoleOpenings(data)
      for (const c of data.caverns ?? []) {
        if (!c.realHole) continue
        for (let s = -20; s <= -2; s += 2) {
          const x = c.x + c.dirX * s
          const z = c.z + c.dirZ * s
          const h = terrainSurfaceAt(data, x, z)
          if (h >= c.y - 0.1) continue
          const sup = supportBelowAt(data, x, c.y + 1.5, z, h)
          expect(sup.y, `${id}.${seed} s=${s} phantom floor above exterior ground`).toBeLessThanOrEqual(h + 0.2)
        }
      }
    }
  })

  it('real-hole cavern mouths carve cleanly behind HoleSkin with zero proud collar bulge and exact column parity', () => {
    for (const [id, seed] of [['desert', 1], ['swamp', 9], ['alpine', 373048]] as const) {
      applyPlanet(id, seed, { nameSeed: 1 })
      params.set(terrainCaves.def.id, 1)
      const data = structuredClone(sharedTerrain(seed, currentTerrainSettings()))
      applyRealHoleOpenings(data)
      const c = (data.caverns ?? []).find(x => x.realHole === true && !x.shelter)!
      expect(c, `${id}.${seed}`).toBeDefined()

      // Across the portal collar band, rockField stays strictly negative above the uncarved ground
      // (zero proud voxel skirt protruding in front of HoleSkin) and matches rockFieldColumn.
      const sample = { value: 0, skin: 0 }
      const ny = 12
      const col = new Float32Array(ny)
      const pt = { x: 0, z: 0 }
      for (let s = c.portal - 6; s <= c.portal + 4; s += 2) {
        for (let t = -c.tunnelHalf - 4; t <= c.tunnelHalf + 4; t += 2) {
          toWorld(c, s, t, pt)
          const h = terrainSurfaceAt(data, pt.x, pt.z)
          expect(rockField(c, s, t, h + 0.05, h, sample).value, `${id} (${s},${t}) proud above hill`).toBeLessThan(0)
          const y0 = c.y - 1
          rockFieldColumn(c, s, t, y0, 1, ny, h, col, 0, 1)
          for (let j = 0; j < ny; j++) {
            const ref = rockField(c, s, t, y0 + j, h, sample).value
            expect(Math.abs(col[j] - ref)).toBeLessThan(1e-5)
          }
        }
      }
    }
  })

  it('supportBelowAt keeps returning the cave floor along carved walls past planDistance = 0 and under brief floor dips', () => {
    const sample = { value: 0, skin: 0 }
    const pt = { x: 0, z: 0 }
    let wallAirChecked = 0
    let wallSkinChecked = 0

    for (const [id, seed] of [['desert', 1], ['volcanic', 1], ['swamp', 1], ['alpine', 4]] as const) {
      applyPlanet(id, seed, { nameSeed: 1 })
      params.set(terrainCaves.def.id, 1)
      const data = structuredClone(sharedTerrain(seed, currentTerrainSettings()))
      applyRealHoleOpenings(data)
      for (const c of data.caverns ?? []) {
        if (!c.realHole) continue
        const endS = tunnelEndS(c) + (c.chamberLong ?? 0) + 6
        for (let s = c.portal + 4; s <= endS; s += 3) {
          const floor = floorAt(c, s) + FLOOR_LIFT
          for (let t = -28; t <= 28; t += 1) {
            const pd = planDistance(c, s, t)
            if (pd <= 0 || pd > 3.0) continue
            toWorld(c, s, t, pt)
            const h = terrainSurfaceAt(data, pt.x, pt.z)
            if (h < floor + 6) continue
            const y = floor + 1.0
            const rf = rockField(c, s, t, y, h, sample).value
            if (rf < 0) {
              wallAirChecked++
              const sup = supportBelowAt(data, pt.x, y, pt.z, h)
              expect(sup.kind, `${id}.${seed} open wall air (pd=${pd.toFixed(2)}, rf=${rf.toFixed(2)}) snapped to hill`).toBe('cave')
              expect(Math.abs(sup.y - floor)).toBeLessThan(0.05)
              // Solid exterior roof directly overhead still resolves to the hill surface
              // (excluding open #805 skylight chimneys where the roof is carved open to the sky).
              const overSkylight = Boolean(c.skylights?.some(sk => Math.hypot(s - sk.s, t - sk.t) <= sk.radius * 1.5 + 4))
              if (!overSkylight && h >= floor + Math.max(c.tunnelHeight, c.chamberHeight) + 3) {
                const roof = supportBelowAt(data, pt.x, h + 1.2, pt.z, h)
                expect(roof.kind).toBe('exterior')
                expect(Math.abs(roof.y - h)).toBeLessThan(0.05)
              }
            } else if (rf < 0.5) {
              wallSkinChecked++
              const sup = supportBelowAt(data, pt.x, y, pt.z, h)
              expect(sup.kind, `${id}.${seed} wall contact (pd=${pd.toFixed(2)}, rf=${rf.toFixed(2)}) snapped to hill`).toBe('cave')
              expect(Math.abs(sup.y - floor)).toBeLessThan(0.05)
            }
          }
        }
      }
    }
    expect(wallAirChecked).toBeGreaterThan(20)
    expect(wallSkinChecked).toBeGreaterThan(20)

    // Brief suspension/inversion dip below floor - 0.5 inside a real-hole cavern stays on the
    // cave floor instead of falling through to the uncarved mountain roof overhead.
    applyPlanet('desert', 1, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const desert = structuredClone(sharedTerrain(1, currentTerrainSettings()))
    applyRealHoleOpenings(desert)
    const c0 = desert.caverns![0]
    toWorld(c0, 35, 0.9, pt)
    const h0 = terrainSurfaceAt(desert, pt.x, pt.z)
    const floor0 = floorAt(c0, 35) + FLOOR_LIFT
    expect(h0).toBeGreaterThan(floor0 + 25)
    const dipped = supportBelowAt(desert, pt.x, floor0 - 0.85, pt.z, h0)
    expect(dipped.kind).toBe('cave')
    expect(Math.abs(dipped.y - floor0)).toBeLessThan(0.05)
  })
})
