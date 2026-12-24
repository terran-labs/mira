import * as T from 'three/webgpu'
import {
  attribute,
  float,
  fract,
  instanceColor,
  mix,
  normalViewGeometry,
  positionGeometry,
  positionView,
  positionWorld,
  positionViewDirection,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec3,
} from 'three/tsl'
import { defineParam } from '../../../../shared/params'
import { CORE_BASE, CORE_SPAN, TIP_FROM } from './glacialSpecies'

/**
 * Where a Glacial plant's light is (#1056). The owner, 24 December 2026, over the glacier at night:
 * "There should be small glowing sections. The whole surface of every single piece of vegetation
 * shouldn't be omissive." 0 is the plant as it shipped, lit over its whole surface. 1, 2 and 3 keep
 * one dark body, lit by the sky like the ice beside it, and differ only in where its small lights
 * sit: 1 the tips, 2 veins that climb and fork toward the crown, 3 a core hidden in the buds and
 * showing through cracks in a trunk's bark.
 * One uniform switches it, so changing it builds no shader and shows on the next frame. The label's
 * numbered words make it four named buttons, at the top of Settings, Graphics (inspector/model.ts).
 * On at 3 while the owner compares the takes in play; the others go once one is chosen.
 */
export const glacialLight = defineParam<number>({
  id: 'flora.glacialLight', label: 'Glacial plant light: 0 before, 1 tips, 2 veins, 3 hearts', group: 'Graphics', scope: 'client',
  default: 3, min: 0, max: 3, step: 1,
})
/** How bright the small lights are. The body takes none of it. */
export const glacialLightGain = defineParam<number>({
  id: 'flora.glacialLightGain', label: 'Glacial plant light brightness', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
/**
 * How far a plant takes the colour of the ground it stands in while the small lights are on. The
 * owner, 24 December 2026: "I don't love it when the bark of glowing trees fails to match the
 * terrain they are planted in." Bark takes it from the base up, strongest at the ground and
 * never gone at the top; flowers and bells take a share of it close to the ground only.
 */
export const glacialGroundBlend = defineParam<number>({
  id: 'flora.glacialGroundBlend', label: 'Glacial bark takes the colour of its ground', group: 'Graphics', scope: 'client',
  default: 0.85, min: 0, max: 1, step: 0.05,
})
/** How far the body's colour is drawn to the ice's own pale frost at night, while the small lights are on. */
export const glacialBodyTone = defineParam<number>({
  id: 'flora.glacialBodyTone', label: 'Glacial plant body drawn to the ice tone at night', group: 'Graphics', scope: 'client',
  // Measured on the M5, 24 December 2026, seed 698755, High: at 1 the unlit body is 0.86 of the
  // ground beside it at a stand and 0.81 in a grove at night; at 0.8 it was 0.77 and 0.72, and
  // the crowns read as black against the snow.
  default: 1, min: 0, max: 1, step: 0.05,
})

/*
 * WHEN THE OWNER HAS CHOSEN A TAKE, removal is deletion:
 *   1. delete `shippedLook` and every use of `Take` 0;
 *   2. delete the two entries of `TAKES` he did not choose;
 *   3. delete the `lights` uniform, the `only` argument and the two `mix` lines at the end of
 *      createGlacialFloraMaterial, leaving `colorNode = small.color` and `emissiveNode = small.emissive`;
 *   4. delete `flora.glacialLight` above, its line in applyGlacialLight, its place at the top of
 *      Settings, Graphics (inspector/model.ts) and `carry` in GlacialFlora.ts, which is then always on;
 *   5. delete whichever of `veinLines`, `sepalVeins` and `cracks` the chosen take does not call.
 * Nothing in `surface`, `smallLook` or the chosen take reads anything the deleted parts make.
 * `createGlacialFloraMaterial(atlas, take)` already builds exactly that shader for one take, and
 * tests/world/glacial-groves-1056.test.ts builds all of them and reports their size.
 */

/** 0 the plant as it shipped, 1 tips, 2 veins, 3 core. */
export type Take = 0 | 1 | 2 | 3

/** A light the plant holds at rest, as a share of its full swell (the staggered symphony, ART-STYLE section 4). */
const REST = 0.3
/** Fine lines soften and go between these distances; what a far plant keeps is a few points. */
const LINE_NEAR = 40
const LINE_FAR = 120
/** A limb's surface turns this far round its axis along its length (glacialSpecies.ts, `limb`). */
const TWIST = 3 / (2 * Math.PI)
/** The pale frost a body is drawn to at night: the ice's own ground colour (palettes.ts, ice). */
const FROST: [number, number, number] = [0.62, 0.74, 0.86]
/** Bark keeps this share of its ground's colour at the top, and all of it at the foot; the fade takes this many metres. */
const BARK_TOP = 0.45
const BARK_FADE = 4
/** A flower's or a bell's share of its ground's colour at the foot, gone this many metres up. */
const LEAF_FOOT = 0.7
const LEAF_FADE = 1

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** What every look reads: the mesh's own data and the view. */
function surface(atlas: T.Texture) {
  const normal = normalViewGeometry
  const facing = normal.dot(positionViewDirection)
  const rim = facing.abs().saturate().oneMinus().pow(2.3)
  const coord = attribute('tissue', 'vec4')
  const map = texture(atlas, coord.xy)
  const grain = map.b.sub(0.5)
  const leaf = coord.z.max(0),
    bark = coord.z.negate().max(0)
  const shimmer = sin(facing.abs().mul(7).add(coord.y.mul(5)))
    .mul(0.5)
    .add(0.5)
  const pearl = mix(vec3(0.09, 0.93, 1), vec3(0.75, 0.41, 1), shimmer)
  const back = smoothstep(-0.1, 0.4, facing.negate())
  // The fourth components carry the small lights (glacialSpecies.ts): pigment.w a tip, glow.w the
  // species and its hidden core. A negative tissue.w is a vein's strength; the shipped look reads
  // only its positive side.
  const pigment4 = attribute('pigment', 'vec4'),
    light4 = attribute('glow', 'vec4')
  const shade = pigment4.xyz.mul(grain.mul(bark.mul(1.25).add(0.15)).add(1))
  // Light through a thin margin: wrapped round the rim and through from behind.
  const scatter = pearl.mul(rim.mul(0.31).add(back.mul(0.11)).mul(leaf))
  return { normal, facing, coord, map, grain, leaf, bark, pearl, pigment4, light4, shade, scatter }
}
type Surface = ReturnType<typeof surface>

/** The plant as it shipped (#802): lit over its whole surface, pulsing in one wave across the world. */
function shippedLook(s: Surface, seconds: N, dusk: N) {
  const vein = s.map.r.mul(s.leaf),
    edge = s.map.g.mul(s.leaf)
  const pulse = sin(seconds.mul(1.65).add(positionWorld.x.mul(0.43)).add(positionWorld.z.mul(0.36)))
    .mul(mix(0.035, 0.17, dusk))
    .add(1)
  const core = s.facing.abs().pow(3).mul(s.coord.w.max(0))
  const lamp = s.light4.xyz.mul(core.mul(2.6).add(1)).add(vec3(1, 0.77, 0.42).mul(core.pow(2)).mul(0.76))
  const glow = lamp.add(vein.mul(s.pearl).mul(0.28)).add(vec3(0.41, 0.87, 1).mul(edge).mul(1.3))
  return {
    color: s.shade.add(s.pearl.mul(vein.mul(0.21))),
    emissive: glow
      .mul(pulse)
      .mul(mix(0.53, 1.32, dusk))
      .add(s.scatter.mul(mix(0.79, 0.48, dusk))),
  }
}

/** 0 to 1 eased at both ends: a soft edge with no hard line on either side. */
const soft = (x: N): N => smoothstep(0, 1, x.saturate())
/** The distance round a limb between two places on it, in turns. */
const round = (d: N): N => d.add(0.5).fract().sub(0.5).abs()

/**
 * Veins on bark: two that climb a limb, wandering, and three that fork off them and run out.
 * Thin, soft edged and narrowing with height. They run straight up the limb, not round it with
 * the grain, so a thin stem shows a line along it and never a spiral. `own` turns each plant's
 * set to a different side.
 */
function veinLines(s: Surface, far: N, own: N): N {
  const t = s.coord.y
  const at = s.coord.x.add(t.mul(TWIST)).add(own)
  const width = t.mul(-0.6).add(1).mul(far.mul(2).add(1))
  const line = (centre: N, wide: number): N => soft(round(at.sub(centre)).div(width.mul(wide)).oneMinus())
  const wander = (rate: number, phase: number, reach: number, home: number): N => sin(t.mul(rate).add(phase)).mul(reach).add(home)
  // A fork leaves its vein along it, bends away, and is spent half a limb later.
  const fork = (vein: N, from: number, side: number): N =>
    line(vein.add(t.sub(from).max(0).pow(1.5).mul(0.36 * side)), 0.016)
      .mul(smoothstep(from, from + 0.06, t))
      .mul(smoothstep(from + 0.3, from + 0.55, t).oneMinus())
  const one = wander(5.3, 0.4, 0.035, 0.13),
    two = wander(3.9, 2.1, 0.045, 0.58)
  return line(one, 0.026)
    .max(line(two, 0.03))
    .max(fork(one, 0.22, 1))
    .max(fork(two, 0.4, -1))
    .max(fork(two, 0.1, 1))
}

/**
 * A Sunrose sepal's veins: one midrib and five side veins that leave it at uneven heights on
 * alternate sides, curve toward the tip and thin to nothing before the edge. Drawn, because the
 * atlas's own vessels are evenly spaced chevrons, which read as a circuit board when lit. A
 * sepal's uv runs 0 to 1 across it, 0.5 on its midline, and 0 to 1 from heart to tip.
 */
function sepalVeins(s: Surface): N {
  const t = s.coord.y
  const across = s.coord.x.sub(0.5)
  const side = (from: number, turn: 1 | -1, reach: number, rise: number): N => {
    const out = across.mul(turn)
    const spent = out.div(reach).oneMinus().saturate()
    const off = t.sub(from).sub(out.mul(rise)).sub(out.mul(out).mul(1.6)).abs()
    return soft(off.div(spent.mul(0.015).add(0.001)).oneMinus()).mul(spent).mul(step(0, out))
  }
  return soft(across.abs().div(t.mul(-0.022).add(0.03)).oneMinus())
    .max(side(0.16, 1, 0.34, 0.5))
    .max(side(0.27, -1, 0.4, 0.62))
    .max(side(0.41, 1, 0.3, 0.45))
    .max(side(0.5, -1, 0.26, 0.7))
    .max(side(0.66, 1, 0.2, 0.55))
}

/**
 * Heartwood showing through bark: five narrow cracks, each in a groove between two ribs, widest
 * and brightest at its top where a branch forks off and fading down the trunk. None is longer
 * than about a quarter of it. From far each shrinks to the fork itself, a point.
 */
function cracks(s: Surface, far: N, own: N): N {
  const t = s.coord.y
  // The grooves are a fifth of a turn apart, so a plant's set moves by whole grooves.
  const at = s.coord.x.add(own.mul(5).floor().mul(0.2))
  const crack = (groove: number, top: number, length: number): N => {
    const along = smoothstep(far.mul(length * 0.6).add(top - length), top, t).mul(smoothstep(top, top + 0.015, t).oneMinus())
    const wide = along.mul(0.014).add(0.012).mul(far.mul(5).add(1))
    return soft(round(at.sub(groove)).div(wide).oneMinus()).mul(along).mul(along)
  }
  return crack(0.1, 0.3, 0.2)
    .max(crack(0.5, 0.44, 0.26))
    .max(crack(0.7, 0.22, 0.14))
    .max(crack(0.3, 0.6, 0.22))
    .max(crack(0.9, 0.74, 0.16))
}

/**
 * Where the small lights are, one function a take. Each returns 0 to 1 a pixel. Where they are is
 * in the mesh; how fine they are drawn depends on `far`, 0 near and 1 from LINE_FAR on. `own` is
 * 0 to 1 and the plant's alone.
 */
const TAKES: Record<1 | 2 | 3, { gain: number; mask: (s: Surface, far: N, own: N) => N }> = {
  // Tips: the last tenth of a part that ends in a light, fading softly toward its base. A far
  // tip is brighter for the pixels it has lost.
  1: {
    gain: 1.6,
    mask: (s, far) => {
      const tip = s.pigment4.w.sub(TIP_FROM).mul(1 / (1 - TIP_FROM)).saturate()
      return tip.mul(tip).mul(far.mul(1.5).add(1))
    },
  },
  // Veins: on bark the drawn lines, gone by LINE_FAR but for a glow where they gather at the
  // crown; on a Sunrose's sepal its drawn midrib and side veins, a glow at the heart from far;
  // on any other leaf the atlas's own vessels, squared to their fine centres, which its mips
  // already average with distance.
  2: {
    gain: 0.9,
    mask: (s, far, own) => {
      const thread = s.coord.w.negate().max(0)
      const bark = veinLines(s, far, own).mul(far.oneMinus()).add(smoothstep(0.7, 1, thread).mul(far).mul(0.12))
      // Only a sepal's vein mask is a whole 1 (glacialSpecies.ts).
      const leaf = mix(s.map.r.mul(s.map.r).mul(2.8), mix(sepalVeins(s), float(0.1), far).mul(1.1), step(0.9, s.leaf))
      return thread.mul(mix(leaf, bark, s.bark))
    },
  },
  // Core: seen into. Through a bud's wall where it faces the eye, dark toward its outline, and
  // through the cracks in a trunk's bark.
  3: {
    gain: 2.8,
    mask: (s, far, own) =>
      s.light4.w
        .fract()
        .sub(CORE_BASE)
        .mul(1 / CORE_SPAN)
        .saturate()
        .mul(s.facing.mul(s.facing))
        .mul(mix(float(1), cracks(s, far, own).mul(0.4), s.bark)),
  },
}

/**
 * The plant with small lights (#1056): a body lit only by the scene, and `spark`, the take's mask.
 * `tune` is x the lights' brightness, y how far the body is drawn to the ice's tone at night, z
 * how far it takes its ground's colour.
 */
function smallLook(s: Surface, spark: N, own: N, seconds: N, dusk: N, tune: N) {
  // By day the body is its pigment, as it shipped. That pigment is close to black, because the
  // shipped plant's brightness was its glow, so at night it is drawn to the ice's own pale
  // frost: the moon and sky then light it exactly as they light the ground beside it, bright
  // where that is bright and dark where it is dark. Pale parts stay paler than dark ones and
  // keep a little of their own colour, so the plant still shows its form.
  const form = s.shade.dot(vec3(0.2126, 0.7152, 0.0722)).max(0).sqrt().mul(0.5).add(0.62)
  const body = mix(s.shade, vec3(...FROST).mul(form).add(s.shade.mul(0.5)), tune.y.mul(dusk))
  // The ground's own colour where this plant stands, worked out when it was planted and carried
  // as its instance colour (GlacialFlora.ts), day and night. Bark is that colour at the foot and
  // keeps a share of it to the top, shaded by its own ribs so it still has form; a flower's or
  // a bell's base takes some of it close to the ground. The material multiplies the diffuse by
  // the instance colour, so 1 here is the ground's colour and `body.div(ground)` the plant's own.
  const ground = instanceColor
  const up = positionGeometry.y
  const share = mix(
    smoothstep(0, LEAF_FADE, up).oneMinus().mul(LEAF_FOOT),
    mix(float(1), float(BARK_TOP), smoothstep(0, BARK_FADE, up)),
    s.bark,
  ).mul(tune.z)
  const color = mix(body.div(ground), vec3(form.mul(0.5).add(0.5)), share)
  // One light colour for each kind: ice cyan Bristlecone, amber Sunrose, rose Chimes.
  const kind = s.light4.w.floor()
  const hue = mix(
    mix(vec3(0.3, 0.86, 1), vec3(1, 0.62, 0.16), step(0.5, kind)),
    vec3(1, 0.36, 0.52),
    step(1.5, kind),
  )
  // Each plant keeps two slow periods of its own, 35 to 70 s and 80 to 160 s. It rests dim and
  // swells now and then, and the swell climbs from its root.
  const a = fract(own.mul(71.37)),
    b = fract(own.mul(193.71))
  const clock = seconds.sub(positionGeometry.y.mul(0.4))
  const tide = sin(clock.mul(a.mul(0.09).add(0.09)).add(a.mul(44)))
    .mul(0.6)
    .add(sin(clock.mul(b.mul(0.04).add(0.04)).add(b.mul(69))).mul(0.4))
  const swell = smoothstep(0.2, 0.92, tide)
  const emissive = mix(hue, vec3(1, 0.96, 0.9), swell.mul(0.12))
    .mul(spark)
    .mul(swell.mul(1 - REST).add(REST))
    // Faint by day, alive from dusk.
    .mul(mix(0.06, 1, dusk))
    .mul(tune.x)
    // Light through a thin margin is the sun's: none of it is left at night.
    .add(s.scatter.mul(dusk.oneMinus()).mul(0.6))
  return { color, emissive }
}

/**
 * One material for every Glacial plant. Keeping depth writes avoids sorting overlapping
 * transparent instances. With no `only` it holds the shipped look and all three takes and
 * `flora.glacialLight` moves between them on a uniform, so a switch builds nothing. With `only`
 * it is that one look and nothing else: the shader left when the owner has chosen.
 */
export function createGlacialFloraMaterial(atlas: T.Texture, only?: Take) {
  const seconds = uniform(0),
    dusk = uniform(0)
  /** x: 1 while the small lights are on. y, z, w: the share of tips, veins and core. */
  const lights = uniform(new T.Vector4(0, 0, 0, 0))
  /** x: the small lights' brightness. y: how far the body is drawn to the ice's tone at night. z: how far it takes its ground's colour. */
  const tune = uniform(new T.Vector3(1, 1, 0.85))
  const material = new T.MeshStandardNodeMaterial({ side: T.DoubleSide })
  const s = surface(atlas)
  material.normalNode = s.normal.mul(s.facing.sign())
  // The standard material applies instanceColor once to the diffuse channel.
  material.roughnessNode = float(0.31)
    .add(s.bark.mul(0.26))
    .add(s.grain.mul(0.17))
    .sub(s.map.r.mul(s.leaf).mul(0.13))

  const far = smoothstep(LINE_NEAR, LINE_FAR, positionView.z.negate())
  // The tint a plant was planted with, spread to a number that is its alone.
  const own = fract(instanceColor.x.mul(37.7))
  const lit = (take: 1 | 2 | 3): N => TAKES[take].mask(s, far, own).mul(TAKES[take].gain)
  const spark: N =
    only === undefined
      ? lit(1).mul(lights.y).add(lit(2).mul(lights.z)).add(lit(3).mul(lights.w))
      : only === 0
        ? null
        : lit(only)
  const small = spark ? smallLook(s, spark, own, seconds, dusk, tune) : null
  const shipped = only === undefined || only === 0 ? shippedLook(s, seconds, dusk) : null
  material.colorNode = shipped && small ? mix(shipped.color, small.color, lights.x) : (small ?? shipped)!.color
  material.emissiveNode = shipped && small ? mix(shipped.emissive, small.emissive, lights.x) : (small ?? shipped)!.emissive
  return { material, seconds, dusk, lights, tune }
}

/** Set the material's light uniforms from the registry. Cheap enough to call every frame. */
export function applyGlacialLight(skin: Pick<ReturnType<typeof createGlacialFloraMaterial>, 'lights' | 'tune'>): void {
  const look = Math.round(glacialLight.value)
  skin.lights.value.set(look > 0 ? 1 : 0, look === 1 ? 1 : 0, look === 2 ? 1 : 0, look === 3 ? 1 : 0)
  skin.tune.value.set(glacialLightGain.value, glacialBodyTone.value, glacialGroundBlend.value)
}
