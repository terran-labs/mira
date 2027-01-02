import { nextTask } from '../../core/sliced'
import * as T from 'three/webgpu'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import type { Game } from '../../core/Game'
import { FIXED_DT } from '../../core/physics'
import { resolvedQualityProfile } from '../../core/quality'
import { lodViewFactor } from '../lod/lodTransitions'
import { dayNow } from '../sky/dayCycle'
import { createSpaceportCauseway, type SpaceportCausewayRuntime } from '../architecture/marsMetropolis/spaceportCauseway'
import { landingEffects } from './effects'
import { portCollision } from './collision'
import { batchDistant, details, distanceLevels } from './distance'
import { buildMechazillaElevatorPlatform, qdArmDeploy } from './elevator'
import { buildHlsCargoShip, type HlsCargoShipVisuals } from './hlsCargoShip'
import type { Ground } from './metalwork'
import { cueEngine } from './portSound'
import { prepareSound } from './prepareSound'
import { effectivePortTime, flightAt, hopperAt, hopperLeg, PERIOD, sinceCatch } from './schedule'
import type { HeightSampler } from '../terrain/sampler'
import type { AlienSkyMesh } from '../sky/AlienSkyMesh'
import type { SitePoint } from './schedule'
import { PAD_Y, townLandingPad } from './shuttle'
import {
  canonical,
  canyonCrossing,
  flightGround,
  groundedPortSite,
  groundPortSite,
  portSite,
  towers,
  type PortSite,
} from './site'
import {
  buildAccessArm,
  buildGroundedApronAndTanks,
  buildQdArm,
  CAA_STOW_OFFSET,
  QD_ARM_Y,
  QD_HINGE_X,
  QD_HINGE_Z,
} from './tower'
import { buildWatch, watchSteps } from './watch'

export { groundedPortSite, groundPortSite, portSite, type PortSite } from './site'

/** Build before the covered world sweep. Heights are relative to the port
 * centre, with the ground sampler in port axes. Forward these system hooks
 * from the terrain owner and dispose before releasing its physics world. */
export function createSpaceport(game: Pick<Game, 'camera' | 'scene' | 'world'>, site: PortSite,
  seed: number, ground: Ground, daylight: () => number, now = dayNow,
  watches = details.map(detail => buildWatch(site, detail, ground)), staged = false) {
  const { origin, size } = site
  const { camera, scene, world } = game
  const mobile = resolvedQualityProfile() === 'mobile'
  const writeArms = batchDistant(watches[2])
  const levels = distanceLevels(watches, mobile)
  const collision = portCollision(world, site, staged)
  const port = new T.Group(), shuttle = new T.Group()
  port.name = 'Arrival towers'
  shuttle.name = 'Town shuttle'
  for (const w of watches) {
    port.add(w.root)
    shuttle.add(w.hopper)
  }
  port.rotation.y = shuttle.rotation.y = site.yaw
  port.visible = shuttle.visible = false
  scene.add(port, shuttle)

  // Grounded Spaceport complex extras: concrete blast apron & cryogenic LOX/CH4 sphere farms,
  // drive-on Mechazilla tower elevators, retractable CAA & QD swing arms, and the parked Mars HLS
  // Cargo Starship with its working exterior flank winch lift.
  const groundedMeshes: T.Mesh[] = []
  let groundedApronMesh: T.Mesh | null = null
  let towerElevatorMeshes: [T.Mesh, T.Mesh] | null = null
  let caaMeshes: [T.Mesh, T.Mesh] | null = null
  let qdMeshes: [T.Mesh, T.Mesh] | null = null
  let hlsVisuals: HlsCargoShipVisuals | null = null

  if (site.grounded) {
    const complexDetail = mobile ? 'far' : 'middle'
    groundedApronMesh = buildGroundedApronAndTanks(site, ground)
    port.add(groundedApronMesh)
    groundedMeshes.push(groundedApronMesh)

    const liftPair: T.Mesh[] = []
    const caaPair: T.Mesh[] = []
    const qdPair: T.Mesh[] = []
    for (const i of towers) {
      const liftMesh = buildMechazillaElevatorPlatform(complexDetail)
      const caaMesh = buildAccessArm(complexDetail)
      const qdMesh = buildQdArm(complexDetail)
      port.add(liftMesh, caaMesh, qdMesh)
      liftPair.push(liftMesh)
      caaPair.push(caaMesh)
      qdPair.push(qdMesh)
      groundedMeshes.push(liftMesh, caaMesh, qdMesh)
    }
    towerElevatorMeshes = liftPair as [T.Mesh, T.Mesh]
    caaMeshes = caaPair as [T.Mesh, T.Mesh]
    qdMeshes = qdPair as [T.Mesh, T.Mesh]

    if (site.hls) {
      hlsVisuals = buildHlsCargoShip(site.hls, ground, complexDetail)
      port.add(hlsVisuals.root)
      groundedMeshes.push(...hlsVisuals.meshes)
    }
  }

  const effects = landingEffects(scene, port, shuttle, site, ground, mobile)
  const view = new T.Frustum(), clip = new T.Matrix4(), corridor = new T.Box3()
  const eye = camera.position, sphere = new T.Sphere(new T.Vector3(), 9)
  const time = () => effectivePortTime(now(), seed)
  // Bound each second of flight, including the curve across the canyon.
  // Prepare the bounds once so an invisible route needs no pose evaluation.
  const sound = prepareSound(), { ship, hopper } = sound.state
  const mounts = site.mounts.map(p => canonical(site, p))
  const c = Math.cos(site.yaw), s = Math.sin(site.yaw)
  const bounds = Array.from({ length: PERIOD }, (_, second) => {
    const a = hopperAt(second, site), b = hopperAt(second + 1, site)
    const start = canonical(site, a), end = canonical(site, b)
    const dx = wrapDelta(start.x, end.x, size), dz = wrapDelta(start.z, end.z, size)
    const centre = { x: start.x + dx / 2, y: (a.y + b.y) / 2, z: start.z + dz / 2 }
    return {
      ...centre, leg: hopperLeg(second, site).t,
      ages: [sinceCatch(second, 0), sinceCatch(second, 1)],
      radius: a.parked && b.parked ? 9 : 9 + .5 * Math.hypot(dx, a.y - b.y, dz)
        + (site.crossing && hopperLeg(second, site).a === site.town ? 22 : 0),
    }
  })

  function syncGroundedVisuals(clock: number) {
    const elevs = collision.elevators
    if (!elevs) return
    if (towerElevatorMeshes) {
      for (const i of towers) {
        const snap = elevs.towerElevators[i].snapshot()
        const mesh = towerElevatorMeshes[i]
        mesh.position.set(snap.localX, snap.deckY, snap.localZ)
        mesh.rotation.y = snap.localYaw
      }
    }
    if (caaMeshes) {
      for (const i of towers) {
        const snap = elevs.accessArms[i].snapshot()
        const mesh = caaMeshes[i]
        mesh.position.set(snap.hingeX, snap.hingeY, snap.hingeZ)
        mesh.rotation.y = snap.localAngle
      }
    }
    if (qdMeshes) {
      for (const i of towers) {
        const padSide = i === 0 ? -1 : 1
        const inboardSign = -padSide
        const mount = site.mounts[i]
        const deploy = qdArmDeploy(clock, i)
        const deployedYaw = inboardSign * Math.atan2(4.55 - QD_HINGE_X, 0 - QD_HINGE_Z)
        const stowedYaw = deployedYaw + inboardSign * CAA_STOW_OFFSET
        const mesh = qdMeshes[i]
        mesh.position.set(mount.x + inboardSign * QD_HINGE_X, mount.y + QD_ARM_Y, mount.z + QD_HINGE_Z)
        mesh.rotation.y = stowedYaw + (deployedYaw - stowedYaw) * deploy
      }
    }
    if (hlsVisuals && elevs.hlsElevator) {
      hlsVisuals.updateLift(elevs.hlsElevator.snapshot().deckY)
    }
  }

  function fixedUpdate(dt = FIXED_DT) {
    collision.update(time(), dt)
  }
  function renderUpdate(dt: number) {
    const clock = time()
    const second = Math.floor(clock), fraction = clock - second, q = bounds[second]
    // Sound follows the watch even when the camera is pointing away.
    ship.active = hopper.active = false
    ship.burn = hopper.burn = 0
    for (let i = 0; i < 2; i++) {
      const age = q.ages[i] + fraction
      const launch = age >= 294
      cueEngine(ship, launch ? age - 300 : age, launch, mounts[i], eye, size)
    }
    const leg = q.leg + fraction
    cueEngine(hopper, leg < 14 ? leg : leg - 28, leg < 14, q, eye, size)
    levels.begin()
    view.setFromProjectionMatrix(clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
      camera.coordinateSystem, camera.reversedDepth)
    const x = nearestImage(origin.x, eye.x, size), z = nearestImage(origin.z, eye.z, size)
    const reach = camera.far
    // Keep the vertical approach visible even to a pilot far above the mount.
    const minY = origin.y + Math.min(-5, (site.skirtBottom ?? -5) - 2)
    corridor.min.set(x - 126, minY, z - 126)
    corridor.max.set(x + 126, origin.y + 4000, z + 126)
    port.visible = corridor.distanceToPoint(eye) <= reach && view.intersectsBox(corridor)
    // A descending ship can be in front of the camera with the towers
    // behind it. Follow its own nearest image until it joins the mount.
    const inbound = site.entry ? q.ages.findIndex(age => age + fraction < -13) : -1
    effects.hide()
    if (port.visible || inbound >= 0) {
      port.position.set(x, origin.y, z)
      const ships = [flightAt(clock, 0, site), flightAt(clock, 1, site)]
      if (inbound >= 0) {
        const f = ships[inbound], mount = site.mounts[inbound]
        const a = mount.x + f.x, b = mount.z + f.z
        const px = x + c * a + s * b, pz = z - s * a + c * b
        const dx = nearestImage(px, eye.x, size) - px, dz = nearestImage(pz, eye.z, size) - pz
        f.x += c * dx - s * dz
        f.z += s * dx + c * dz
        sphere.center.set(px + dx, origin.y + f.y, pz + dz)
        sphere.radius = 180
        port.visible ||= eye.distanceTo(sphere.center) <= reach + sphere.radius && view.intersectsSphere(sphere)
      }
      if (port.visible) {
        const sun = daylight()
        const metres = eye.distanceTo(port.position)
        effects.ships(clock, ships, metres)
        levels.show(0, metres * lodViewFactor(camera.fov), dt)
        for (const w of watches) if (w.root.visible) w.fly(ships, sun)
        if (watches[2].root.visible) writeArms()
        syncGroundedVisuals(clock)
      }
    }

    sphere.radius = q.radius
    sphere.center.set(eye.x + wrapDelta(eye.x, q.x, size), q.y, eye.z + wrapDelta(eye.z, q.z, size))
    const distance = eye.distanceTo(sphere.center)
    shuttle.visible = distance <= reach + sphere.radius && view.intersectsSphere(sphere)
    if (!shuttle.visible) return
    const p = hopperAt(clock, site)
    effects.hopper(p)
    const exact = canonical(site, p)
    sphere.center.set(nearestImage(exact.x, eye.x, size), exact.y, nearestImage(exact.z, eye.z, size))
    shuttle.position.set(-p.x, -p.y, -p.z).applyQuaternion(shuttle.quaternion).add(sphere.center)
    levels.show(1, distance * lodViewFactor(camera.fov), dt)
    for (const w of watches) if (w.hopper.visible) w.cross(p)
  }

  const prepared = [...levels.meshes, ...effects.meshes, ...groundedMeshes]
  const precompileMeshes = () => prepared
  return {
    elevators: collision.elevators,
    occupied: collision.occupied,
    stand: collision.stand,
    fixedUpdate,
    renderUpdate,
    revealed: sound.revealed,
    precompileMeshes,
    precompileFirstMeshes: precompileMeshes,
    precompileQualityMeshes: precompileMeshes,
    dispose() {
      sound.dispose()
      scene.remove(port, shuttle)
      groundedApronMesh?.geometry.dispose()
      if (towerElevatorMeshes) for (const m of towerElevatorMeshes) m.geometry.dispose()
      if (caaMeshes) for (const m of caaMeshes) m.geometry.dispose()
      if (qdMeshes) for (const m of qdMeshes) m.geometry.dispose()
      hlsVisuals?.dispose()
      collision.dispose()
      effects.dispose()
      levels.dispose()
    },
  }
}

interface PortPlan {
  town?: Pick<SitePoint, 'x' | 'z'> & { y?: number }
  port: SitePoint
  solar: Pick<SitePoint, 'x' | 'z'>
  townPad: SitePoint
}

/** Entry point for the Rift traffic owner. Seats the Starbase launch complex firmly on solid
 * Martian bedrock (plan.port) with zero floating slabs, plus its sweeping Citadel-to-Spaceport
 * viaduct causeway & scenic Launch-Viewing Terraces. */
export async function makeSpaceport({ game, ground, plan, staged = false }: {
  staged?: boolean
  game: Game
  ground: HeightSampler
  plan: PortPlan
}, cancelled: () => boolean) {
  const { solar, townPad, town } = plan
  const { size, seed } = ground.data
  const port = { x: plan.port.x, y: ground.heightAt(plan.port.x, plan.port.z), z: plan.port.z }
  const yaw = Math.atan2(wrapDelta(solar.x, port.x, size), wrapDelta(solar.z, port.z, size))
  const landing = { ...townPad, y: townPad.y + PAD_Y }
  const site = groundedPortSite(port, yaw, size, landing, Math.max(port.y, townPad.y) + 115, ground)
  function height(x: number, z: number) {
    const p = canonical(site, { x, y: 0, z })
    return ground.heightAt(p.x, p.z) - site.origin.y
  }
  const planet = flightGround(ground)
  for (const pad of site.pads) {
    const dx = site.town.x - pad.x, dz = site.town.z - pad.z
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 4))
    for (let i = 0; i <= n; i++) {
      const p = canonical(site, { x: pad.x + dx * i / n, y: 0, z: pad.z + dz * i / n })
      site.cruiseY = Math.max(site.cruiseY, planet.heightAt(p.x, p.z) - site.origin.y + 65)
    }
  }
  canyonCrossing(site, planet)
  const light = new T.Vector3()
  let sky: AlienSkyMesh | undefined
  function daylight() {
    if (sky?.parent !== game.scene) {
      sky = game.scene.children.find(o => 'sunDirection' in o) as AlienSkyMesh | undefined
    }
    const sun = sky?.sunDirection.value
    return sun ? T.MathUtils.clamp(light.copy(sun).normalize().y * 5, 0, 1) : 1
  }
  // The shared palette belongs to the fleet. Until the port takes ownership,
  // keep track of each unfinished rig so cancellation only frees its geometry.
  const watches: ReturnType<typeof buildWatch>[] = []
  const partial = new Set<T.Object3D>()
  let start = performance.now()
  try {
    for (const detail of details) {
      const steps = watchSteps(site, detail, height, partial)
      for (;;) {
        const step = steps.next()
        if (step.done) { watches.push(step.value); break }
        if (performance.now() - start < 6) continue
        await nextTask()
        if (cancelled()) return
        start = performance.now()
      }
    }
    await nextTask()
    if (cancelled()) return
    partial.clear()
  } finally {
    for (const group of partial) group.traverse(o => { if (o instanceof T.Mesh) o.geometry.dispose() })
  }
  const runtime = createSpaceport(game, site, seed, height, daylight, dayNow, watches, staged)
  const causeway: SpaceportCausewayRuntime | null = town
    ? createSpaceportCauseway(game, ground, town, site, staged)
    : null
  const pad = townLandingPad()
  pad.visible = !staged
  pad.rotation.y = yaw
  game.scene.add(pad)
  const meshes = [...runtime.precompileMeshes(), pad, ...(causeway ? [causeway.mesh] : [])]
  return {
    occupied(v: Parameters<typeof runtime.occupied>[0]) {
      return runtime.occupied(v) || (causeway?.occupied(v) ?? false)
    },
    stand() {
      runtime.stand()
      causeway?.stand()
      pad.visible = true
    },
    fixedUpdate(dt: number) {
      runtime.fixedUpdate(dt)
      causeway?.fixedUpdate()
    },
    draw(dt: number) {
      if (game.worldInView) runtime.revealed()
      const eye = game.camera.position
      pad.position.set(nearestImage(townPad.x, eye.x, size), townPad.y, nearestImage(townPad.z, eye.z, size))
      runtime.renderUpdate(dt)
      causeway?.draw()
    },
    meshes: () => meshes,
    dispose() {
      causeway?.dispose()
      pad.removeFromParent()
      pad.geometry.dispose()
      runtime.dispose()
    },
  }
}
