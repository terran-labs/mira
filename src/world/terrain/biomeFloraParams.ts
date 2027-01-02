/**
 * Parameter registrations for biome-conditional flora and prop systems that are dynamically
 * imported on demand (`biomeFloraLoader.ts`). Keeping `defineParam` calls in this lightweight
 * module ensures every world/client setting is registered at boot for presets, saved rooms,
 * world links, and channel-parity checks without pulling heavy geometry or shaders into the
 * startup bundle.
 */
import { defineParam } from '../../../shared/params'

// ── BenthicReef soft reef parameters ────────────────────────────────────────────────────────
/** The soft reef's motion (issue 465), live on the parameter registry. */
export const reefBend = defineParam({ id: 'water.reefBend', label: 'Soft reef: how far a passing wake bends it', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const reefSway = defineParam({ id: 'water.reefSway', label: 'Soft reef: how much the current sways it', group: 'Water', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })
export const reefAnemoneSupple = defineParam({ id: 'water.reefAnemoneSupple', label: 'Soft reef: anemone suppleness', group: 'Water', scope: 'client', default: 1, min: 0, max: 1.5, step: 0.05 })
export const reefFanSupple = defineParam({ id: 'water.reefFanSupple', label: 'Soft reef: sea fan suppleness', group: 'Water', scope: 'client', default: 0.7, min: 0, max: 1.5, step: 0.05 })
export const reefStaghornSupple = defineParam({ id: 'water.reefStaghornSupple', label: 'Soft reef: staghorn suppleness', group: 'Water', scope: 'client', default: 0.3, min: 0, max: 1.5, step: 0.05 })
/**
 * Preview (issue 533): soft reef growth pushes back on a vehicle in it like a spring, softer up
 * the form, and slows it (seaShaft.ts `shaftContact`, which never lifts, holds or speeds one up).
 * 0 is the reef as shipped: a drag alone (water.reefBrushDrag).
 */
export const reefSpring = defineParam({ id: 'water.reefSpring', label: 'Soft reef: springs back against a vehicle (preview)', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })
export const reefBrushDrag = defineParam({ id: 'water.reefBrushDrag', label: 'Soft reef: drag on a vehicle brushing through', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05 })

// ── SeabedLife kelp & frond parameters ──────────────────────────────────────────────────────
/** How far a vehicle close by leans kelp, seaweed, plumes and seagrass away from itself: 0 not at all, 1 as tuned. */
export const waterFrondBend = defineParam({
  id: 'water.frondBend', label: 'How far a vehicle bends sea plants away', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/**
 * Kelp within this many metres of the camera is drawn with its full shape: arched, cupped
 * blades and round float pods. Beyond it, the plain shape. 0 draws every kelp plain.
 */
export const waterKelpDetail = defineParam({
  id: 'water.kelpDetail', label: 'Kelp drawn in full detail within, metres', group: 'Water', scope: 'client', default: 36, min: 0, max: 120, step: 2,
})
/**
 * Metres over which a kelp plant changes form, beyond water.kelpDetail.
 */
export const waterKelpFade = defineParam({
  id: 'water.kelpFade', label: 'Kelp changes form over, metres (0 at once; more is gradual but stippled)', group: 'Water', scope: 'client', default: 0, min: 0, max: 20, step: 1,
})

// ── Grottos parameters ──────────────────────────────────────────────────────────────────────
const W = { group: 'World', scope: 'world' as const }
export const worldGrottoSeed = defineParam({ ...W, id: 'world.grottoSeed', label: 'Grotto seed (0 is the world\'s own)', default: 0, min: 0, max: 999, step: 1 })
/** 0 two grottos a world, 1 about twelve. */
export const worldGrottoDensity = defineParam({ ...W, id: 'world.grottoDensity', label: 'Grottos a world (0 two, 1 about twelve)', default: 0.5, min: 0, max: 1, step: 0.05 })
/** How bright the gills, rims and freckles are after dark. A uniform: changing it builds nothing. */
export const grottoGlow = defineParam({ id: 'grotto.glow', label: 'Grotto glow after dark', group: 'World', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })

// ── Glacial flora parameters ────────────────────────────────────────────────────────────────
/** How bright the small lights are. The body takes none of it. */
export const glacialLightGain = defineParam<number>({
  id: 'flora.glacialLightGain', label: 'Glacial plant light brightness', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 3, step: 0.05,
})
/** How far a plant takes the colour of the ground it stands in. */
export const glacialGroundBlend = defineParam<number>({
  id: 'flora.glacialGroundBlend', label: 'Glacial bark takes the colour of its ground', group: 'Graphics', scope: 'client',
  default: 0.85, min: 0, max: 1, step: 0.05,
})
/** How far the body's colour is drawn to the ice's own pale frost at night. */
export const glacialBodyTone = defineParam<number>({
  id: 'flora.glacialBodyTone', label: 'Glacial plant body drawn to the ice tone at night', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})
/** How much of its own lilac or aqua a petal or a bell keeps when it is drawn to the ice's tone. */
export const glacialPetalColour = defineParam<number>({
  id: 'flora.glacialPetalColour', label: 'Glacial petals keep their own colour after dusk', group: 'Graphics', scope: 'client',
  default: 0.4, min: 0, max: 1, step: 0.05,
})

// ── Goat trails parameters ──────────────────────────────────────────────────────────────────
const T = { group: 'Terrain', scope: 'client' as const }
/** How strongly the goats' trails show, 0 for none. Grass along them thins with it. */
export const goatTrailStrength = defineParam<number>({
  ...T, id: 'terrain.goatTrails', label: 'Goat trails', default: 1, min: 0, max: 1, step: 0.05,
})
/** Half width of a trail's tread, metres. */
export const goatTrailWidth = defineParam<number>({
  ...T, id: 'terrain.goatTrailWidth', label: 'Goat trail half width (m)', default: 0.2, min: 0.1, max: 0.6, step: 0.025,
})
/** Trails fade out between these distances from the camera, metres. */
export const goatTrailReach = defineParam<number>({
  ...T, id: 'terrain.goatTrailReach', label: 'Goat trails seen to (m)', default: 110, min: 30, max: 200, step: 5,
})

// ── Moon alien base parameter ───────────────────────────────────────────────────────────────
export const lunarCourtReach = defineParam({
  id: 'lod.lunarCourt', label: 'Alien court ornament distance, metres', group: 'Graphics', scope: 'client',
  default: 315, min: 120, max: 700, step: 5,
})

// ── Alpine conifer forest parameters ────────────────────────────────────────────────────────
export const coniferHeroReach = defineParam({
  id: 'trees.coniferHeroReach', label: 'Full detail conifers out to, metres', group: 'Graphics', scope: 'client',
  default: 28, min: 0, max: 60, step: 1,
})
export const coniferHeroCount = defineParam({
  id: 'trees.coniferHeroCount', label: 'Full detail conifers at most', group: 'Graphics', scope: 'client',
  default: 10, min: 0, max: 24, step: 1,
})
export const coniferDeepCrowns = defineParam({
  id: 'trees.coniferDeepCrowns', label: 'Layered interiors in full-detail conifers', group: 'Graphics', scope: 'client', default: true,
})
export const coniferImpostorViews = defineParam({
  id: 'trees.coniferImpostorViews', label: 'Views blended per distant conifer', group: 'Graphics', scope: 'client',
  default: 3, min: 2, max: 3, step: 1,
})
export const coniferTwigEdges = defineParam({
  id: 'trees.coniferTwigEdges', label: 'Twigs on distant tree edges', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})
export const coniferTwigShade = defineParam({
  id: 'trees.coniferTwigShade', label: 'Leaves drawn inside distant trees', group: 'Graphics', scope: 'client',
  default: 1, min: 0, max: 1.5, step: 0.05,
})
export const coniferPictureOpen = defineParam({
  id: 'trees.coniferPictureOpen', label: 'Sky through distant trees', group: 'Graphics', scope: 'client',
  default: 1, min: 0.5, max: 3, step: 0.05,
})
export const coniferPictureSheen = defineParam({
  id: 'trees.coniferPictureSheen', label: 'Leaf sheen on distant trees', group: 'Graphics', scope: 'client',
  default: 0.25, min: 0, max: 1, step: 0.05,
})
export const coniferMidReach = defineParam({
  id: 'trees.coniferMidReach', label: 'Mesh conifers out to, metres (impostors beyond)', group: 'Graphics', scope: 'client',
  default: 140, min: 30, max: 400, step: 5,
})
export const riparianShare = defineParam({
  id: 'trees.riparianShare', label: 'Bank trees drawn as aspen, cottonwood or willow', group: 'Graphics', scope: 'client',
  default: 0.68, min: 0, max: 1, step: 0.05,
})
