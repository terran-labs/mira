/** One Alpine adult. +X in the sculpt, +Z on the laboratory floor. */
import * as THREE from 'three/webgpu'
import { drain } from '../../core/sliced'
import { buildBiped, type BipedBuild, type BipedPalette, yetiLookAtRest } from './glacialFauna/yeti'
import { YETI } from './glacialFauna/yetiSpecies'
import { followGaze } from './gaze'
import { legOn, type CreatureMember, type SpeciesSpec } from './plan'
import { newCreaturePose, settlePose, standPose, walkPose } from './pose'
import { applyCreatureLegs, applyCreaturePose } from './rig'
import { FaunaBatch } from './worldFauna/batch'
import { WalnutCoatLighting } from './worldFauna/coatLight'
import { color, joint, materials, randomStream, smooth, type Coat } from './worldFauna/sculpt'

const walnut: BipedPalette = {
  fur: color(0x503a30), pale: color(0xa57c5c), under: color(0x352621), mantle: color(0x513c31),
  skin: color(0x49332b), skinLight: color(0x946e51), face: color(0x36241e), faceLight: color(0x936348),
  mantled: .66, ruff: .91, round: 1,
}

export function bigfootMaterials(mobile: boolean) {
  const palette = materials(mobile, true)
  palette.fur.setupLightingModel = () => new WalnutCoatLighting()
  return palette
}

function study(hip: number, stride: number, speed: number, build: BipedBuild) {
  // The longer femur and tibia leave the knee flexed at midstance. Both
  // gaits point to this walk, including when a visitor drives close.
  const length = (hip - .1 + .115) / 1.02
  const legs = YETI.legs.map(l => ({
    ...l, hipY: hip, upper: l.upper * length, lower: l.lower * length, cannon: l.cannon * length,
    hipZ: l.hipZ * build.girth, footZ: l.footZ * build.girth,
  }))
  const walk = { ...YETI.walk, stride, speed, duty: .65, lift: .16, bob: .036 }
  const species: SpeciesSpec = { ...YETI, legs, walk, fast: walk, radius: .73, turnRadius: 1.65 }
  return { species, build, hip }
}

/** Compare the reach and slope of the shoulder without changing the camera or scale. */
const forms = [
  study(1.24, 1.66, .84, { tall: .918, girth: 1.235, head: .94, eye: .79, arm: 1.19, shag: .099,
    stoop: .91, grey: 0, forest: { waist: 1.29, brow: .037, drop: .028 } }),
  study(1.52, 1.99, 1.04, { tall: 1.01, girth: .863, head: .866, eye: .79, arm: 1.31, shag: .095,
    stoop: .84, grey: 0, forest: { waist: 1.21, brow: .036, drop: .064 } }),
  study(1.46, 1.87, 1.04, { tall: 1.366, girth: 1.016, head: .915, eye: .79, arm: 1.604, shag: .104,
    stoop: .84, grey: 0, forest: { waist: 1.19, brow: .035, drop: .07, longReach: true } }),
]
export type BigfootStudy = 0 | 1 | 2
/** The stand and forest use the same build unless comparing the three studies. */
export const BIGFOOT_BUILD: BigfootStudy = 2
export function bigfootSpecies(study: BigfootStudy = BIGFOOT_BUILD) { return forms[study].species }

export function bigfootSteps(ctx: Coat & { detail?: number }, root: THREE.Group, study: BigfootStudy = BIGFOOT_BUILD) {
  const { build, species, hip } = forms[study]
  return buildBiped(ctx, root, build, walnut, species.legs, hip)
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
  const batch = new FaunaBatch(), palette = bigfootMaterials(mobile)
  const adult = drain(bigfootSteps({ batch, mobile, palette, detail, random: randomStream(seed) }, root, study))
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
