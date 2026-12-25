/**
 * Rey on the stand (#1065), alive, beside the animals. The body and every movement are the game's own `ReyRig`,
 * told the same things the game tells it each frame, so a change to Rey shows here with no change to this file.
 *
 * A boot stays where it came down, so Rey really walks: through an empty world of flat ground, which the stand
 * moves back under the camera. Rey keeps an eye on whoever is looking, where the pose says so.
 */
import * as THREE from 'three/webgpu'
import { ReyRig } from '../../vehicles/rey/ReyRig'
import type { ReyDetail } from '../../vehicles/rey/detail'
import { REY_REST_HEIGHT, reyRunAt, reyWalkSpeed } from '../../vehicles/rey/params'
import type { ReyTerrainProbe } from '../../vehicles/rey/footGait'
import { setDayClock } from '../../world/sky/dayCycle'
import { Patch } from './animalStand'
import type { Exhibit, Model } from './types'

/** `speed` in metres a second, `sees` for a gaze on the camera, `lasts` how long before the next, seconds. */
interface Pose { id: string; label: string; lasts: number; speed?: () => number; sees?: boolean; waving?: boolean }
export const POSES: readonly Pose[] = [
  { id: 'standing', label: 'Standing', lasts: 9 },
  { id: 'looking-at-you', label: 'Looking at you', lasts: 6, sees: true },
  { id: 'waving', label: 'Waving', lasts: 4, sees: true, waving: true },
  // Below the pace the gait itself calls a run, and at the pace the game's own keys give.
  { id: 'walking', label: 'Walking', lasts: 8, speed: () => .6 * reyRunAt.value },
  { id: 'running', label: 'Running', lasts: 8, speed: () => Math.max(1.5 * reyRunAt.value, reyWalkSpeed.value) },
]
const LEVELS = ['near', 'middle', 'far'] as const
/** Time to settle into a pose before it is shown, and how long one chosen pose runs before it starts over, seconds. */
const LEAD = 2, KEPT = 120
/** How often each pose is looked at, a tenth of a second apart, to see what of Rey moves. */
const LOOKS = 10, VISITOR = new THREE.Vector3(0, 1, 6)
/** What the room's clock says when Rey steps on the stand, seconds. */
const NOON = 1_800_000_000
/** The colours a new player has. */
const BODY = '#1768b4', ACCENT = '#49e6ff'

const flat: ReyTerrainProbe = (x, z, _, out) => { out.point.set(x, 0, z); out.normal.set(0, 1, 0); return true }

/** What the rig is told on level ground, at a pace in metres a second. */
const onFoot = (dt: number, reset: boolean, pace: number) => ({
  dt, reset, speed: pace, forwardSpeed: pace, lateralSpeed: 0, verticalSpeed: 0, steer: 0, grounded: true, boardBlend: 0,
  bankRad: 0, glideBlend: 0, towed: false, crouch: 0, terrain: flat,
})

/** The box round everything drawn of an object as it is posed now, or round every so many points of it. */
export function boundsOf(object: THREE.Object3D, every = 1): THREE.Box3 {
  const box = new THREE.Box3(), corner = new THREE.Vector3()
  object.updateMatrixWorld(true)
  object.traverseVisible(node => {
    const mesh = node as THREE.Mesh
    if (!mesh.isMesh) return
    for (let i = 0; i < mesh.geometry.attributes.position.count; i += every) box.expandByPoint(mesh.getVertexPosition(i, corner).applyMatrix4(mesh.matrixWorld))
  })
  return box
}

/** Rey standing still, boots on the ground at the origin and facing +Z, for something else to be measured by. */
export function stillRey(): { object: THREE.Object3D; dispose(): void } {
  const object = new THREE.Group(), rig = new ReyRig()
  let clock = NOON
  setDayClock(() => clock)
  rig.setColors(BODY, ACCENT)
  rig.object.position.y = REY_REST_HEIGHT
  // The boots find their places before Rey is moved anywhere.
  for (let t = 0; t < LEAD; t += 1 / 30) { clock += 1 / 30; rig.update(onFoot(1 / 30, !t, 0)) }
  object.rotation.y = Math.PI
  object.add(rig.object)
  return { object, dispose: () => rig.dispose() }
}

export function standRey(camera: THREE.Object3D): Model {
  const object = new THREE.Group(), shift = new THREE.Group(), world = new THREE.Group(), rig = new ReyRig()
  const eyes = new THREE.Vector3(), corner = new THREE.Vector3()
  object.name = 'Rey'
  // Facing whoever opens the page, a little to one side, as the animals do.
  object.rotation.y = Math.PI / 2
  object.add(shift)
  world.add(rig.object)
  rig.setColors(BODY, ACCENT)
  let visitor = camera.position, clock = NOON, showing = 0, chosen = '', left = 0, night = false

  const step = (dt: number, reset = false) => {
    const { speed = () => 0, sees, waving } = POSES[showing], pace = speed()
    clock += dt
    setDayClock(() => clock)
    rig.object.position.z -= pace * dt
    if (sees) { shift.updateWorldMatrix(true, false); shift.worldToLocal(eyes.copy(visitor)) }
    // Where a boot is planted is a place in Rey's own world, and the stand moves that world.
    world.removeFromParent()
    rig.update({ ...onFoot(dt, reset, pace), waving, attention: sees ? eyes : undefined })
    shift.position.z = -rig.object.position.z
    shift.add(world)
  }
  const go = (n: number) => {
    showing = n
    left = chosen ? KEPT : POSES[n].lasts
    rig.object.position.set(0, REY_REST_HEIGHT, 0)
    step(0, true)
    for (let t = 0; t < LEAD; t += 1 / 30) step(1 / 30)
  }
  go(0)

  object.updateMatrixWorld(true)
  const box = boundsOf(rig.object)
  const radius = box.getSize(corner).length() * .5
  object.position.copy(box.getCenter(corner)).negate()
  const patch = new Patch(1.5 * radius, () => 0)
  world.add(patch.mesh)
  const lay = () => patch.lay(rig.object.position.x, 0, rig.object.position.z)
  lay()

  return {
    object, radius: .84 * radius, dry: true,
    get daylight() { return night ? 0 : .9 },
    choices: () => [
      { id: 'pose', label: 'Pose', value: chosen, options: [{ value: '', label: 'Each in turn' }, ...POSES.map(({ id, label }) => ({ value: id, label }))],
        set(value) { chosen = value; go(Math.max(0, POSES.findIndex(pose => pose.id === value))); lay() } },
      { id: 'detail', label: 'Detail', value: LEVELS[rig.detail], options: [{ value: 'near', label: 'Near' }, { value: 'middle', label: 'Middle' }, { value: 'far', label: 'Far' }],
        set(value) { rig.setDetail(Math.max(0, LEVELS.indexOf(value as typeof LEVELS[number])) as ReyDetail) } },
      { id: 'light', label: 'Light', value: night ? 'night' : 'day', options: [{ value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }],
        set(value) { night = value === 'night' } },
    ],
    through(look) {
      const was = showing
      // Somebody to look at, wherever the page has its camera by then: otherwise the eyes might not move at all.
      visitor = VISITOR
      for (let n = 0; n < POSES.length; n++) { go(n); for (let k = 0; k < LOOKS; k++) { step(.1); look() } }
      visitor = camera.position
      go(was)
      lay()
    },
    update(dt) {
      step(dt)
      if ((left -= dt) <= 0) go(chosen ? showing : (showing + 1) % POSES.length)
      lay()
    },
    dispose() { rig.dispose(); patch.dispose() },
  }
}

export const exhibits: Exhibit[] = [{ id: 'rey', label: 'Rey', category: 'NPCs', single: true, build: (_, { camera }) => standRey(camera) }]
