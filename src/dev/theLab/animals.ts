/**
 * Every animal of the game that the laboratory can stand in front of you (#1065). One entry per animal and age.
 *
 * An entry names a world, a family of `creatures/worldFauna` and the name of a body in it, and reads what that body
 * does and when from the plan its family follows. How it is built and how it moves are never repeated here: see animalStand.ts.
 * A new family gets its first entry in the change that adds it, or tests/labs/animals-1065.test.ts fails.
 */
import * as THREE from 'three/webgpu'
import type { GlacialResidentsHandle } from '../../world/creatures/glacialFauna'
import type { CreaturePlan } from '../../world/creatures/plan'
import { creaturePose, newCreaturePose } from '../../world/creatures/pose'
import type { WorldFaunaHandle } from '../../world/creatures/worldFauna'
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

const glacial = (cast: WorldFaunaHandle) => cast as GlacialResidentsHandle

const deer = (id: string, name: string, body: string, index: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'land',
  life: ({ cast, ground }) => walks(cast.creatures, 0, index, ground),
})
const small = (id: string, name: string, body: string, group: number, index: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'land',
  life: ({ cast, ground }) => walks(cast.smallCreatures, group, index, ground),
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

/** The Alpine lake's own. What they are about shows in how high they lie, metres over its surface (`up`), and how far they have rolled. */
const lake = (id: string, name: string, body: string, cycle: number, says: (up: number, roll: number, speed: number) => string | Partial<Doing>, whole?: number): Animal => ({
  id, name, world: 'alpine', family: 'alpine-valley-fauna', body, lives: 'water', apart: 2.8,
  life(family) {
    const { waterY } = family.cast.freshwater!, pose = family.root.children.find(each => each.name.endsWith(' pose'))!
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
