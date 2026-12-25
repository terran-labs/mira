/**
 * Bigfoot on the stand (#1099), in the build the owner chose on 24 December 2026, "C. Long reach". The body and the
 * walk are the game's own, a pure function of the seconds they are given, so a change there shows here with no change
 * to this file. He walks over flat ground that the stand moves back under the camera, and looks back at whoever opens
 * the page.
 */
import * as THREE from 'three/webgpu'
import { bigfootSpecies, createBigfoot, moments } from '../../world/creatures/bigfoot'
import { Patch } from './animalStand'
import type { Exhibit, Model } from './types'

const STUDY = 2
const LEVELS = ['near', 'middle', 'far'] as const
/** One step of each foot at full stride, seconds. */
const { stride, speed } = bigfootSpecies(STUDY).walk, CYCLE = stride / speed
const LAST = moments[moments.length - 1].to
/** The end of a loop passes into the moment before its start, over this long, seconds. */
const JOIN = .4
/** How often his whole walk is looked at to see what of him moves. */
const LOOKS = 48

/** The part of his walk shown over and over for a moment: whole steps at full stride, so his feet meet themselves where it starts again. */
function loopOf(id: string): { from: number; long: number } | undefined {
  // His first steps are short, so the walk is the one he goes on with after the look back.
  if (id === 'walk') return { from: LAST + JOIN, long: CYCLE }
  const one = id === 'look' && moments.find(each => each.id === id)
  return one ? { from: one.from, long: Math.ceil((one.to - one.from) / CYCLE) * CYCLE } : undefined
}

/** Seconds of his walk shown after `t` on the stand. Standing goes there and back. */
export function momentAt(id: string, t: number): number {
  const loop = loopOf(id)
  if (loop) return loop.from + t % loop.long
  const one = moments.find(each => each.id === id)
  if (!one) return t % LAST
  const { from, to } = one, long = to - from
  return from + long - Math.abs(t % (2 * long) - long)
}

export function standBigfoot(camera: THREE.Object3D): Model {
  const object = new THREE.Group(), shift = new THREE.Group(), walker = createBigfoot({ study: STUDY })
  const eyes = new THREE.Vector3(), corner = new THREE.Vector3(), box = new THREE.Box3()
  // Towards whoever opens the page, a little to one side, as the animals do. He walks along +Z.
  object.rotation.y = -Math.PI / 2
  object.add(shift)
  shift.add(walker.object)
  let shown = 0, chosen = '', level: 0 | 1 | 2 = 0, night = false
  const joints: { joint: THREE.Object3D; at: THREE.Vector3; turn: THREE.Quaternion }[] = []
  walker.root.traverse(joint => { if (joint !== walker.root) joints.push({ joint, at: new THREE.Vector3(), turn: new THREE.Quaternion() }) })

  walker.update(0)
  object.updateMatrixWorld(true)
  walker.object.traverseVisible(node => {
    const mesh = node as THREE.Mesh
    if (!mesh.isMesh) return
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) box.expandByPoint(mesh.getVertexPosition(i, corner).applyMatrix4(mesh.matrixWorld))
  })
  const radius = box.getSize(corner).length() * .5
  object.position.copy(box.getCenter(corner)).negate()
  const patch = new Patch(1.5 * radius, () => 0)
  walker.object.add(patch.mesh)

  const show = () => {
    shift.updateWorldMatrix(true, false)
    shift.worldToLocal(eyes.copy(camera.position))
    const t = momentAt(chosen, shown), loop = loopOf(chosen)
    walker.update(t, eyes)
    const join = loop ? 1 - (loop.from + loop.long - t) / JOIN : 0
    if (loop && join > 0) {
      // His feet meet themselves after whole steps. His breath and his head do not, so they pass over by degrees.
      for (const { joint, at, turn } of joints) { at.copy(joint.position); turn.copy(joint.quaternion) }
      walker.update(t - loop.long, eyes)
      const old = 1 - THREE.MathUtils.smoothstep(join, 0, 1)
      for (const { joint, at, turn } of joints) { joint.position.lerp(at, old); joint.quaternion.slerp(turn, old) }
    }
    shift.position.z = -walker.root.position.z
    patch.lay(walker.root.position.x, 0, walker.root.position.z)
  }
  show()

  return {
    object, radius: .84 * radius, dry: true,
    get daylight() { return night ? 0 : .9 },
    choices: () => [
      { id: 'pose', label: 'Pose', value: chosen, options: [{ value: '', label: 'Each in turn' }, ...moments.map(({ id, label }) => ({ value: id, label }))],
        set(value) { chosen = value; shown = 0; show() } },
      { id: 'detail', label: 'Detail', value: LEVELS[level], options: [{ value: 'near', label: 'Near' }, { value: 'middle', label: 'Middle' }, { value: 'far', label: 'Far' }],
        set(value) { level = Math.max(0, LEVELS.indexOf(value as typeof LEVELS[number])) as 0 | 1 | 2; walker.setLevel(level); show() } },
      { id: 'light', label: 'Light', value: night ? 'night' : 'day', options: [{ value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }],
        set(value) { night = value === 'night' } },
    ],
    through(look) {
      eyes.set(3, 1.7, 4)
      for (let n = 0; n <= LOOKS; n++) { walker.update(n * LAST / LOOKS, eyes); look() }
      show()
    },
    update(dt) { shown += dt; show() },
    dispose() { patch.mesh.removeFromParent(); walker.dispose(); patch.dispose() },
  }
}

export const exhibits: Exhibit[] = [{ id: 'bigfoot', label: 'Bigfoot', category: 'NPCs', single: true, build: (_, { camera }) => standBigfoot(camera) }]
