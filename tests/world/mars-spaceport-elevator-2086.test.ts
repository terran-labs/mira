import { describe, expect, it } from 'vitest'
import { Mesh, PerspectiveCamera, Scene, Vector3 } from 'three/webgpu'
import { createWorld, FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import type { WorldPerson } from '../../src/world/people'
import {
  buildSpaceportCausewayGeometry,
  CAUSEWAY_HALF_WIDTH,
  CAUSEWAY_MAX_GRADE,
  createSpaceportCauseway,
  planSpaceportCauseway,
} from '../../src/world/architecture/marsMetropolis/spaceportCauseway'
import { LEVIATHAN_MIN_HALF_WIDTH } from '../../src/world/architecture/grammar'
import { portCollision } from '../../src/world/spaceport/collision'
import {
  accessArmDeploy,
  ELEVATOR_BOTTOM_Y,
  ELEVATOR_MAX_ACCEL,
  HLS_ELEVATOR_OFFSET_Z,
  HLS_ELEVATOR_TOP_Y,
  qdArmDeploy,
} from '../../src/world/spaceport/elevator'
import {
  buildHlsCargoShip,
  HLS_BAY_FLOOR_Y,
  HLS_BAY_HEIGHT,
  HLS_RADIUS,
} from '../../src/world/spaceport/hlsCargoShip'
import { createSpaceport, groundedPortSite, makeSpaceport } from '../../src/world/spaceport/index'
import { canonical, towers } from '../../src/world/spaceport/site'
import {
  buildGroundedApronAndTanks,
  buildPort,
  CAA_DECK_Y,
  CAA_LENGTH,
} from '../../src/world/spaceport/tower'
import type { HeightSampler } from '../../src/world/terrain/sampler'

const slopedGround = {
  heightAt(x: number, z: number) {
    return 14 + 0.045 * x - 0.03 * z + 1.8 * Math.sin(x * 0.03) * Math.cos(z * 0.03)
  },
}

const canyonGround = {
  heightAt(x: number, z: number) {
    // Deep Martian gorge halfway between Citadel (0, 0) and Spaceport (0, -560).
    const gorge = -26 * Math.exp(-(((z + 280) / 85) ** 2))
    return 18 + gorge + 1.5 * Math.sin(x * 0.025)
  },
}

function minMeshY(mesh: Mesh): number {
  const pos = mesh.geometry.getAttribute('position')
  let minY = Infinity
  for (let i = 0; i < pos.count; i++) {
    const y = pos.getY(i)
    if (y < minY) minY = y
  }
  return minY
}

function triangleCount(mesh: Mesh): number {
  const index = mesh.geometry.getIndex()
  return index ? index.count / 3 : mesh.geometry.getAttribute('position').count / 3
}

describe('Mars Spaceport Grounding, Elevators, Retractable CAA & HLS Flank Lift (#2086)', () => {
  it('grounds launch mounts, blast apron, propellant farms & HLS apron on bedrock with zero floating slabs', () => {
    const site = groundedPortSite(
      { x: 120, z: -240 },
      0.35,
      2048,
      { x: 120, y: 12, z: 320 },
      140,
      slopedGround,
    )
    expect(site.grounded).toBe(true)
    expect(site.hls).toBeDefined()
    expect(site.propellantFarms).toHaveLength(2)

    // Datum sits firmly on local bedrock, never floating 120+ m in the sky.
    const centerGround = slopedGround.heightAt(site.origin.x, site.origin.z)
    expect(Math.abs(site.origin.y - centerGround)).toBeLessThan(6)

    // Local relative ground sampler around the grounded port origin.
    const localGround = (x: number, z: number) => {
      const w = canonical(site, { x, y: 0, z })
      return slopedGround.heightAt(w.x, w.z) - site.origin.y
    }

    // Verify lowest terrain across the full 78 m blast apron rim is strictly ABOVE the foundation skirts.
    let lowestLocalGround = 0
    for (let r = 0; r <= 78; r += 6) {
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2
        lowestLocalGround = Math.min(lowestLocalGround, localGround(Math.sin(a) * r, Math.cos(a) * r))
      }
    }
    expect(site.skirtBottom!).toBeLessThan(lowestLocalGround - 2)

    const apronMesh = buildGroundedApronAndTanks(site, localGround)
    expect(minMeshY(apronMesh)).toBeLessThan(lowestLocalGround - 2)
    apronMesh.geometry.dispose()

    for (const i of towers) {
      const mount = site.mounts[i]
      const mountGround = (u: number, v: number) => localGround(u + mount.x, v + mount.z) - mount.y
      const rig = buildPort('middle', mountGround, i ? 1 : -1)
      let lowestMountGround = 0
      for (const gx of [-18, -8, 0, 8, 18]) {
        for (const gz of [-24, -12, 0, 8]) {
          lowestMountGround = Math.min(lowestMountGround, mountGround(gx, gz))
        }
      }
      expect(minMeshY(rig.tower)).toBeLessThan(lowestMountGround - 2)
      rig.tower.geometry.dispose()
      rig.ship.geometry.dispose()
      for (const arm of rig.arms) arm.geometry.dispose()
    }

    const hlsVisuals = buildHlsCargoShip(site.hls!, localGround, 'middle')
    expect(minMeshY(hlsVisuals.hull)).toBeLessThan(lowestLocalGround - 2)
    hlsVisuals.dispose()
  })

  it('carries a dynamic vehicle smoothly up and down BOTH the Mechazilla Tower Elevator and the HLS Flank Winch Lift', async () => {
    await initPhysics()
    // Test under authentic Mars gravity (3.72 m/s²), where overly aggressive elevator acceleration would detach wheels!
    const marsGravity = 3.72
    expect(ELEVATOR_MAX_ACCEL).toBeLessThan(marsGravity * 0.5)

    const world = createWorld(marsGravity)
    const site = groundedPortSite(
      { x: 0, z: 0 },
      0.2,
      2048,
      { x: 0, y: 14, z: 540 },
      140,
      { heightAt: () => 14 },
    )
    const port = portCollision(world, site, false)
    const elevs = port.elevators!
    expect(elevs).not.toBeNull()
    expect(elevs.hlsElevator).not.toBeNull()

    try {
      const testCases = [
        { name: 'Mechazilla Tower 0 Elevator', ctrl: elevs.towerElevators[0], expectedTop: CAA_DECK_Y },
        { name: 'HLS Exterior Flank Winch Lift', ctrl: elevs.hlsElevator!, expectedTop: HLS_ELEVATOR_TOP_Y },
      ] as const

      for (const { ctrl, expectedTop } of testCases) {
        const startSnap = ctrl.snapshot()
        expect(startSnap.state).toBe('at_bottom')
        expect(startSnap.deckY).toBeCloseTo(ELEVATOR_BOTTOM_Y, 3)

        const deckWorld = canonical(site, { x: startSnap.localX, y: startSnap.deckY, z: startSnap.localZ })
        const riderHalfH = 0.65
        const body = world.createRigidBody(
          RAPIER.RigidBodyDesc.dynamic()
            .setTranslation(deckWorld.x, deckWorld.y + riderHalfH + 0.05, deckWorld.z)
            .lockRotations(),
        )
        world.createCollider(RAPIER.ColliderDesc.cuboid(1.1, riderHalfH, 1.8).setFriction(1.1), body)

        const riderOf = (): WorldPerson => {
          const t = body.translation()
          const v = body.linvel()
          return { id: 1, x: t.x, y: t.y - riderHalfH, z: t.z, vx: v.x, vy: v.y, vz: v.z, radius: 1.8 }
        }

        // Let the vehicle settle briefly and trigger automatic ascent after pausing >= 0.6 s on deck.
        let sawRising = false
        let maxPenetrationGap = 0
        for (let step = 0; step < 900; step++) {
          port.update(80, FIXED_DT, [riderOf()])
          world.step()
          const snap = ctrl.snapshot()
          const expectedDeckWorldY = site.origin.y + snap.deckY
          const bodyBottomY = body.translation().y - riderHalfH
          // Rider must never tunnel below the kinematic deck and must stay seated within a small contact envelope.
          expect(bodyBottomY).toBeGreaterThan(expectedDeckWorldY - 0.18)
          maxPenetrationGap = Math.max(maxPenetrationGap, Math.abs(bodyBottomY - expectedDeckWorldY))
          if (snap.state === 'rising') sawRising = true
          if (snap.state === 'at_top') break
        }
        expect(sawRising).toBe(true)
        expect(ctrl.snapshot().state).toBe('at_top')
        expect(ctrl.snapshot().deckY).toBeCloseTo(expectedTop, 2)
        expect(body.translation().y - riderHalfH).toBeCloseTo(site.origin.y + expectedTop, 1)
        expect(maxPenetrationGap).toBeLessThan(0.55)

        // Simulate player leaving the deck briefly (clearing arrivedWithRider) and driving back on to descend.
        for (let step = 0; step < 4; step++) {
          port.update(80, FIXED_DT, [])
          world.step()
        }
        let sawLowering = false
        for (let step = 0; step < 900; step++) {
          port.update(80, FIXED_DT, [riderOf()])
          world.step()
          const snap = ctrl.snapshot()
          const expectedDeckWorldY = site.origin.y + snap.deckY
          const bodyBottomY = body.translation().y - riderHalfH
          expect(bodyBottomY).toBeGreaterThan(expectedDeckWorldY - 0.18)
          if (snap.state === 'lowering') sawLowering = true
          if (snap.state === 'at_bottom') break
        }
        expect(sawLowering).toBe(true)
        expect(ctrl.snapshot().state).toBe('at_bottom')
        expect(body.translation().y - riderHalfH).toBeCloseTo(site.origin.y + ELEVATOR_BOTTOM_Y, 1)

        world.removeRigidBody(body)
      }

      // Verify walkable/drivable HLS upper cargo bay interior deck aligns flush with HLS_BAY_FLOOR_Y.
      const hls = site.hls!
      const bayCenter = canonical(site, { x: hls.x, y: HLS_BAY_FLOOR_Y + 1.5, z: hls.z + 1.0 })
      const bayHit = world.castRay(new RAPIER.Ray(bayCenter, { x: 0, y: -1, z: 0 }), 3, true)
      expect(bayHit).not.toBeNull()
      expect(bayHit!.timeOfImpact).toBeCloseTo(1.5, 2)
      const ceilHit = world.castRay(new RAPIER.Ray(bayCenter, { x: 0, y: 1, z: 0 }), 6, true)
      expect(ceilHit).not.toBeNull()
      expect(ceilHit!.timeOfImpact).toBeGreaterThan(HLS_BAY_HEIGHT - 2.0)
    } finally {
      port.dispose()
      expect(world.colliders.len()).toBe(0)
      expect(world.bodies.len()).toBe(0)
      world.free()
    }
  })

  it('seals the Crew/Cargo Access Swing Arm against Starship while parked and retracts cleanly before ignition', async () => {
    await initPhysics()
    const world = createWorld(9.81)
    const site = groundedPortSite(
      { x: 0, z: 0 },
      0,
      2048,
      { x: 0, y: 10, z: 540 },
      140,
      { heightAt: () => 10 },
    )
    const port = portCollision(world, site, false)
    const elevs = port.elevators!
    try {
      // Tower 0 catches at clock = 0, stands on OLM from age 17..300, ignition ramp at age = 294.
      expect(accessArmDeploy(10, 0)).toBe(0)
      expect(accessArmDeploy(31, 0)).toBeGreaterThan(0.2)
      expect(accessArmDeploy(80, 0)).toBe(1)
      expect(accessArmDeploy(288, 0)).toBeLessThan(0.8)
      expect(accessArmDeploy(293, 0)).toBe(0)
      expect(qdArmDeploy(80, 0)).toBe(1)
      expect(qdArmDeploy(298, 0)).toBe(0)

      // Deployed state (clock = 80): CAA tip seals cleanly against Starship boarding hatch at (+4.55, CAA_DECK_Y, 0).
      port.update(80, FIXED_DT, [])
      world.step()
      const deployed = elevs.accessArms[0].snapshot()
      expect(deployed.deploy).toBe(1)
      const tipX = deployed.hingeX + Math.sin(deployed.localAngle) * CAA_LENGTH
      const tipZ = deployed.hingeZ + Math.cos(deployed.localAngle) * CAA_LENGTH
      const hatchX = site.mounts[0].x + 4.55
      const hatchZ = site.mounts[0].z
      expect(Math.hypot(tipX - hatchX, tipZ - hatchZ)).toBeLessThan(0.35)

      // Verify solid drivable deck collider mid-bridge on the deployed CAA.
      const midX = deployed.hingeX + Math.sin(deployed.localAngle) * (CAA_LENGTH * 0.5)
      const midZ = deployed.hingeZ + Math.cos(deployed.localAngle) * (CAA_LENGTH * 0.5)
      const rayStart = canonical(site, { x: midX, y: CAA_DECK_Y + 1.2, z: midZ })
      const hit = world.castRay(new RAPIER.Ray(rayStart, { x: 0, y: -1, z: 0 }), 3, true)
      expect(hit).not.toBeNull()
      expect(hit!.timeOfImpact).toBeCloseTo(1.2, 2)

      // Retracted state before ignition (clock = 293): CAA swings cleanly away from the Starship hull.
      port.update(293, FIXED_DT, [])
      world.step()
      const stowed = elevs.accessArms[0].snapshot()
      expect(stowed.deploy).toBe(0)
      const stowTipX = stowed.hingeX + Math.sin(stowed.localAngle) * CAA_LENGTH
      const stowTipZ = stowed.hingeZ + Math.cos(stowed.localAngle) * CAA_LENGTH
      const distFromShipCenter = Math.hypot(stowTipX - site.mounts[0].x, stowTipZ - site.mounts[0].z)
      expect(distFromShipCenter).toBeGreaterThan(HLS_RADIUS + 8)
    } finally {
      port.dispose()
      expect(world.colliders.len()).toBe(0)
      expect(world.bodies.len()).toBe(0)
      world.free()
    }
  })

  it('builds a sweeping grounded Spaceport Causeway with bedrock piers and Launch-Viewing Terraces', async () => {
    await initPhysics()
    const world = createWorld(3.72)
    const scene = new Scene()
    const camera = new PerspectiveCamera(75, 16 / 9, 0.1, 2000)
    const town = { x: 0, y: canyonGround.heightAt(0, 0), z: 0 }
    const site = groundedPortSite(
      { x: 0, z: -560 },
      0,
      2048,
      { x: 0, y: town.y, z: 40 },
      140,
      canyonGround,
    )
    const plan = planSpaceportCauseway(town, site, canyonGround)!
    expect(plan).not.toBeNull()
    expect(CAUSEWAY_HALF_WIDTH).toBeGreaterThan(LEVIATHAN_MIN_HALF_WIDTH)
    expect(plan.terraceIndices.length).toBe(2)

    // Verify smooth drivable grades and zero terrain poke-through along the entire causeway.
    for (let i = 1; i < plan.stations.length; i++) {
      const a = plan.stations[i - 1], b = plan.stations[i]
      const horiz = Math.hypot(b.x - a.x, b.z - a.z)
      expect(Math.abs(b.y - a.y) / horiz).toBeLessThanOrEqual(CAUSEWAY_MAX_GRADE + 0.03)
      expect(b.y).toBeGreaterThanOrEqual(b.groundY)
    }
    // Endpoints touch down cleanly at Citadel perimeter and grounded Spaceport apron.
    const first = plan.stations[0], last = plan.stations[plan.stations.length - 1]
    expect(Math.abs(first.y - first.groundY)).toBeLessThan(0.5)
    expect(Math.abs(last.y - site.origin.y)).toBeLessThan(0.5)

    const built = buildSpaceportCausewayGeometry(plan, canyonGround)
    expect(built.pierCount).toBeGreaterThanOrEqual(4)
    expect(built.terraceCount).toBe(2)
    // Lowest pier footing extends strictly below the canyon floor.
    let canyonFloor = Infinity
    for (const s of plan.stations) canyonFloor = Math.min(canyonFloor, s.groundY)
    expect(plan.anchor.y + minMeshY(built.mesh)).toBeLessThan(canyonFloor - 2)
    built.mesh.geometry.dispose()

    const runtime = createSpaceportCauseway({ scene, camera, world }, canyonGround, town, site, false)!
    expect(runtime).not.toBeNull()
    try {
      world.step()
      // Mid-span deck & viewing terrace both cast solid drivable hits.
      const mid = plan.stations[Math.floor(plan.stations.length / 2)]
      const hitDeck = world.castRay(new RAPIER.Ray({ x: mid.x, y: mid.y + 1.5, z: mid.z }, { x: 0, y: -1, z: 0 }), 3, true)
      expect(hitDeck).not.toBeNull()
      expect(hitDeck!.timeOfImpact).toBeCloseTo(1.5, 2)

      for (let t = 0; t < plan.terraceIndices.length; t++) {
        const tStation = plan.stations[plan.terraceIndices[t]]
        const outSide = t % 2 === 0 ? 1 : -1
        const tx = tStation.x + tStation.rx * outSide * (CAUSEWAY_HALF_WIDTH + 6)
        const tz = tStation.z + tStation.rz * outSide * (CAUSEWAY_HALF_WIDTH + 6)
        const hitTerrace = world.castRay(new RAPIER.Ray({ x: tx, y: tStation.y + 1.5, z: tz }, { x: 0, y: -1, z: 0 }), 3, true)
        expect(hitTerrace).not.toBeNull()
        expect(hitTerrace!.timeOfImpact).toBeCloseTo(1.5, 2)

        // Confirm the viaduct guard rail opens cleanly on the terrace side so vehicles can drive straight onto both terraces.
        const entryRay = new RAPIER.Ray(
          { x: tStation.x, y: tStation.y + 0.35, z: tStation.z },
          { x: tStation.rx * outSide, y: 0, z: tStation.rz * outSide },
        )
        const blocked = world.castRay(entryRay, CAUSEWAY_HALF_WIDTH + 6, true)
        expect(blocked).toBeNull()
      }
    } finally {
      runtime.dispose()
      expect(world.colliders.len()).toBe(0)
      expect(scene.children).toHaveLength(0)
      world.free()
    }
  })

  it('grounds makeSpaceport on terrain bedrock even if plan.port.y is elevated, precompiles every mesh, and stays lean with zero dynamic lights', async () => {
    await initPhysics()
    const world = createWorld(3.72)
    const scene = new Scene()
    const camera = new PerspectiveCamera(75, 16 / 9, 0.1, 2000)
    // Intentionally pass an artificially floating y = 156 to prove makeSpaceport always anchors to bedrock.
    const portPos = { x: 0, y: 156, z: -560 }
    const townPos = { x: 0, y: 18, z: 0 }
    const ground = {
      data: { seed: 42, size: 2048 },
      heightAt: canyonGround.heightAt,
    } as unknown as HeightSampler

    const colonyPort = await makeSpaceport(
      {
        game: { camera, scene, world, worldInView: true } as unknown as Parameters<typeof makeSpaceport>[0]['game'],
        ground,
        plan: {
          town: townPos,
          port: portPos,
          solar: { x: 0, z: -420 },
          townPad: { x: 40, y: 18, z: 30 },
        },
        staged: false,
      },
      () => false,
    )
    expect(colonyPort).toBeDefined()
    try {
      camera.position.set(0, 42, -460)
      camera.lookAt(0, 28, -560)
      camera.updateMatrixWorld()
      colonyPort!.fixedUpdate(FIXED_DT)
      for (let i = 0; i < 4; i++) colonyPort!.draw(1)

      const arrivalGroup = scene.getObjectByName('Arrival towers')!
      expect(arrivalGroup).toBeDefined()
      // Anchored firmly on terrain (~18..19 m), NOT floating at launch.origin.y (156 m)!
      const expectedTerrainY = canyonGround.heightAt(portPos.x, portPos.z)
      expect(Math.abs(arrivalGroup.position.y - expectedTerrainY)).toBeLessThan(2.5)
      expect(arrivalGroup.position.y).toBeLessThan(30)

      // Zero dynamic Three.js lights added to scene.
      expect(scene.getObjectsByProperty('isLight', true)).toHaveLength(0)

      // Every visible mesh in the scene belongs to precompileMeshes() and uses valid finite indexed geometry.
      const prepared = new Set(colonyPort!.meshes())
      let visibleOpaqueDraws = 0
      let visibleOpaqueTris = 0
      scene.traverseVisible(o => {
        if (o instanceof Mesh) {
          expect(prepared.has(o)).toBe(true)
          if (!o.material.transparent) {
            visibleOpaqueDraws++
            visibleOpaqueTris += triangleCount(o)
          }
        }
      })
      console.log(`LANE5_METRICS visibleOpaqueDraws=${visibleOpaqueDraws} visibleOpaqueTris=${visibleOpaqueTris}`)
      expect(visibleOpaqueDraws).toBeGreaterThanOrEqual(12)
      expect(visibleOpaqueDraws).toBeLessThanOrEqual(24)
      expect(visibleOpaqueTris).toBeLessThan(120_000)

      // Verify HLS visuals and winch cables update cleanly alongside createSpaceport.
      const site = groundedPortSite(
        { x: 0, z: 0 },
        0,
        2048,
        { x: 0, y: 10, z: 600 },
        140,
        { heightAt: () => 10 },
      )
      const standalone = createSpaceport({ camera, scene, world }, site, 0, () => 0, () => 1, () => 80)
      expect(standalone.elevators?.hlsElevator).not.toBeNull()
      standalone.elevators!.hlsElevator!.trigger('top')
      for (let i = 0; i < 60; i++) standalone.fixedUpdate(FIXED_DT)
      expect(standalone.elevators!.hlsElevator!.snapshot().deckY).toBeGreaterThan(ELEVATOR_BOTTOM_Y + 0.5)
      expect(HLS_ELEVATOR_OFFSET_Z).toBeGreaterThan(HLS_RADIUS)
      standalone.dispose()
    } finally {
      colonyPort!.dispose()
      expect(world.colliders.len()).toBe(0)
      expect(world.bodies.len()).toBe(0)
      expect(scene.children).toHaveLength(0)
      world.free()
    }
  })

  it('keeps non-grounded createSpaceport clean and avoids touching legacy behaviour', async () => {
    await initPhysics()
    const world = createWorld(0)
    const scene = new Scene()
    const camera = new PerspectiveCamera(75, 16 / 9, 0.1, 2000)
    const origin = new Vector3(0, 10, 0)
    const site = groundedPortSite({ x: origin.x, z: origin.z }, 0, 2048, { x: 0, y: 10, z: 600 }, 140, { heightAt: () => 10 })
    const port = createSpaceport({ camera, scene, world }, site, 0, () => 0, () => 1, () => 80)
    try {
      expect(port.elevators).not.toBeNull()
      expect(port.elevators!.towerElevators).toHaveLength(2)
      expect(port.elevators!.accessArms).toHaveLength(2)
      expect(port.elevators!.hlsElevator).not.toBeNull()
    } finally {
      port.dispose()
      expect(world.colliders.len()).toBe(0)
      expect(world.bodies.len()).toBe(0)
      world.free()
    }
  })
})
