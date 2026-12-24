/** One Alpine adult. +X in the sculpt, +Z on the laboratory floor. */
import * as THREE from 'three/webgpu'
import { buildBiped, type BipedBuild, type BipedPalette, yetiLookAtRest } from './glacialFauna/yeti'
import { YETI } from './glacialFauna/yetiSpecies'
import { followGaze } from './gaze'
import { legOn, type CreatureMember, type SpeciesSpec } from './plan'
import { newCreaturePose, settlePose, standPose, walkPose } from './pose'
import { applyCreatureLegs, applyCreaturePose } from './rig'
import { FaunaBatch } from './worldFauna/batch'
import { color, joint, materials, randomStream, smooth, type Coat } from './worldFauna/sculpt'

const peat: BipedPalette = {
  fur: color(0x483429), pale: color(0x866d4a), under: color(0x251e1b), mantle: color(0x3e3427),
  skin: color(0x201917), skinLight: color(0x614536), face: color(0x31211a), faceLight: color(0x745341),
  mantled: .66, ruff: .91, round: 1,
}

function study(hip: number, stride: number, build: BipedBuild) {
  // The longer femur and tibia leave the knee flexed at midstance. Both
  // gaits point to this walk, including when a visitor drives close.
  const length = (hip - .1 + .115) / 1.02
  const legs = YETI.legs.map(l => ({
    ...l, hipY: hip, upper: l.upper * length, lower: l.lower * length, cannon: l.cannon * length,
    hipZ: l.hipZ * build.girth, footZ: l.footZ * build.girth,
  }))
  const walk = { ...YETI.walk, stride, speed: 1.04, duty: .65, lift: .16, bob: .036 }
  const species: SpeciesSpec = { ...YETI, legs, walk, fast: walk, radius: .73, turnRadius: 1.65 }
  return { species, build, hip }
}

/** Compare the reach and slope of the shoulder without changing the camera or scale. */
const forms = [
  study(1.21, 1.58, { tall: 1.03, girth: .96, head: .91, eye: .77, arm: 1.14, shag: .075,
    stoop: 1.14, grey: 0, forest: { waist: .84, brow: .033, drop: .045 } }),
  study(1.34, 1.77, { tall: 1.01, girth: .83, head: .82, eye: .79, arm: 1.27, shag: .069,
    stoop: .84, grey: 0, forest: { waist: .73, brow: .029, drop: .064 } }),
  study(1.28, 1.69, { tall: 1.09, girth: .91, head: .87, eye: .75, arm: 1.235, shag: .085,
    stoop: 1.48, grey: 0, forest: { waist: .76, brow: .038, drop: .08 } }),
]
export type BigfootStudy = 0 | 1 | 2
/** The stand and forest use the same build unless comparing the three studies. */
export const BIGFOOT_BUILD: BigfootStudy = 2
export function bigfootSpecies(study: BigfootStudy = BIGFOOT_BUILD) { return forms[study].species }

export function bigfoot(ctx: Coat & { detail?: number }, root: THREE.Group, study: BigfootStudy = BIGFOOT_BUILD) {
  const { build, species, hip } = forms[study]
  return buildBiped(ctx, root, build, peat, species.legs, hip)
}

export const moments = [
  { id: 'stand', label: 'Standing', from: 0, to: 2 },
  { id: 'walk', label: 'Walking', from: 4, to: 7 },
  { id: 'look', label: 'Looking back', from: 7, to: 11 },
]

interface Options {
  study?: BigfootStudy
  mobile?: boolean
  level?: 0 | 1 | 2
  detail?: number
  seed?: number
}

const floor = () => 0
export function bigfootWalk(species: SpeciesSpec, from: { x: number; z: number }, to: { x: number; z: number }, stop: number) {
  const dx = to.x - from.x, dz = to.z - from.z, length = Math.hypot(dx, dz)
  const n = Math.ceil(length / .08) + 1
  return legOn({
    n, length, ds: length / (n - 1), u: new Float64Array(n),
    x: Float64Array.from({ length: n }, (_, i) => from.x + dx*i/(n - 1)),
    z: Float64Array.from({ length: n }, (_, i) => from.z + dz*i/(n - 1)),
    hx: new Float64Array(n).fill(dx/length), hz: new Float64Array(n).fill(dz/length),
  }, species.walk, 1, species.walk.speed, stop)
}

/** A scrub on the lab timeline always lands on the same foot and the same glance. */
export function createBigfoot({ study = BIGFOOT_BUILD, mobile = false, level = 0, detail = 1, seed = 1099 }: Options = {}) {
  const object = new THREE.Group(), root = joint(object, 'Bigfoot')
  const species = bigfootSpecies(study)
  const start = { x: 0, z: 0, hx: 0, hz: 1 }
  const batch = new FaunaBatch(), palette = materials(mobile)
  const adult = bigfoot({ batch, mobile, palette, detail, random: randomStream(seed) }, root, study)
  const leg = bigfootWalk(species, start, { x: 0, z: 14 }, 0)
  const member: CreatureMember = { ...start, seed, spec: { species, scale: 1, lag: 0, side: 0 }, legs: [leg] }
  const pose = newCreaturePose(2), look = yetiLookAtRest()
  batch.build(object, palette.fur, palette.polished, !mobile)
  root.userData.level = level
  function update(seconds: number, visitor?: { x: number; z: number }) {
    const t = Number.isFinite(seconds) ? seconds : 0
    if (t <= 2) standPose(member, start, floor, pose)
    else walkPose(member, leg, t - 2, start, floor, pose)
    settlePose(member, floor, pose)
    look.pace = pose.speed / leg.speed
    look.stride = pose.stride
    const target = visitor ? Math.atan2(visitor.x, visitor.z - pose.z) : 1.79
    look.gaze = followGaze(look.gaze, 0, 1.85, Infinity)
    followGaze(look.gaze, target, 1.85, Math.min(2, Math.max(0, t - 7)))
    look.turn = look.gaze.head
    look.alert = 1 - smooth(t, 9.6, 11)
    adult.posture(pose, member, look, floor)
    applyCreaturePose(adult.rig, member, pose)
    adult.animate(t, look)
    applyCreatureLegs(adult.rig, member, pose)
    batch.sync()
  }
  update(0)
  return {
    object, root, update, moments, triangles: batch.triangles,
    setLevel(value: 0 | 1 | 2) { root.userData.level = value; batch.sync() },
    dispose() { batch.dispose(); palette.dispose(); object.clear() },
  }
}
