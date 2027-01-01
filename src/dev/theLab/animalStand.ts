/**
 * One animal on a stand (#1065), alive, so that it can be walked round.
 *
 * Nothing here knows how an animal is built or moves. The stand mounts the game's own family of animals on its
 * own ground, exactly as a world does, gives it a clock, and hides everybody but the one asked for. A modeler who
 * rebuilds an animal sees the new one here with no change to the laboratory. The animal walks its real round; the
 * stand moves with it, so it stays in front of you, and the disc under it is the piece of ground it is walking on.
 *
 * Which of its three shapes is drawn follows from how far off the game's camera is, so that is what the Detail
 * choice moves. Phone shapes come from building the family the way a phone does.
 */
import * as THREE from 'three/webgpu'
import type { Game, System } from '../../core/Game'
import { qualityProfile } from '../../core/quality'
import { drain, LateJob } from '../../core/sliced'
import { CAST, hasCast, type CastFamily, type CastMember } from '../../world/creatures/cast'
import { MEET_ANIMALS } from '../../world/meetLinks'
import { placeOf } from '../../world/creatures/chain'
import { skinPlacer } from '../../world/creatures/worldFauna/skin'
import { faunaShield } from '../../../shared/faunaParams'
import { applyPlanet } from '../../world/planets'
import { seaLevel, snapSeaLevel } from '../../world/seaLevel'
import { setDayClock } from '../../world/sky/dayCycle'
import { generateTerrain, type TerrainData } from '../../world/terrain/generate'
import { LeadKeeper } from '../../world/terrain/leadKeeper'
import { faunaGround } from '../../world/terrain/faunaGround'
import { HeightSampler } from '../../world/terrain/sampler'
import { seaFrozen, setSeaLeads } from '../../world/terrain/seaIce'
import { leadEdgeAt } from '../../world/terrain/seaLeads'
import { currentTerrainSettings } from '../../world/terrain/settings'
import { forEachWildlife } from '../../world/wildlifeRegistry'
import { studioFloor } from './studio'
import { standSwimmers } from './standSwimmers'
import type { Choice, Model } from './types'
import { BIOME_CHOICE_NAMES, RECIPE_IDS, type RecipeId } from '../../../shared/recipes'

/** What an animal is doing at a moment of the room's clock, and where. An empty `does` is on the way between two things. */
export interface Doing {
  does: string
  x: number; y: number; z: number
  /** A height the stand keeps to, metres, for something that is about going up and down: a dive in the lake, a leap out of the sea. */
  level?: number
  /** Whether its feet are on the ground, where that is not always so of what lives where it does: a turtle out on its log, a penguin in the water. */
  afoot?: boolean
}
/** An animal's round, read from the plan its family follows: how long until it repeats, and what it does when. */
export interface Life {
  cycle: number
  at(t: number): Doing
  /** Also shown from end to end, seconds, for one whose best moments nobody has named. */
  whole?: number
}
/** A family mounted and running, and the body asked for. */
export interface Mounted {
  cast: CastMember
  ground: HeightSampler
  root: THREE.Object3D
  camera: THREE.Object3D
  /** Bring the whole family to a moment of the room's clock, for one whose animals have to be watched to know what they do. */
  run(t: number): void
  /** The same from over the animal, for one that is hidden, or stands still, until somebody is near enough to see it. */
  find(t: number, above: number): void
}

export interface Animal {
  id: string
  name: string
  /** The planet it lives on, a recipe id. */
  world: string
  /** Its family's id in the cast (`creatures/cast.ts`), and the name of its body there. */
  family: string
  body: string
  /** Unset, it is seen from where it is. */
  lives?: 'land' | 'water' | 'air'
  /** How far the game's camera keeps from it, metres, where one that is crowded dives and stays under. */
  apart?: number
  /** Others that belong in the picture with it: whoever it carries, the den it lives in. The picture is still framed on the animal. */
  beside?: readonly string[]
  /** The picture holds those beside it too: a bird on its back, or two that greet. */
  together?: true
  /** Shown from the side, where one of two that stand nose to nose would hide the other. */
  side?: true
  life(family: Mounted): Life
  /** For a stand that holds any of a family: another of them, by the name the game gives it, or none for the first there is. */
  other?(body: string, world?: string): Animal
  /** Then the worlds that family lives in. */
  worlds?: readonly string[]
}

/** One thing it does, from when and for how long. */
export interface Moment { name: string; at: number; lasts: number; level?: number; afoot?: boolean }

/** One world of each kind serves them all: on this seed every animal has found itself a home. */
export const SEED = 373048
const EPOCH = 1_800_000_000
/** How long one thing is shown before the next, seconds, and how long before it the family is woken to settle into it. */
const SHOWN = 9, LEAD = 2
/** Longer than any animal remembers where it looked or who came by, seconds. */
const FORGET = 60
/** How often a thing it does is looked at to find the picture that holds all of it. */
const LOOKS = 5
/** And how often its whole round, to find out where it lives. */
const ROUND_LOOKS = 24
/** How far above the animal the game's camera may be, metres: somewhere among them is every level of every animal. */
const HEIGHTS = [1.2, 2.2, 4, 7, 11, 16, 24, 34, 48, 70, 100, 140, 190, 240, 320, 420]
const LEVELS = ['near', 'middle', 'far'] as const

const worlds = new Map<string, { data: TerrainData; sampler: HeightSampler; leads: LeadKeeper }>()
/** Make this planet the world in force, and its ground. The ground is kept: a second animal of the same world opens at once. */
export function groundOf(world: string) {
  applyPlanet(world, SEED, { nameSeed: 1, fresh: true })
  // The sea of the world before is gone, and does not glide to the level of this one.
  snapSeaLevel()
  let ground = worlds.get(world)
  if (!ground) {
    const data = generateTerrain(SEED, currentTerrainSettings())
    worlds.set(world, ground = { data, sampler: new HeightSampler(data), leads: new LeadKeeper() })
    ground.leads.sync(data, 1, seaFrozen())
  }
  // The open water in a frozen sea, which some of its animals live in. The terrain hands it on the same way (`handOverLeads`).
  const { plan, tops } = ground.leads
  setSeaLeads(Boolean(tops), (x, z) => leadEdgeAt(plan, x, z), null, plan)
  return ground
}

/**
 * The worlds a family lives in, as the game itself decides it. A land that joined another world is still asked for:
 * the prairie dogs live in the badlands of Mars, which only the badlands' own id opens.
 */
export function homesOf(family: CastFamily): string[] {
  return RECIPE_IDS.filter(world => {
    applyPlanet(world, SEED, { nameSeed: 1, fresh: true })
    return hasCast({ settings: currentTerrainSettings() }, [family])
  })
}

/** Who is looked for only when a visitor asks for them: whoever a link can name, and the boobies, whose beach is found by theirs. */
const ASKED = [...MEET_ANIMALS, 'booby']

/**
 * The manatees and the glass birds are sculpted once the world is in view, two milliseconds a frame so that a driver
 * feels nothing. Here nobody is driving, and that would be seconds of an empty stand: during `frames` it is done at once.
 */
function sculptNow(frames: () => void): void {
  const { sliced, queued } = LateJob.prototype
  LateJob.prototype.sliced = LateJob.prototype.queued = function (this: LateJob) { this.now(); return Promise.resolve() }
  try { frames() } finally {
    LateJob.prototype.sliced = sliced
    LateJob.prototype.queued = queued
  }
}

/** One family of animals, mounted as a world mounts it. */
async function mountFamily(id: string, world: string, phone: boolean) {
  const { data, sampler, leads } = groundOf(world), scene = new THREE.Group(), camera = new THREE.PerspectiveCamera()
  const family = CAST.find(each => each.id === id)
  if (!family?.matches(data)) throw new Error(`${world} has no ${id}`)
  const covers: Partial<System>[] = []
  const game = {
    scene, camera, isPaused: false, worldInView: false, add(system: System) { covers.push(system) }, remove() {},
    quality: { preparePostChange(_label: string, apply: () => void) { apply() } },
  }
  // No hull comes near them here, so nobody needs a force field.
  faunaShield.value = 0
  const profile = qualityProfile as { value: number }, before = profile.value
  let clock = EPOCH, seconds = 0
  setDayClock(() => clock)
  profile.value = phone ? 1 : 2
  try {
    const made = standSwimmers(id, scene, camera, () => clock) ??
      family.create({ data, sampler, game: game as unknown as Game, liquidHeightAt: world === 'desert' ? faunaGround(sampler, 0).stillWater : () => 0, leads: leads.plan })
    // The game makes a large family a piece a frame. Here nobody is driving meanwhile.
    const cast: CastMember = Symbol.iterator in made ? drain(made) : made
    for (const name of ASKED) cast.whereabouts?.(name, EPOCH)
    // What a family leaves to be sculpted while the game still covers the world is sculpted now, before anybody looks.
    for (const cover of covers) await cover.warmCpuDuringBatch?.(async () => {})
    /** Bring everybody to time `t` of the room's clock. A step longer than play ever takes makes a family read the clock afresh. */
    const run = (t: number, dt = 1) => { clock = t; seconds += dt; setDayClock(() => clock); cast.update(seconds) }
    if (!drawnBy(scene).size) {
      game.worldInView = true
      sculptNow(() => {
        // One frame to be sculpted in, one for the birds' glass to have been drawn before it, and one to be seen in.
        for (let frame = 1; frame <= 3; frame++) {
          run(EPOCH + frame / 60, 1 / 60)
          scene.traverse(node => { if (node.name === 'Wildlife glass warm-up') (node.onAfterRender as () => void)() })
        }
      })
    }
    return { cast, scene, camera, sampler, run }
  } finally { profile.value = before }
}

/** The longest stretch of each thing an animal does in its round: standing first, or on the wing, or under way in the water. */
export function momentsOf(life: Life): Moment[] {
  const found = new Map<string, Moment>()
  let run: Moment | undefined
  const close = (t: number) => {
    if (run && (run.lasts = t - run.at) > (found.get(run.name)?.lasts ?? 1)) found.set(run.name, run)
  }
  for (let t = 0; t <= life.cycle; t += .5) {
    const { does, level, afoot } = life.at(EPOCH + t)
    if (does === run?.name) continue
    close(t)
    run = does ? { name: does, at: t, lasts: 0, level, afoot } : undefined
  }
  close(life.cycle)
  const first = [...found.values()].sort((a, b) => rank(a.name) - rank(b.name) || a.at - b.at)
  const shown = first.map(each => ({ ...each, lasts: Math.min(SHOWN, each.lasts) }))
  // A round that is partly on the wing is watched as a flight is: the picture goes up with the animal.
  return life.whole ? [...shown, { name: 'Its whole round', at: 0, lasts: life.whole, afoot: shown.some(each => each.afoot === false) ? false : undefined }] : shown
}
const ORDER = ['Flying', 'Gliding', 'Swimming', 'Looking about', 'Keeping watch', 'Sitting', 'Resting', 'Walking']
/** A thing it does, as an address spells it. */
const slug = (name: string) => name.toLowerCase().replace(/ /g, '-')
const rank = (name: string) => { const i = ORDER.indexOf(name); return i < 0 ? ORDER.length : i }

interface Live {
  cast: CastMember
  run(t: number, dt?: number): void
  scene: THREE.Group
  camera: THREE.PerspectiveCamera
  sampler: HeightSampler
  root: THREE.Object3D
  bodies: THREE.Object3D[]
  /** Everything the family draws, and whether it belongs to the animal on the stand. */
  drawn: { node: THREE.Object3D; ours: boolean }[]
  moments: Moment[]
  life: Life
  /** Everybody the family draws, by name. */
  names: string[]
  /** Who is on the stand, and where that one lives. */
  animal: Animal
}

/** The picture of one thing an animal does. */
interface Picture {
  /** The middle of all it takes up, on the stand, and that box about its own middle. */
  middle: THREE.Vector3
  frame: THREE.Box3
  /** How far the disc of ground reaches, metres. */
  reach: number
}

/** Whether it is drawn, for all that it hangs from. */
export const shown = (node: THREE.Object3D) => { for (let up: THREE.Object3D | null = node; up; up = up.parent) if (!up.visible) return false; return true }

/** The outermost thing of this name: a part of one animal may be called what another animal is. */
function called(scene: THREE.Object3D, name: string): THREE.Object3D | undefined {
  for (let ring = [scene]; ring.length; ring = ring.flatMap(node => node.children)) {
    const found = ring.find(node => node.name === name)
    if (found) return found
  }
}

/** Everybody a family draws, by name: whatever moves on several bones. A den or a ring of sand has only its own. */
function drawnBy(scene: THREE.Object3D): Map<string, THREE.Object3D> {
  const roots = new Set<THREE.Object3D>(), named = new Map<string, THREE.Object3D>()
  scene.traverse(node => {
    const { isSkinnedMesh, skeleton } = node as THREE.SkinnedMesh
    if (!isSkinnedMesh || new Set(skeleton.bones).size < 3) return
    let root: THREE.Object3D = skeleton.bones[0]
    while (root.parent && root.parent !== node.parent) root = root.parent
    if (root.name) roots.add(root)
  })
  // Those who share a name are counted. What hangs under another of them is a part of that one: the trunk of a Yeti.
  const part = (node: THREE.Object3D | null) => { while (node && !roots.has(node)) node = node.parent; return node !== null }
  for (const root of roots) if (!part(root.parent)) for (let n = 1; ; n++) {
    const name = n > 1 ? `${root.name}, number ${n}` : root.name
    if (!named.has(name)) { named.set(name, root); break }
  }
  return named
}

/** Those of a family who really live in its world. A family builds bodies for the largest it can be, and the spare ones never go out. */
function outAndAbout({ run, camera }: Awaited<ReturnType<typeof mountFamily>>, named: ReadonlyMap<string, THREE.Object3D>): string[] {
  const met = new Set<string>()
  for (let t = EPOCH; t < EPOCH + 120 && met.size < named.size; t += 30) {
    const places: THREE.Vector3[] = [camera.position.clone()]
    run(t)
    forEachWildlife((x, y, z) => { places.push(new THREE.Vector3(x, y + 3, z)) })
    for (const at of places) {
      camera.position.copy(at)
      camera.updateMatrixWorld()
      run(t)
      for (const [name, root] of named) if (shown(root)) met.add(name)
    }
  }
  return [...named.keys()].filter(name => met.has(name))
}

async function mount(chosen: Animal, phone: boolean): Promise<Live> {
  const family = await mountFamily(chosen.family, chosen.world, phone), named = drawnBy(family.scene), names = chosen.other ? outAndAbout(family, named) : []
  const animal = chosen.body || !names.length ? chosen : chosen.other!(names[0])
  try {
    const live = stand(animal, family, named), { moments: [first], sampler } = live
    if (!first) throw new Error(`${animal.name} does nothing the stand can show`)
    if (animal.lives) return { ...live, names, animal }
    // Where it is for most of its round: a whale comes up to breathe, a bird comes down to sleep and a penguin goes for a swim.
    // The middle of its bones says whether it is under water: the whales' own place is an anchor held above their backs.
    const sea = sampler.data.settings.dry > 0 ? -Infinity : seaLevel(), spent = { water: 0, land: 0, air: 0 }
    const skin = live.drawn.find(({ node, ours }) => ours && (node as THREE.SkinnedMesh).isSkinnedMesh && under((node as THREE.SkinnedMesh).skeleton.bones[0], live.root))
    const bones = skin ? [...new Set((skin.node as THREE.SkinnedMesh).skeleton.bones)] : [live.root]
    const middle = () => bones.reduce((sum, bone) => sum + bone.getWorldPosition(place).y, 0) / bones.length
    for (let k = 0; k < ROUND_LOOKS; k++) {
      const { x, y, z } = live.life.at(EPOCH + live.life.cycle * k / ROUND_LOOKS), earth = sampler.heightAt(x, z)
      spent[earth < sea && middle() < sea - .2 ? 'water' : y - Math.max(earth, floor(animal)) < 1 ? 'land' : 'air']++
    }
    const lives = (Object.keys(spent) as (keyof typeof spent)[]).reduce((most, each) => spent[each] > spent[most] ? each : most)
    return { ...live, names, animal: { ...animal, lives } }
  } catch (error) { family.cast.dispose(); throw error }
}

function stand(animal: Animal, { cast, scene, camera, sampler, run }: Awaited<ReturnType<typeof mountFamily>>, named: ReadonlyMap<string, THREE.Object3D>): Omit<Live, 'names' | 'animal'> {
  const bodies = [animal.body, ...animal.beside ?? []].map(name => {
    const node = named.get(name) ?? called(scene, name)
    if (!node) throw new Error(`${animal.family} has nobody called ${name}`)
    return node
  })
  const [root] = bodies
  const find = (t: number, above: number) => {
    const places: THREE.Vector3[] = []
    // The game's own list says where everybody is, drawn or not.
    if (!shown(root)) forEachWildlife((x, y, z) => { places.push(new THREE.Vector3(x, y + above, z)) })
    for (const at of places) {
      camera.position.copy(at)
      camera.updateMatrixWorld()
      run(t)
      if (shown(root)) return
    }
  }
  const within = (node: THREE.Object3D | null) => { while (node && !bodies.includes(node)) node = node.parent; return Boolean(node) }
  const drawn: Live['drawn'] = []
  scene.traverse(node => {
    if (!(node as THREE.Mesh).isMesh && !(node as THREE.Sprite).isSprite) return
    const skin = node as THREE.SkinnedMesh
    drawn.push({ node, ours: node.name !== 'Wildlife warm-up' && within(skin.isSkinnedMesh ? skin.skeleton.bones[0] : node) })
  })
  const life = animal.life({ cast, ground: sampler, root, camera, run, find }), moments = momentsOf(life)
  const earth = drawn.flatMap(({ node, ours }) => ours && (node as THREE.Mesh).geometry?.index && !(node as THREE.SkinnedMesh).isSkinnedMesh && !under(node, root) ? [node as THREE.Mesh] : [])
  if (earth.length) {
    const visited = moments.flatMap(({ at, lasts }) => Array.from({ length: Math.floor(2 * lasts) + 1 }, (_, i) => life.at(EPOCH + at + i / 2)))
    scene.updateMatrixWorld(true)
    for (const mesh of earth) keepNear(mesh, visited)
  }
  return { cast, run, scene, camera, sampler, root, bodies, drawn, life, moments }
}

const under = (node: THREE.Object3D | null, above: THREE.Object3D) => { while (node && node !== above) node = node.parent; return Boolean(node) }

/** How near an animal comes to a piece of its ground, metres, for the piece to belong in the picture. */
const NEAR = .6
/**
 * Leave of an animal's own ground only the pieces it goes to. The mounds of a burrow town are one mesh, and those that lie
 * further off than the stand's disc reaches hung in the air behind the sentinel.
 */
function keepNear({ geometry, matrixWorld }: THREE.Mesh, visited: readonly { x: number; z: number }[]): void {
  const index = geometry.index!, { position } = geometry.attributes, piece = Uint32Array.from({ length: position.count }, (_, i) => i)
  const of = (i: number) => { while (piece[i] !== i) i = piece[i] = piece[piece[i]]; return i }
  for (let i = 0; i < index.count; i += 3) for (const k of [1, 2]) piece[of(index.getX(i + k))] = of(index.getX(i))
  const near = new Set<number>()
  for (let i = 0; i < position.count; i++) {
    corner.fromBufferAttribute(position, i).applyMatrix4(matrixWorld)
    if (visited.some(({ x, z }) => Math.hypot(x - corner.x, z - corner.z) < NEAR)) near.add(of(i))
  }
  if (near.size) geometry.setIndex(Array.from(index.array).filter((_, i) => near.has(of(index.getX(i - i % 3)))))
}

const place = new THREE.Vector3(), turn = new THREE.Quaternion(), facing = new THREE.Vector3(), corner = new THREE.Vector3()

/** The disc of ground under an animal's feet, half a metre to a line of its grid. */
export class Patch {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshLambertNodeMaterial>
  private static readonly RINGS = 26
  private static readonly SPOKES = 72
  constructor(readonly radius: number, private readonly height: (x: number, z: number) => number) {
    const { RINGS, SPOKES } = Patch, index: number[] = [], count = RINGS * SPOKES + 1
    for (let j = 0; j < SPOKES; j++) {
      const k = (j + 1) % SPOKES
      index.push(0, 1 + k, 1 + j)
      for (let i = 1; i < RINGS; i++) {
        const a = 1 + (i - 1) * SPOKES, b = a + SPOKES
        index.push(a + j, a + k, b + j, b + j, a + k, b + k)
      }
    }
    const geometry = new THREE.BufferGeometry().setIndex(index)
    for (const [name, size] of [['position', 3], ['normal', 3], ['uv', 2]] as const) geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(count * size), size))
    this.mesh = new THREE.Mesh(geometry, studioFloor(radius, true))
    this.mesh.name = 'Stand'
    this.mesh.receiveShadow = true
    this.mesh.frustumCulled = false
  }
  /** Lay it round a point of the ground. */
  lay(x: number, y: number, z: number): void {
    const { RINGS, SPOKES } = Patch, { position, normal, uv: grid } = this.mesh.geometry.attributes as Record<string, THREE.BufferAttribute>
    const bound = this.radius, step = .04, baseX = Math.floor(x), baseZ = Math.floor(z)
    const at = (dx: number, dz: number) => THREE.MathUtils.clamp(this.height(x + dx, z + dz) - y, -bound, bound)
    for (let n = 0; n < position.count; n++) {
      const ring = n ? 1 + Math.floor((n - 1) / SPOKES) : 0, angle = n ? (n - 1) % SPOKES * 2 * Math.PI / SPOKES : 0
      const r = this.radius * ring / RINGS, dx = r * Math.cos(angle), dz = r * Math.sin(angle), h = at(dx, dz)
      position.setXYZ(n, dx, h, dz)
      facing.set(at(dx - step, dz) - at(dx + step, dz), 2 * step, at(dx, dz - step) - at(dx, dz + step)).normalize()
      normal.setXYZ(n, facing.x, facing.y, facing.z)
      grid.setXY(n, x + dx - baseX, z + dz - baseZ)
    }
    position.needsUpdate = normal.needsUpdate = grid.needsUpdate = true
    this.mesh.position.set(x, y, z)
  }
  dispose(): void { this.mesh.geometry.dispose(); this.mesh.material.dispose() }
}

/** Put one animal on the stand. */
export async function standAnimal(animal: Animal): Promise<Model> {
  const object = new THREE.Group(), spin = new THREE.Group(), shift = new THREE.Group()
  object.name = animal.name
  object.add(spin); spin.add(shift)
  let live!: Live, heights = HEIGHTS, land = true, now = 0, left = 0, height = heights[0], bob = 0, mounts = 0
  let level = 0, phone = false, night = false, chosen = '', showing = 0
  /**
   * What the picture has to hold for each thing it does: all of the animal from the beginning of it to the end. Every one
   * has its own: a turtle on its log and the same one deep in the lake are not in one place, nor is an owl on its mound and on the wing.
   */
  let pictures: Picture[] = []
  let patch: Patch | undefined

  /**
   * Off the stand and back into its own world, which is where an animal has to be to look for the ground under its
   * mouth. A family keeps its own matrices and nothing refreshes those when what it hangs from changes, so they
   * would still say where the stand had it.
   */
  const home = () => { live.scene.removeFromParent(); live.scene.updateMatrixWorld(true) }
  const play = (dt: number) => { home(); live.run(EPOCH + now, dt); shift.add(live.scene) }
  const step = (dt: number) => { now += dt; play(dt) }
  /**
   * The game's camera straight above the animal, near enough for the level asked for. Animals look up at a visitor
   * who keeps still, and here there is none: so it bobs, faster than anybody they would call quiet.
   */
  const watch = (dt: number) => {
    placeOf(live.root, live.scene, place)
    bob = bob ? 0 : .02 + 4 * dt
    live.camera.position.set(place.x, place.y + height + bob, place.z)
    live.camera.updateMatrixWorld()
  }
  /** Whether the family draws the animal at the level asked for from this high up. */
  const shows = (from: number) => {
    height = from; watch(.01); step(.01)
    return live.root.visible && (live.root.userData.level ?? 0) === level
  }
  const settleLevel = () => {
    // Well inside the level's band: an animal that rises a little must not cross into the next.
    const inside = heights.find(each => shows(each) && shows(1.12 * each))
    shows(inside ? 1.06 * inside : heights.find(shows) ?? heights[0])
    pose()
  }
  /**
   * Bring it to a time of its round, from `lead` seconds before, so that it settles into what it does there. It comes
   * from a minute earlier in one step, past anything a head or a visit is remembered for, and always under the same
   * camera: so it stands the same however often it is brought there, and whatever the stand showed last.
   */
  const arrive = (at: number, lead: number) => {
    height = heights[0]; bob = 0
    for (const before of [FORGET, 0]) {
      now = at - lead - before
      // Asked where it is in its own world, not on the stand.
      home()
      const { x, y, z } = live.life.at(EPOCH + now)
      live.camera.position.set(x, y + height, z)
      live.camera.updateMatrixWorld()
      play(FORGET)
    }
    watch(.05)
    while (now < at) { step(.05); watch(.05) }
  }
  /** Go to a thing it does. */
  const go = (n: number): void => {
    showing = n
    const { at, lasts, afoot = land } = live.moments[n], box = new THREE.Box3()
    if (!pictures[n]) for (let k = 1; k < LOOKS; k++) { arrive(at + lasts * k / LOOKS, 0); pose(); measure(box) }
    arrive(at, LEAD)
    left = lasts
    settleLevel()
    if (!pictures[n]) {
      measure(box)
      if (box.isEmpty()) box.setFromCenterAndSize(new THREE.Vector3(), new THREE.Vector3(1, 1, 1))
      const middle = box.getCenter(new THREE.Vector3())
      pictures[n] = { middle, frame: box.translate(corner.copy(middle).negate()), reach: .75 * box.getSize(corner).length() }
    }
    const { middle, reach } = pictures[n]
    object.position.copy(middle).negate()
    if (!afoot || patch && reach <= patch.radius && patch.radius < 2 * reach) return
    patch?.mesh.removeFromParent()
    patch?.dispose()
    patch = new Patch(reach, (x, z) => Math.max(live.sampler.heightAt(x, z), floor(animal)))
    shift.add(patch.mesh)
    pose()
  }
  /** Which of the bodies on the stand a skin belongs to: the nearest its bones hang from. One may ride on another. */
  function whose(mesh: THREE.SkinnedMesh): THREE.Object3D | undefined {
    let up: THREE.Object3D | null = mesh.skeleton.bones[0]
    while (up && !live.bodies.includes(up)) up = up.parent
    return up ?? undefined
  }
  /**
   * Widen a box to hold its skin as it is now, and theirs whom the picture holds too, wherever the page has put the stand.
   * What is sculpted into a skin but hangs from elsewhere is left out: the manatees' bed of grass is part of the mother's
   * mesh and lies metres under her, and she stood small at the top of a picture that had to hold both.
   */
  function measure(box: THREE.Box3): void {
    object.updateMatrixWorld(true)
    const into = object.matrixWorld.clone().invert()
    for (const { node, ours } of live.drawn) {
      const mesh = node as THREE.SkinnedMesh
      if (!ours || !mesh.isSkinnedMesh || !mesh.visible || !animal.together && whose(mesh) !== live.root) continue
      const at = skinPlacer(mesh, into), body = whose(mesh)!, own = mesh.skeleton.bones.map(bone => under(bone, body)), { position, skinIndex } = mesh.geometry.attributes
      for (let i = 0; i < position.count; i += 3) if (own[skinIndex.getX(i)]) box.expandByPoint(at(i, corner))
    }
  }
  /** Nobody else on the stand, and the stand under the animal. */
  function pose() {
    for (const { node, ours } of live.drawn) if (!ours) node.visible = false
    placeOf(live.root, live.scene, place, turn)
    facing.set(1, 0, 0).applyQuaternion(turn)
    const moment = live.moments[showing], afoot = moment.afoot ?? land
    const y = afoot ? Math.max(live.sampler.heightAt(place.x, place.z), floor(animal)) : moment.level ?? place.y
    // Facing whoever opens the page, a little to one side.
    spin.rotation.y = Math.PI * (animal.side ? .5 : 1) + Math.atan2(facing.z, facing.x)
    shift.position.set(-place.x, -y, -place.z)
    if (patch) patch.mesh.visible = afoot
    if (afoot) patch?.lay(place.x, y, place.z)
  }
  const drop = () => { live.scene.removeFromParent(); live.cast.dispose() }
  /** Mount the family anew, for another shape or another of its animals. Who is on the stand stays there until the next is ready. */
  const build = async (who = animal, small = phone) => {
    const turn = ++mounts, next = await mount(who, small)
    // Another was asked for meanwhile, or the stand is gone.
    if (turn !== mounts) { next.cast.dispose(); return }
    if (live) drop()
    live = next
    phone = small
    animal = next.animal
    const { apart = 0 } = animal
    heights = apart ? [apart, ...HEIGHTS.filter(each => each > apart)] : HEIGHTS
    land = animal.lives === 'land'
    pictures = []
    showing = Math.max(0, live.moments.findIndex(each => slug(each.name) === chosen))
    if (slug(live.moments[showing].name) !== chosen) chosen = ''
    go(showing)
  }
  await build()

  const choices = (): Choice[] => [
    ...(animal.worlds?.length ?? 0) > 1 ? [{ id: 'planet', label: 'Planet', value: animal.world, options: animal.worlds!.map(id => ({ value: id, label: BIOME_CHOICE_NAMES[RECIPE_IDS.indexOf(id as RecipeId)] })),
      set: (value: string) => value === animal.world ? undefined : build(animal.other!('', value)) }] : [],
    ...animal.other ? [{ id: 'who', label: 'Animal', value: animal.body, options: live.names.map(name => ({ value: name, label: name })),
      set: (value: string) => value === animal.body ? undefined : build(animal.other!(value)) }] : [],
    { id: 'pose', label: 'Pose', value: chosen, options: [{ value: '', label: 'Each in turn' }, ...live.moments.map(({ name }) => ({ value: slug(name), label: name }))],
      set(value) { chosen = value; go(Math.max(0, live.moments.findIndex(each => slug(each.name) === value))) } },
    { id: 'detail', label: 'Detail', value: LEVELS[level], options: [{ value: 'near', label: 'Near' }, { value: 'middle', label: 'Middle' }, { value: 'far', label: 'Far' }],
      set(value) { level = Math.max(0, LEVELS.indexOf(value as typeof LEVELS[number])); settleLevel() } },
    { id: 'shapes', label: 'Shapes', value: phone ? 'phone' : 'desktop', options: [{ value: 'desktop', label: 'Desktop' }, { value: 'phone', label: 'Phone' }],
      set: value => phone === (value === 'phone') ? undefined : build(animal, !phone) },
    { id: 'light', label: 'Light', value: night ? 'night' : 'day', options: [{ value: 'day', label: 'Day' }, { value: 'night', label: 'Night' }],
      set(value) { night = value === 'night' } },
  ]
  return {
    object, choices,
    get dry() { return animal.lives !== 'water' },
    own: node => (node as THREE.SkinnedMesh).isSkinnedMesh === true && whose(node as THREE.SkinnedMesh) === live.root,
    through(look) {
      for (const { at, lasts } of live.moments) for (let k = 0; k <= 2 * LOOKS; k++) { arrive(at + lasts * k / (2 * LOOKS), 0); look() }
      go(showing)
    },
    get frame() { return pictures[showing].frame },
    get daylight() { return night ? 0 : .9 },
    update(dt) {
      step(dt); watch(dt); pose()
      if ((left -= dt) <= 0) go(chosen ? showing : (showing + 1) % live.moments.length)
    },
    dispose() { mounts++; drop(); patch?.dispose() },
  }
}

/** The top of the sea ice, which the animals of a frozen world stand on where the land is lower. */
const floor = (animal: Animal) => animal.world === 'ice' ? 0 : -Infinity
