/**
 * The beluga on the stand (#1065), in the laboratory's water. It has no world of its own yet and needs none for this:
 * its model and its three moments are the game's, and the stand only gives them the seconds, so a change to either
 * shows here with no change to this file.
 */
import * as THREE from 'three/webgpu'
import { belugaMoment, buildBeluga } from '../../world/creatures/iceFauna/models/beluga'
import { newWhalePose } from '../../world/creatures/iceFauna/pose'
import { iceSkin } from '../../world/creatures/iceFauna/skin'
import { FaunaBatch } from '../../world/creatures/worldFauna/batch'
import { randomStream } from '../../world/creatures/worldFauna/sculpt'
import { skinPlacer } from '../../world/creatures/worldFauna/skin'
import type { Exhibit, Model, View } from './types'

const MOMENTS = [{ id: 'swim', label: 'Swimming' }, { id: 'curious', label: 'Turning to look' }, { id: 'push', label: 'Pursing its lips' }] as const
/** How long each of them takes, seconds. It ends as it begins, and as the others begin. */
export const LONG = 8
/** How often a moment is looked at to frame all of the whale, and how much water is left round it, metres. */
const LOOKS = 16, ROUND = .15
/** Where whoever it turns to waits, off its right cheek, metres, and the lens they look through. */
const VISITOR = new THREE.Vector3(3.5, .82, 2.45), LENS = 34
/** How much higher than the others the last of them is watched from, radians. */
const OVER = .13
const LEVELS = ['near', 'middle', 'far'] as const

const from = (pitch: number): View => ({ yaw: Math.atan2(VISITOR.x, VISITOR.z), pitch, lens: LENS })
const LEVEL = from(Math.atan2(VISITOR.y, Math.hypot(VISITOR.x, VISITOR.z))), ABOVE = from(LEVEL.pitch + OVER)

export function standBeluga(): Model {
  const object = new THREE.Group(), frame = new THREE.Box3(), corner = new THREE.Vector3(), p = newWhalePose()
  object.name = 'Beluga stand'
  let whale!: ReturnType<typeof buildBeluga>, batch!: FaunaBatch, skin!: ReturnType<typeof iceSkin>
  let chosen = '', t = 0, level = 0, phone = false, night = false

  /** Which moment it is. One after another, unless one was chosen. */
  const now = () => MOMENTS.find(each => each.id === chosen) ?? MOMENTS[Math.floor(t / LONG) % MOMENTS.length]
  const show = () => {
    belugaMoment(now().id, t, p)
    whale.model.pose(p, t)
    whale.root.userData.level = level
    batch.sync()
  }
  const make = () => {
    skin = iceSkin(phone); batch = new FaunaBatch()
    whale = buildBeluga({ mobile: phone, batch, palette: skin, random: randomStream(1065) })
    object.add(whale.root)
    batch.build(object, skin.fur, skin.polished, false)
    show()
  }
  const drop = () => { whale.root.removeFromParent(); batch.dispose(); skin.dispose() }
  make()

  // All of it in all three moments, so the picture never moves.
  const identity = new THREE.Matrix4()
  for (let n = 0; n < LOOKS * MOMENTS.length; n++) {
    t = n * LONG / LOOKS
    show()
    object.updateMatrixWorld(true)
    object.traverseVisible(node => {
      const mesh = node as THREE.SkinnedMesh
      if (!mesh.isSkinnedMesh) return
      const at = skinPlacer(mesh, identity)
      for (let i = 0; i < mesh.geometry.attributes.position.count; i += 3) frame.expandByPoint(at(i, corner))
    })
  }
  frame.expandByScalar(ROUND)
  t = 0
  show()

  return {
    object, frame,
    caption: `Beluga, ${whale.model.length} m long`,
    // Each in turn is watched from one place.
    get view() { return chosen === 'push' ? ABOVE : LEVEL },
    get daylight() { return night ? 0 : .9 },
    choices: () => [
      { id: 'pose', label: 'Pose', value: chosen, options: [{ value: '', label: 'Each in turn' }, ...MOMENTS.map(({ id, label }) => ({ value: id, label }))],
        set(value) { chosen = value; t = 0; show() } },
      { id: 'detail', label: 'Detail', value: LEVELS[level], options: [{ value: 'near', label: 'Near' }, { value: 'middle', label: 'Middle' }, { value: 'far', label: 'Far' }],
        set(value) { level = Math.max(0, LEVELS.indexOf(value as typeof LEVELS[number])); show() } },
      { id: 'shapes', label: 'Shapes', value: phone ? 'phone' : 'desktop', options: [{ value: 'desktop', label: 'Desktop' }, { value: 'phone', label: 'Phone' }],
        set(value) { if (phone === (value === 'phone')) return; phone = !phone; drop(); make() } },
      { id: 'light', label: 'Light', value: night ? 'night' : 'day', options: [{ value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }],
        set(value) { night = value === 'night' } },
    ],
    through(look) {
      const was = { chosen, t }
      chosen = ''
      for (let n = 0; n < LOOKS * MOMENTS.length; n++) { t = n * LONG / LOOKS; show(); look() }
      ;({ chosen, t } = was)
      show()
    },
    update(dt) { t += dt; show() },
    dispose: drop,
  }
}

export const exhibits: Exhibit[] = [{ id: 'beluga', label: 'Beluga', category: 'NPCs', single: true, build: () => standBeluga() }]
