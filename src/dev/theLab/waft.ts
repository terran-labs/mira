/**
 * The Waft on the stand (#1098): one gardener over the mushroom it tends, with Rey standing beside it to measure it
 * by. Its builder brings the mushroom and says when it does what. The stand brings the clock, so a new shape or
 * movement shows here with no change to the laboratory.
 */
import * as THREE from 'three/webgpu'
import { createWaftStudy } from '../../world/creatures/waft'
import type { Bell, Detail } from '../../world/creatures/waft/shape'
import { Patch } from './animalStand'
import { boundsOf, stillRey } from './rey'
import type { Exhibit, Model, View } from './types'

const SEED = 1098
/** Where Rey stands, metres: beside it seen from ahead, and behind it seen from its side, so neither hides the other. */
const REY = new THREE.Vector3(-1.9, 0, -1.5)
/** What is left round both of them, metres. It is watched this often, for this long, before it is framed, seconds: its sleeves trail in no step with its rounds. */
const ROUND = .25, LOOKS = 56, WATCHED = 84
/** A long lens, so that Rey, a little farther off, is not drawn smaller. */
const LENS = 6
const FRONT: View = { yaw: 0, pitch: .07, lens: LENS }, PROFILE: View = { ...FRONT, yaw: Math.PI / 2 }
/** Its hands at work, past the edge of the mushroom: from how far round and how far above them, radians, and how much round them, metres. */
const ASIDE = 35 * Math.PI / 180, ABOVE = 15 * Math.PI / 180, ACROSS = 2.6
/** When they are at it, seconds, and how far over them the middle of that picture is, so that its face is in it too, metres. */
const AT_WORK = 12, OVER = .6
const LEVELS = ['near', 'middle', 'far'] as const

export function standWaft(camera: THREE.Object3D): Model {
  const object = new THREE.Group(), rey = stillRey(), eyes = new THREE.Vector3()
  object.name = 'Waft beside Rey'
  rey.object.position.copy(REY)
  object.add(rey.object)
  let study!: ReturnType<typeof createWaftStudy>, level: typeof LEVELS[number] = 'near', phone = false, bell: Bell = 'husk'
  let light = 'day', view = '', chosen = '', t = 0

  const pose = () => {
    const moment = study.moments.find(({ id }) => id === chosen)
    // A chosen moment plays to its end and back, so it never jumps to its start.
    const seconds = moment ? moment.at + moment.lasts * (.5 - .5 * Math.cos(Math.PI * t / moment.lasts)) : t
    study.update(seconds, object.worldToLocal(eyes.copy(camera.position)), light === 'day' ? 0 : 1)
  }
  const make = () => {
    const detail: Detail = phone && level === 'near' ? 'phone' : level
    study = createWaftStudy(SEED, detail, bell)
    study.root.traverse(node => { node.castShadow = true; node.receiveShadow = node.name === 'Mushroom' })
    object.add(study.root)
    object.updateMatrixWorld(true)
    pose()
  }
  const remake = () => { study.dispose(); make() }
  make()

  const stands = boundsOf(rey.object), waft = boundsOf(study.root.getObjectByName('Waft')!), tall = waft.max.y - waft.min.y
  /** What the picture holds, whichever moment is shown. One mantle is wider than the other. */
  const frames = new Map<Bell, THREE.Box3>()
  const frame = () => {
    const known = frames.get(bell)
    if (known) return known
    const box = stands.clone(), was = { chosen, t }
    chosen = ''
    for (let n = 0; n < LOOKS; n++) { t = n * WATCHED / LOOKS; pose(); box.union(boundsOf(study.root, 5)) }
    ;({ chosen, t } = was)
    pose()
    box.expandByScalar(ROUND)
    // The floor is where the picture ends.
    box.min.y = 0
    frames.set(bell, box)
    return box
  }
  t = AT_WORK
  pose()
  object.updateMatrixWorld(true)
  const hands = new THREE.Vector3()
  for (const side of ['Left', 'Right']) hands.add(study.root.getObjectByName(side + ' hand')!.getWorldPosition(new THREE.Vector3()))
  const views: readonly { id: string; label: string; view: View }[] = [
    { id: 'front', label: 'Front', view: FRONT }, { id: 'profile', label: 'Profile', view: PROFILE },
    { id: 'hands', label: 'Its hands at work', view: { yaw: ASIDE, pitch: ABOVE, lens: 30, at: hands.divideScalar(2).add(new THREE.Vector3(0, OVER, 0)), across: ACROSS } },
  ]
  t = 0
  pose()
  const middle = frame().getCenter(new THREE.Vector3()), patch = new Patch(.75 * frame().getSize(new THREE.Vector3()).length(), () => 0)
  patch.lay(middle.x, 0, middle.z)
  object.add(patch.mesh)

  return {
    object, dry: true,
    get frame() { return frame() },
    caption: `Waft ${tall.toFixed(1)} m from its fingertips to its crown, Rey ${stands.max.y.toFixed(1)} m`,
    get view() { return views.find(({ id }) => id === view)?.view },
    get daylight() { return light === 'day' ? .9 : 0 },
    get unlit() { return light === 'own' },
    choices: () => [
      { id: 'view', label: 'View', value: view, options: [{ value: '', label: 'Walk round it' }, ...views.map(({ id, label }) => ({ value: id, label }))],
        set(value) {
          view = value
          // They are looked at while they work.
          if (value === 'hands' && !chosen) { chosen = 'tend'; t = 0; pose() }
        } },
      { id: 'pose', label: 'Pose', value: chosen, options: [{ value: '', label: 'Each in turn' }, ...study.moments.map(({ id, label }) => ({ value: id, label }))],
        set(value) { chosen = value; t = 0; pose() } },
      { id: 'detail', label: 'Detail', value: level, options: [{ value: 'near', label: 'Near' }, { value: 'middle', label: 'Middle' }, { value: 'far', label: 'Far' }],
        set(value) { level = LEVELS.find(each => each === value) ?? 'near'; remake() } },
      { id: 'shapes', label: 'Shapes', value: phone ? 'phone' : 'desktop', options: [{ value: 'desktop', label: 'Desktop' }, { value: 'phone', label: 'Phone' }],
        set(value) { phone = value === 'phone'; remake() } },
      { id: 'mantle', label: 'Mantle', value: bell, options: [{ value: 'husk', label: 'Husk' }, { value: 'petals', label: 'Petals' }],
        set(value) { bell = value === 'petals' ? 'petals' : 'husk'; remake() } },
      { id: 'light', label: 'Light', value: light, options: [{ value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }, { value: 'own', label: 'Only its own' }],
        set(value) { light = value } },
    ],
    own(node) { while (node.parent && node.name !== 'Waft') node = node.parent; return node.name === 'Waft' },
    through(look) {
      const was = { chosen, t }
      chosen = ''
      for (let n = 0; n < LOOKS; n++) { t = n * WATCHED / LOOKS; pose(); look() }
      ;({ chosen, t } = was)
      pose()
    },
    update(dt) { t += dt; pose() },
    dispose() { study.dispose(); rey.dispose(); patch.dispose() },
  }
}

export const exhibits: Exhibit[] = [{ id: 'waft', label: 'Waft beside Rey', category: 'NPCs', single: true, build: (_, { camera }) => standWaft(camera) }]
