/**
 * The Murmur in the game (issue #1094): the one hook that puts the flock in a Mars world.
 *
 * Mars is hidden from the lobby during the private playtest, and this changes nothing about
 * that. In any other world the flock's mesh is not drawn and nothing here does any work.
 *
 * Everything the flock is given is the room's: the world seed and ground, the room clock and
 * the people in the room. Its home and the seas its arrow points at are computed from the
 * generated world, so every client places them alike.
 */
import * as THREE from 'three/webgpu'
import { worldLavaAltitude } from '../../../shared/params'
import { isBotId } from '../../../shared/protocol'
import { nearestImage, wrapCoord } from '../../../shared/wrap'
import type { Game, System } from '../../core/Game'
import type { TerrainData } from '../terrain/generate'
import { LOOK_MARS } from '../terrain/marsRegolith'
import { rng } from '../terrain/noise'
import { hasMarsOceans } from '../terrain/settings'
import { waterTime } from '../water/seaWaves'
import { registerWildlifeMarkSource, type WildlifeMark } from '../wildlifeMarks'
import { setActiveMurmur, type MurmurPlace } from './active'
import { murmurPlace } from './mark'
import { Murmur } from './Murmur'
import type { MurmurFrame, MurmurHome, MurmurPerson } from './score'
import { sampleVehicleShape, type MurmurShape } from './shape'
import { ViewFollower } from './view'

/** What the flock needs of a vehicle: any vehicle has these. */
export interface MurmurVehicle {
  object: THREE.Object3D
  body: {
    translation(): { x: number; y: number; z: number }
    linvel(): { x: number; y: number; z: number }
    rotation(): { x: number; y: number; z: number; w: number }
  }
}

export interface MurmurGameHooks {
  /** The generated world in play, or null before one exists. */
  data(): TerrainData | null
  /** Ground height at a point of the world in play. */
  heightAt(x: number, z: number): number
  /** This player's room id (0 offline) and vehicle. */
  self(): { id: number; vehicle: MurmurVehicle }
  /** Everyone else in the room with their vehicles. Bots are passed over here. */
  others(): Iterable<{ id: number; vehicle: MurmurVehicle }>
}

/** The flock flies this high over its home ground, metres. */
const HOME_HEIGHT = 45
/** Home is within this many metres of the arrival pads, well inside the flock's reach: a newcomer is greeted. */
const HOME_RANGE = 250
/** One place is kept for each square of the world's grid this many samples across that has sea in it. */
const SEA_STRIDE = 16
/** Water shallower than this is wet sand, not a sea worth a visit, metres. */
const SEA_DEPTH = 0.3

/** Home: the highest of a handful of places the seed picks round the arrival pads. */
function homeOf(data: TerrainData, heightAt: (x: number, z: number) => number): MurmurHome {
  const random = rng(data.seed ^ 0x686f6d65)
  const pad = data.layout.spawns[0]
  let x = pad.x, z = pad.z, top = -Infinity
  for (let i = 0; i < 48; i++) {
    const far = HOME_RANGE * Math.sqrt(random()), way = random() * Math.PI * 2
    const px = pad.x + far * Math.cos(way), pz = pad.z + far * Math.sin(way)
    const h = heightAt(px, pz)
    if (h > top) { top = h; x = px; z = pz }
  }
  return { seed: data.seed, x, y: (Number.isFinite(top) ? top : 0) + HOME_HEIGHT, z }
}

/** The deepest place of each square with sea in it, as x and z pairs, down to a pool. Empty on a world with no sea. */
function seasOf(data: TerrainData, sea: number): Float32Array {
  if (!hasMarsOceans(data.settings)) return new Float32Array(0)
  const out: number[] = []
  const n = data.resolution, half = data.size / 2
  for (let iz = 0; iz < n; iz += SEA_STRIDE) {
    for (let ix = 0; ix < n; ix += SEA_STRIDE) {
      let low = sea - SEA_DEPTH, at = -1
      for (let z = iz; z < Math.min(n, iz + SEA_STRIDE); z++) {
        for (let x = ix; x < Math.min(n, ix + SEA_STRIDE); x++) if (data.heights[z * n + x] < low) low = data.heights[at = z * n + x]
      }
      if (at >= 0) out.push(-half + (at % n) * data.cell, -half + Math.floor(at / n) * data.cell)
    }
  }
  return new Float32Array(out)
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
    warmCpuDuringBatch: async yieldFrame => current()?.warmCpuDuringBatch?.(yieldFrame),
    renderUpdate: (dt, alpha) => current()?.renderUpdate?.(dt, alpha),
    dispose: () => { flock?.dispose?.(); flock = undefined; world = null },
  }
}

function marsFlock(game: Game, hooks: MurmurGameHooks, world: TerrainData): System {
  let seaAt = Number.NaN
  const home = homeOf(world, hooks.heightAt)
  let seas: Float32Array = new Float32Array(0)
  const people: MurmurPerson[] = []
  const pool: MurmurPerson[] = []
  const vehicles = new Map<number, MurmurVehicle>()
  // A vehicle's drawing, kept as long as the vehicle is. null while it is being sampled.
  const shapes = new WeakMap<THREE.Object3D, MurmurShape | null>()
  // Which way each person's driver looks, kept while they are here.
  const views = new Map<number, ViewFollower>()
  let since = 0
  const target = { x: 0, z: 0 }

  const settle = (): void => {
    const sea = worldLavaAltitude.value
    if (sea !== seaAt) { seaAt = sea; seas = seasOf(world, sea) }
  }
  /** Sample a vehicle's drawing a slice at a time, off the frame's critical path. */
  const learn = (vehicle: MurmurVehicle, pause?: () => Promise<void>): Promise<void> => {
    if (shapes.has(vehicle.object)) return Promise.resolve()
    shapes.set(vehicle.object, null)
    return sampleVehicleShape(vehicle.object, home.seed, pause ?? (() => new Promise(done => setTimeout(done, 0))))
      .then(shape => {
        if (shape) shapes.set(vehicle.object, shape)
        // Nothing visible to draw yet (a vehicle still arriving): look again in a moment.
        else setTimeout(() => shapes.delete(vehicle.object), 1000)
      }, () => { shapes.delete(vehicle.object) })
  }
  const add = (id: number, vehicle: MurmurVehicle): void => {
    const p = pool[people.length] ?? (pool[people.length] = { id: 0, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, qx: 0, qy: 0, qz: 0, qw: 1, view: new ViewFollower() })
    const at = vehicle.body.translation(), v = vehicle.body.linvel(), q = vehicle.body.rotation()
    const size = world.size
    p.id = id
    // One agreed copy of a wrapping world for every client: the copy nearest the flock's home.
    p.x = size ? nearestImage(at.x, home.x, size) : at.x
    p.z = size ? nearestImage(at.z, home.z, size) : at.z
    p.y = at.y
    p.vx = v.x; p.vy = v.y; p.vz = v.z
    p.qx = q.x; p.qy = q.y; p.qz = q.z; p.qw = q.w
    let view = views.get(id)
    if (!view) views.set(id, view = new ViewFollower())
    p.view = view.step(p, since, hooks.heightAt)
    people.push(p)
    vehicles.set(id, vehicle)
  }

  const murmur = new Murmur(game.scene, {
    home: () => home,
    roomTime: () => waterTime(),
    people: () => {
      people.length = 0
      vehicles.clear()
      const me = hooks.self()
      add(me.id, me.vehicle)
      for (const other of hooks.others()) if (!isBotId(other.id)) add(other.id, other.vehicle)
      if (views.size > people.length) for (const id of views.keys()) if (!vehicles.has(id)) views.delete(id)
      return people
    },
    shape: id => {
      const vehicle = vehicles.get(id)
      if (!vehicle) return null
      if (!shapes.has(vehicle.object)) void learn(vehicle)
      return shapes.get(vehicle.object) ?? null
    },
    ground: (x, z) => hooks.heightAt(x, z),
    // The nearest sea to the vehicle being drawn.
    target: subject => {
      if (seas.length === 0) return null
      const size = world.size
      let best = Infinity
      for (let i = 0; i < seas.length; i += 2) {
        const x = size ? nearestImage(seas[i], subject.x, size) : seas[i]
        const z = size ? nearestImage(seas[i + 1], subject.z, size) : seas[i + 1]
        const d = (x - subject.x) * (x - subject.x) + (z - subject.z) * (z - subject.z)
        if (d < best) { best = d; target.x = x; target.z = z }
      }
      return target
    },
    shift: (frame: MurmurFrame, out) => {
      const size = world.size
      if (!size) return
      const eye = game.camera.position
      out.x = nearestImage(frame.anchor[0], eye.x, size) - frame.anchor[0]
      out.z = nearestImage(frame.anchor[2], eye.z, size) - frame.anchor[2]
    },
  })
  murmur.mesh.visible = false

  // One place for the map and Search, and none while the flock is not drawn.
  const at = { x: 0, y: 0, z: 0 }
  const mark: WildlifeMark = { x: 0, z: 0, kind: 'murmur' }
  const place: MurmurPlace = () => {
    if (!murmur.mesh.visible) return null
    murmurPlace(murmur.frame, at)
    // The frame is on the copy of the world nearest the flock's home, which may lie past the world's edge.
    at.x = wrapCoord(at.x, world.size); at.z = wrapCoord(at.z, world.size)
    return at
  }
  setActiveMurmur(place)
  const unregisterMark = registerWildlifeMarkSource(emit => {
    if (!place()) return
    mark.x = at.x; mark.z = at.z
    emit(mark)
  })

  return {
    precompileMeshes: () => [murmur.mesh],
    // The player's own drawing is sampled under the covered entry, never in the first frames of play.
    warmCpuDuringBatch: async (yieldFrame: (label: string) => Promise<void>) => {
      await yieldFrame('murmur')
      settle()
      await learn(hooks.self().vehicle, () => yieldFrame('murmur'))
    },
    renderUpdate: dt => {
      settle()
      if (game.isPaused) return
      since = dt
      murmur.update()
    },
    dispose: () => { unregisterMark(); setActiveMurmur(null); murmur.dispose() },
  }
}
