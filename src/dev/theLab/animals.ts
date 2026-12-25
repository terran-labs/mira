/**
 * Every animal of the game that the laboratory can stand in front of you (#1065). One entry per animal and age.
 *
 * An entry names a world, a family of the cast and the name of a body in it, and reads what that body does and when
 * from the plan its family follows. How it is built and how it moves are never repeated here: see animalStand.ts.
 * A new family gets its first entry in the change that adds it, or tests/labs/animals-1065.test.ts fails.
 */
import * as THREE from 'three/webgpu'
import type { ValleyPlan } from '../../world/creatures/alpineBig/plan'
import type { Frame as ValleyFrame } from '../../world/creatures/alpineBig/pose'
import type { AresFaunaHandle } from '../../world/creatures/aresFauna'
import { newSkimmerState, newTumblerState, skimmerPose, tumblerPose } from '../../world/creatures/aresFauna/pose'
import type { CastMember } from '../../world/creatures/cast'
import type { DrylandsHandle } from '../../world/creatures/drylandFauna'
import type { Role } from '../../world/creatures/drylandFauna/pose'
import { MODE_FLAP, MODE_GLIDE, MODE_KITE, MODE_PERCH, MODE_ROLL, MODE_SOAR, MODE_STOOP, type FlightPath, type FlightPlan } from '../../world/creatures/flight/plan'
import { flightPose, newFlightPose } from '../../world/creatures/flight/pose'
import type { GlacialResidentsHandle } from '../../world/creatures/glacialFauna'
import type { IceFaunaHandle } from '../../world/creatures/iceFauna'
import type { ObsidianFaunaHandle } from '../../world/creatures/obsidianFauna'
import { emberlingPose, newEmberlingFrame } from '../../world/creatures/obsidianFauna/pack'
import type { CreaturePlan } from '../../world/creatures/plan'
import { creaturePose, newCreaturePose } from '../../world/creatures/pose'
import type { SeaFaunaHandle } from '../../world/creatures/seaFauna'
import type { SeaFamilyHandle } from '../../world/creatures/seaFauna/family'
import type { DesertSeaPlan, MireSeaPlan } from '../../world/creatures/seaFauna/worlds'
import type { PodPlan, SwimSea } from '../../world/creatures/swim/plan'
import { hopperPose, newSwimPose, podPose } from '../../world/creatures/swim/pose'
import type { FamilyPose } from '../../world/creatures/volcanicFauna/pose'
import type { WorldFaunaHandle } from '../../world/creatures/worldFauna'
import { effectiveDayLength } from '../../world/sky/dayCycle'
import { hourWhere } from '../../world/sky/hourWhere'
import type { HeightSampler } from '../../world/terrain/sampler'
import { standAnimal, type Animal, type Doing, type Life, type Mounted } from './animalStand'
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
function swims(pod: PodPlan, sea: SwimSea, member: number, resting = 'Resting'): Life {
  if (!pod.members[member]) throw new Error('nobody swims here')
  const pose = newSwimPose()
  return {
    cycle: pod.path.period,
    at(t) {
      podPose(pod, sea, member, t, pose)
      const surface = pose.air > 0 || pose.upright > .5 || pose.breath > .5 || pose.afloat > .5
      const does = pose.air > 0 || pose.mood === 'leaping' ? 'Leaping' : pose.upright > .9 ? 'Looking out' : pose.rest > .95 ? resting : pose.breath > .5 ? 'Breathing'
        : pose.speed > .3 && !surface ? 'Swimming' : ''
      return { does, x: pose.x, y: pose.y, z: pose.z, level: surface ? sea.sea : undefined }
    },
  }
}

/** The round of one bird: its circuit in a plan of `creatures/flight/plan.ts`. */
function flies(path: FlightPath | undefined, sitting = 'Sitting', upright = true): Life {
  if (!path) throw new Error('nobody flies here')
  const pose = newFlightPose(), called: string[] = []
  called[MODE_PERCH] = ''; called[MODE_FLAP] = 'Flying'; called[MODE_SOAR] = 'Circling'; called[MODE_GLIDE] = 'Gliding'
  called[MODE_KITE] = 'Hanging on the wind'; called[MODE_STOOP] = 'Diving'; called[MODE_ROLL] = 'Rolling over'
  return {
    cycle: path.period,
    at(t) {
      flightPose(path, t, pose)
      const afoot = pose.perched > .98
      return { does: afoot ? sitting : pose.perched > 0 ? '' : called[path.knots[pose.knot].mode], x: pose.x, y: pose.y, z: pose.z, afoot: afoot && upright }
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
function seen({ run, root, camera }: Mounted, cycle: number, says: (speed: number, at: THREE.Vector3) => string | Partial<Doing>, whole?: number, above = 3): Life {
  const now = new THREE.Vector3(), before = new THREE.Vector3()
  let last = NaN
  return {
    cycle, whole,
    at(t) {
      run(t)
      before.copy(now); root.getWorldPosition(now)
      // Some keep still, or stay at home, until the camera is near enough to draw them.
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
/** The first of the things a pose can be made of that it is made of now, in the laboratory's words. */
const first = <K extends string>(look: Record<K, number>, names: Partial<Record<K, string>>, otherwise = '') => {
  for (const key in names) if (look[key]! > .6) return names[key]!
  return otherwise
}
/** The same for the desert's animals, which ease from one thing into the next for a second or more: half sat down is not sitting,
 * and nobody stops there to be looked at. */
const WHOLLY = new Set(['sit', 'curl', 'greet'])
/** On the wing it is long before it is wholly so, but one about to touch down does not stand yet. */
const EASED = new Set([...WHOLLY, 'flight'])
const settled = <K extends string>(look: Record<K, number>, names: Partial<Record<K, string>>, otherwise: string) => {
  let doing = otherwise
  for (const key in names) {
    if (look[key]! > (WHOLLY.has(key) ? .95 : .6)) return names[key]!
    if (EASED.has(key) && look[key]! > .05) doing = ''
  }
  return doing
}
/** Some do one thing by day and another by night. */
const day = () => Math.min(3600, effectiveDayLength())
const stirs = (still: string) => (speed: number) => speed > .05 ? 'Walking' : still

const alpine = (cast: CastMember) => cast as WorldFaunaHandle
const glacial = (cast: CastMember) => cast as GlacialResidentsHandle

const goat = (id: string, name: string, body: string, index: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'land',
  life: ({ cast, ground }) => walks(alpine(cast).goats()!.plan, 0, index, ground),
})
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

const tropic = (id: string, name: string, body: string, pod: (cast: SeaFaunaHandle) => PodPlan, member: number): Animal => ({
  id, name, world: 'archipelago', family: 'tropic-sea', body, lives: 'water',
  life: ({ cast }) => swims(pod(cast as SeaFaunaHandle), (cast as SeaFaunaHandle).plan().sea, member),
})

const bird = (id: string, name: string, body: string, circuit: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-sky', body, lives: 'air',
  life: ({ cast }) => flies((cast as CastMember & { plan: FlightPlan }).plan.paths[circuit]),
})
const icy = (id: string, name: string, body: string, cycle: (family: IceFaunaHandle) => number, names: Record<string, string>, wet?: Wet, lives: Animal['lives'] = 'land'): Animal => ({
  id, name, world: 'ice', family: 'glacial-ice', body, lives,
  life: ({ cast, run }) => told(cast as IceFaunaHandle, run, body, cycle(cast as IceFaunaHandle), names, wet),
})

const tortoises = (cast: CastMember) => cast as CastMember & { plan: CreaturePlan; frames: FamilyPose[] }
const obsidian = (cast: CastMember) => cast as ObsidianFaunaHandle
const emberling = (id: string, name: string, body: string, index: number): Animal => ({
  id, name, world: 'obsidian', family: 'obsidian-cast', body, lives: 'land',
  life({ cast, ground }) {
    const pack = obsidian(cast).emberlings!, pose = newCreaturePose(2), frame = newEmberlingFrame(), land = (x: number, z: number) => ground.heightAt(x, z)
    return {
      cycle: pack.plan.groups[0].cycle,
      at(t) {
        emberlingPose(pack, index, t, land, pose, frame)
        const does = frame.nap > .95 ? 'Asleep in the pile' : frame.bath > .9 ? 'Dust bathing' : pose.speed > 1.2 ? 'Running' : pose.speed > .2 ? 'Walking' : pose.moving ? '' : 'Looking about'
        return { does, x: pose.x, y: pose.y, z: pose.z }
      },
    }
  },
})
const dry = (id: string, name: string, world: string, body: string, role: Role, names: Partial<Record<keyof DrylandsHandle['animals'][number]['frame']['look'], string>>, otherwise: string, more: Partial<Animal> = {}): Animal => ({
  id, name, world, family: 'drylands-cast', body, lives: 'land', beside: world === 'badlands' && role !== 'west' ? ['Burrow town'] : [], ...more,
  life(family) {
    const { frame } = (family.cast as DrylandsHandle).animals.find(each => each.role === role)!
    return seen(family, day(), () => { const does = settled(frame.look, names, otherwise); return does && does === names.flight ? { does, afoot: false } : does }, more.together ? undefined : 32)
  },
})
const mire = (id: string, name: string, body: string, still: string, beside: string[] = []): Animal => ({
  id, name, world: 'swamp', family: 'mire-cast', body, lives: 'land', beside, together: true,
  life: family => seen(family, 120, stirs(still), 120),
})
const big = (id: string, name: string, body: string, kind: 'bear' | 'elk', index: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-big', body, lives: 'land',
  life(family) {
    const { valley, frames } = family.cast as CastMember & { valley: ValleyPlan; frames: ValleyFrame[][] }
    const group = valley[kind === 'bear' ? 'bears' : 'elk'], frame = frames[group][index], herd = valley.plan.groups[group]
    return seen(family, Math.max(herd.cycle, kind === 'elk' ? day() : 0), () => frame.body.speed > .2 ? 'Walking' : kind === 'elk'
      ? first<'bugle' | 'lie' | 'graze' | 'listen'>(frame.elk, { bugle: 'Bugling', lie: 'Lying down', graze: 'Grazing', listen: 'Listening' }, 'Looking about')
      : first({ dig: frame.dig, climb: frame.climb, play: frame.play }, { dig: 'Digging', climb: 'Climbing on its mother', play: 'Playing' }) || first<'roll' | 'stand' | 'sit'>(frame.bear, { roll: 'Rolling over', stand: 'Standing up', sit: 'Sitting' }, 'Looking about'))
  },
})
const tumbler = (id: string, name: string, body: string, index: number): Animal => ({
  id, name, world: 'ares', family: 'ares-cast', body, lives: 'land',
  life({ cast, ground }) {
    const plan = (cast as AresFaunaHandle).plan!, state = newTumblerState(), land = (x: number, z: number) => ground.heightAt(x, z)
    return {
      cycle: plan.cycle,
      at(t) {
        tumblerPose(plan, index, t, land, state)
        const does = state.piled > .9 ? 'Curled up in the pile' : state.curl > .9 && state.speed > .3 ? 'Rolling' : state.curl > .3 ? '' : state.stand > .7 ? 'Standing up' : state.speed > .15 ? 'Walking' : 'Looking about'
        return { does, x: state.x, y: state.y, z: state.z }
      },
    }
  },
})
/** The seabed's own, which the plan of its sea puts down wherever the camera is. */
const bed = (id: string, name: string, world: string, family: string, body: string, still: string, moving: string, beside: string[] = []): Animal => ({
  id, name, world, family, body, lives: 'water', beside,
  life: mounted => seen(mounted, 420, (speed, at) => {
    const up = at.y - mounted.ground.heightAt(at.x, at.z) > .6
    return { does: up ? moving === 'Walking' ? 'Up for a gulp of air' : moving : speed > .03 ? moving : still, afoot: !up }
  }),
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
const otter = (up: number, roll: number) => up > -.15 && Math.cos(roll) < -.95 ? { does: 'Floating on its back', level: 0 } : up > -.35 ? '' : Math.cos(roll) < .6 ? 'Rolling over' : 'Swimming'
const turtle = (up: number, _roll: number, speed: number) => up > 0 && speed < .05 ? { does: 'Basking', afoot: true } : up < -.3 ? 'Swimming' : ''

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
  icy('arctic-fox', 'Arctic fox', 'Arctic fox 0.0', ice => ice.plan().files[ice.plan().foxes[0].file].period, { rest: 'Resting', curl: 'Asleep', trail: 'Walking', trot: 'Trotting', listen: 'Listening', leap: 'Leaping', play: 'Playing', shake: 'Shaking' }),
  icy('narwhal', 'Narwhal', 'Narwhal 0', () => 600, { travel: 'Swimming', breathe: 'Breathing', rest: 'Resting', tusk: 'Crossing tusks' }, { travel: 'under', breathe: 'top', rest: 'under', tusk: 'under' }, 'water'),
  icy('narwhal-calf', 'Narwhal, calf', 'Narwhal 3', () => 600, { travel: 'Swimming', breathe: 'Breathing', rest: 'Resting', tusk: 'Crossing tusks' }, { travel: 'under', breathe: 'top', rest: 'under', tusk: 'under' }, 'water'),
  bird('golden-eagle', 'Golden eagle', 'Golden eagle', 0),
  bird('red-tailed-hawk', 'Red-tailed hawk', 'Red-tailed hawk', 2),
  bird('peregrine', 'Peregrine', 'Peregrine', 3),
  bird('raven', 'Raven', 'Raven', 4),
  // The fourth of the pod: one of those that stand up out of the sea to look about.
  tropic('spinner-dolphin', 'Spinner dolphin', 'Spinner dolphin 3', cast => cast.plan().dolphins, 3),
  tropic('green-turtle', 'Green sea turtle', 'Green sea turtle 0', cast => cast.plan().turtles[0], 0),
  bed('day-octopus', 'Day octopus', 'archipelago', 'tropic-sea', 'Day octopus 0', 'At home', 'Out along the reef', ['Octopus den 0']),
  bed('pufferfish', 'Pufferfish at its circle', 'archipelago', 'tropic-sea', 'Pufferfish 0', 'Working', 'Swimming', ['Pufferfish circle 0']),
  { id: 'sand-grazer', name: 'Sand grazer', world: 'desert', family: 'desert-sea', body: 'Sand grazer', lives: 'water',
    life: ({ cast }) => { const { grazers, sea } = (cast as SeaFamilyHandle<DesertSeaPlan>).plan(); return swims(grazers, sea, 0, 'Grazing') } },
  { id: 'sand-grazer-calf', name: 'Sand grazer, calf', world: 'desert', family: 'desert-sea', body: 'Sand grazer calf', lives: 'water',
    life: ({ cast }) => { const { grazers, sea } = (cast as SeaFamilyHandle<DesertSeaPlan>).plan(); return swims(grazers, sea, 1, 'Grazing') } },
  bed('sand-ray', 'Sand ray', 'desert', 'desert-sea', 'Sand ray 0', 'Under the sand', 'Swimming'),
  bed('mire-walker', 'Mire walker', 'swamp', 'mire-sea', 'Mire walker 0', 'Resting', 'Walking'),
  { id: 'mud-hopper', name: 'Mud hopper', world: 'swamp', family: 'mire-sea', body: 'Mud hopper 0', lives: 'water',
    life({ cast }) {
      const { hoppers, sea } = (cast as SeaFamilyHandle<MireSeaPlan>).plan(), one = hoppers.groups[0].hoppers[0], pose = newSwimPose()
      return { cycle: 120, whole: 60, at(t) { hopperPose(one, sea.sea, t, pose); return { does: pose.air > 0 ? '' : pose.upright > .9 ? 'Raising its fin' : 'Looking about', x: pose.x, y: pose.y, z: pose.z } } }
    } },
  bed('shell-drifter', 'Shell drifter', 'badlands', 'badlands-sea', 'Shell drifter 0', 'Drifting', 'Drifting'),
  { id: 'basalt-tortoise', name: 'Basalt tortoise', world: 'volcanic', family: 'volcanic-cast', body: 'Basalt tortoise 1', lives: 'land',
    life: ({ cast, ground }) => walks(tortoises(cast).plan, 0, 0, ground, { graze: 'Browsing', fast: 'Walking' }) },
  { id: 'cinder-moth', name: 'Cinder moth', world: 'volcanic', family: 'volcanic-cast', body: 'Cinder moth 1', lives: 'air',
    life(family) { const moth = tortoises(family.cast).frames[0].moths[0]; return seen(family, tortoises(family.cast).plan.groups[0].cycle, () => moth.wings.spread > .5 ? 'Flying' : 'Resting on a shell') } },
  emberling('emberling', 'Emberling', 'Emberling leader', 0),
  emberling('emberling-late', 'Emberling, the one that is always late', 'Late Emberling', 4),
  { id: 'glasswing', name: 'Glasswing', world: 'obsidian', family: 'obsidian-cast', body: 'Glasswing', lives: 'air',
    life: ({ cast }) => flies(obsidian(cast).glasswings?.plan.paths[0], 'Hanging at its roost', false) },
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
  mire('heron-and-capybara', 'Heron that rides a capybara', 'Capybara with a passenger', 'Resting', ['Visiting heron']),
  mire('tree-frog', 'Tree frog', 'Tree frog crown 1', 'Sitting'),
  big('black-bear', 'Black bear', 'Black bear adult 1', 'bear', 0),
  big('black-bear-cub', 'Black bear, cub', 'Black bear cub 2', 'bear', 1),
  big('elk-bull', 'Elk, bull', 'Elk bull 1', 'elk', 0),
  big('elk-cow', 'Elk, cow', 'Elk cow 2', 'elk', 1),
  big('elk-calf', 'Elk, calf', 'Elk calf 3', 'elk', 2),
  tumbler('rust-tumbler', 'Rust tumbler', 'Rust tumbler leader', 0),
  { id: 'dust-skimmer', name: 'Dust skimmer', world: 'ares', family: 'ares-cast', body: 'Dust skimmer', lives: 'land',
    life({ cast, ground, data }) {
      const plan = (cast as AresFaunaHandle).plan!, state = newSkimmerState(), land = (x: number, z: number) => ground.heightAt(x, z)
      return { cycle: Math.max(plan.cycle, day()), at(t) {
        skimmerPose(plan, 0, t, hourWhere(plan.site.x, data.size, t), land, state)
        return { does: state.settle > .9 ? 'Settled for the night' : state.draft > .8 ? 'In a tumbler\'s wake' : state.settle < .1 ? 'Gliding' : '', x: state.x, y: state.y, z: state.z }
      } }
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

export const exhibits: Exhibit[] = ANIMALS.map(animal => ({
  id: animal.id, label: animal.name, category: 'NPCs', single: true, build: () => standAnimal(animal),
}))
