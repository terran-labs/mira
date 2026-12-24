/**
 * Every animal of the game that the laboratory can stand in front of you (#1065). One entry per animal and age.
 *
 * An entry names a world, a family of the cast and the name of a body in it, and reads what that body does and when
 * from the plan its family follows. How it is built and how it moves are never repeated here: see animalStand.ts.
 * A new family gets its first entry in the change that adds it, or tests/labs/animals-1065.test.ts fails.
 */
import type { CastMember } from '../../world/creatures/cast'
import { MODE_FLAP, MODE_GLIDE, MODE_KITE, MODE_PERCH, MODE_ROLL, MODE_SOAR, MODE_STOOP, type FlightPath, type FlightPlan } from '../../world/creatures/flight/plan'
import { flightPose, newFlightPose } from '../../world/creatures/flight/pose'
import type { GlacialResidentsHandle } from '../../world/creatures/glacialFauna'
import type { IceFaunaHandle } from '../../world/creatures/iceFauna'
import type { CreaturePlan } from '../../world/creatures/plan'
import { creaturePose, newCreaturePose } from '../../world/creatures/pose'
import type { SeaFaunaHandle } from '../../world/creatures/seaFauna'
import type { PodPlan, SwimSea } from '../../world/creatures/swim/plan'
import { newSwimPose, podPose } from '../../world/creatures/swim/pose'
import type { WorldFaunaHandle } from '../../world/creatures/worldFauna'
import type { HeightSampler } from '../../world/terrain/sampler'
import { standAnimal, type Animal, type Life } from './animalStand'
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

/** The round of one swimmer: its place in a pod of `creatures/swim/plan.ts`. */
function swims(pod: PodPlan, sea: SwimSea, member: number): Life {
  if (!pod.members[member]) throw new Error('nobody swims here')
  const pose = newSwimPose()
  return {
    cycle: pod.path.period,
    at(t) {
      podPose(pod, sea, member, t, pose)
      const surface = pose.air > 0 || pose.upright > .5 || pose.breath > .5 || pose.afloat > .5
      const does = pose.air > 0 || pose.mood === 'leaping' ? 'Leaping' : pose.upright > .9 ? 'Looking out' : pose.rest > .95 ? 'Resting' : pose.breath > .5 ? 'Breathing'
        : pose.speed > .3 && !surface ? 'Swimming' : ''
      return { does, x: pose.x, y: pose.y, z: pose.z, level: surface ? sea.sea : undefined }
    },
  }
}

/** The round of one bird: its circuit in a plan of `creatures/flight/plan.ts`. */
function flies(path: FlightPath | undefined): Life {
  if (!path) throw new Error('nobody flies here')
  const pose = newFlightPose(), called: string[] = []
  called[MODE_PERCH] = ''; called[MODE_FLAP] = 'Flying'; called[MODE_SOAR] = 'Circling'; called[MODE_GLIDE] = 'Gliding'
  called[MODE_KITE] = 'Hanging on the wind'; called[MODE_STOOP] = 'Diving'; called[MODE_ROLL] = 'Rolling over'
  return {
    cycle: path.period,
    at(t) {
      flightPose(path, t, pose)
      const afoot = pose.perched > .98
      return { does: afoot ? 'Sitting' : pose.perched > 0 ? '' : called[path.knots[pose.knot].mode], x: pose.x, y: pose.y, z: pose.z, afoot }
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

const alpine = (cast: CastMember) => cast as WorldFaunaHandle
const glacial = (cast: CastMember) => cast as GlacialResidentsHandle

const goat = (id: string, name: string, body: string, index: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'land',
  life: (cast, ground) => walks(alpine(cast).goats()!.plan, 0, index, ground),
})
const deer = (id: string, name: string, body: string, index: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'land',
  life: (cast, ground) => walks(alpine(cast).creatures, 0, index, ground),
})
const small = (id: string, name: string, body: string, group: number, index: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'land',
  life: (cast, ground) => walks(alpine(cast).smallCreatures, group, index, ground),
})
const yeti = (id: string, name: string, body: string, index: number, names: Names, more: Partial<Animal> = {}): Animal => ({
  id, name, world: 'ice', family: 'glacial-residents', body, lives: 'land', ...more,
  life: (cast, ground) => walks(glacial(cast).plans.yetiPlan, 0, index, onIce(ground), { fast: 'Walking', ...names }),
})
const bear = (id: string, name: string, body: string, group: number, index: number, names: Names = {}): Animal => ({
  id, name, world: 'ice', family: 'glacial-residents', body, lives: 'land',
  life: (cast, ground) => walks(glacial(cast).plans.bearPlan, group, index, onIce(ground), names),
})
/** Out on the frozen sea they walk on the ice, not on its bed. */
const onIce = (ground: Pick<HeightSampler, 'heightAt'>) => ({ heightAt: (x: number, z: number) => Math.max(0, ground.heightAt(x, z)) })

const tropic = (id: string, name: string, body: string, pod: (cast: SeaFaunaHandle) => PodPlan, member: number): Animal => ({
  id, name, world: 'archipelago', family: 'tropic-sea', body, lives: 'water',
  life: cast => swims(pod(cast as SeaFaunaHandle), (cast as SeaFaunaHandle).plan().sea, member),
})

const bird = (id: string, name: string, body: string, circuit: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-sky', body, lives: 'air',
  life: cast => flies((cast as CastMember & { plan: FlightPlan }).plan.paths[circuit]),
})
const icy = (id: string, name: string, body: string, cycle: (family: IceFaunaHandle) => number, names: Record<string, string>, wet?: Wet, lives: Animal['lives'] = 'land'): Animal => ({
  id, name, world: 'ice', family: 'glacial-ice', body, lives,
  life: (cast, _ground, run) => told(cast as IceFaunaHandle, run, body, cycle(cast as IceFaunaHandle), names, wet),
})

export const ANIMALS: readonly Animal[] = [
  goat('goat-billy', 'Mountain goat, billy', 'Mountain goat billy', 3),
  goat('goat-nanny', 'Mountain goat, nanny', 'Mountain goat nanny', 0),
  goat('goat-yearling', 'Mountain goat, yearling', 'Mountain goat yearling', 2),
  goat('goat-kid', 'Mountain goat, kid', 'Mountain goat kid', 1),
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
  icy('penguin', 'Penguin', 'Penguin 0.0', ice => ice.plan().files[0].period, { mill: 'Looking about', wait: 'Waiting', dither: 'Dithering', file: 'Walking', slide: 'Sliding' }),
  icy('penguin-swimming', 'Penguin, crossing open water', 'Lead penguin 0.0', () => 450, { mill: 'Looking about', queue: 'Queueing', file: 'Walking', swim: 'Swimming', porpoise: 'Leaping' }, { swim: 'under', porpoise: 'top' }),
  icy('weddell-seal', 'Weddell seal', 'Weddell seal 0', ice => ice.plan().seals[0].period, { lounge: 'Looking about', doze: 'Dozing', hitch: 'Hitching along', roll: 'Rolling over', scratch: 'Scratching', arch: 'Arching', yawn: 'Yawning' }),
  icy('arctic-fox', 'Arctic fox', 'Arctic fox 0.0', ice => ice.plan().files[ice.plan().foxes[0].file].period, { rest: 'Resting', trail: 'Walking', trot: 'Trotting', listen: 'Listening', leap: 'Leaping', play: 'Playing', shake: 'Shaking' }),
  icy('narwhal', 'Narwhal', 'Narwhal 0', () => 600, { travel: 'Swimming', breathe: 'Breathing', rest: 'Resting', tusk: 'Crossing tusks' }, { travel: 'under', breathe: 'top', rest: 'under', tusk: 'under' }, 'water'),
  icy('narwhal-calf', 'Narwhal, calf', 'Narwhal 3', () => 600, { travel: 'Swimming', breathe: 'Breathing', rest: 'Resting', tusk: 'Crossing tusks' }, { travel: 'under', breathe: 'top', rest: 'under', tusk: 'under' }, 'water'),
  bird('golden-eagle', 'Golden eagle', 'Golden eagle', 0),
  bird('red-tailed-hawk', 'Red-tailed hawk', 'Red-tailed hawk', 2),
  bird('peregrine', 'Peregrine', 'Peregrine', 3),
  bird('raven', 'Raven', 'Raven', 4),
  tropic('spinner-dolphin', 'Spinner dolphin', 'Spinner dolphin 0', cast => cast.plan().dolphins, 0),
  tropic('green-turtle', 'Green sea turtle', 'Green sea turtle 0', cast => cast.plan().turtles[0], 0),
  small('cottontail', 'Cottontail', 'Cottontail', 0, 0),
  small('cottontail-young', 'Cottontail, young', 'Young cottontail', 0, 1),
  small('chipmunk', 'Chipmunk', 'Chipmunk', 1, 0),
  small('beaver', 'Beaver', 'Beaver on the bank', 2, 0),
]

export const exhibits: Exhibit[] = ANIMALS.map(animal => ({
  id: animal.id, label: animal.name, category: 'Creatures', single: true, build: () => standAnimal(animal),
}))
