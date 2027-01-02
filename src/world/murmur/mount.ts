/** Rift's Murmur (#1744). The vehicle drawing treadmill stays in the lab. */
import { GreetingReply } from '../creatures/greeting'
import * as THREE from 'three/webgpu'
import { attribute, float, uniform, vec3 } from 'three/tsl'
import { worldLavaAltitude } from '../../../shared/params'
import { isBotId } from '../../../shared/protocol'
import { nearestImage, wrapCoord } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import type { Environment } from '../Environment'
import type { TerrainData } from '../terrain/generate'
import { LOOK_MARS } from '../terrain/marsRegolith'
import { registerAcrossWater, unregisterAcrossWater } from '../water/acrossSurface'
import { waterTime } from '../water/seaWaves'
import { registerWildlifeMarkSource, type WildlifeMark } from '../wildlifeMarks'
import { setActiveMurmur } from './active'
import { Flight, habitat, relativeVisitor, type Visitor } from './flight'
import { MURMUR_CAPACITY, murmurBirds, murmurDrawingLength } from './params'
import { FLAP_HZ, hash01 } from './score'
import { sampleVehicleShape, type MurmurShape } from './shape'
import { birdGeometry, setWings, wingspan } from './wings'

/** What the flock needs of a vehicle: any vehicle has these. */
export interface MurmurVehicle {
  object: THREE.Object3D
  body: {
    translation(): { x: number; y: number; z: number }
  }
}

type Light = Pick<Environment, 'sunColor' | 'lightDirection' | 'hemiSky'>

/** Diffuse irradiance on a level back. The key follows the sun or moon.
 * Leave the air and exposure to the same scene passes as the hill. */
export function featherLight(out: THREE.Color, light: Light): THREE.Color {
  const key = Math.max(0, light.lightDirection.y)
  return out.copy(light.sunColor).multiplyScalar(key).add(light.hemiSky).multiplyScalar(1 / Math.PI)
}

export interface MurmurGameHooks {
  light: Light
  /** The generated world in play, or null before one exists. */
  data(): TerrainData | null
  /** Ground height at a point of the world in play. */
  heightAt(x: number, z: number): number
  /** This player's room id (0 offline) and vehicle. */
  self(): { id: number; vehicle: MurmurVehicle }
  /** Everyone else in the room with their vehicles. Bots are passed over here. */
  others(): Iterable<{ id: number; vehicle: MurmurVehicle }>
}

export function mountMurmur(game: Game, hooks: MurmurGameHooks): System {
  // Keep the bird buffers, shader and vehicle sampling out of every other world.
  let world: TerrainData | null = null
  let flock: System | undefined
  function current(): System | undefined {
    const data = hooks.data()
    if (data !== world) {
      flock?.dispose?.()
      world = data
      flock = data?.settings.look === LOOK_MARS ? marsFlock(game, hooks, data) : undefined
    }
    return flock
  }
  return {
    precompileMeshes: () => current()?.precompileMeshes?.() ?? [],
    warmCpuDuringBatch: async yieldFrame => { if (current()) await yieldFrame('murmur') },
    renderUpdate: (dt, alpha) => current()?.renderUpdate?.(dt, alpha),
    dispose: () => { flock?.dispose?.(); flock = undefined; world = null },
  }
}

function marsFlock(game: Game, hooks: MurmurGameHooks, world: TerrainData): System {
  const home = habitat(world, hooks.heightAt, worldLavaAltitude.value)
  const flight = new Flight(home, MURMUR_CAPACITY, waterTime(), hooks.heightAt, worldLavaAltitude.value)
  const reply = new GreetingReply('murmur')
  const g = birdGeometry()
  g.instanceCount = 0
  const buffers = flight.controls.map((array, i) => {
    const buffer = new THREE.InstancedBufferAttribute(array, 4)
    g.setAttribute('murmur' + i, buffer)
    return buffer
  })
  const phases = Float32Array.from({ length: MURMUR_CAPACITY }, (_, i) => hash01(home.seed, i))
  g.setAttribute('wingPhase', new THREE.InstancedBufferAttribute(phases, 1))
  const mat = new THREE.MeshBasicNodeMaterial({
    side: THREE.DoubleSide, transparent: true, depthWrite: false, forceSinglePass: true,
  })
  // Opt out of the air volume shortcut for basic materials. The scene fog
  // will evaluate the same per-fragment atmosphere as the neighbouring rock.
  mat.userData.airVolume = false
  const light = uniform(featherLight(new THREE.Color(), hooks.light))
  const centre = uniform(new THREE.Vector3())
  const weights = uniform(new THREE.Vector4()), velocity = uniform(new THREE.Vector4())
  const flap = uniform(new THREE.Vector2()), span = uniform(1)
  const points = buffers.map((_, i) => attribute('murmur' + i, 'vec4'))
  const blend = (v: typeof weights) => points[0].mul(v.x).add(points[1].mul(v.y))
    .add(points[2].mul(v.z)).add(points[3].mul(v.w))
  const bird = blend(weights)
  setWings(mat, centre.add(bird.xyz), blend(velocity).xyz.add(vec3(.0001, 0, 0)),
    bird.w.max(0), attribute('wingPhase', 'float'), flap, span, float(1),
    { rest: bird.w.negate().max(0), light })

  const mesh = new THREE.Mesh(g, mat)
  mesh.name = 'murmur'
  mesh.userData.home = home
  mesh.frustumCulled = false
  mesh.matrixAutoUpdate = false
  mesh.visible = false
  registerAcrossWater(mesh, 'above')
  game.scene.add(mesh)

  const shapes = new WeakMap<THREE.Object3D, MurmurShape | null>()
  /** Sample a vehicle's drawing a slice at a time, off the frame's critical path. */
  const learn = (vehicle: MurmurVehicle): Promise<void> => {
    if (shapes.has(vehicle.object)) return Promise.resolve()
    shapes.set(vehicle.object, null)
    return sampleVehicleShape(vehicle.object, home.seed, () => new Promise(done => setTimeout(done, 0)))
      .then(shape => {
        if (shape) shapes.set(vehicle.object, shape)
        // Nothing visible to draw yet (a vehicle still arriving): look again in a moment.
        else setTimeout(() => shapes.delete(vehicle.object), 1000)
      }, () => { shapes.delete(vehicle.object) })
  }

  // Read poses only when planning the next leg. Vehicle direction, camera
  // angle and speed play no part in any individual's flight.
  let guest: Visitor | undefined, model: MurmurVehicle | undefined
  function consider(id: number, vehicle: MurmurVehicle) {
    if (guest && guest.id <= id) return
    const nearby = relativeVisitor(home, world.size, id, vehicle.body.translation())
    if (nearby) { guest = nearby; model = vehicle }
  }
  function visitor(): Visitor | undefined {
    guest = model = undefined
    const me = hooks.self()
    consider(me.id, me.vehicle)
    for (const other of hooks.others()) if (!isBotId(other.id)) consider(other.id, other.vehicle)
    return guest
  }
  function drawing(id: number): MurmurShape | null {
    if (!model || guest?.id !== id) return null
    if (!shapes.has(model.object)) void learn(model)
    return shapes.get(model.object) ?? null
  }

  const at = { x: wrapCoord(home.x, world.size), y: home.y, z: wrapCoord(home.z, world.size) }
  const mark: WildlifeMark = { x: at.x, z: at.z, kind: 'murmur' }
  setActiveMurmur(() => mesh.visible ? at : null)
  const unregisterMark = registerWildlifeMarkSource(emit => { if (mesh.visible) emit(mark) })

  return {
    precompileMeshes: () => [mesh],
    renderUpdate: dt => {
      featherLight(light.value, hooks.light)
      if (game.isPaused) return
      const time = waterTime()
      reply.sample(time, home, world.size, flight.subject >= 0)
      if (reply.began) flight.greet()
      const changed = flight.advance(dt, time, visitor, drawing, murmurDrawingLength.value)
      if (changed >= 0) buffers[changed].needsUpdate = true
      weights.value.fromArray(flight.weights)
      velocity.value.fromArray(flight.velocity)
      flap.value.set(time * FLAP_HZ[0] % 1, time * FLAP_HZ[1] % 1)
      // Only the draw wraps, at a distance where every wing has faded out.
      const eye = game.camera.position
      centre.value.set(nearestImage(home.x, eye.x, world.size), home.y, nearestImage(home.z, eye.z, world.size))
      const count = Math.max(0, Math.min(MURMUR_CAPACITY, Math.round(murmurBirds.value)))
      span.value = wingspan(count)
      g.instanceCount = count
      mesh.visible = count > 0
    },
    dispose: () => {
      unregisterMark()
      setActiveMurmur(null)
      unregisterAcrossWater(mesh)
      game.scene.remove(mesh)
      g.dispose()
      mat.dispose()
    },
  }
}
