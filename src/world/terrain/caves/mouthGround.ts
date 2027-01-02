/**
 * The ground of a cave's mouth on the green worlds (#1842): bare earth and gravel along the way in, turf in tongues beside it,
 * and broken stone at the foot of the walls. The hill's turf used to run down into every cave as a bright lawn and stop there
 * in a straight line.
 *
 * This file says where each of them lies and how bright the earth is. What they look like is the hill's own: the earth and
 * gravel of its ground pack (`pbrAlpineSurface`, `pbrLayeredGroundSurface`), so their colour and grain belong to the hill and no
 * texture is read for a mouth alone. The cave's stone has no pack bound and goes on with the same earth in plain tones.
 */
import { dot, float, max, mix, select, smoothstep, vec2, vec3 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
import { LOOK_ARCHIPELAGO } from '../routeSurface'
import { LOOK_ALPINE } from '../settings'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** Earth of each world whose open ground is turf, moss or meadow, linear: Alpine's lake bed fines, the Archipelago's pebble bank, Mire's mud. */
const EARTH: Readonly<Record<number, readonly [number, number, number]>> = {
  [LOOK_ALPINE]: [0.153, 0.124, 0.083],
  [LOOK_ARCHIPELAGO]: [0.25, 0.215, 0.15],
  8: [0.142, 0.1, 0.062],
}
export const greenLook = (look: number): boolean => Math.round(look) in EARTH
export const mouthEarthOf = (look: number): readonly [number, number, number] => EARTH[Math.round(look)] ?? [0, 0, 0]

/** What a mouth's own stone and earth throw back, at a light of 1. */
export const STONY_LIGHT = [1.1, 0.98, 0.87] as const

export const MOUTH_GROUND = {
  /** The floor's slope, as the normal's y: earth lies on it from `steep` up, and covers it from `level` up. */
  steep: 0.6, level: 0.88,
  /** Bare ground: turf gives way by metres under the hill (`deep`) and along the way in (`way`), from `-from` on, over `span`. Two fields of noise break the edge. */
  deep: 0.45, way: 1.5, from: 1.05, span: 0.55, wander: 0.55, ragged: 0.4,
  /** Broken stone at a wall's foot: metres out from it, how far it climbs the wall as a share of that, and by how much a ripple of `grit` per metre moves its edge. */
  foot: 0.58, climb: 0.7, grit: 2.6, ripple: 0.5,
  /** Earth on the rock above that: how far up it goes, metres, and how much of the rock it covers at the foot. */
  dust: 1.05, dusty: 0.8,
  /** The rock of the edge, by metres under the hill: moss comes in over the first two and thins out over the next, and the cave's own
   * fresh stone comes in over the last. The lip first shows some 0.3 m under its hill, and moss there already drew that step. */
  moss: [0.4, 1.5, 1, 3.2], fresh: [1.6, 4.2],
  /** What the moss leaves of the rock's own light. With less blue than this, grey rock in a warm morning turned the colour of mustard. */
  mossy: [0.46, 0.57, 0.4],
  /** How much of the daylight thrown into a cave comes off the earth and stone of its mouth, and how much off the open land. */
  thrown: 0.7,
} as const

/**
 * The colour of the ground in front of a cave, `ground`, as its daylight carries it in (`light.caveBounce`). Only the colour counts
 * there, not how bright it is. On the green worlds stone and earth lie in the mouth: off turf alone, rock and floor inside were acid green.
 */
export function thrownIn(look: number, ground: readonly [number, number, number], to: { set(r: number, g: number, b: number): unknown }): void {
  const s = greenLook(look) ? MOUTH_GROUND.thrown : 0, most = Math.max(ground[0], ground[1], ground[2], 1e-3), stone = STONY_LIGHT
  to.set(ground[0] * (1 - s) + most * stone[0] / stone[0] * s, ground[1] * (1 - s) + most * stone[1] / stone[0] * s, ground[2] * (1 - s) + most * stone[2] / stone[0] * s)
}

/** How far a mouth's rock has turned from its hill's weathered rock into fresh stone, `under` metres below the uncut hill. */
export const mouthFresh = (under: N, mid: N, fine: N): N =>
  smoothstep(MOUTH_GROUND.fresh[0], MOUTH_GROUND.fresh[1], float(under).add(float(mid).mul(0.9)).add(float(fine).mul(0.5)))

/** The steep rock of a mouth's edge, `rock`, with the moss that creeps over it from the turf. `up` is its slope, as the normal's y.
 * It starts from nothing where the rock leaves the hill, and only darkens the rock: a colour of its own drew that edge. Nothing at all
 * lies `under` other land. */
export const mouthMoss = (rock: N, under: N, up: N, mid: N, fine: N): N => {
  const share = float(1).sub(smoothstep(MOUTH_GROUND.moss[2], MOUTH_GROUND.moss[3], float(under).add(float(mid).mul(1.3)).add(float(fine).mul(0.8))))
    .mul(float(1).sub(smoothstep(MOUTH_GROUND.steep, MOUTH_GROUND.level, up))).mul(smoothstep(MOUTH_GROUND.moss[0], MOUTH_GROUND.moss[1], float(under).add(float(fine).mul(0.2))))
  return mix(vec3(rock), vec3(rock).mul(vec3(...MOUTH_GROUND.mossy)), share.mul(0.85))
}

/**
 * What covers a mouth's ground here: (bare ground of any kind, broken stone at a wall's foot), 0 to 1. `mark` is the vertex's own
 * (mouthMarks.ts): metres from the foot of the wall, and how near the middle of the way in. `under` is metres below the uncut
 * hill, `up` the slope as the normal's y, `mid` and `fine` the land's own noise, `at` the place they are read at.
 */
export function mouthCover(mark: N, under: N, up: N, mid: N, fine: N, at: N): N {
  const m = MOUTH_GROUND
  const bare = smoothstep(0, m.span, float(under).mul(m.deep).add(mark.y.mul(m.way)).sub(m.from).add(float(mid).mul(m.wander)).add(float(fine).mul(m.ragged)))
    .mul(smoothstep(m.steep, m.level, float(up).add(float(fine).mul(0.12))))
  const wide = float(fine).mul(0.34).add(float(mid).mul(0.24)).add(fastNoise3(vec3(at).mul(m.grit)).mul(m.ripple)).add(m.foot).clamp(0.16, 1.15).toVar()
  const off = select(mark.x.greaterThan(0), mark.x.div(wide), mark.x.negate().div(wide.mul(m.climb)))
  // Nothing at the hill's own edge, where no wall stands yet.
  const broken = float(1).sub(smoothstep(0.4, 1.15, off)).mul(smoothstep(0.1, 0.7, under)).toVar()
  return vec2(max(bare, broken), broken)
}

/** The rock of a mouth's wall, `rock`, with the `earth` that rain and wheels throw at its foot: dark and brown there, and clear
 * again a metre up. `foot` is metres from the wall's foot, below zero up the wall. Clean stone met the broken stone in a ruled line. */
export const mouthDust = (rock: N, earth: N, foot: N, under: N, mid: N, fine: N): N => {
  const m = MOUTH_GROUND, reach = float(fine).mul(0.6).add(float(mid).mul(0.5)).add(m.dust).clamp(0.4, 1.7)
  const share = float(1).sub(smoothstep(0, 1, float(foot).negate().max(0).div(reach))).mul(float(1).sub(smoothstep(0.3, 1.2, foot))).mul(smoothstep(0.1, 0.7, under))
  return mix(vec3(rock), vec3(rock).mul(0.3).add(vec3(earth).mul(0.4)), share.mul(m.dusty))
}

/**
 * Whether loose ground lies on so steep a face that it is read from the side, and from which: `v` as (along the face, 0, up it)
 * there, and as it is elsewhere. By the drawn triangle itself, of the position's own change across a pixel (`gx`, `gy`): corners
 * say floor at a wall's foot and wall a metre up, and all between was laid from above and drawn out into spikes.
 */
export const mouthSide = (gx: N, gy: N, bare: N): ((v: N) => N) => {
  const face = vec3(gx).cross(vec3(gy)).abs().toVar()
  const steep = bare.and(face.y.lessThan(max(face.x, face.z))).toVar(), along = face.x.greaterThan(face.z).toVar()
  return (v: N) => select(steep, vec3(select(along, v.z, v.x), 0, v.y), vec3(v))
}

/** Earth in the land's own broad and fine tones: damp and darker in the hollows, browner where it is fine. */
export const mouthEarth = (earth: N, mid: N, fine: N): N =>
  vec3(earth).mul(mix(float(0.74), float(1.1), smoothstep(-0.45, 0.4, mid))).mul(float(fine).mul(0.16).add(1))
    .mul(mix(vec3(1.05, 1, 0.94), vec3(0.95, 1, 1.07), smoothstep(-0.4, 0.5, fine)))

const bright = (c: N): N => dot(vec3(c), vec3(0.2126, 0.7152, 0.0722))

/**
 * Earth with gravel and broken stone in it. `soil` and `stones` are photographs of packed ground and of broken stone, each as
 * contrast round its own mean. The stones lie in patches, and close at a wall's foot (`broken`), where the earth is darkest.
 */
export const mouthGravel = (earth: N, soil: N, stones: N, broken: N, mid: N, fine: N): N => {
  const grain = bright(stones).toVar()
  const share = gravelShare(broken, mid, fine).add(grain.sub(1).clamp(-0.8, 0.9).mul(0.22))
  const ground = vec3(earth).mul(mix(vec3(1), vec3(soil), 0.8)).mul(float(1).sub(float(broken).mul(0.24)))
  const stone = mix(vec3(bright(earth)), vec3(earth), 0.6).mul(mix(vec3(grain), vec3(stones), 0.4).clamp(0.3, 2.1)).mul(float(1.06).sub(float(broken).mul(0.06)))
  return mix(ground, stone, smoothstep(0.38, 0.62, share))
}
/** How much of the ground is gravel, before its stones break the edge. */
export const gravelShare = (broken: N, mid: N, fine: N): N =>
  float(mid).mul(0.5).add(float(fine).mul(0.32)).add(0.3).clamp(0, 0.75).add(float(broken).mul(0.6)).clamp(0, 1)
