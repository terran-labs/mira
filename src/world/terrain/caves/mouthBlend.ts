/**
 * One surface across a cave mouth (#817). The owner, 24 December 2026, at a Tropic mouth: "Cave
 * entrance textures are still not continuous... I want textures blended perfectly smoothly."
 *
 * Two materials meet at a mouth: the terrain's ground (the hill, and the cave mesh's own hill skin,
 * drawn as clipmap insets) and the cave's rock. Each used to decide its look from its own mesh, so
 * the look changed where the meshes met. Here both read one number, the signed distance to the
 * threshold (terminatorNodes.ts caveThresholdAt: negative outside, positive inside), and turn it
 * into the same weights and the same colours by the functions below. Nothing in this file knows
 * which mesh it is drawing, so the two agree at every point of the band, whatever the triangles do.
 *
 * Going in: grass thins to bare earth from `terrain.caveMouthBare` metres outside, earth gives way
 * to cave stone from `terrain.caveMouthStone` metres outside and is all stone just past the
 * threshold, and the edge of each wanders by world-space noise (`terrain.caveMouthBreakup`). The
 * sky's light eases down under the brow, and damp runs darken the steep stone there.
 *
 * Cost: nothing away from caves (one compare on a value the sky light already read). Within
 * THRESHOLD_OUTSIDE metres of a mouth, three noise reads. No texture, no pipeline.
 */
import { Color, Vector3, Vector4 } from 'three/webgpu'
import { Fn, If, float, max, mix, mx_noise_float, renderGroup, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { type Reading, noiseInTurn } from './noiseInTurn'
import { THRESHOLD_OUTSIDE, caveMouthBare, caveMouthBreakup, caveMouthStain, caveMouthStone } from './skyAccessParams'

type N = any // TSL node

const settings = new Vector4()
/** (bare reach, stone reach, break-up metres, stain strength), read from the registry once a frame. */
const mouthU: N = uniform(settings).setGroup(renderGroup).onRenderUpdate(() => settings.set(
  Math.max(1, caveMouthBare.value), Math.max(0.5, caveMouthStone.value),
  Math.max(0, caveMouthBreakup.value), Math.min(1, Math.max(0, caveMouthStain.value)),
))

/** What the stone tone is made from: the terrain's rock palette and the cave rock's biome profile. */
const source = {
  rock: new Color(0.3, 0.28, 0.25),
  /** The cave rock's own base tone and how far it replaces the palette's (rockMaterial.ts, moss and frost biomes). */
  base: new Color(0.32, 0.286, 0.24),
  strength: 0,
}
const stoneValue = new Vector3(0.3, 0.28, 0.25)
/** The mouth's stone, linear: one colour a world, the same in both materials. */
const stoneU: N = uniform(stoneValue).setGroup(renderGroup).onRenderUpdate(() => {
  const k = Math.min(1, Math.max(0, source.strength)) * 0.89
  return stoneValue.set(
    (source.rock.r + (source.base.r - source.rock.r) * k) * 0.9,
    (source.rock.g + (source.base.g - source.rock.g) * k) * 0.9,
    (source.rock.b + (source.base.b - source.rock.b) * k) * 0.9,
  )
})

/** The terrain's rock palette, linear (material.ts, whenever a world's palette is applied). */
export function setMouthPalette(rockDark: Color, rockLight: Color, darkRockA: Color, darkRockB: Color): void {
  // The cave rock is the palette's cliff rock with a share of its dark rock (rockMaterial.ts rockVol).
  const cliff = 0.55, dark = 0.35
  const mixOf = (a: number, b: number, c: number, d: number) => (a + (b - a) * cliff) * (1 - dark) + (c + d) * 0.5 * dark
  source.rock.setRGB(mixOf(rockDark.r, rockLight.r, darkRockA.r, darkRockB.r), mixOf(rockDark.g, rockLight.g, darkRockA.g, darkRockB.g), mixOf(rockDark.b, rockLight.b, darkRockA.b, darkRockB.b))
}

/** The cave rock's biome tone (rockMaterial.ts, once a frame): `strength` is max(moss, frost), `frost` picks the base. */
export function setMouthStoneProfile(strength: number, frost: number): void {
  const f = Number.isFinite(frost) ? Math.min(1, Math.max(0, frost)) : 0
  source.strength = Number.isFinite(strength) ? strength : 0
  source.base.setRGB(0.32 + (0.39 - 0.32) * f, 0.286 + (0.46 - 0.286) * f, 0.24 + (0.51 - 0.24) * f)
}

/** The break-up of the mouth's edges, large and small, and the damp runs down its face. */
const MOUTH_NOISE: readonly Reading[] = [
  { scale: [0.37, 0.37, 0.37] },
  { scale: [1.9, 1.9, 1.9], plus: [17, 17, 17] },
  { scale: [2.3, 0.09, 2.3] },
]
/**
 * The mouth's weights at a world point, from the signed distance to the threshold:
 * (bare earth 0 to 1, cave stone 0 to 1, damp runs 0 to 1, the break-up noise -1 to 1).
 * All zero away from a mouth. Pass `threshold` already evaluated at the top level of the shader.
 */
export const mouthBlendAt = (p: N, threshold: N): N => Fn(() => {
  const out = vec4(0, 0, 0, 0).toVar()
  const t = float(threshold).toVar()
  If(t.greaterThan(-THRESHOLD_OUTSIDE + 0.05), () => {
    // Nothing at the field's far edge, whatever the settings: the blend ends by fading, never at a line.
    const near = smoothstep(-THRESHOLD_OUTSIDE, -THRESHOLD_OUTSIDE + 2, t)
    const [large, small, run] = noiseInTurn(p, MOUTH_NOISE, mx_noise_float)
    const n: N = large.mul(0.7).add(small.mul(0.3)).toVar()
    const w = t.add(n.mul(mouthU.z)).toVar()
    const bare = smoothstep(mouthU.x.negate(), -0.5, w).mul(near)
    const stone = smoothstep(mouthU.y.negate(), 0.75, w).mul(near)
    // Damp runs: narrow across the face and long down it, under the brow and for the first metres in.
    const runs: N = smoothstep(0.05, 0.6, run)
    const brow = smoothstep(-2, 0.5, t).mul(float(1).sub(smoothstep(5, 11, t)))
    out.assign(vec4(bare, stone, runs.mul(brow).mul(mouthU.w), n))
  })
  return out
})()

/** The mouth's stone colour, with the break-up noise as a little value variation. */
export const mouthStoneColour = (blend: N): N => vec3(stoneU).mul(blend.w.mul(0.2).add(0.95))

/** Bare earth under a ground colour: its green gone, a damp soil of the same brightness leaning to the stone. */
export const mouthEarthColour = (ground: N, blend: N): N => {
  const lum = ground.r.mul(0.2126).add(ground.g.mul(0.7152)).add(ground.b.mul(0.0722))
  const soil = vec3(1.1, 1.0, 0.84).mul(lum).mul(0.9)
  return mix(soil, vec3(stoneU), 0.35).mul(blend.w.mul(0.12).add(0.97))
}

/**
 * A ground colour carried across the mouth: to bare earth, then to stone, with damp runs on steep
 * stone (`steep` 0 on level ground, 1 on a wall). Both materials call this with their own ground
 * colour and the same `blend`, so they return the same colour wherever the stone weight is 1 and
 * differ elsewhere only as their ground colours already do.
 *
 * Where the cave is its hill's `own` rock (#819) there is no other stone to turn into: walls keep the
 * hill's rock and its beds all the way in, and only level ground goes to earth.
 */
export const mouthSurface = (ground: N, blend: N, steep: N, own: N): N => {
  // A spring's door is as wide as its hill made it, up to 39 metres, and six metres of bare earth round
  // one was a grey yard, blue under a clear sky. Its ground keeps its own colour to the door; from there
  // in only what is green goes, so sand stays sand and grass gives way to damp soil out of the light.
  const green = ground.g.sub(ground.r).div(max(ground.g, 0.001)).mul(4).clamp(0, 1)
  const soil = vec3(0.99, 0.9, 0.756).mul(ground.r.mul(0.2126).add(ground.g.mul(0.7152)).add(ground.b.mul(0.0722)))
  const doorstep = mix(ground.mul(0.88), soil, green)
  const earth = mix(ground, mix(mouthEarthColour(ground, blend), doorstep, own),
    mix(blend.x, smoothstep(0.4, 1, blend.y), own).mul(float(1).sub(float(own).mul(steep))))
  return mix(earth, mouthStoneColour(blend), blend.y.mul(float(1).sub(own))).mul(float(1).sub(blend.z.mul(steep).mul(blend.y).mul(0.6)))
}

/**
 * The share of the sky a point at a mouth still sees: 1 in the open, easing down from 4 m outside to
 * the threshold as the brow and the cut's walls close over it. It goes on the ambient occlusion, so
 * the sun and its shadows are untouched; deeper in, sky access takes over (skyAccess.ts). A cave of its
 * hill's `own` rock carries the rock round each point in its own occlusion (cavernVolume.ts) instead.
 */
export const mouthSkyShare = (threshold: N, own: N): N => float(1).sub(smoothstep(-4, 1, threshold).mul(float(1).sub(own)).mul(0.4))

/** 1 where a cave near the camera gives this point a threshold distance, 0 beyond the field's reach. */
export const mouthFieldNear = (threshold: N): N => smoothstep(-THRESHOLD_OUTSIDE, -THRESHOLD_OUTSIDE + 2, threshold)

/**
 * How bare of snow a spring cave's doorstep is (#819), 0 to 1. A spring comes up at the same few degrees all
 * year, so the snow stops short of it in a ragged line and wet ground shows between. Left alone it lay white
 * and flat to the water's edge and ended there in a cut.
 */
export const springThaw = (threshold: N, own: N, mid: N, fine: N): N =>
  smoothstep(-10.5, -5.5, threshold.add(mid.mul(2.2)).add(fine.mul(0.9))).mul(mouthFieldNear(threshold)).mul(own)

/**
 * What a spring's water has left on the walls round it (#819, the owner: every cave its own place), one
 * palette a world. Three marks: the `film` where water still runs, the `streak` beside it, and the `dry`
 * crust where it stops. A colour multiplies the rock's own brightness, so its grain and cracks stay in it.
 */
export interface SpringMarks {
  film: readonly [r: number, g: number, b: number, amount: number]
  streak: readonly [r: number, g: number, b: number, amount: number]
  dry: readonly [r: number, g: number, b: number, amount: number]
  /** What the rock itself turns to past the door, where it does not stay the hill's own colour. */
  deep?: readonly [r: number, g: number, b: number, amount: number]
  /** How much more of the wall runs with water than on Alpine, how strongly broken its stone is close up, and how glossy the film is. */
  spread: number
  grit: number
  gloss: number
  /** How much of the rock round the door wears the `dry` crust whole, as rime does where a seep has frozen. */
  rime?: number
}
/** By the world's look. A world without one (the Moon) keeps bare rock. */
export const SPRING_MARKS: Readonly<Record<number, SpringMarks>> = {
  // Fire: black glassy film, sulphur beside it, white silica.
  0: { film: [0.42, 0.36, 0.33, 0.6], streak: [1.9, 1.5, 0.34, 0.6], dry: [1.1, 1.06, 0.98, 0.45], spread: 0, grit: 0.3, gloss: 0.85 },
  // Desert: dark varnish and salt.
  1: { film: [0.42, 0.33, 0.27, 0.72], streak: [0.78, 0.5, 0.34, 0.5], dry: [1.1, 1.05, 0.97, 0.46], spread: 0, grit: 0.35, gloss: 0.7 },
  // Alpine: a dark film, thin rust where the iron comes out, pale lime.
  2: { film: [0.4, 0.39, 0.34, 0.72], streak: [1.28, 0.8, 0.48, 0.62], dry: [1.02, 0.99, 0.92, 0.5], spread: 0, grit: 0, gloss: 0.85 },
  // Tropic: black-green algae wherever it is wet, bright moss beside it, grey lichen.
  3: { film: [0.24, 0.34, 0.16, 0.84], streak: [0.52, 0.86, 0.18, 0.86], dry: [0.92, 0.97, 0.84, 0.4], spread: 0.2, grit: 0.55, gloss: 0.8 },
  // Ice: the water froze as it ran. Clear blue ice, then rime, and past the door old blue ice: snow-pale
  // rock in there threw back so much of the day that a shallow cave read as a lit wall.
  4: { film: [0.46, 0.8, 1.1, 0.82], streak: [0.8, 1.05, 1.24, 0.6], dry: [1.1, 1.14, 1.2, 0.7], deep: [0.1, 0.27, 0.44, 0.94], spread: 0.24, grit: 0.2, gloss: 1, rime: 1 },
  // Obsidian: teal copper on black.
  5: { film: [0.4, 0.4, 0.48, 0.7], streak: [0.4, 1.3, 1.1, 0.55], dry: [0.86, 1.0, 1.04, 0.35], spread: 0, grit: 0.25, gloss: 1 },
  // Badlands: desert varnish over red beds, and gypsum.
  6: { film: [0.36, 0.26, 0.24, 0.76], streak: [1.3, 0.62, 0.36, 0.5], dry: [1.14, 1.08, 1.0, 0.55], spread: 0.06, grit: 0.3, gloss: 0.7 },
  // Mire: peat stain and slime.
  8: { film: [0.28, 0.26, 0.15, 0.84], streak: [0.56, 0.7, 0.2, 0.76], dry: [0.86, 0.86, 0.7, 0.3], spread: 0.2, grit: 0.45, gloss: 0.9 },
  // Mars: dark brine and pale salts.
  9: { film: [0.36, 0.28, 0.26, 0.72], streak: [1.24, 0.66, 0.42, 0.4], dry: [1.16, 1.06, 0.98, 0.62], spread: 0, grit: 0.3, gloss: 0.6 },
}
const marks = { film: new Vector4(), streak: new Vector4(), dry: new Vector4(), deep: new Vector4(), more: new Vector4() }
const filmU: N = uniform(marks.film).setGroup(renderGroup)
const streakU: N = uniform(marks.streak).setGroup(renderGroup)
const dryU: N = uniform(marks.dry).setGroup(renderGroup)
const deepU: N = uniform(marks.deep).setGroup(renderGroup)
const moreU: N = uniform(marks.more).setGroup(renderGroup)
/** Take a world's marks (material.ts, with the rest of its palette). */
export function setSpringMarks(look: number): void {
  const m = SPRING_MARKS[look] ?? { film: [1, 1, 1, 0], streak: [1, 1, 1, 0], dry: [1, 1, 1, 0], spread: 0, grit: 0, gloss: 0 } as SpringMarks
  marks.film.set(...m.film); marks.streak.set(...m.streak); marks.dry.set(...m.dry)
  marks.deep.set(...(m.deep ?? [1, 1, 1, 0]))
  marks.more.set(m.spread, m.grit, m.gloss, m.rime ?? 0)
}

const SWAY = 0.45
const SPRING_NOISE: readonly Reading[] = [
  // A slow sway, which the water below follows.
  { scale: [0.31, 0.19, 0.31] },
  // Where on the face water comes out at all: groups two to four metres wide.
  { scale: [0.27, 0.02, 0.27], sway: [0.4 * SWAY, 0] },
  // The threads in a group, two sizes, each long and straight. Their edges are ragged with the stone's grain.
  { scale: [1.5, 0.045, 1.5], sway: [SWAY, -SWAY] },
  { scale: [5.2, 0.16, 5.2], sway: [1.6 * SWAY, 0] },
  { scale: [7.3, 3.1, 7.3] },
  // The dry crust between them.
  { scale: [1.9, 0.3, 1.9], plus: [31, 31, 31] },
]
/**
 * Those marks laid on the rock's finished colour: (colour, how wet). The water seeps out over the brow and
 * runs down for years. Threads of it a hand's width across hang straight down in groups, and thin out
 * upward and to each side, by noise at world points, so no two mouths are marked alike. Only on steep rock
 * of the hill's `own`, near the door; elsewhere it costs one compare.
 */
export const springMarksAt = (stone: N, p: N, threshold: N, own: N, steep: N): N => Fn(() => {
  const rock: N = vec3(stone).toVar(), out: N = vec4(rock, 0).toVar()
  const t = float(threshold).toVar(), on: N = float(own).mul(steep).toVar()
  If(on.greaterThan(0.01).and(t.greaterThan(-THRESHOLD_OUTSIDE + 0.05)), () => {
    const [, group, broad, fine, grit, crust] = noiseInTurn(p, SPRING_NOISE)
    // Densest at the door. Upward only the strongest groups are left, and they thin out, never end at a line.
    const high = float(1).sub(smoothstep(-THRESHOLD_OUTSIDE, -1.5, t))
    const run = group.mul(0.75).add(broad.mul(0.5)).add(fine.mul(0.34)).add(grit.mul(0.12)).sub(high.mul(0.62)).add(moreU.x).toVar()
    const there = float(1).sub(smoothstep(7, THRESHOLD_OUTSIDE, t)).mul(smoothstep(-THRESHOLD_OUTSIDE, -THRESHOLD_OUTSIDE + 3, t)).mul(on).toVar()
    const film = smoothstep(0.1, 0.62, run)
    const streak = smoothstep(-0.1, 0.16, run).mul(float(1).sub(smoothstep(0.16, 0.5, run))).mul(smoothstep(-0.25, 0.3, broad.sub(fine.mul(0.4))))
    const dry = smoothstep(0.12, 0.5, crust.add(grit.mul(0.2))).mul(smoothstep(-0.34, -0.04, run)).mul(float(1).sub(smoothstep(0.02, 0.3, run)))
    // Worn stone close up: pits and a rough skin, where the world's own rock is smooth at this distance.
    rock.mulAssign(float(1).add(grit.mul(0.55).add(fine.mul(crust).mul(0.9)).mul(moreU.y).mul(there)))
    // Over the door the seep's own ice covers the rock in a ragged coat, so what hangs there grows out of it.
    const rime = smoothstep(-6, -2, t.add(crust.mul(2.4)).add(grit.mul(1.1))).mul(float(1).sub(smoothstep(2, 5.5, t.add(crust)))).mul(moreU.w).toVar()
    const lum = rock.r.mul(0.2126).add(rock.g.mul(0.7152)).add(rock.b.mul(0.0722)).add(0.01).toVar()
    rock.assign(mix(rock, streakU.xyz.mul(lum), streak.mul(streakU.w).mul(there)))
    rock.assign(mix(rock, dryU.xyz.mul(lum.mul(0.7).add(0.3)), max(dry, rime).mul(dryU.w).mul(there)))
    rock.assign(mix(rock, filmU.xyz.mul(lum), film.mul(filmU.w).mul(there)))
    rock.assign(mix(rock, deepU.xyz.mul(rock.dot(vec3(0.2126, 0.7152, 0.0722))), smoothstep(-1.5, 4.5, t.sub(rime.mul(2.5))).mul(deepU.w).mul(on)))
    out.assign(vec4(rock, smoothstep(0.3, 0.7, run).mul(moreU.z).mul(there)))
  })
  return out
})()

/** How damp the rock is by the mouth, 0 to `terrain.caveMouthStain`: under the brow and the first metres in. */
export const mouthDamp = (threshold: N): N =>
  smoothstep(-2, 0.5, threshold).mul(float(1).sub(smoothstep(5, 11, threshold))).mul(mouthU.w)
