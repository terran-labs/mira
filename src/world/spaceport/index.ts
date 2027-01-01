import { nextTask } from '../../core/sliced'
import * as T from 'three/webgpu'
import { nearestImage, wrapDelta } from '../../../shared/wrap'
import type { Game } from '../../core/Game'
import { resolvedQualityProfile } from '../../core/quality'
import { lodViewFactor } from '../lod/lodTransitions'
import { dayNow } from '../sky/dayCycle'
import { landingEffects } from './effects'
import { portCollision } from './collision'
import { batchDistant, details, distanceLevels } from './distance'
import type { Ground } from './metalwork'
import { cueEngine } from './portSound'
import { prepareSound } from './prepareSound'
import { flightAt, hopperAt, hopperLeg, PERIOD, portTime, sinceCatch } from './schedule'
import type { HeightSampler } from '../terrain/sampler'
import type { AlienSkyMesh } from '../sky/AlienSkyMesh'
import type { SitePoint } from './schedule'
import { PAD_Y, townLandingPad } from './shuttle'
import { canonical, canyonCrossing, portSite, type Launch, type PortSite } from './site'
import { sill, lintel } from './boarding'
import { buildWatch, watchSteps } from './watch'

export { portSite, type PortSite } from './site'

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

  const effects = landingEffects(scene, port, shuttle, site, ground, mobile)
  const view = new T.Frustum(), clip = new T.Matrix4(), corridor = new T.Box3()
  const eye = camera.position, sphere = new T.Sphere(new T.Vector3(), 9)
  const time = () => portTime(now(), seed)
  // Bound each second of flight, including the curve across the canyon.
  // Prepare the bounds once so an invisible route needs no pose evaluation.
  const sound = prepareSound(), { ship, hopper } = sound.state
  const mounts = site.mounts.map(p => canonical(site, p))
  const c=Math.cos(site.yaw), s=Math.sin(site.yaw)
  const bounds = Array.from({ length: PERIOD }, (_, second) => {
    const a = hopperAt(second, site), b = hopperAt(second + 1, site)
    const start=canonical(site,a), end=canonical(site,b)
    const dx=wrapDelta(start.x,end.x,size), dz=wrapDelta(start.z,end.z,size)
    const centre={x:start.x+dx/2,y:(a.y+b.y)/2,z:start.z+dz/2}
    return {
      ...centre, leg: hopperLeg(second, site).t,
      ages: [sinceCatch(second, 0), sinceCatch(second, 1)],
      radius: a.parked && b.parked ? 9 : 9 + .5 * Math.hypot(dx, a.y - b.y, dz)
        + (site.crossing && hopperLeg(second,site).a===site.town ? 22 : 0),
    }
  })
  function fixedUpdate() {
    collision.update(time())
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
    corridor.min.set(x - 126, origin.y - 5, z - 126)
    corridor.max.set(x + 126, origin.y + 4000, z + 126)
    port.visible = corridor.distanceToPoint(eye) <= reach && view.intersectsBox(corridor)
    // A descending ship can be in front of the camera with the towers
    // behind it. Follow its own nearest image until it joins the mount.
    const inbound=site.entry ? q.ages.findIndex(age=>age+fraction < -13) : -1
    effects.hide()
    if (port.visible || inbound>=0) {
      port.position.set(x, origin.y, z)
      const ships = [flightAt(clock, 0, site), flightAt(clock, 1, site)]
      if (inbound>=0) {
        const f=ships[inbound], mount=site.mounts[inbound]
        const a=mount.x+f.x, b=mount.z+f.z
        const px=x+c*a+s*b, pz=z-s*a+c*b
        const dx=nearestImage(px,eye.x,size)-px, dz=nearestImage(pz,eye.z,size)-pz
        f.x+=c*dx-s*dz
        f.z+=s*dx+c*dz
        sphere.center.set(px+dx,origin.y+f.y,pz+dz)
        sphere.radius=180
        port.visible ||= eye.distanceTo(sphere.center)<=reach+sphere.radius && view.intersectsSphere(sphere)
      }
      if (port.visible) {
        const sun = daylight()
        const metres = eye.distanceTo(port.position)
        effects.ships(clock, ships, metres)
        // The nearest object during ascent is the cabin, even several
        // hundred metres above the stand. Use the same eye for free cameras.
        let passenger = -1
        for (const i of [0, 1] as const) {
          const flight = ships[i], mount = mounts[i]
          const h = eye.y - mount.y - flight.y
          if (flight.present && flight.age >= 17 && h >= sill && h < lintel &&
              Math.hypot(wrapDelta(mount.x,eye.x,size),wrapDelta(mount.z,eye.z,size)) < 4.5) passenger = i
        }
        levels.show(0, passenger < 0 ? metres * lodViewFactor(camera.fov) : 0, dt)
        for (const w of watches) if (w.root.visible) w.fly(ships, sun, passenger)
        if (watches[2].root.visible) writeArms()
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

  const prepared = [...levels.meshes, ...effects.meshes]
  const precompileMeshes = () => prepared
  return {
    occupied: collision.occupied, stand: collision.stand, fixedUpdate, renderUpdate, revealed: sound.revealed, precompileMeshes, precompileFirstMeshes: precompileMeshes,
    precompileQualityMeshes: precompileMeshes,
    dispose() {
      sound.dispose()
      scene.remove(port, shuttle)
      collision.dispose()
      effects.dispose()
      levels.dispose()
    },
  }
}

interface PortPlan {
  launch?: Launch
  port: SitePoint
  solar: Pick<SitePoint, 'x' | 'z'>
  townPad: SitePoint
}

/** Entry point for the Rift traffic owner. Both surveyed pads have ground
 * elevations. The hopper lands on the upper face of the raised disk. */
export async function makeSpaceport({ game, ground, plan, staged = false }: {
  staged?: boolean
  game: Game
  ground: HeightSampler
  plan: PortPlan
}, cancelled: () => boolean) {
  const { launch, solar, townPad } = plan
  const port = launch?.origin ?? plan.port
  const { size, seed } = ground.data
  const yaw = launch ? Math.atan2(-launch.forward.x,-launch.forward.z) : Math.atan2(wrapDelta(solar.x, port.x, size), wrapDelta(solar.z, port.z, size))
  const landing = { ...townPad, y: townPad.y + PAD_Y }
  const site = portSite(port, yaw, size, landing, Math.max(port.y, townPad.y) + 115,
    launch && {x:-launch.forward.x,z:-launch.forward.z})
  function height(x: number, z: number) {
    const p = canonical(site, { x, y: 0, z })
    return ground.heightAt(p.x, p.z) - port.y
  }
  for (const pad of site.pads) {
    const dx = site.town.x - pad.x, dz = site.town.z - pad.z
    const n = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 4))
    for (let i = 0; i <= n; i++) {
      site.cruiseY = Math.max(site.cruiseY, height(pad.x + dx * i / n, pad.z + dz * i / n) + 65)
    }
  }
  canyonCrossing(site,ground)
  const apron = launch ? () => 0 : height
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
      const steps = watchSteps(site, detail, apron, partial, !!launch)
      for (;;) {
        const step = steps.next()
        if (step.done) { watches.push(step.value); break }
        if (performance.now()-start < 6) continue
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
  const runtime = createSpaceport(game, site, seed, apron, daylight, dayNow, watches, staged)
  const pad = townLandingPad()
  pad.visible = !staged
  pad.rotation.y = yaw
  game.scene.add(pad)
  const meshes = [...runtime.precompileMeshes(), pad]
  return {
    occupied: runtime.occupied,
    stand() { runtime.stand(); pad.visible = true },
    fixedUpdate: (_dt: number) => runtime.fixedUpdate(),
    draw(dt: number) {
      if (game.worldInView) runtime.revealed()
      const eye = game.camera.position
      pad.position.set(nearestImage(townPad.x, eye.x, size), townPad.y, nearestImage(townPad.z, eye.z, size))
      runtime.renderUpdate(dt)
    },
    meshes: () => meshes,
    dispose() {
      pad.removeFromParent()
      pad.geometry.dispose()
      runtime.dispose()
    },
  }
}
