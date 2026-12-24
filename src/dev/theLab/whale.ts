/**
 * A great whale on the stand (#1089), beside two things whose size everyone knows: the game's own whale shark,
 * drawn by its own renderer, and the buggy. All three are in metres, so what looks twice as long is.
 *
 * The whale has no world yet and needs none for this. The stand gives it a clock and draws whatever its builder
 * makes, so a new shape shows here with no change to the laboratory.
 */
import * as THREE from 'three/webgpu'
import { RECIPE_IDS } from '../../../shared/recipes'
import { skinPlacer } from '../../world/creatures/worldFauna/skin'
import { FaunaBatch } from '../../world/creatures/worldFauna/batch'
import { randomStream, type Coat } from '../../world/creatures/worldFauna/sculpt'
import { buildTropicWhale } from '../../world/creatures/seaFauna/models/tropicWhale'
import { seaSkin } from '../../world/creatures/seaFauna/skin'
import { emptyPlan } from '../../world/water/whaleSharks/plan'
import { WhaleSharks } from '../../world/water/whaleSharks/WhaleSharks'
import { visibleBounds } from '../vehicleLab/logic'
import type { Exhibit, Model, View } from './types'
import { exhibits as vehicles } from './vehicles'

/**
 * What its builder returns: +X ahead and its middle at y = 0. `length` is from its nose to the fork of its tail,
 * metres, and `visitor` is whoever it looks at, in the frame `root` hangs in.
 */
export interface Swimmer { root: THREE.Object3D; pose(t: number, visitor?: THREE.Vector3): void; length: number }

/** A grown whale shark, from its nose to the fork of its tail, metres. */
const SHARK = 14
/** Clear water between one and the next, metres, and how much is left round all three. */
const APART = 1.6, ROUND = .6
/** How long the whale is watched before it is framed, seconds, and how often: it turns more slowly than it strokes. */
const WATCHED = 48, LOOKS = 24
const LEVELS = ['near', 'middle', 'far'] as const
/**
 * Straight from the side, from above and from ahead, through a lens so long that the nearer of two is not drawn
 * bigger: lengths can be read off the picture.
 */
const LENS = 3
const VIEWS: Record<string, View & { label: string }> = {
  side: { label: 'Side', yaw: 0, pitch: 0, lens: LENS },
  top: { label: 'Top', yaw: 0, pitch: Math.PI / 2 - 1e-3, lens: LENS },
  front: { label: 'Front', yaw: -Math.PI / 2, pitch: 0, lens: LENS },
}

/** `buggy` is something else to measure them by, or nothing. */
export function standWhale(build: (ctx: Coat) => Swimmer, camera: THREE.Object3D, buggy?: Model): Model {
  const object = new THREE.Group(), pod = new THREE.Group(), sea = new THREE.Scene(), corner = new THREE.Vector3(), eyes = new THREE.Vector3()
  // Facing whoever opens the page, a little to one side, as the animals do.
  pod.rotation.y = Math.PI
  object.name = 'Great whale'
  object.add(pod, sea)
  let whale!: Swimmer, batch!: FaunaBatch, skin!: ReturnType<typeof seaSkin>
  let level = 0, phone = false, night = false, looking = false, view = '', t = 0

  const pose = () => { whale.pose(t, looking ? pod.worldToLocal(eyes.copy(camera.position)) : undefined); whale.root.userData.level = level; batch.sync() }
  const make = () => {
    skin = seaSkin(phone); batch = new FaunaBatch()
    whale = build({ mobile: phone, batch, palette: skin, random: randomStream(1089) })
    pod.add(whale.root)
    batch.build(pod, skin.fur, skin.polished, false)
    pose()
  }
  const drop = () => { whale.root.removeFromParent(); batch.dispose(); skin.dispose() }
  make()

  const body = new THREE.Box3(), identity = new THREE.Matrix4()
  for (t = 0; t < WATCHED; t += WATCHED / LOOKS) {
    pose()
    object.updateMatrixWorld(true)
    pod.traverseVisible(node => {
      const mesh = node as THREE.SkinnedMesh
      if (!mesh.isSkinnedMesh) return
      const at = skinPlacer(mesh, identity)
      for (let i = 0; i < mesh.geometry.attributes.position.count; i += 3) body.expandByPoint(at(i, corner))
    })
  }
  t = 0
  pose()

  // Its nose level with the whale's, below it and to the side, so that neither hides the other from any of the views.
  const sharks = new WhaleSharks(sea, {
    plan: () => emptyPlan({ seed: 1, size: 2048, sea: 0 }), roomTime: () => 0,
    eye: out => out.set(0, 0, 0), people: () => [], towed: () => false, game: {},
  }, null)
  const unit = new THREE.Box3().setFromBufferAttribute((sea.children[0] as THREE.Mesh).geometry.getAttribute('position') as THREE.BufferAttribute)
  // The shark's own shape has its nose at z = 1/2, and it swims the way the whale does.
  const shark = new THREE.Box3(new THREE.Vector3(-unit.max.z, unit.min.y, unit.min.x).multiplyScalar(SHARK), new THREE.Vector3(-unit.min.z, unit.max.y, unit.max.x).multiplyScalar(SHARK))
  const beside = new THREE.Vector3(body.min.x + SHARK / 2, body.min.y - APART - shark.max.y, body.max.z + APART - shark.min.z)
  const look = RECIPE_IDS.indexOf('archipelago')
  const swim = () => sharks.stage([{ x: beside.x, y: beside.y, z: beside.z, length: SHARK, yaw: -Math.PI / 2, tail: t * Math.PI * 2 * .14, speed: .6,
    activity: .25 + .15 * Math.sin(t * .4), spotSeed: 717, glowSeed: 4171 }], look)
  swim()

  const frame = body.clone().union(shark.translate(beside))
  let long = 0
  if (buggy) {
    // It floats over the whale's back. Vehicles are built facing -z.
    const holder = new THREE.Group()
    holder.rotation.y = Math.PI / 2
    holder.add(buggy.object)
    holder.updateMatrixWorld(true)
    const box = visibleBounds(holder, true)
    long = box.max.x - box.min.x
    holder.position.set(-(box.min.x + box.max.x) / 2, body.max.y + APART - box.min.y, body.min.z - APART - box.max.z)
    object.add(holder)
    frame.union(box.translate(holder.position))
  }
  frame.expandByScalar(ROUND)

  return {
    object, frame,
    caption: `Grown whale ${metres(whale.length)}, adult whale shark ${metres(SHARK)}, nose to tail fork${long ? `. Buggy ${metres(long)}` : ''}`,
    get view() { return VIEWS[view] },
    get daylight() { return night ? 0 : .9 },
    choices: () => [
      { id: 'view', label: 'View', value: view, options: [{ value: '', label: 'Walk round it' }, ...Object.entries(VIEWS).map(([value, { label }]) => ({ value, label }))],
        set(value) { view = value } },
      { id: 'pose', label: 'Pose', value: looking ? 'looking-at-you' : '', options: [{ value: '', label: 'Swimming' }, { value: 'looking-at-you', label: 'Looking at you' }],
        set(value) { looking = Boolean(value) } },
      { id: 'detail', label: 'Detail', value: LEVELS[level], options: [{ value: 'near', label: 'Near' }, { value: 'middle', label: 'Middle' }, { value: 'far', label: 'Far' }],
        set(value) { level = Math.max(0, LEVELS.indexOf(value as typeof LEVELS[number])); pose() } },
      { id: 'shapes', label: 'Shapes', value: phone ? 'phone' : 'desktop', options: [{ value: 'desktop', label: 'Desktop' }, { value: 'phone', label: 'Phone' }],
        set(value) { if (phone === (value === 'phone')) return; phone = !phone; drop(); make() } },
      { id: 'light', label: 'Light', value: night ? 'night' : 'day', options: [{ value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }],
        set(value) { night = value === 'night' } },
    ],
    update(dt) { t += dt; pose(); swim(); buggy?.update?.(dt) },
    dispose() { drop(); sharks.dispose(); buggy?.dispose?.() },
  }
}

const metres = (length: number) => `${+length.toFixed(1)} m`

export const exhibits: Exhibit[] = [{
  id: 'tropic-whale', label: 'Tropic whale beside a whale shark', category: 'NPCs', single: true,
  async build(look, ctx) {
    const buggy = await vehicles.find(each => each.id === 'game-buggy')?.build(look, ctx)
    return standWhale(buildTropicWhale, ctx.camera, buggy)
  },
}]
