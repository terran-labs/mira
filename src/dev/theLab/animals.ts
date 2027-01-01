/**
 * Every animal of the game that the laboratory can stand in front of you (#1065).
 *
 * The page is made from the game's own cast (`creatures/cast.ts`): each family of it has a stand that holds any animal the
 * family draws, by the name the game gives it. So a new family, or a new animal in an old one, is on the page with no edit here.
 *
 * `ANIMALS` adds one entry per animal and age for those whose doings have names. An entry names a world, a family and a body in
 * it, and reads what that body does and when from the plan its family follows. How it is built and how it moves are never
 * repeated here: see animalStand.ts.
 */
import * as THREE from 'three/webgpu'
import { CAST, type CastFamily, type CastMember } from '../../world/creatures/cast'
import type { createForestWalker } from '../../world/creatures/bigfootAlpine'
import type { DrylandsHandle } from '../../world/creatures/drylandFauna'
import type { Frame, Role } from '../../world/creatures/drylandFauna/pose'
import type { GlacialResidentsHandle } from '../../world/creatures/glacialFauna'
import type { IceFaunaHandle } from '../../world/creatures/iceFauna'
import type { mountChime } from '../../world/creatures/obsidianFauna/chimeSite'
import type { CreaturePlan } from '../../world/creatures/plan'
import { creaturePose, newCreaturePose } from '../../world/creatures/pose'
import type { FamilyPose } from '../../world/creatures/volcanicFauna/pose'
import type { WorldFaunaHandle } from '../../world/creatures/worldFauna'
import type { createAlpineSky } from '../../world/creatures/skyFauna/alpineSky'
import type { TROPIC_SHORE_BIRDS } from '../../world/creatures/tropicBirds'
import { answerDelay, displayLength } from '../../world/creatures/tropicBirds/boobyFeet'
import { effectiveDayLength } from '../../world/sky/dayCycle'
import { hourWhere } from '../../world/sky/hourWhere'
import type { HeightSampler } from '../../world/terrain/sampler'
import { homesOf, shown, standAnimal, type Animal, type Doing, type Life, type Mounted } from './animalStand'
import type { Exhibit } from './types'

type Names = Partial<Record<'graze' | 'look' | 'rest' | 'drink' | 'walk' | 'fast', string>>

/** The round of one animal that walks: its place in a plan of `creatures/plan.ts`. `names` says what it does at a stop, where that is not the usual. */
function walks(plan: CreaturePlan, group: number, index: number, ground: Pick<HeightSampler, 'heightAt'>, names: Names = {}): Life {
  const herd = plan.groups[group], member = herd?.members[index]
  if (!member) throw new Error('nobody lives here')
  const species = member.spec.species, pose = newCreaturePose(species.legs.length), land = (x: number, z: number) => ground.heightAt(x, z)
  const called = { graze: 'Grazing', look: 'Looking about', rest: 'Resting', drink: 'Drinking', walk: 'Walking', fast: species.fast.bound ? 'Bounding' : 'Trotting', ...names }
  return {
    cycle: herd.cycle,
    at(t) {
      creaturePose(plan, group, index, t, land, pose)
      const activity = (['graze', 'look', 'rest', 'drink'] as const).find(each => pose[each] > .95)
      const does = pose.moving ? pose.speed > .5 * (pose.gait === species.fast ? species.fast : species.walk).speed * member.spec.scale ? called[pose.gait === species.fast ? 'fast' : 'walk'] : ''
        : activity ? called[activity] : ''
      return { does, x: pose.x, y: pose.y, z: pose.z }
    },
  }
}

type Wet = Record<string, 'under' | 'top'>
/** Somebody the family itself can tell about: what it calls each thing they do, in the laboratory's words. `wet` is what is done in
 * the water: `under` it, or at its `top`, where the stand keeps still and the animal comes up through it. */
function told(family: IceFaunaHandle, run: (t: number) => void, who: string, cycle: number, names: Record<string, string>, wet: Wet = {}): Life {
  return {
    cycle,
    at(t) {
      run(t)
      const one = family.animals().find(each => each.name === who)
      if (!one) throw new Error(`nobody is called ${who}`)
      return { does: names[one.act] ?? '', x: one.x, y: one.y, z: one.z, afoot: !wet[one.act], level: wet[one.act] === 'top' ? 0 : undefined }
    },
  }
}

/** Somebody to be watched: the family is brought to each moment and `says` what it sees there. `speed` is over the ground, metres a second,
 * and the camera watches from `above`, metres. */
function seen({ run, find, root, camera }: Mounted, cycle: number, says: (speed: number, at: THREE.Vector3) => string | Partial<Doing>, whole?: number, above = 3): Life {
  const now = new THREE.Vector3(), before = new THREE.Vector3()
  let last = NaN
  return {
    cycle, whole,
    at(t) {
      run(t)
      before.copy(now)
      // Some are nowhere, keep still or stay at home until the camera is near enough to draw them.
      find(t + .001, above)
      root.getWorldPosition(now)
      if (!shown(root)) { last = NaN; return { does: '', x: now.x, y: now.y, z: now.z } }
      if (camera.position.distanceTo(now) > 8) {
        camera.position.copy(now).y += above
        camera.updateMatrixWorld()
        run(t + .001); root.getWorldPosition(now)
      }
      const speed = t > last && t - last < 2 ? Math.hypot(now.x - before.x, now.z - before.z) / (t - last) : 0
      last = t
      const doing = says(speed, now)
      return { does: '', x: now.x, y: now.y, z: now.z, ...typeof doing === 'string' ? { does: doing } : doing }
    },
  }
}

/** What one of the desert's animals is about, of the things its pose is made of, in the laboratory's words. They ease from one
 * into the next for a second or more: half sat down is not sitting, and nobody stops there to be looked at. */
const WHOLLY = new Set(['sit', 'curl', 'greet'])
/** On the wing it is long before it is wholly so, but one about to touch down does not stand yet. */
const EASED = new Set([...WHOLLY, 'flight'])
const settled = (look: Frame['look'], names: Looks, otherwise: string) => {
  let doing = otherwise
  for (const key of Object.keys(names) as (keyof Looks)[]) {
    if (look[key] > (WHOLLY.has(key) ? .95 : .6)) return names[key]!
    if (EASED.has(key) && look[key] > .05) doing = ''
  }
  return doing
}
type Looks = Partial<Record<keyof Frame['look'], string>>
/** Some do one thing by day and another by night. */
const day = () => Math.min(3600, effectiveDayLength())

const alpine = (cast: CastMember) => cast as WorldFaunaHandle
const glacial = (cast: CastMember) => cast as GlacialResidentsHandle

const deer = (id: string, name: string, body: string, index: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'land',
  life: ({ cast, ground }) => walks(alpine(cast).creatures, 0, index, ground),
})
const small = (id: string, name: string, body: string, group: number, index: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'land',
  life: ({ cast, ground }) => walks(alpine(cast).smallCreatures, group, index, ground),
})
const yeti = (id: string, name: string, body: string, index: number, names: Names, more: Partial<Animal> = {}): Animal => ({
  id, name, world: 'ice', family: 'glacial-residents', body, lives: 'land', ...more,
  life: ({ cast, ground }) => walks(glacial(cast).plans.yetiPlan, 0, index, onIce(ground), { fast: 'Walking', ...names }),
})
const bear = (id: string, name: string, body: string, group: number, index: number, names: Names = {}): Animal => ({
  id, name, world: 'ice', family: 'glacial-residents', body, lives: 'land',
  life: ({ cast, ground }) => walks(glacial(cast).plans.bearPlan, group, index, onIce(ground), names),
})
/** Out on the frozen sea they walk on the ice, not on its bed. */
const onIce = (ground: Pick<HeightSampler, 'heightAt'>) => ({ heightAt: (x: number, z: number) => Math.max(0, ground.heightAt(x, z)) })

const icy = (id: string, name: string, body: string, cycle: (family: IceFaunaHandle) => number, names: Record<string, string>, wet?: Wet, lives: Animal['lives'] = 'land'): Animal => ({
  id, name, world: 'ice', family: 'glacial-ice', body, lives,
  life: ({ cast, run }) => told(cast as IceFaunaHandle, run, body, cycle(cast as IceFaunaHandle), names, wet),
})
const narwhal = (id: string, name: string, body: string) =>
  icy(id, name, body, () => 600, { travel: 'Swimming', breathe: 'Breathing', rest: 'Resting', tusk: 'Crossing tusks' }, { travel: 'under', breathe: 'top', rest: 'under', tusk: 'under' }, 'water')

/** Somebody who has a home only where the world has room for one. */
function atHome<T>(there: T | undefined): T {
  if (!there) throw new Error('nobody lives here')
  return there
}
const tortoises = (cast: CastMember) => {
  const { plan, frames } = cast as CastMember & { plan?: CreaturePlan; frames?: FamilyPose[] }
  return { plan: atHome(plan), frames: atHome(frames) }
}
const dry = (id: string, name: string, world: string, body: string, role: Role, names: Looks, otherwise: string, more: Partial<Animal> = {}): Animal => ({
  id, name, world, family: 'drylands-cast', body, lives: 'land', beside: world === 'badlands' && role !== 'west' ? ['Burrow town'] : [], ...more,
  life(family) {
    const { look } = atHome((family.cast as DrylandsHandle).animals.find(each => each.role === role)).frame
    return seen(family, day(), () => { const does = settled(look, names, otherwise); return does && does === names.flight ? { does, afoot: false } : does }, more.together ? undefined : 32)
  },
})
/** The Mire's own, shown from end to end of a round too: two minutes on the bank, twenty seconds on a leaf. */
const mire = (id: string, name: string, body: string, still: string, more: Partial<Animal> = {}, moving = 'Walking', round = 120): Animal => ({
  id, name, world: 'swamp', family: 'mire-cast', body, lives: 'land', together: true, ...more,
  life: family => seen(family, round, speed => speed > .05 ? moving : still, round),
})
/** The Tropic seabed's own, over sand all the time. */
const bed = (id: string, name: string, body: string, beside: string, round: number, says: (speed: number, body: THREE.Object3D) => string): Animal => ({
  id, name, world: 'archipelago', family: 'tropic-sea', body, lives: 'water', beside: [beside],
  life: mounted => seen(mounted, round, speed => ({ does: says(speed, mounted.root), afoot: true })),
})
/** The Alpine lake's own. What they are about shows in how high they lie, metres over its surface (`up`), and how far they have rolled. */
const lake = (id: string, name: string, body: string, cycle: number, says: (up: number, roll: number, speed: number) => string | Partial<Doing>, whole?: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'water', apart: 2.8,
  life(family) {
    const { waterY } = alpine(family.cast).freshwater!, pose = family.root.children.find(each => each.name.endsWith(' pose'))!
    // From high enough that one coming up from a dive does not find the camera there.
    return seen(family, cycle, (speed, at) => {
      const doing = says(at.y - waterY, pose.rotation.x, speed)
      return typeof doing === 'string' ? doing : { ...doing, level: doing.level === undefined ? undefined : waterY }
    }, whole, 6)
  },
})
/** A bird of the Alpine sky. Perched it has the ground under it, and on the wing none. */
const flier = (id: string, name: string, body: string): Animal => ({
  id, name, world: 'alpine', family: 'alpine-sky', body, lives: 'air',
  life(family) {
    const { birds, plan } = family.cast as ReturnType<typeof createAlpineSky>, which = birds.findIndex(bird => bird.root === family.root)
    const { flight } = atHome(birds[which])
    return seen(family, plan.paths[which].period, () => flight.perched === 1 ? { does: 'Perched', afoot: true }
      : flight.perched || flight.legs > .05 ? '' : flight.tuck > .6 ? 'Diving' : flight.flapping > .6 ? 'Flapping' : flight.flapping < .1 ? 'Gliding' : '')
  },
})
/** One of the Tropic beach's own. */
const shoreBird = (id: string, name: string, body: string, round: () => number, says: (t: number, x: number, family: Mounted) => string, whole?: number, lives: Animal['lives'] = 'land'): Animal => ({
  id, name, world: 'archipelago', family: 'tropic-shore-birds', body, lives,
  life(family) {
    let now = 0
    const watched = { ...family, run(t: number) { family.run(now = t) } }
    return seen(watched, round(), (_speed, { x }) => says(now, x, family), whole)
  },
})
/** The pairs dance one after another, by day. The first begins the round. */
function booby(t: number, x: number, { cast, ground: { data: { size } } }: Mounted): string {
  const hour = hourWhere(x, size, t), pairs = atHome((cast as ReturnType<typeof TROPIC_SHORE_BIRDS['create']>).plan()).pairs.length
  const turn = displayLength + answerDelay + 1
  return hour < 5 || hour > 21 ? 'Asleep' : hour < 8 || hour > 16 ? '' : t % Math.max(pairs * turn, turn + 10) < displayLength ? 'Dancing' : 'Looking about'
}
/** Swimming it lies level. By night the grown ones stand on their tails with their heads out of the sea. */
const whale = (id: string, name: string, body: string, round: () => number): Animal => ({
  id, name, world: 'archipelago', family: 'tropic-sea', body, lives: 'water',
  life(family) {
    const nose = new THREE.Vector3()
    return seen(family, round(), () => {
      const { y } = nose.set(1, 0, 0).applyQuaternion(family.root.children[0].quaternion)
      return y > .9 ? 'Watching the stars' : Math.abs(y) < .2 ? 'Swimming' : ''
    })
  },
})
const otter = (up: number, roll: number) => up > -.15 && Math.cos(roll) < -.95 ? { does: 'Floating on its back', level: 0 } : up > -.35 ? '' : Math.cos(roll) < .6 ? 'Rolling over' : 'Swimming'
const turtle = (up: number, _roll: number, speed: number) => up > 0 && speed < .05 ? { does: 'Basking', afoot: true } : up < -.3 ? 'Swimming' : ''

export const ANIMALS: readonly Animal[] = [
  deer('deer-buck', 'Mule deer, buck', 'Mule deer buck', 2),
  deer('deer-doe', 'Mule deer, doe', 'Mule deer doe', 0),
  deer('deer-fawn', 'Mule deer, fawn', 'Spotted fawn', 1),
  yeti('yeti', 'Yeti', 'Yeti', 1, { graze: 'Foraging', rest: 'Sitting' }),
  yeti('yeti-elder', 'Yeti, elder', 'Yeti elder', 0, { graze: 'Sitting', rest: 'Resting' }),
  yeti('yeti-young', 'Yeti, half grown', 'Young Yeti', 2, { graze: 'Playing', rest: 'Sitting' }),
  yeti('yeti-child', 'Yeti, child', 'Yeti child', 3, { graze: 'Playing', rest: 'Sitting' }),
  // The smallest has no round of its own: it rides, or sits by whoever carries it.
  yeti('yeti-baby', 'Yeti, baby and its carrier', 'Yeti carrying its child', 4, { graze: 'Foraging', rest: 'Sitting' }, { beside: ['Yeti baby'] }),
  bear('polar-bear', 'Polar bear', 'Polar bear', 1, 0),
  bear('polar-bear-mother', 'Polar bear, mother', 'Polar bear mother', 0, 0),
  bear('polar-bear-cub', 'Polar bear, cub', 'Polar bear cub', 0, 1, { graze: 'Playing', look: 'Sitting' }),
  bear('polar-bear-small-cub', 'Polar bear, small cub', 'Small polar bear cub', 0, 2, { graze: 'Playing', look: 'Sitting' }),
  icy('penguin', 'Penguin', 'Penguin 0.0', ice => atHome(ice.plan().files[0]).period, { mill: 'Looking about', wait: 'Waiting', dither: 'Dithering', file: 'Walking', slide: 'Sliding' }),
  icy('penguin-swimming', 'Penguin, crossing open water', 'Lead penguin 0.0', () => 450, { mill: 'Looking about', queue: 'Queueing', file: 'Walking', swim: 'Swimming', porpoise: 'Leaping' }, { swim: 'under', porpoise: 'top' }),
  icy('weddell-seal', 'Weddell seal', 'Weddell seal 0', ice => atHome(ice.plan().seals[0]).period, { lounge: 'Looking about', doze: 'Dozing', hitch: 'Hitching along', roll: 'Rolling over', scratch: 'Scratching', arch: 'Arching', yawn: 'Yawning' }),
  icy('arctic-fox', 'Arctic fox', 'Arctic fox 0.0', ice => ice.plan().files[atHome(ice.plan().foxes[0]).file].period, { rest: 'Resting', curl: 'Asleep', trail: 'Walking', trot: 'Trotting', listen: 'Listening', leap: 'Leaping', play: 'Playing', shake: 'Shaking' }),
  narwhal('narwhal', 'Narwhal', 'Narwhal 0'),
  narwhal('narwhal-calf', 'Narwhal, calf', 'Narwhal 3'),
  { id: 'basalt-tortoise', name: 'Basalt tortoise', world: 'volcanic', family: 'volcanic-cast', body: 'Basalt tortoise 1', lives: 'land',
    life: ({ cast, ground }) => walks(tortoises(cast).plan, 0, 0, ground, { graze: 'Browsing', fast: 'Walking' }) },
  { id: 'cinder-moth', name: 'Cinder moth', world: 'volcanic', family: 'volcanic-cast', body: 'Cinder moth 1', lives: 'air',
    life(family) {
      const { plan, frames: [{ moths: [{ wings }] }] } = tortoises(family.cast)
      return seen(family, plan.groups[0].cycle, () => wings.spread > .5 ? 'Flying' : 'Resting on a shell')
    } },
  // It sings the word its plates write, a breath to a plate, and listens until the word comes round again.
  { id: 'chime', name: 'Chime', world: 'volcanic', family: 'chime', body: 'Chime', lives: 'land',
    life(family) {
      const { air } = atHome((family.cast as Partial<ReturnType<typeof mountChime>>).singer).bones
      return seen(family, 30, () => Math.max(air.x, air.y) > .5 ? 'Singing' : Math.max(air.x, air.y) < .01 ? 'Listening' : '')
    } },
  dry('fennec-fox', 'Fennec fox', 'desert', 'Fennec fox', 'fox', { curl: 'Asleep', dig: 'Digging', sit: 'Sitting', trot: 'Trotting' }, 'Looking about'),
  dry('jerboa', 'Jerboa', 'desert', 'Jerboa', 'jerboa', { hop: 'Hopping', groom: 'Washing' }, 'Looking about'),
  dry('prairie-dog', 'Prairie dog', 'badlands', 'Prairie dog west', 'west', { greet: '', walk: 'Walking' }, 'Looking about'),
  // Nose to nose with the other, which is half of what there is to see.
  dry('prairie-dogs-greeting', 'Prairie dogs, greeting', 'badlands', 'Prairie dog west', 'west', { greet: 'Greeting' }, '', { beside: ['Prairie dog east'], together: true, side: true }),
  dry('prairie-dog-sentinel', 'Prairie dog, sentinel', 'badlands', 'Prairie dog sentinel', 'sentinel', {}, 'Keeping watch'),
  dry('burrowing-owl', 'Burrowing owl', 'badlands', 'Burrowing owl', 'owl', { flight: 'Flying', stretchLeft: 'Stretching a wing' }, 'Looking about'),
  mire('capybara', 'Capybara', 'Capybara', 'Resting'),
  mire('capybara-calf', 'Capybara, calf', 'Capybara calf', 'Resting'),
  mire('great-blue-heron', 'Great blue heron', 'Wading heron', 'Standing'),
  mire('heron-and-capybara', 'Heron that rides a capybara', 'Capybara with a passenger', 'Resting', { beside: ['Visiting heron'] }),
  // High on a leaf, with no ground under it.
  mire('tree-frog', 'Tree frog', 'Tree frog crown 1', 'Sitting', { lives: 'air' }, '', 20),
  whale('tropic-whale', 'Tropic whale', 'Tropic whale 0', day),
  whale('tropic-whale-calf', 'Tropic whale, calf', 'Tropic calf', () => 120),
  bed('day-octopus', 'Day octopus', 'Day octopus 0', 'Octopus den 0', 300, speed => speed > .03 ? 'Out along the reef' : 'At home'),
  // It leans into the sand as it ploughs a spoke, and glides level to the next.
  bed('pufferfish', 'Pufferfish at its circle', 'Pufferfish 0', 'Pufferfish circle 0', 90, (_speed, { rotation }) => rotation.z < -.15 ? 'Drawing its circle' : rotation.z > -.02 ? 'Gliding over it' : ''),
  shoreBird('blue-footed-booby', 'Blue-footed booby', 'Blue-footed booby', day, booby),
  shoreBird('white-tern', 'White tern', 'White tern', () => 17, () => 'On its lookout', 17),
  shoreBird('frigatebird', 'Frigatebird', 'Frigatebird', () => 12.6, () => 'Gliding', 12.6, 'air'),
  flier('golden-eagle', 'Golden eagle', 'Golden eagle'),
  flier('red-tailed-hawk', 'Red-tailed hawk', 'Red-tailed hawk'),
  flier('peregrine', 'Peregrine', 'Peregrine'),
  flier('raven', 'Raven', 'Raven'),
  { id: 'bigfoot', name: 'Bigfoot', world: 'alpine', family: 'alpine-bigfoot', body: 'Bigfoot', lives: 'land',
    life(family) {
      const { trail, walker } = family.cast as ReturnType<typeof createForestWalker>
      // The game has words of its own for what he is about.
      return seen(family, atHome(trail).plan.groups[0].cycle, () => atHome(walker).activity)
    } },
  small('cottontail', 'Cottontail', 'Cottontail', 0, 0),
  small('cottontail-young', 'Cottontail, young', 'Young cottontail', 0, 1),
  small('chipmunk', 'Chipmunk', 'Chipmunk', 1, 0),
  small('beaver', 'Beaver', 'Beaver on the bank', 2, 0),
  lake('beaver-swimming', 'Beaver, swimming', 'Swimming beaver', 240, (_up, _roll, speed) => ({ does: speed > .1 ? 'Swimming' : 'Floating', level: 0 })),
  lake('river-otter', 'River otter', 'River otter', 88, otter),
  lake('river-otter-young', 'River otter, young', 'Young river otter', 88, otter),
  lake('painted-turtle', 'Painted turtle', 'Painted pond turtle', 104, turtle),
  lake('painted-turtle-small', 'Painted turtle, the smaller', 'Pond turtle', 104, turtle),
  lake('loon', 'Common loon', 'Common loon', 76, up => up > -.12 ? { does: 'Floating', level: 0 } : up < -1 ? 'Diving' : '', 38),
]

/** Somebody nobody has written an entry for: watched for two minutes as it goes about. */
const plain = (family: string, world: string, body: string): Animal => ({
  id: `everybody-${family}`, name: body, world, family, body,
  lives: family === 'golden-trout' || family === 'mire-water-life' ? 'water' : undefined,
  life: mounted => seen(mounted, 120, speed => speed > .05 ? 'Moving' : 'Keeping still', 120),
})

/** A stand for any animal of a family. */
export function anyOf(family: CastFamily): Animal {
  const worlds = homesOf(family)
  const other = (body: string, world: string): Animal => ({
    ...ANIMALS.find(each => each.family === family.id && each.world === world && each.body === body) ?? plain(family.id, world, body),
    worlds, other: (body, there = world) => other(body, there),
  })
  return other('', atHome(worlds[0]))
}

/** The Waft tend the grottos of a whole world, which no stand has: one hovers over a mushroom of its own (waft.ts). */
const ELSEWHERE = new Set(['waft'])

export const exhibits: Exhibit[] = [
  ...ANIMALS.map((animal): Exhibit => ({ id: animal.id, label: animal.name, category: 'NPCs', single: true, build: () => standAnimal(animal) })),
  ...CAST.filter(({ id }) => !ELSEWHERE.has(id)).map((family): Exhibit => ({
    id: `everybody-${family.id}`, label: `${family.id[0].toUpperCase()}${family.id.slice(1).replace(/-/g, ' ')}: everybody`,
    category: 'NPCs', single: true, build: () => standAnimal(anyOf(family)),
  })),
]
