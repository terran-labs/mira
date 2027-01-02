import * as T from 'three/webgpu'
import {
  attribute,
  faceDirection,
  float,
  fract,
  instanceColor,
  length,
  mix,
  normalViewGeometry,
  positionGeometry,
  positionView,
  positionViewDirection,
  sin,
  smoothstep,
  step,
  texture,
  uniform,
  vec2,
  vec3,
  vec4,
} from 'three/tsl'
import { defineParam } from '../../../../shared/params'
import { resolvedQualityProfile } from '../../../core/quality'
import { NightBarkLighting, barkGroundShare } from '../barkGround'
import { PlantShadowReach, plantShadowMask } from '../plantShadows'
import type { FootOptions } from '../vegBlend'
import { FLORA_OUTER_FADE_FRACTION } from '../mireFlora/reach'
import { CLUSTERS, CORE_BASE, CORE_SPAN, species } from './glacialSpecies'

/*
 * A Glacial plant's light (#1056). The owner, 24 December 2026, over the glacier at night: "There
 * should be small glowing sections. The whole surface of every single piece of vegetation shouldn't
 * be omissive." Then, shown tips, veins and hearts side by side: "Hearts. Note: The hearts and the
 * veins both look excellent. Do both."
 * So a plant is one dark body, lit by the sky like the ice beside it, that carries two small
 * lights: a heart hidden in its buds and showing through cracks in a trunk's bark, and veins that
 * climb it in broken lengths. The two swell in turn.
 */

/** Whole to 105 m, 60 m on phones, as the drawn plants' shadows were. */
export const GLACIAL_SHADOWS = new PlantShadowReach(() => resolvedQualityProfile() === 'mobile' ? 60 : 105)

/** How bright the small lights are. The body takes none of it. */
export const glacialLightGain = defineParam<number>({
  id: 'flora.glacialLightGain', label: 'Glacial plant light brightness', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
/**
 * How far a plant takes the colour of the ground it stands in. The owner, 24 December 2026: "I
 * don't love it when the bark of glowing trees fails to match the terrain they are planted in."
 * Bark takes it from the base up, strongest at the ground and never gone at the top; flowers and
 * bells take a share of it close to the ground only.
 */
export const glacialGroundBlend = defineParam<number>({
  id: 'flora.glacialGroundBlend', label: 'Glacial bark takes the colour of its ground', group: 'Graphics', scope: 'client',
  default: 0.85, min: 0, max: 1, step: 0.05,
})
/** How far the body's colour is drawn to the ice's own pale frost at night. */
export const glacialBodyTone = defineParam<number>({
  id: 'flora.glacialBodyTone', label: 'Glacial plant body drawn to the ice tone at night', group: 'Graphics', scope: 'client',
  // Measured on the M5, 24 December 2026, seed 698755, High: at 1 the unlit body is 0.86 of the
  // ground beside it at a stand and 0.81 in a grove at night; at 0.8 it was 0.77 and 0.72, and
  // the crowns read as black against the snow.
  default: 1, min: 0, max: 1, step: 0.05,
})

/**
 * How much of its own lilac or aqua a petal or a bell keeps when it is drawn to the ice's tone. The beta before carried
 * that colour in its glow, and with the glow gone the flower stood plain grey at dusk. It is paint and no light: a
 * petal is as bright with it as without.
 */
export const glacialPetalColour = defineParam<number>({
  id: 'flora.glacialPetalColour', label: 'Glacial petals keep their own colour after dusk', group: 'Graphics', scope: 'client',
  default: 0.4, min: 0, max: 1, step: 0.05,
})

/** A light the plant holds at rest, as a share of its full swell (the staggered symphony, ART-STYLE section 4). */
const REST = 0.3
/** The hearts' and the veins' brightness beside each other, as the owner judged them. */
const HEART_GAIN = 2.8
const VEIN_GAIN = 0.9
/** The soft point in a needle cluster's heart, as bright at its middle as a vein, and the share that carry one of the clusters all three meshes have. */
const CROWN_GAIN = 1
const CROWN_SHARE = 0.2
/** Fine lines soften and go between these distances; what a far plant keeps is a few points. */
const LINE_NEAR = 40
const LINE_FAR = 120
/** A limb's surface turns this far round its axis along its length (glacialSpecies.ts, `limb`). */
const TWIST = 3 / (2 * Math.PI)
/** The pale frost a body is drawn to at night: the ice's own ground colour (palettes.ts, ice). */
const FROST: [number, number, number] = [0.62, 0.74, 0.86]
/** The same brightness in the needles' own cold blue green, so a crown stands apart from its trunk and its ground by colour and not by light. */
const NEEDLE_FROST: [number, number, number] = [0.38, 0.8, 0.92]
/** A trunk's far side is lit at night (barkGround.ts) only beside it: gone between these distances, where a stand reads as one dark shape with small lights in it. */
const BARK_SHADE_NEAR = 15
const BARK_SHADE_FAR = 35
/** Needles and icicles stay dark against the sky. Flowers on the snow
 * take more of the directional light around their shaded sides. */
const CROWN_SHADE = 0.12
const FLOWER_SHADE = 0.85
/** How much rougher a needle is at full night. Smooth ice mirrored the low moon in hard white flashes that bloomed; now it catches it softly. */
const NEEDLE_NIGHT = 0.45
/** A flower's or a bell's share of its ground's colour at the foot, gone this many metres up. The shared foot (vegBlend.ts, `rootInGround`) ends 3 cm up a leaf, a hard step for a petal that lies on the ground. */
const LEAF_FOOT = 0.7
const LEAF_FADE = 1

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/** What the look reads: the mesh's own data and the view. */
function surface(atlas: T.Texture) {
  const normal = normalViewGeometry
  const facing = normal.dot(positionViewDirection)
  const rim = facing.abs().saturate().oneMinus().pow(2.3)
  const coord = attribute('tissue', 'vec4')
  const map = texture(atlas, coord.xy)
  const grain = map.b.sub(0.5)
  const leaf = coord.z.max(0),
    // Bark is -1, and sinks to -2 beside a limb that grows out of it: its lines end
    // there by their own taper, and its grain eases off, so nothing breaks where the two barks meet.
    bark = coord.z.negate().saturate(),
    clear = coord.z.add(2).saturate()
  const shimmer = sin(facing.abs().mul(7).add(coord.y.mul(5)))
    .mul(0.5)
    .add(0.5)
  const pearl = mix(vec3(0.09, 0.93, 1), vec3(0.75, 0.41, 1), shimmer)
  const back = smoothstep(-0.1, 0.4, facing.negate())
  // The fourth components carry the small lights (glacialSpecies.ts): pigment.w the species and its
  // hidden core, tissue.w how strongly a part's veins shine.
  const pigment4 = attribute('pigment', 'vec4')
  const shade = pigment4.xyz.mul(grain.mul(bark.mul(clear).mul(1.25).add(0.15)).add(1))
  // Light through a thin margin: wrapped round the rim and through from behind.
  const scatter = pearl.mul(rim.mul(0.31).add(back.mul(0.11)).mul(leaf))
  // A Bristlecone's needles and icicles.
  const needle = step(pigment4.w, 1).mul(bark.oneMinus())
  // A flower's petals and seed head, and a bell.
  const petal = bark.oneMinus().mul(needle.oneMinus())
  // A part's hidden core, or the number of a needle's cluster.
  const core = pigment4.w.fract().sub(CORE_BASE).mul(1 / CORE_SPAN).saturate()
  return { normal, facing, coord, map, grain, leaf, bark, clear, needle, petal, core, packed: pigment4.w, shade, scatter }
}
type Surface = ReturnType<typeof surface>

/** 0 to 1 eased at both ends: a soft edge with no hard line on either side. */
const soft = (x: N): N => smoothstep(0, 1, x.saturate())
/** The distance round a limb between two places on it, in turns. */
const round = (d: N): N => d.add(0.5).fract().sub(0.5).abs()
/** The brightest of four lines. Lines are worked out side by side, one to a component, which keeps the shader short. */
const most = (v: N): N => v.x.max(v.y).max(v.z).max(v.w)

/**
 * Veins on bark: two that climb a limb, wandering, and three that fork off them and run out. They
 * run straight up the limb, not round it with the grain, so a thin stem shows a line along it and
 * never a spiral. `own` turns each plant's set to a different side.
 * They show in broken lengths, never one line from foot to crown (the owner's card said of the
 * first ones that they looked "a little like light strips"). A length swells out of the bark,
 * widest and brightest at its middle, and sinks back to a point. Where the lengths fall comes from
 * the place on the plant, so no two limbs match, and they creep a little over a few minutes. Of
 * the trees on the owner's world one in five shows none, one in five a few, and the rest show
 * about half their run. A fork has lengths of its own, so it does not start level with its vein.
 */
function veinLines(s: Surface, far: N, own: N, seconds: N): N {
  const t = s.coord.y
  const at = s.coord.x.add(t.mul(TWIST)).add(own)
  // Metres along the plant: this grows up a trunk and out along an arm alike.
  const p = positionGeometry
  const run = p.xz.length().add(p.y).add(p.x.mul(0.4))
  const scarce = fract(own.mul(53.1)).mul(1.8).oneMinus().max(0).mul(1.25)
  // Where a line is lit. Each has its own phase, so neighbours start and end at different heights.
  const shown = (phase: N): N =>
    smoothstep(
      -0.15,
      0.95,
      sin(phase.add(run.mul(2.3).add(own.mul(44))))
        .mul(0.62)
        .add(sin(phase.mul(2.3).add(run.mul(4.7).sub(seconds.mul(0.05)).add(own.mul(91)))).mul(0.38))
        .sub(scarce),
    ).mul(s.clear)
  // The two that climb, and where each runs round the limb.
  const lit = shown(vec2(0, 2.6))
  const home = sin(vec2(5.3, 3.9).mul(t).add(vec2(0.4, 2.1)))
    .add(sin(vec2(16.4, 12.1).mul(t).add(own.mul(30))).mul(0.3))
    .mul(vec2(0.035, 0.045))
    .add(vec2(0.13, 0.58))
  // Soft all the way across: a bright thread and the bark tinted beside it, with no edge.
  const line = (centre: N, wide: N, lit: N): N => {
    const width = lit.mul(0.95).add(0.12).mul(t.mul(-1.8).add(3).mul(far.add(1))).mul(wide)
    return round(centre.sub(at)).div(width).oneMinus().saturate().pow(6).mul(lit)
  }
  // The three that fork: one leaves the first and two the second. Each leaves its vein along it,
  // bends away, and is spent half a limb later.
  const from = vec3(0.22, 0.4, 0.1)
  const forks = line(home.xyy.add(vec3(0.8, -0.8, 0.8).mul(from.negate().add(t).max(0).pow(1.3))), float(0.02), shown(vec3(-1.1, 1.5, 3.8)))
    .mul(smoothstep(from, from.add(0.06), t))
    .mul(smoothstep(from.add(0.2), from.add(0.5), t).oneMinus())
  const climbs = line(home, vec2(0.026, 0.03), lit)
  return most(vec4(climbs, forks.xy))
    .max(forks.z)
    // Brighter than an unbroken line was, for the length it has lost.
    .mul(far.oneMinus().mul(1.6))
    // Gone as lines by LINE_FAR; what is left is a glow in the crown where the lengths are.
    .add(smoothstep(0.7, 1, s.coord.w).mul(far).mul(lit.x).mul(0.12))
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
  const side = (from: N, turn: N, reach: N, rise: N): N => {
    const out = turn.mul(across)
    const spent = out.div(reach).oneMinus().saturate()
    const off = out.mul(rise).add(from).add(out.mul(out).mul(1.6)).sub(t).abs()
    return soft(off.div(spent.mul(0.015).add(0.001)).oneMinus()).mul(spent).mul(step(0, out))
  }
  return soft(across.abs().div(t.mul(-0.022).add(0.03)).oneMinus())
    .max(most(side(vec4(0.16, 0.27, 0.41, 0.5), vec4(1, -1, 1, -1), vec4(0.34, 0.4, 0.3, 0.26), vec4(0.5, 0.62, 0.45, 0.7))))
    .max(side(float(0.66), float(1), float(0.2), float(0.55)))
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
  const crack = (groove: N, top: N, length: N): N => {
    const along = smoothstep(length.mul(far.mul(0.6).sub(1)).add(top), top, t).mul(smoothstep(top, top.add(0.015), t).oneMinus()).mul(s.clear)
    const wide = along.mul(0.014).add(0.012).mul(far.mul(5).add(1))
    return soft(round(groove.sub(at)).div(wide).oneMinus()).mul(along).mul(along)
  }
  return most(crack(vec4(0.1, 0.5, 0.7, 0.3), vec4(0.3, 0.44, 0.22, 0.6), vec4(0.2, 0.26, 0.14, 0.22)))
    .max(crack(float(0.9), float(0.74), float(0.16)))
}

/**
 * Hearts: seen into. Through a bud's wall where it faces the eye, dark toward its outline, and
 * through the cracks in a trunk's bark.
 */
const hearts = (s: Surface, far: N, own: N): N =>
  s.core
    .mul(s.facing.mul(s.facing))
    .mul(s.needle.oneMinus())
    .mul(mix(float(1), cracks(s, far, own).mul(0.4), s.bark))

/**
 * Where the needles of some clusters meet: a small soft point, brightest at the cluster's heart and
 * spent a hand's breadth out along the middle of its needles. It swells with the veins that climb to it.
 */
function crownLights(s: Surface, far: N, own: N): N {
  // Each step of the golden ratio lands far from the last, so a tree's lit clusters stand apart from
  // each other, and `own` moves the whole set from one tree to the next.
  const lit = step(fract(s.core.mul(CLUSTERS * 0.618034).add(own.mul(17.3))), CROWN_SHARE)
  const across = s.coord.x.mul(2).sub(1),
    ridge = across.mul(across).mul(-2).add(1).max(0)
  // From far a light is a pixel or two, so it is brighter for what its mesh has lost.
  return s.coord.w.negate().max(0).pow(9).mul(ridge).mul(2.6).min(1).mul(lit).mul(s.needle).mul(far.add(1).mul(CROWN_GAIN))
}

/**
 * Veins: on bark the broken lines; on a Sunrose's sepal its drawn midrib and side veins, a glow at
 * the heart from far; on any other leaf the atlas's own vessels, squared to their fine centres,
 * which its mips already average with distance. Only a sepal's vein mask is a whole 1
 * (glacialSpecies.ts). A needle cluster's point of light is one of them, and by day it is off.
 */
function veins(s: Surface, far: N, own: N, seconds: N, dusk: N): N {
  const leaf = mix(s.map.r.mul(s.map.r).mul(2.8), mix(sepalVeins(s), float(0.1), far).mul(1.1), step(0.9, s.leaf))
  return s.coord.w.max(0).mul(mix(leaf, veinLines(s, far, own, seconds), s.bark)).add(crownLights(s, far, own).mul(dusk))
}

/**
 * The plant's own colour and its light: a body lit only by the scene, and the two small lights.
 * `tune` is x the lights' brightness, y how far the body is drawn to the ice's tone at night, z
 * how far it takes its ground's colour, w how much of a petal's own colour is left in that tone.
 */
function plantLook(s: Surface, far: N, own: N, seconds: N, dusk: N, tune: N) {
  // By day the body is its pigment, as it shipped. That pigment is close to black, because the
  // shipped plant's brightness was its glow, so at night it is drawn to the ice's own pale
  // frost: the moon and sky then light it exactly as they light the ground beside it, bright
  // where that is bright and dark where it is dark. Pale parts stay paler than dark ones and
  // keep a little of their own colour, so the plant still shows its form.
  const weights = vec3(0.2126, 0.7152, 0.0722)
  const bright = s.shade.dot(weights).max(0).sqrt()
  const form = bright.mul(0.5).add(0.62)
  const frost = mix(vec3(...FROST), vec3(...NEEDLE_FROST), s.needle)
  // A petal's own hue, softened as the eye sees it, laid on the frost and brought back to the frost's brightness.
  const petalled = frost.mul(mix(vec3(1), s.shade.max(0).sqrt().div(bright.max(0.02)), tune.w.mul(s.petal)))
  const tone = petalled.mul(frost.dot(weights).div(petalled.dot(weights).max(0.02)))
  const body = mix(s.shade, tone.mul(form).add(s.shade.mul(0.5)), tune.y.mul(dusk))
  // The ground's own colour where this plant stands, worked out when it was planted and carried
  // as its instance colour (GlacialFlora.ts), day and night. Bark is that colour at the foot and
  // keeps a share of it to the top, shaded by its own ribs so it still has form; a flower's or
  // a bell's base takes some of it close to the ground. The material multiplies the diffuse by
  // the instance colour, so 1 here is the ground's colour and `body.div(ground)` the plant's own.
  const ground = instanceColor
  const up = positionGeometry.y
  const share = mix(
    smoothstep(0, LEAF_FADE, up).oneMinus().mul(LEAF_FOOT),
    barkGroundShare(up),
    s.bark,
  ).mul(tune.z)
  const ribs = form.mul(0.5).add(0.5)
  const color = mix(body.div(ground), vec3(ribs), share)
  // One light colour for each kind: ice cyan Bristlecone, amber Sunrose, rose Chimes.
  const kind = s.packed.floor()
  const hue = mix(
    mix(vec3(0.3, 0.86, 1), vec3(1, 0.62, 0.16), step(0.5, kind)),
    vec3(1, 0.36, 0.52),
    step(1.5, kind),
  )
  // Each plant keeps two slow periods of its own, 35 to 70 s and 80 to 160 s. It rests dim and
  // swells now and then, and the swell climbs from its root. Its veins swell while its hearts
  // rest, so the two are never at their brightest together and a grove stays close to the light
  // of the one the owner judged.
  const a = fract(own.mul(71.37)),
    b = fract(own.mul(193.71))
  const clock = seconds.sub(positionGeometry.y.mul(0.4))
  const tide = sin(clock.mul(a.mul(0.09).add(0.09)).add(a.mul(44)))
    .mul(0.6)
    .add(sin(clock.mul(b.mul(0.04).add(0.04)).add(b.mul(69))).mul(0.4))
  const swell = (x: N): N => smoothstep(0.2, 0.92, x)
  const held = (x: N): N => swell(x).mul(1 - REST).add(REST)
  const light = hearts(s, far, own)
    .mul(held(tide).mul(HEART_GAIN))
    .add(veins(s, far, own, seconds, dusk).mul(held(tide.negate()).mul(VEIN_GAIN)))
  const emissive = mix(hue, vec3(1, 0.96, 0.9), swell(tide).mul(0.12))
    .mul(light)
    // Faint by day, alive from dusk.
    .mul(mix(0.06, 1, dusk))
    .mul(tune.x)
    // Light through a thin margin is the sun's: none of it is left at night.
    .add(s.scatter.mul(dusk.oneMinus()).mul(0.6))
  return { color, emissive, ribs }
}

/** One material for every Glacial plant. Keeping depth writes avoids sorting overlapping transparent instances. */
export function createGlacialFloraMaterial(atlas: T.Texture) {
  const seconds = uniform(0),
    dusk = uniform(0),
    farReach = uniform(360)
  /** x: the small lights' brightness. y: how far the body is drawn to the ice's tone at night. z: how far it takes its ground's colour. w: how much of their own colour petals keep. */
  const tune = uniform(new T.Vector4(1, 1, 0.85, 0.4))
  const material = new T.MeshStandardNodeMaterial({ side: T.DoubleSide })
  material.userData.foliage = true
  const s = surface(atlas)
  // Bark is a closed skin, so its outline must not turn a normal over: only a true back face does.
  material.normalNode = s.normal.mul(mix(s.facing.sign(), faceDirection, s.bark))
  const close = smoothstep(BARK_SHADE_NEAR, BARK_SHADE_FAR, positionView.z.negate()).oneMinus()
  // The standard material applies instanceColor once to the diffuse channel.
  material.roughnessNode = float(0.31)
    .add(s.needle.mul(dusk).mul(NEEDLE_NIGHT))
    .add(s.bark.mul(0.26))
    // A petal and a bell are even: the bark's stripes and the leaf's vessels in their gloss stood out as a ladder of
    // fine lines wherever the low sun grazed a curled edge.
    .add(s.grain.mul(0.17).sub(s.map.r.mul(s.leaf).mul(0.13)).mul(s.petal.oneMinus()))

  const far = smoothstep(LINE_NEAR, LINE_FAR, positionView.z.negate())
  // The tint a plant was planted with, spread to a number that is its alone.
  const own = fract(instanceColor.x.mul(37.7))
  const look = plantLook(s, far, own, seconds, dusk, tune)
  const farGlow = smoothstep(farReach.mul(1 - FLORA_OUTER_FADE_FRACTION), farReach, length(positionView)).oneMinus()
  material.colorNode = look.color
  material.emissiveNode = look.emissive.mul(farGlow)
  // Keep the wrap on broad petals while the driver can still see their form.
  const flower = smoothstep(42, 72, positionView.z.negate()).oneMinus().mul(FLOWER_SHADE)
  const shade = mix(mix(flower, close.mul(CROWN_SHADE), s.needle), close, s.bark)
  material.setupLightingModel = () => new NightBarkLighting(shade.mul(dusk), s.bark, look.ribs)
  material.maskShadowNode = plantShadowMask(GLACIAL_SHADOWS)
  return { material, seconds, dusk, tune, farReach }
}

/**
 * An ice tree's foot climbs this much further than another tree's, some 55 cm in its furrows: its trunk is a metre
 * wide, and over the usual 40 the pale bark stood on a stripe.
 */
const TRUNK_REACH = 1.4
/** How much lower the ground reaches on a rib of the bark than in the furrow beside it, as a share of the climb. */
const RIB_DRY = 0.35

/**
 * How these plants take the shared foot (vegBlend.ts, `rootInGround`): the ice tree and the flowers do. Bark that takes
 * 85 parts in 100 of its ground's colour (`glacialGroundBlend`) still has 15 of the ice's frost, and beside bare soil
 * those alone made a trunk twice as bright as its ground at dusk. By day it was the light: an upright face gets more of
 * the low sun than the ground does. The foot takes its ground's colour and its light. The chimes' thin stems do without.
 */
export const glacialFoot = (): FootOptions => {
  const tissue = attribute('tissue', 'vec4')
  // `ribAt` in glacialSpecies.ts: five ribs round a limb.
  const rib = tissue.x.mul(10 * Math.PI).cos().mul(0.5).add(0.5)
  return {
    layers: { glacial: true },
    reach: TRUNK_REACH,
    wood: float(1).sub(tissue.z.max(0)).mul(rib.mul(tissue.z.negate().saturate()).mul(RIB_DRY).oneMinus()),
    takes: attribute('pigment', 'vec4').w.floor().lessThan(species.indexOf('chimes')),
  }
}

/** Set the material's light uniforms from the registry. Cheap enough to call every frame. */
export function applyGlacialLight(skin: Pick<ReturnType<typeof createGlacialFloraMaterial>, 'tune'>): void {
  skin.tune.value.set(glacialLightGain.value, glacialBodyTone.value, glacialGroundBlend.value, glacialPetalColour.value)
}
