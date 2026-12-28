import { afterEach, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { DISTURBANCE_LASER, disturbanceListeners, emitDisturbance } from '../../src/world/disturbance'
import { setWorldPeople, setWorldVehicles } from '../../src/world/people'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { usesAirVolume } from '../../src/world/weather/fog'
import {
  createAlpineFauna,
  createWorldFauna,
  hasWorldFaunaRecipe,
  type BeaverLodgeAnchor,
  type FreshwaterHabitatAnchors,
  type SunkenLogAnchor,
} from '../../src/world/creatures/worldFauna'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCULPT, type SculptStamp } from '../../src/world/terrain/sculpt'
import { freshwaterLakesOf } from '../../src/world/terrain/forestLayout'
import { buildLakeFloorLayout } from '../../src/world/terrain/LakeFloorScenery'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { forEachWildlifeMark } from '../../src/world/wildlifeMarks'
import { forEachWildlife, forEachWildlifeNear } from '../../src/world/wildlifeRegistry'
import { multiLakeFaunaFrame } from '../../src/world/creatures/worldFauna/species'
import {
  evaluateBeaverLodgePose,
  evaluateDivingLoonPose,
  evaluatePondTurtlePose,
  evaluateRiverOtterPose,
  newAquaticPose,
} from '../../src/world/creatures/worldFauna/lakeHabitat'
import { SIERRA_SEEDS, sierraWorld } from './sierraWorlds'

afterEach(() => {
  setDayClock(() => Date.now() / 1000)
  setWorldPeople(() => [])
  setWorldVehicles(() => [])
})

it('retreats the swimming beaver calmly into a supplied BeaverLodgeAnchor tunnel on laser disturbance and re-emerges cleanly', () => {
  const { ground, frame, world } = sierraWorld(373048, 1)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  let now = 1_800_000_000
  setDayClock(() => now)

  // Place camera near the lake cove so the beaver stays inside view range.
  const entrance = frame.toWorld({ x: 2, z: -20 })
  const exit = frame.toWorld({ x: 2, z: -24 })
  const center = frame.toWorld({ x: 2, z: -17 })
  const damA = frame.toWorld({ x: -3, z: -18 })
  const damB = frame.toWorld({ x: 7, z: -18 })
  const lodge: BeaverLodgeAnchor = {
    lodgeCenter: { x: center.x, y: 0.2, z: center.z },
    lodgeRadius: 2.0,
    damLine: [
      { x: damA.x, y: 0.05, z: damA.z },
      { x: damB.x, y: 0.05, z: damB.z },
    ],
    underwaterEntrance: { x: entrance.x, y: -0.95, z: entrance.z },
    lodgeInterior: { x: center.x, y: -1.0, z: center.z },
    surfaceExit: { x: exit.x, y: 0, z: exit.z },
  }
  const baskPt = frame.toWorld({ x: 8, z: -21 })
  const logA = frame.toWorld({ x: -8, z: -28 })
  const logB = frame.toWorld({ x: -2, z: -28 })
  const logs: SunkenLogAnchor[] = [
    { start: { x: logA.x, y: -1.6, z: logA.z }, end: { x: logB.x, y: -1.6, z: logB.z }, radius: 0.3 },
    {
      start: { x: baskPt.x - 1.5, y: -0.4, z: baskPt.z },
      end: { x: baskPt.x + 1.5, y: 0.25, z: baskPt.z },
      radius: 0.25,
      baskSpot: { x: baskPt.x, y: 0.16, z: baskPt.z },
      baskYaw: 0.4,
    },
  ]
  const habitat: FreshwaterHabitatAnchors = { beaverLodge: lodge, sunkenLogs: logs }
  camera.position.set(exit.x, 2, exit.z + 6)
  const fauna = createAlpineFauna({ scene, camera } as Game, ground, () => 0, true, world.clear, frame, undefined, habitat)
  try {
    let seconds = 0
    const step = (span: number) => {
      for (let t = 0; t < span; t += 0.1) { seconds += 0.1; now += 0.1; fauna.update(seconds) }
    }
    step(1.0)
    expect(fauna.freshwater?.beaverLodge).toBe(lodge)
    const root = scene.getObjectByName('Swimming beaver')!
    const poseNode = scene.getObjectByName('Swimming pose')!
    expect(poseNode.visible).toBe(true)

    // Laser beside the beaver sends it smoothly down into the underwater lodge tunnel (no instant pop).
    emitDisturbance(root.position.x + 0.8, 0, root.position.z, 1.5, 4, DISTURBANCE_LASER)
    step(0.5)
    expect(poseNode.visible).toBe(true)
    step(3.8)
    expect(poseNode.visible).toBe(false)
    // Confirm the beaver actually swam into the lodge interior waypoint, not just straight down in place.
    const distToInterior = Math.hypot(root.position.x - center.x, root.position.z - center.z)
    expect(distToInterior).toBeLessThan(0.5)
    expect(root.position.y).toBeLessThan(-0.7)

    // Once the player backs off and shots stop, it calmly re-emerges from the tunnel back into open water.
    camera.position.set(exit.x, 2, exit.z + 18)
    step(32)
    expect(poseNode.visible).toBe(true)
    expect(root.position.y).toBeGreaterThan(-0.9)
  } finally {
    fauna.dispose()
    expect(disturbanceListeners()).toBe(0)
  }
})

it('drives river otters (corkscrew, back-float, curious dive), pond turtles (basking + bed glide), and diving loon cleanly', () => {
  const flatBed = () => -2.6
  const flatSurf = () => 0
  const pose = newAquaticPose()

  // 1. River otter: underwater corkscrew + surface back-float + curious underwater visit.
  const otterHome = { x: 0, z: -30, radius: 7.5 }
  const sunkenLog: SunkenLogAnchor = {
    start: { x: -3, y: -1.8, z: -30 },
    end: { x: 3, y: -1.8, z: -30 },
    radius: 0.28,
  }
  let sawCorkscrew = false, sawBackFloat = false
  for (let t = 0; t < 44; t += 0.5) {
    evaluateRiverOtterPose(otterHome, sunkenLog, flatBed, flatSurf, t, 0, 1, undefined, pose)
    expect(Number.isFinite(pose.x + pose.y + pose.z + pose.yaw + pose.pitch + pose.roll)).toBe(true)
    expect(pose.y).toBeGreaterThan(flatBed() + 0.3)
    if (pose.submerged > 0.8 && Math.abs(pose.roll) > 2.2) sawCorkscrew = true
    if (pose.rest > 0.7 && Math.abs(pose.roll - Math.PI) < 0.35 && pose.y > -0.25) sawBackFloat = true
  }
  expect(sawCorkscrew).toBe(true)
  expect(sawBackFloat).toBe(true)

  // Curious underwater visit curves the otter closer to a patient submerged vehicle.
  const baseline = newAquaticPose(), curious = newAquaticPose()
  evaluateRiverOtterPose(otterHome, sunkenLog, flatBed, flatSurf, 12, 0, 1, undefined, baseline)
  const guest = { x: baseline.x + 6, y: -1.4, z: baseline.z }
  evaluateRiverOtterPose(otterHome, sunkenLog, flatBed, flatSurf, 12, 0, 1, guest, curious)
  const dBase = Math.hypot(baseline.x - guest.x, baseline.z - guest.z)
  const dCur = Math.hypot(curious.x - guest.x, curious.z - guest.z)
  expect(dCur).toBeLessThan(dBase)

  // 2. Pond turtle: basks right on baskSpot, glides above cobble bed underwater, and slides off calmly when disturbed.
  const bask = { x: 10, y: 0.14, z: -20, yaw: 0.3, waterDirX: 0, waterDirZ: -1 }
  const glide = { x: 10, z: -26, radius: 4.8 }
  let sawBask = false, sawGlide = false
  for (let t = 0; t < 52; t += 0.5) {
    evaluatePondTurtlePose(bask, glide, flatBed, flatSurf, t, 0, 0, pose)
    expect(Number.isFinite(pose.x + pose.y + pose.z)).toBe(true)
    if (pose.rest > 0.85 && Math.hypot(pose.x - bask.x, pose.z - bask.z) < 0.4) sawBask = true
    if (pose.submerged > 0.95 && pose.y > flatBed() + 0.2 && pose.y < -0.2) sawGlide = true
  }
  expect(sawBask).toBe(true)
  expect(sawGlide).toBe(true)
  evaluatePondTurtlePose(bask, glide, flatBed, flatSurf, 10, 0, 1, pose)
  expect(pose.rest).toBe(0)
  expect(pose.submerged).toBe(1)

  // 3. Common diving loon: surface peering and deep smooth underwater dive above lake floor.
  const loonHome = { x: 0, z: -48, radius: 9.5 }
  let sawPeer = false, sawDeepDive = false
  for (let t = 0; t < 38; t += 0.5) {
    evaluateDivingLoonPose(loonHome, flatBed, flatSurf, t, 0, 0, pose)
    expect(Number.isFinite(pose.x + pose.y + pose.z)).toBe(true)
    expect(pose.y).toBeGreaterThan(flatBed() + 0.45)
    if (pose.submerged < 0.05 && pose.play > 0.5) sawPeer = true
    if (pose.submerged > 0.9 && pose.y < -1.0) sawDeepDive = true
  }
  expect(sawPeer).toBe(true)
  expect(sawDeepDive).toBe(true)

  // 4. Beaver lodge direct evaluator: smooth transition from surface patrol -> entrance -> interior.
  const lodge: BeaverLodgeAnchor = {
    lodgeCenter: { x: 0, y: 0.2, z: -15 },
    lodgeRadius: 2,
    damLine: [{ x: -4, y: 0.05, z: -16 }, { x: 4, y: 0.05, z: -16 }],
    underwaterEntrance: { x: 0, y: -0.9, z: -18 },
    surfaceExit: { x: 0, y: 0, z: -21 },
  }
  const interior = { x: 0, y: -1.0, z: -15.5 }
  evaluateBeaverLodgePose(lodge, interior, 0, -23, 0, 0.5, flatBed, 0, 10, 0, pose)
  expect(pose.visible).toBe(true)
  expect(pose.y).toBeCloseTo(0, 1)
  evaluateBeaverLodgePose(lodge, interior, 0, -23, 0, 0.5, flatBed, 0, 10, 0.55, pose)
  expect(pose.visible).toBe(true)
  expect(Math.hypot(pose.x - lodge.underwaterEntrance.x, pose.z - lodge.underwaterEntrance.z)).toBeLessThan(0.2)
  evaluateBeaverLodgePose(lodge, interior, 0, -23, 0, 0.5, flatBed, 0, 10, 1.0, pose)
  expect(pose.visible).toBe(false)
})

it.each([false, true])('carries the visible beaver through a shallow lodge mouth without a drop or a turn in place (leaving %s)', leaving => {
  const lodge: BeaverLodgeAnchor = {
    lodgeCenter: { x: 0, y: .2, z: 0 }, lodgeRadius: 2,
    damLine: [{ x: -4, y: .05, z: -1 }, { x: 4, y: .05, z: -1 }],
    underwaterEntrance: { x: 0, y: -.9, z: -3 },
    surfaceExit: { x: 0, y: 0, z: -6 },
  }
  const interior = { x: 0, y: -1, z: -.5 }
  const start = { x: 5, z: -8, yaw: .3, leaving }
  const bed = () => -.84
  const at = (depth: number) => evaluateBeaverLodgePose(lodge, interior, start.x, start.z, start.yaw,
    .4, bed, 0, 0, depth, newAquaticPose(), start)
  const mouth = at(.55)
  expect(mouth.visible).toBe(true)
  expect(mouth.y).toBeGreaterThan(bed())
  // Enter nose first and come back out nose first. Both sides must meet
  // even when the bed is higher than the tunnel anchor.
  expect(-Math.sin(mouth.yaw)).toBeCloseTo(leaving ? -1 : 1)
  for (const p of [at(.55 - 1e-5), at(.55 + 1e-5)]) {
    expect(Math.hypot(p.x - mouth.x, p.y - mouth.y, p.z - mouth.z)).toBeLessThan(1e-6)
    expect(p.pitch).toBeCloseTo(mouth.pitch, 6)
    expect(Math.cos(p.yaw - mouth.yaw)).toBeCloseTo(1, 6)
  }
})

it('spawns all freshwater species across Sierra seeds with zero extra skinned-mesh shader pipelines', () => {
  for (const seed of SIERRA_SEEDS) {
    const { ground, frame, world } = sierraWorld(seed, 1)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    camera.position.set(frame.lake.centre.x, 3, frame.lake.centre.z)
    setDayClock(() => 1_800_000_000)
    const fauna = createAlpineFauna({ scene, camera } as Game, ground, () => 0, true, world.clear, frame)
    try {
      fauna.update(1)
      expect(scene.getObjectByName('Swimming beaver'), `seed ${seed}`).toBeTruthy()
      expect(scene.getObjectByName('River otter'), `seed ${seed}`).toBeTruthy()
      expect(scene.getObjectByName('Painted pond turtle'), `seed ${seed}`).toBeTruthy()
      expect(scene.getObjectByName('Common loon'), `seed ${seed}`).toBeTruthy()

      // Zero shader bloat: every SkinnedMesh shares the exact 2 materials and identical padded bone count!
      const mats = new Set<THREE.Material>()
      const boneCounts = new Set<number>()
      scene.traverse(obj => {
        if (obj instanceof THREE.SkinnedMesh) {
          mats.add(obj.material as THREE.Material)
          boneCounts.add(obj.skeleton.bones.length)
        }
      })
      expect(mats.size, `seed ${seed}: must keep exactly 2 shared skinned materials`).toBe(2)
      expect(boneCounts.size, `seed ${seed}: every animal must pad to one shared bone count`).toBe(1)
      for (const m of mats) {
        if (m.userData.leanFog) expect(usesAirVolume(m)).toBe(true)
      }
    } finally {
      fauna.dispose()
    }
  }
})

it('draws the swimming otter and reports it to bots across a classic lake from the inlet', () => {
  const { ground, frame, terrain, sampler, world } = sierraWorld(1, 1)
  const { habitat } = buildLakeFloorLayout(terrain, sampler)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const water = () => 0
  setDayClock(() => 30)
  camera.position.set(frame.origin.x, 2, frame.origin.z)
  const fauna = createAlpineFauna({ scene, camera } as Game, ground, water, true, world.clear,
    frame, undefined, habitat, terrain.size)
  try {
    const lake = fauna.freshwater!
    const pose = evaluateRiverOtterPose(lake.otterHome!, lake.sunkenLogs[0], ground, water,
      30, 0, 1, undefined, newAquaticPose())
    camera.position.set(pose.x, pose.y + 1, pose.z + 2)
    fauna.update(1)
    const otter = scene.getObjectByName('River otter')!
    expect(otter.parent!.visible && otter.visible).toBe(true)
    expect(otter.position.distanceTo(new THREE.Vector3(pose.x, pose.y, pose.z))).toBeLessThan(.01)
    let found = false
    forEachWildlifeNear(pose.x, pose.z, 1, (x, _y, z, _radius, _buffer, id) => {
      if (id === 'alpine-river-otter' && Math.hypot(x - pose.x, z - pose.z) < .01) found = true
    }, terrain.size)
    expect(found).toBe(true)
  } finally {
    fauna.dispose()
  }
})

it('keeps the same visibility limit above both the inlet and the lake on Alpine revision 2', () => {
  applyPlanet('alpine', 1, { nameSeed: 1, fresh: true })
  try {
    const data = generateTerrain(1, { ...currentTerrainSettings(), alpineAscent: 1, alpineRelief: 4, alpineRevision: 2, landlocked: 0 })
    const sampler = new HeightSampler(data)
    const frame = multiLakeFaunaFrame(data, sampler)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const fauna = createWorldFauna({ data, game: { scene, camera } as Game, sampler,
      liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, x, z, -80) })!
    try {
      const group = scene.getObjectByName('Sierra wildlife')!
      const reach = Math.max(150, Math.min(260, frame.lake.radius + 110))
      let time = 0
      for (const point of [frame.origin, frame.lake.centre]) {
        for (const delta of [-.5, .5]) {
          camera.position.set(point.x, frame.waterY! + reach + delta, point.z)
          fauna.update(++time)
          expect(group.visible).toBe(delta < 0)
        }
      }
    } finally {
      fauna.dispose()
    }
  } finally {
    applyPlanet('volcanic', 1, { nameSeed: 0 })
  }
})

it('supports elevated multi-lake waterY and plural beaverLodges on FreshwaterHabitatAnchors', () => {
  const { frame } = sierraWorld(373048, 1)
  const elevY = 38.0
  const elevatedLand = (x: number, z: number) => {
    const d = Math.hypot(x - frame.lake.centre.x, z - frame.lake.centre.z)
    return d < 28 ? elevY - 2.6 : elevY + 0.16
  }
  const lodgeA: BeaverLodgeAnchor = {
    lodgeCenter: { x: frame.lake.centre.x + 28, y: elevY + 0.2, z: frame.lake.centre.z },
    lodgeRadius: 2.0,
    damLine: [
      { x: frame.lake.centre.x + 26, y: elevY + 0.05, z: frame.lake.centre.z - 4 },
      { x: frame.lake.centre.x + 26, y: elevY + 0.05, z: frame.lake.centre.z + 4 },
    ],
    underwaterEntrance: { x: frame.lake.centre.x + 25, y: elevY - 0.9, z: frame.lake.centre.z },
    surfaceExit: { x: frame.lake.centre.x + 22, y: elevY, z: frame.lake.centre.z },
  }
  const lodgeB: BeaverLodgeAnchor = {
    ...lodgeA,
    lodgeCenter: { x: frame.lake.centre.x - 28, y: elevY + 0.2, z: frame.lake.centre.z },
    underwaterEntrance: { x: frame.lake.centre.x - 25, y: elevY - 0.9, z: frame.lake.centre.z },
    surfaceExit: { x: frame.lake.centre.x - 22, y: elevY, z: frame.lake.centre.z },
  }
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const fauna = createAlpineFauna(
    { scene, camera } as Game,
    elevatedLand,
    () => elevY,
    true,
    undefined,
    frame,
    undefined,
    { waterY: elevY, beaverLodges: [lodgeA, lodgeB] },
  )
  try {
    expect(fauna.freshwater?.waterY).toBe(elevY)
    expect(fauna.freshwater?.beaverLodges.length).toBe(2)
    expect(fauna.freshwater?.beaverLodge).toBe(lodgeA)
    expect(fauna.freshwater?.lodgeInterior?.y).toBeLessThan(elevY - 0.5)
  } finally {
    fauna.dispose()
  }
})

it('freezes all land and freshwater wildlife completely when game time is paused even if wall-clock dayNow advances (#796)', () => {
  const { ground, frame, world } = sierraWorld(373048, 1)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const mockGame = { scene, camera, isPaused: false }
  let wallClock = 1_800_000_000
  setDayClock(() => wallClock)
  camera.position.set(frame.origin.x, 3, frame.origin.z)
  const fauna = createAlpineFauna(mockGame as unknown as Game, ground, () => 0, true, world.clear, frame)
  try {
    let seconds = 0
    for (let i = 0; i < 40; i++) {
      seconds += 0.1
      wallClock += 0.1
      fauna.update(seconds)
    }
    const trackedNames = [
      'Mule deer buck', 'Mule deer doe', 'Spotted fawn',
      'Cottontail', 'Swimming beaver', 'River otter', 'Painted pond turtle', 'Common loon',
    ]
    const snapshot = () => {
      scene.updateMatrixWorld(true)
      const out: number[] = []
      for (const name of trackedNames) {
        const root = scene.getObjectByName(name)!
        root.traverse(o => { out.push(...o.matrixWorld.elements) })
      }
      return out
    }
    const frozen = snapshot()
    mockGame.isPaused = true
    for (let tile = 0; tile < 8; tile++) {
      wallClock += 4.0
      fauna.update(seconds)
      expect(snapshot()).toEqual(frozen)
    }
    // Even if a paused caller passes a non-zero dt while game.isPaused is true, wildlife stays frozen.
    wallClock += 10.0
    fauna.update(seconds + 0.5)
    expect(snapshot()).toEqual(frozen)
  } finally {
    fauna.dispose()
  }
})

it('populates all land and freshwater wildlife at true elevated waterY on Alpine rev 2 multi-lake worlds (#762)', () => {
  try {
    for (const seed of [373048, 1, 4242, 680636]) {
      applyPlanet('alpine', seed, { nameSeed: 1, fresh: true })
      const settings = { ...currentTerrainSettings(), alpineAscent: 1, alpineRelief: 4, alpineRevision: 2, landlocked: 0 }
      const data = generateTerrain(seed, settings)
      const sampler = new HeightSampler(data)
      const lakes = freshwaterLakesOf(data)
      const primary = lakes.find(l => l.primary)!
      expect(primary, `seed ${seed} primary lake`).toBeTruthy()
      expect(primary.elevation, `seed ${seed} elevated lake`).toBeGreaterThan(5)
      expect(hasWorldFaunaRecipe(data), `seed ${seed} recipe match`).toBe(true)

      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
      camera.position.set(primary.x, primary.elevation + 4, primary.z)
      let clock = 1_800_000_000
      setDayClock(() => clock)
      const mockGame = { scene, camera, isPaused: false }
      const lakeFloorLayout = buildLakeFloorLayout(data, sampler)
      expect(lakeFloorLayout.lodges.length, `seed ${seed} rev-2 beaver lodges`).toBeGreaterThanOrEqual(1)
      expect(lakeFloorLayout.logs.length, `seed ${seed} rev-2 sunken logs`).toBeGreaterThanOrEqual(4)
      const fauna = createWorldFauna({
        data,
        game: mockGame as unknown as Game,
        sampler,
        liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, x, z, -80),
        lakeHabitat: lakeFloorLayout.habitat,
      })!
      expect(fauna, `seed ${seed} fauna handle`).toBeTruthy()
      try {
        expect(fauna.freshwater?.beaverLodge, `seed ${seed} inhabited real lodge`).toBe(lakeFloorLayout.habitat.beaverLodge)
        expect(fauna.freshwater?.sunkenLogs.length, `seed ${seed} real sunken logs`).toBe(lakeFloorLayout.habitat.sunkenLogs?.length)
        // Update near the shore so land residents (cottontails, chipmunk, bank beaver, deer) are posed live.
        const sp = data.layout.spawns[0]
        camera.position.set((sp.x + primary.x) * 0.5, primary.elevation + 3, (sp.z + primary.z) * 0.5)
        fauna.update(0.5)
        // Then move over the lake so aquatic swimmers/divers are also posed live.
        camera.position.set(primary.x, primary.elevation + 4, primary.z)
        fauna.update(1)
        expect(fauna.freshwater?.waterY, `seed ${seed} freshwater waterY`).toBeCloseTo(primary.elevation, 2)

        const landNames = ['Mule deer doe', 'Spotted fawn', 'Mule deer buck', 'Cottontail', 'Chipmunk', 'Beaver on the bank']
        const aquaticNames = ['Swimming beaver', 'River otter', 'Painted pond turtle', 'Common loon']
        for (const name of [...landNames, ...aquaticNames]) {
          const obj = scene.getObjectByName(name)
          expect(obj, `seed ${seed} ${name}`).toBeTruthy()
          // Never y = 0 ghosts: every creature stands/swims near the real elevated lake surface.
          expect(obj!.position.y, `seed ${seed} ${name} y`).toBeGreaterThan(primary.elevation - 5)
          expect(obj!.position.y, `seed ${seed} ${name} y`).toBeLessThan(primary.elevation + 35)
        }
        // Deer stay strictly dry above the primary lake surface.
        for (const name of landNames) {
          const obj = scene.getObjectByName(name)!
          expect(obj.position.y, `seed ${seed} ${name} dry`).toBeGreaterThanOrEqual(primary.elevation - 0.1)
        }
        // Wildlife minimap marks (#799) and bot etiquette registry (#795) report active rev-2 wildlife.
        let markCount = 0
        forEachWildlifeMark(() => { markCount++ })
        expect(markCount, `seed ${seed} minimap marks`).toBeGreaterThanOrEqual(3)
        let registryCount = 0
        forEachWildlife(() => { registryCount++ })
        expect(registryCount, `seed ${seed} bot wildlife registry`).toBeGreaterThanOrEqual(10)

        // Pause freeze (#796) holds on rev 2 too.
        mockGame.isPaused = true
        const loon = scene.getObjectByName('Common loon')!
        const beforeY = loon.position.y, beforeX = loon.position.x
        clock += 12
        fauna.update(1.5)
        expect(loon.position.x).toBe(beforeX)
        expect(loon.position.y).toBe(beforeY)
      } finally {
        fauna.dispose()
      }
    }
  } finally {
    applyPlanet('volcanic', 1, { nameSeed: 0 })
  }
}, 60_000)

/**
 * The bug this catches: with the lodge or the otters' log by the pad built over, the animals took the next
 * in the world's list. It was another lake's, so a startled beaver swam overland to it, hundreds of metres,
 * and the otters rolled about under a hillside. World 33's own list began with another lake's log, and its
 * otters and turtles lived there with nothing built at all. World 16's lake is across the seam from its pad,
 * and its animals were drawn a whole world away from the water.
 */
it.each([[6, true], [16, true], [33, false]] as const)('keeps the lake animals of world %i in the lake by the pad (building over their homes: %s)', (seed, buildOver) => {
  const world = (sculpt?: SculptStamp[]) => {
    applyPlanet('alpine', seed, { nameSeed: 1, resetWorld: true, fresh: true })
    const data = generateTerrain(seed, currentTerrainSettings(), sculpt ? { sculpt, made: true } : {})
    sealSeam(data)
    if (data.made) sealSeam(data.made)
    return data
  }
  const plain = world(), lake = freshwaterLakesOf(plain).find(l => l.primary)!
  const fromLake = (p: { x: number; z: number }) => Math.hypot(p.x - lake.x, p.z - lake.z)
  const before = buildLakeFloorLayout(plain, new HeightSampler(plain))
  // Another lake has a lodge or logs to be sent to by mistake.
  expect(before.lodges.length + before.logs.length).toBeGreaterThan(before.lodges.filter(l => fromLake(l.anchor.lodgeCenter) < 200).length + before.logs.filter(l => fromLake(l.start) < 200).length)
  let data = plain
  if (buildOver) {
    const lodge = before.lodges[0].anchor.lodgeCenter, { start, end, length } = before.logs[0]
    expect(fromLake(lodge)).toBeLessThan(lake.radius + 30)
    expect(before.logs[0].kind).toBe('otterPlay')
    // The lodge buried, and a mound at one end of the otters' loop: their log itself is still in the water.
    const by = 9 / length
    data = world([
      { t: SCULPT.raise, x: lodge.x, z: lodge.z, r: 9, a: 5 },
      { t: SCULPT.raise, x: (start.x + end.x) / 2 + (end.x - start.x) * by, z: (start.z + end.z) / 2 + (end.z - start.z) * by, r: 6, a: 12 },
    ])
  }
  const sampler = new HeightSampler(data), floor = buildLakeFloorLayout(data, sampler)
  if (buildOver) expect(floor.lodges.some(l => fromLake(l.anchor.lodgeCenter) < 200)).toBe(false)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  camera.position.set(lake.x, lake.elevation + 4, lake.z)
  let clock = 1_800_000_000, seconds = 0
  setDayClock(() => clock)
  const fauna = createWorldFauna({
    data, game: { scene, camera, isPaused: false } as unknown as Game, sampler,
    liquidHeightAt: (x, z) => lavaSurfaceAt(data.lava, x, z, -80), lakeHabitat: floor.habitat,
  })!
  try {
    const step = () => { clock += 0.25; seconds += 0.25; fauna.update(seconds) }
    // Where it is drawn: the herd's group is carried to the player's side of the seam.
    const seen = (name: string) => scene.getObjectByName(name)!.getWorldPosition(new THREE.Vector3())
    // Once round the otters' loop and through a turtle's whole day.
    for (let t = 0; t < 52; t += 0.25) {
      step()
      for (const name of ['River otter', 'Young river otter', 'Painted pond turtle', 'Pond turtle', 'Common loon', 'Swimming beaver']) {
        const at = seen(name)
        expect(fromLake(at), `${name} at ${t} s, metres from the middle of its lake`).toBeLessThan(lake.radius + 12)
        // A turtle basks on the bank. The others stay over water deep enough to float in.
        if (!name.includes('turtle')) expect(lake.elevation - sampler.heightAt(at.x, at.z), `water under ${name} at ${t} s`).toBeGreaterThan(0.4)
      }
    }
    const beaver = seen('Swimming beaver')
    emitDisturbance(beaver.x + 0.8, lake.elevation, beaver.z, 1.5, 4, DISTURBANCE_LASER)
    for (let t = 0; t < 5; t += 0.25) {
      step()
      expect(fromLake(seen('Swimming beaver')), `a startled beaver after ${t} s`).toBeLessThan(lake.radius + 30)
    }
    expect(scene.getObjectByName('Swimming pose')!.visible, 'the beaver is home').toBe(false)
  } finally {
    fauna.dispose()
    applyPlanet('volcanic', 1, { nameSeed: 0 })
  }
}, 30_000)
