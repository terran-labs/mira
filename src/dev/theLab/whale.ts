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
 * metres, and `visitor` is whoever it looks at, in the frame `root` hangs in. `rise`, 0 to 1, lifts its head for the
 * night rise. A node called `Eye` on its skull is where the near eye sits, on its -Z side.
 */
export interface Swimmer { root: THREE.Object3D; pose(t: number, visitor?: THREE.Vector3, rise?: number): void; length: number }

/** A grown whale shark, from its nose to the fork of its tail, metres. */
const SHARK = 14
/** Clear water between one and the next, metres, and how much is left round all three. */
const APART = 1.6, ROUND = .6
/** How long the whale is watched before it is framed, seconds, and how often: it turns more slowly than it strokes. */
const WATCHED = 48, LOOKS = 24
/** The night rise: how far the whole body tips up, radians, and how long it takes over it, seconds. */
const TIP = 38 * Math.PI / 180, RISING = 8
/** Its eye over the water then, metres; and whoever stands up in a boat: how high their own is, and how far off. */
const CLEAR = .7, STANDING = 1.8, BOAT = 6
/** The size of the head, metres, and how far ahead of the eye its middle is. */
const HEAD = 8.4, AHEAD = 1.4
/** How near a visitor comes to look into the eye, metres. */
const NEAR = 2.2
const LEVELS = ['near', 'middle', 'far'] as const
/**
 * Straight from the side, from above and from ahead, through a lens so long that the nearer of two is not drawn
 * bigger: lengths can be read off the picture.
 */
const LENS = 3
const SIDE: View = { yaw: 0, pitch: 0, lens: LENS }, TOP: View = { yaw: 0, pitch: Math.PI / 2 - 1e-3, lens: LENS }, FRONT: View = { yaw: -Math.PI / 2, pitch: 0, lens: LENS }

/** `buggy` is something else to measure them by, or nothing. */
export function standWhale(build: (ctx: Coat) => Swimmer, camera: THREE.Object3D, buggy?: Model): Model {
  const object = new THREE.Group(), pod = new THREE.Group(), sea = new THREE.Scene(), corner = new THREE.Vector3(), eyes = new THREE.Vector3()
  // Facing whoever opens the page, a little to one side, as the animals do.
  pod.rotation.y = Math.PI
  object.name = 'Great whale'
  object.add(pod, sea)
  let whale!: Swimmer, batch!: FaunaBatch, skin!: ReturnType<typeof seaSkin>, eye: THREE.Object3D | undefined
  // It starts where its far hand is on the way up: at the bottom of the stroke that one hangs under the chin like a stub.
  let level = 0, phone = false, night = false, does = '', view = '', t = 9.5, rise = 0

  const pose = () => {
    whale.root.rotation.z = TIP * THREE.MathUtils.smoothstep(rise, 0, 1)
    whale.pose(t, does ? pod.worldToLocal(eyes.copy(camera.position)) : undefined, rise)
    whale.root.userData.level = level
    batch.sync()
  }
  const make = () => {
    skin = seaSkin(phone); batch = new FaunaBatch()
    whale = build({ mobile: phone, batch, palette: skin, random: randomStream(1089) })
    pod.add(whale.root)
    batch.build(pod, skin.fur, skin.polished, false)
    eye = whale.root.getObjectByName('Eye')
    pose()
  }
  const drop = () => { whale.root.removeFromParent(); batch.dispose(); skin.dispose() }
  make()

  const sharks = new WhaleSharks(sea, {
    plan: () => emptyPlan({ seed: 1, size: 2048, sea: 0 }), roomTime: () => 0,
    eye: out => out.set(0, 0, 0), people: () => [], towed: () => false, game: {},
  }, null)
  const unit = new THREE.Box3().setFromBufferAttribute((sea.children[0] as THREE.Mesh).geometry.getAttribute('position') as THREE.BufferAttribute)
  // The shark's own shape has its nose at z = 1/2, and it swims the way the whale does.
  const shark = new THREE.Box3(new THREE.Vector3(-unit.max.z, unit.min.y, unit.min.x).multiplyScalar(SHARK), new THREE.Vector3(-unit.min.z, unit.max.y, unit.max.x).multiplyScalar(SHARK))

  // Vehicles are built facing -z.
  const float = new THREE.Group(), hull = new THREE.Box3()
  if (buggy) {
    float.rotation.y = Math.PI / 2
    float.add(buggy.object)
    float.updateMatrixWorld(true)
    hull.copy(visibleBounds(float, true))
    object.add(float)
  }
  /** The top of the sea, shown where the whale puts its head out of it. */
  const top = new THREE.Mesh(new THREE.CircleGeometry(1, 96).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x2f6470, roughness: .62, transparent: true, opacity: .5, side: THREE.DoubleSide, depthWrite: false }))
  top.name = 'Water'
  object.add(top)

  /**
   * Where the others are while the whale does one thing or the other, and what the picture holds. The shark's nose
   * is level with the whale's, below it and to the side, and the buggy floats over its back or on the water it looks
   * out of, so that none hides another from any of the views.
   */
  const lay = (rises: boolean) => {
    const body = new THREE.Box3(), identity = new THREE.Matrix4(), was = { t, rise }
    // It may start to rise at any moment of its stroke, so every part of the rise is watched for as long as the swimming.
    const looks = rises ? LOOKS * 5 / 2 : LOOKS
    for (let n = 0; n < looks; n++) {
      t = n * WATCHED / looks; rise = rises ? n % 5 / 4 : 0
      pose()
      object.updateMatrixWorld(true)
      pod.traverseVisible(node => {
        const mesh = node as THREE.SkinnedMesh
        if (!mesh.isSkinnedMesh) return
        const at = skinPlacer(mesh, identity)
        for (let i = 0; i < mesh.geometry.attributes.position.count; i += 3) body.expandByPoint(at(i, corner))
      })
    }
    // Where its eye comes to rest.
    const water = rises && eye ? eye.getWorldPosition(corner).y - CLEAR : NaN
    ;({ t, rise } = was)
    pose()
    const beside = new THREE.Vector3(body.min.x + SHARK / 2, body.min.y - APART - shark.max.y, body.max.z + APART - shark.min.z)
    const afloat = new THREE.Vector3(-(hull.min.x + hull.max.x) / 2, Number.isFinite(water) ? water - .3 * (hull.max.y - hull.min.y) - hull.min.y : body.max.y + APART - hull.min.y, body.min.z - APART - hull.max.z)
    const frame = body.clone().union(shark.clone().translate(beside))
    if (buggy) frame.union(hull.clone().translate(afloat))
    return { beside, afloat, water, frame: frame.expandByScalar(ROUND) }
  }
  const laid = new Map<boolean, ReturnType<typeof lay>>()
  let place!: ReturnType<typeof lay>
  const look = RECIPE_IDS.indexOf('archipelago')
  const swim = () => sharks.stage([{ x: place.beside.x, y: place.beside.y, z: place.beside.z, length: SHARK, yaw: -Math.PI / 2, tail: t * Math.PI * 2 * .14, speed: .6,
    activity: .25 + .15 * Math.sin(t * .4), spotSeed: 717, glowSeed: 4171 }], look)
  const settle = () => {
    const rises = does === 'night-rise'
    laid.set(rises, place = laid.get(rises) ?? lay(rises))
    float.position.copy(place.afloat)
    top.visible = Number.isFinite(place.water)
    if (top.visible) { top.position.set(0, place.water, 0); top.scale.setScalar(1.4 * Math.max(place.frame.max.x, place.frame.max.z, -place.frame.min.x)) }
    pose(); swim()
  }
  settle()

  // Looks at the head itself, which go where it goes: all of it, its eye from a boat, and its eye from an arm's length or two.
  const face = new THREE.Vector3(), pupil = new THREE.Vector3()
  const head: View = { yaw: -Math.PI / 2 + .7, pitch: 0, lens: 34, at: face, across: HEAD }
  // Whoever stands in the boat is BOAT metres from its eye, and looks up far enough to have its nose in the picture too.
  const aim = new THREE.Vector3(), shift = new THREE.Vector3()
  const boat: View = { yaw: 0, pitch: 0, lens: 50, at: aim, away: BOAT }
  const near = { yaw: -.22, lens: 40, at: pupil, away: NEAR }, close = new Map<string, { label: string; view: View }>([
    ['eye', { label: 'Its eye, as a diver meets it', view: { ...near, pitch: 0 } }], ['eye-above', { label: 'Its eye, from a little above', view: { ...near, pitch: .4 } }]])
  const follow = () => {
    if (!eye) return
    eye.updateWorldMatrix(true, false)
    pupil.setFromMatrixPosition(eye.matrixWorld)
    eye.parent!.localToWorld(face.copy(eye.position).setX(eye.position.x + AHEAD).setZ(0))
    // At the height of the eye.
    face.y = pupil.y
    aim.copy(pupil).add(shift)
  }
  /** Aim the boat's view half way between its nose and the water under its eye, as wide as those two and a little more. */
  const board = () => {
    if (!eye) return
    const stands = new THREE.Vector3().setFromSphericalCoords(BOAT, Math.PI / 2 - Math.asin((STANDING - CLEAR) / BOAT), -.5).add(pupil)
    const low = pupil.clone().setY(pupil.y - 2 * CLEAR).sub(stands).normalize()
    const nose = eye.parent!.localToWorld(eye.position.clone().setX(eye.position.x + AHEAD + HEAD / 2).setZ(0)).sub(stands).normalize()
    boat.lens = Math.min(75, THREE.MathUtils.radToDeg(low.angleTo(nose)) + 12)
    const ahead = low.add(nose).normalize()
    // The camera sits BOAT behind what it is aimed at, so it keeps its distance from the eye as the whale sways.
    shift.copy(stands).addScaledVector(ahead, BOAT).sub(pupil)
    boat.yaw = Math.atan2(-ahead.x, -ahead.z); boat.pitch = Math.asin(-ahead.y)
    aim.copy(pupil).add(shift)
  }
  follow()
  const views = new Map<string, { label: string; view: View }>([['side', { label: 'Side', view: SIDE }], ['top', { label: 'Top', view: TOP }], ['front', { label: 'Front', view: FRONT }]])
  if (eye) {
    views.set('head', { label: 'Head, at the height of its eye', view: head }).set('boat', { label: 'Eye to eye, from a boat', view: boat })
    for (const [id, each] of close) views.set(id, each)
  }

  /** Whether only its head is looked at, or its eye: nobody else is there to hang into the picture. */
  const alone = () => view === 'head' || close.has(view)

  const long = hull.isEmpty() ? 0 : hull.max.x - hull.min.x
  return {
    object,
    caption: `Grown whale ${metres(whale.length)}, adult whale shark ${metres(SHARK)}, nose to tail fork${long ? `. Buggy ${metres(long)}` : ''}`,
    get frame() { return place.frame },
    get view() { return views.get(view)?.view },
    // In the air, where shapes and colours show best: its head and its eye alone, and all of it once it looks out of the water.
    get dry() { return alone() || does === 'night-rise' },
    get daylight() { return night ? 0 : .9 },
    choices: () => [
      { id: 'view', label: 'View', value: view, options: [{ value: '', label: 'Walk round it' }, ...[...views].map(([value, { label }]) => ({ value, label }))],
        set(value) {
          view = value
          float.visible = sea.visible = !alone()
          // Whoever comes this close is looked at.
          if (close.has(value) && !does) { does = 'looking-at-you'; pose() }
          if (value !== 'boat') return
          // From a boat there is only the whale that has come up to look.
          does = 'night-rise'; night = true; rise = 1
          settle(); follow(); board()
        } },
      { id: 'pose', label: 'Pose', value: does, options: [{ value: '', label: 'Swimming' }, { value: 'looking-at-you', label: 'Looking at you' }, { value: 'night-rise', label: 'Night rise' }],
        set(value) {
          if (value !== 'night-rise' && view === 'boat') view = ''
          if ((value === 'night-rise') !== (does === 'night-rise')) { night = value === 'night-rise'; rise = 0 }
          does = value
          settle(); follow()
        } },
      { id: 'detail', label: 'Detail', value: LEVELS[level], options: [{ value: 'near', label: 'Near' }, { value: 'middle', label: 'Middle' }, { value: 'far', label: 'Far' }],
        set(value) { level = Math.max(0, LEVELS.indexOf(value as typeof LEVELS[number])); pose() } },
      { id: 'shapes', label: 'Shapes', value: phone ? 'phone' : 'desktop', options: [{ value: 'desktop', label: 'Desktop' }, { value: 'phone', label: 'Phone' }],
        set(value) { if (phone === (value === 'phone')) return; phone = !phone; drop(); make(); follow() } },
      { id: 'light', label: 'Light', value: night ? 'night' : 'day', options: [{ value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }],
        set(value) { night = value === 'night' } },
    ],
    update(dt) {
      t += dt
      if (does === 'night-rise') rise = Math.min(1, rise + dt / RISING)
      pose(); swim(); follow(); buggy?.update?.(dt)
    },
    dispose() { drop(); sharks.dispose(); top.geometry.dispose(); top.material.dispose(); buggy?.dispose?.() },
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
