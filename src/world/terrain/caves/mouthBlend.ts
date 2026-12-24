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
import { Fn, If, float, mix, mx_noise_float, renderGroup, smoothstep, uniform, vec3, vec4 } from 'three/tsl'
import { fastNoise3 } from '../../../core/shaderF16'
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
    const n: N = mx_noise_float(p.mul(0.37)).mul(0.7).add(mx_noise_float(p.mul(1.9).add(17)).mul(0.3)).toVar()
    const w = t.add(n.mul(mouthU.z)).toVar()
    const bare = smoothstep(mouthU.x.negate(), -0.5, w).mul(near)
    const stone = smoothstep(mouthU.y.negate(), 0.75, w).mul(near)
    // Damp runs: narrow across the face and long down it, under the brow and for the first metres in.
    const runs: N = smoothstep(0.05, 0.6, mx_noise_float(vec3(p.x.mul(2.3), p.y.mul(0.09), p.z.mul(2.3))))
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
  const earth = mix(ground, mouthEarthColour(ground, blend), blend.x.mul(float(1).sub(float(own).mul(steep))))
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
 * What the water has left on the walls of an Alpine spring (#819, the owner: every cave its own place). It
 * seeps out over the brow and runs down the granite for years: a dark film where it still runs, a thin rust
 * beside it where the iron comes out, pale lime where it dries. Threads of water a hand's width across hang
 * straight down in groups, and thin out upward and to each side, by noise at world points, so no two mouths
 * are marked alike. Returns (dark film, rust, lime, wet), 0 to 1. Only on steep rock of the hill's `own`,
 * near the door.
 */
export const springRunsAt = (p: N, threshold: N, own: N, steep: N): N => Fn(() => {
  const out = vec4(0).toVar()
  const t = float(threshold).toVar(), on = float(float(own).mul(steep)).toVar()
  If(on.greaterThan(0.01).and(t.greaterThan(-THRESHOLD_OUTSIDE + 0.05)), () => {
    const sway = fastNoise3(p.mul(vec3(0.31, 0.19, 0.31))).mul(0.45).toVar()
    // Where on the face water comes out at all: groups two to four metres wide.
    const group = fastNoise3(vec3(p.x.mul(0.27).add(sway.mul(0.4)), p.y.mul(0.02), p.z.mul(0.27)))
    // The threads in a group, two sizes, each long and straight. Their edges are ragged with the stone's grain.
    const broad = fastNoise3(vec3(p.x.mul(1.5).add(sway), p.y.mul(0.045), p.z.mul(1.5).sub(sway)))
    const fine = fastNoise3(vec3(p.x.mul(5.2).add(sway.mul(1.6)), p.y.mul(0.16), p.z.mul(5.2)))
    const grit = fastNoise3(p.mul(vec3(7.3, 3.1, 7.3)))
    // Densest at the door. Upward only the strongest groups are left, and they thin out, never end at a line.
    const high = float(1).sub(smoothstep(-THRESHOLD_OUTSIDE, -1.5, t))
    const run = group.mul(0.75).add(broad.mul(0.5)).add(fine.mul(0.34)).add(grit.mul(0.12)).sub(high.mul(0.62)).toVar()
    const there = float(1).sub(smoothstep(7, THRESHOLD_OUTSIDE, t)).mul(smoothstep(-THRESHOLD_OUTSIDE, -THRESHOLD_OUTSIDE + 3, t)).mul(on)
    const film = smoothstep(0.1, 0.62, run)
    const rust = smoothstep(-0.1, 0.16, run).mul(float(1).sub(smoothstep(0.16, 0.5, run))).mul(smoothstep(-0.25, 0.3, broad.sub(fine.mul(0.4))))
    const lime = smoothstep(0.12, 0.5, fastNoise3(p.mul(vec3(1.9, 0.3, 1.9)).add(31)).add(grit.mul(0.2)))
      .mul(smoothstep(-0.34, -0.04, run)).mul(float(1).sub(smoothstep(0.02, 0.3, run)))
    out.assign(vec4(film, rust, lime, smoothstep(0.3, 0.7, run)).mul(there))
  })
  return out
})()

/** Those marks laid on the stone's own colour: its grain and cracks stay in them. */
export const springRunColour = (stone: N, runs: N): N => {
  const lum = stone.r.mul(0.2126).add(stone.g.mul(0.7152)).add(stone.b.mul(0.0722)).add(0.01)
  const rusted = mix(stone, vec3(1.28, 0.8, 0.48).mul(lum), runs.y.mul(0.62))
  const limed = mix(rusted, vec3(1.02, 0.99, 0.92).mul(lum.mul(0.7).add(0.3)), runs.z.mul(0.5))
  return mix(limed, vec3(0.4, 0.39, 0.34).mul(lum), runs.x.mul(0.72))
}

/** How damp the rock is by the mouth, 0 to `terrain.caveMouthStain`: under the brow and the first metres in. */
export const mouthDamp = (threshold: N): N =>
  smoothstep(-2, 0.5, threshold).mul(float(1).sub(smoothstep(5, 11, threshold))).mul(mouthU.w)
