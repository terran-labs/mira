/**
 * Sky access (#715): the registry parameters, the falloff curve and the grid type, with no
 * imports beyond the registry, so the shaders (skyAccessNodes.ts) and the grid builder
 * (skyAccess.ts) share them without pulling the terrain generator into the lighting code.
 */
import { defineParam } from '../../../../shared/params'

/**
 * Metres of passage over which the sky's light falls to about a third (1 / e) of what it is at the
 * opening. Larger keeps caves brighter deeper in.
 */
export const caveFalloff = defineParam({
  id: 'light.caveFalloff', label: 'Cave darkness: metres in for the sky light to fall to a third', group: 'Light', scope: 'client',
  // The owner, 15 December 2026, choosing "Medium: dark by about 12 m in" (#715).
  default: 12, min: 1, max: 60, step: 0.5,
})
/** The share of the sky's light left at the very back of the deepest cave. 0 is black but for emissives and headlights. */
export const caveFloor = defineParam({
  id: 'light.caveFloor', label: 'Cave darkness: sky light left deepest in', group: 'Light', scope: 'client',
  default: 0.03, min: 0, max: 1, step: 0.005,
})
/**
 * Whether the daytime cave fill (#602, sunlight bounced in through the mouth) fades with sky access
 * too: 1 fades it like the rest of the sky's light, so deep caves darken at noon; 0 keeps #602's
 * fill at full depth, so the floor stays readable by day whatever the depth. Owner's decision.
 */
export const caveFillFollowsAccess = defineParam({
  id: 'light.caveFillFollowsAccess', label: 'Cave darkness: daytime bounce fades with depth too', group: 'Light', scope: 'client',
  default: 1, min: 0, max: 1, step: 0.05,
})

/**
 * The least a cave's rock ever shows on screen (#715). The owner, 15 December 2026: "you also need to
 * ensure that the walls never go 100% black under any circumstances." The value is what reaches the
 * screen for cave rock seen edge-on (0 to 1 of the display's range: 0.020 is about 5 of 255), after the
 * tone map and the world's own colour grade, at any hour, night level, depth or exposure, and whatever
 * the rock's own colour, so black obsidian and basalt keep it too. Rock facing the eye shows more, so
 * the passage keeps its shape rather than a flat glow. A faint cool light, never warm like a lamp.
 * 0 turns it off. It applies to cave rock, the ground inside a cave and the fog inside a cave.
 */
export const caveMinimum = defineParam({
  id: 'light.caveMinimum', label: 'Cave walls never go black: least brightness on screen', group: 'Light', scope: 'client',
  // #748 raises #715's 0.015 floor slightly to 0.020 so deep turns and forks read cleanly while
  // staying strictly below openGroundTarget (0.030 = 1.5 * 0.020). The owner, 24 December 2026 (#1156): both
  // minimums show at their settings, after an AgX screen had shown them at over twice that since 9 December.
  default: 0.020, min: 0, max: 0.2, step: 0.005,
})
/**
 * The least open ground ever shows on screen at night (#715). The owner, 15 December 2026, on the
 * dark-world night card: "Both" — headlights light dark ground, and open ground gets a small visible
 * minimum so it never reads black. Same on-screen value as light.caveMinimum (through the tone map and
 * the world's grade), for terrain outside caves, faded in with the night so daylight is untouched. It is
 * kept above the cave minimum (at least 1.5 times it) so a cave always reads darker than the open night.
 */
export const nightGroundMinimum = defineParam({
  id: 'light.nightGroundMinimum', label: 'Open ground at night never goes black: least brightness on screen', group: 'Light', scope: 'client',
  default: 0.03, min: 0, max: 0.2, step: 0.005,
})
/**
 * How much of a surface's own colour the open ground's night minimum keeps (#1035). The owner, 24 December
 * 2026, of an Alpine meadow before dawn: "It looks very, very odd under the moonlight. Almost just like a
 * gray sheet." At night level 0.25 starlight on level meadow shows as 0 to 2 of 255, so the whole meadow
 * was the minimum, and the minimum was one cool grey whatever lay under it. 0 is that grey; 1 gives the
 * minimum the surface's own hue, so a meadow is dark green and sand is dark sand.
 */
export const nightGroundOwnColour = defineParam({
  id: 'light.nightGroundOwnColour', label: 'Open ground at night: how much of its own colour the minimum keeps', group: 'Light', scope: 'client',
  default: 0.5, min: 0, max: 1, step: 0.05,
})
/**
 * How much brighter the night minimum is on paler ground than on the darkest (#1035), so ground held up
 * by the minimum keeps its light and dark patches and does not read as a flat sheet. The night's own light
 * counts towards it, so ground the stars already show past its minimum takes nothing more. It falls on a face as
 * starlight does (nightReliefOnFace): level rock rises with the palest turf, a cliff does not rise at all.
 * The darkest ground still shows light.nightGroundMinimum, never less. 0 is one brightness for everything.
 */
export const nightGroundRelief = defineParam({
  id: 'light.nightGroundRelief', label: 'Open ground at night: how much brighter the minimum is on paler ground', group: 'Light', scope: 'client',
  default: 0.55, min: 0, max: 2, step: 0.05,
})
/**
 * The reflectance (luminance) over which the relief rises from none to all of it: dark humus to pale turf.
 * Measured on the owner's Alpine meadow, turf and blades lie between 0.034 and 0.104 and its rock above 0.17.
 * The range used to end at 0.25, which spent the relief on rock and left the whole meadow one flat green.
 */
export const NIGHT_RELIEF_FROM = 0.03
export const NIGHT_RELIEF_TO = 0.11
/**
 * How far a face must look up to take the relief: none below the first cosine with straight up, all of it above
 * the second. Level ground, dunes and meadow slopes take it, cliffs do not.
 */
export const NIGHT_RELIEF_UP_FROM = 0.35
export const NIGHT_RELIEF_UP_TO = 0.75
/** The most a face turned to the starlight key takes, as a multiple of level ground's relief. */
export const NIGHT_RELIEF_FACE_MAX = 1.5
/** Added to both sides of the light's ratio (radiance before exposure), so a sky with no light at all leaves level ground its relief. */
export const NIGHT_RELIEF_LEAST = 1e-6

/**
 * The share of the relief a face takes (#1035): 1 on level ground, less on a face the night's light falls on less,
 * none on a cliff. `up` is the cosine between the face and straight up, `light` the night's light on the face and
 * `level` the same on level ground (nightLightOnFace). One relief for every face lit mountains and boulders to a
 * single tone and turned them into flat grey cut-outs; falling as starlight does, it leaves them their shape.
 */
export function nightReliefOnFace(up: number, light: number, level: number): number {
  const t = Math.min(1, Math.max(0, (up - NIGHT_RELIEF_UP_FROM) / (NIGHT_RELIEF_UP_TO - NIGHT_RELIEF_UP_FROM)))
  const share = (Math.max(0, light) + NIGHT_RELIEF_LEAST) / (Math.max(0, level) + NIGHT_RELIEF_LEAST)
  return Math.min(NIGHT_RELIEF_FACE_MAX, share) * t * t * (3 - 2 * t)
}

/**
 * The open ground's night minimum for a surface, as a multiple of the minimum's own luminance: what the
 * shader adds (alpineCliffs/surface.ts outdoorMinimum), and the tests read.
 * `reflectance` is the surface's luminance, `lit` what the night's own light already shows of it as a
 * share of the minimum. Never under `1 - lit` for any surface: the darkest ground keeps the full minimum.
 * What shows, `lit` and this together, never falls as the ground gets paler. A share that faded with `lit`
 * did: a pale streak came out darker than the turf round it, inside a bright rim.
 * `face` is the share of the relief this face takes (nightReliefOnFace), 1 on level ground.
 */
export function nightMinimumShare(reflectance: number, lit: number, relief: number, face = 1): number {
  const t = Math.min(1, Math.max(0, (reflectance - NIGHT_RELIEF_FROM) / (NIGHT_RELIEF_TO - NIGHT_RELIEF_FROM)))
  return Math.max(0, 1 + Math.max(0, relief) * Math.max(0, face) * t * t * (3 - 2 * t) - Math.max(0, lit))
}

/**
 * What ground shows at night, as a multiple of the minimum, where a hill's shadow leaves `skyShare` of the sky's
 * light (#1156): the light that is there, the minimum it emits as if in the open, and what the shade took of it
 * given back (sky/dimLightNodes.ts dimMinimumLight). What is given back must rise with the ground's paleness as
 * the minimum does, or a pale streak in shade comes out darker than the turf beside it (#1035).
 */
export function nightGroundShown(reflectance: number, lit: number, skyShare: number, relief: number, face = 1): number {
  const here = lit * skyShare, need = nightMinimumShare(reflectance, 0, relief, face)
  return here + nightMinimumShare(reflectance, lit, relief, face) + Math.min(lit, need) - Math.min(here, need)
}
/**
 * A hill's shade takes a share of the sky's light as well as the sun (light.landShadowSky). At the door of
 * a cave cut from that hill's own rock (#819) this much of it is given back to someone standing there, whose
 * eye is used to the shade: the rock round the mouth was near black under a bright blue sky.
 */
export const doorstepSky = defineParam({
  id: 'light.doorstepSky', label: 'Cave mouth in a hill\'s shade: sky light given back', group: 'Light', scope: 'client',
  default: 0.85, min: 0, max: 1, step: 0.05,
})
/** Metres from the eye within which it is given back whole. */
export const doorstepNear = defineParam({
  id: 'light.doorstepNear', label: 'Cave mouth in a hill\'s shade: all of it within (m)', group: 'Light', scope: 'client',
  default: 18, min: 0, max: 100, step: 1,
})
/** Metres from the eye past which none is, so from down the hill the shade is one shade with no pale ring in it. */
export const doorstepFar = defineParam({
  id: 'light.doorstepFar', label: 'Cave mouth in a hill\'s shade: none past (m)', group: 'Light', scope: 'client',
  default: 42, min: 1, max: 200, step: 1,
})
/** The open-ground minimum is held at least this many times the cave minimum, so caves stay darker. */
export const OPEN_OVER_CAVE = 1.5
/** The open ground's on-screen minimum for given settings: never under OPEN_OVER_CAVE times the cave's. */
export function openGroundTarget(open: number, cave: number): number {
  const o = Number.isFinite(open) && open > 0 ? open : 0
  const c = Number.isFinite(cave) && cave > 0 ? cave : 0
  return Math.max(o, OPEN_OVER_CAVE * c)
}

/**
 * The night's light on a face, as the shader's `nightFaceLight` works it out: `up` and `toKey` are the cosines
 * between the face and the sky overhead, and the face and the starlight key. Level ground has `up` 1.
 */
export function nightLightOnFace(up: number, toKey: number, sky: number, bounce: number, key: number): number {
  return Math.max(0, (sky + bounce) / 2 + up * (sky - bounce) / 2) + key * Math.max(0, toKey)
}

/** Cool tint of the minimum (about unit luminance): moonlit rather than warm, so it never reads as a lamp. */
export const CAVE_MIN_TINT: readonly [number, number, number] = [0.86, 0.98, 1.16]
/** Share of the facing-on minimum that rock seen edge-on gets, as radiance; edge-on is the one held to the setting. */
export const CAVE_MIN_EDGE = 0.55

/**
 * The display grade the post chain applies after the tone map (src/fx/post/looks.ts gradeFor), as a
 * grey sees it: luminance-weighted gain and shadow lift, and the S-curve's contrast. PostChain writes
 * it whenever the grade changes; with post processing off it stays at no grade.
 */
export const liveGrade = { gain: 1, lift: 0, contrast: 0 }
/** The tone curve on screen, as post.toneMap numbers them: 0 ACES, 1 AgX, 2 Neutral. PostChain writes it. */
export const liveTone = { map: 0 }

/** ACES filmic (three's fit, as PostChain and shaderF16 apply it) then the sRGB curve, for a grey radiance already times the exposure. */
export function acesDisplay(exposed: number): number {
  if (!Number.isFinite(exposed) || exposed <= 0) return 0
  const m = Math.min(200, exposed / 0.6)
  const r = (m * (m + 0.0245786) - 0.000090537) / (m * (0.983729 * m + 0.432951) + 0.238081)
  const lin = Math.min(1, Math.max(0, r))
  return lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055
}

/** AgX (three's fit and constants, whose matrices leave a grey grey) then the sRGB curve, for a grey already times the exposure. */
export function agxDisplay(exposed: number): number {
  if (!Number.isFinite(exposed) || exposed <= 0) return 0
  const x = Math.min(1, Math.max(0, (Math.log2(Math.max(exposed, 1e-10)) + 12.47393) / 16.499999))
  const x2 = x * x, x4 = x2 * x2
  const y = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232
  const lin = Math.min(1, Math.pow(Math.max(0, y), 2.2))
  return lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055
}

/** The post chain's display grade for a grey value (gain, shadow lift, S curve), as its shader does it. */
export function gradeDisplay(v: number, g: { gain: number; lift: number; contrast: number }): number {
  const safeV = Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0
  const c0 = safeV * g.gain
  const inv = 1 - c0
  const c1 = c0 + g.lift * inv * inv
  const sCurve = c1 * c1 * (3 - 2 * c1)
  return c1 + (sCurve - c1) * g.contrast
}

/** What the screen shows for a grey radiance already times the exposure, after tone map and grade. */
export function shownFor(exposed: number, g: { gain: number; lift: number; contrast: number }, toneMap: number): number {
  return gradeDisplay(toneMap === 1 ? agxDisplay(exposed) : acesDisplay(exposed), g)
}

/**
 * The exposed grey radiance the screen shows as `target` under grade `g`: the inverse of `shownFor`,
 * by bisection (the curves rise monotonically from black). `toneMap` is the curve really on screen
 * (`liveTone.map`): sized for ACES while the game draws with AgX, the caves' and the open ground's minimums
 * showed at over twice their settings (#1156). 0 when the grade's own lift already shows
 * the target, or the target is 0.
 */
export function exposedForShown(target: number, g: { gain: number; lift: number; contrast: number }, toneMap: number): number {
  if (!(target > 0) || shownFor(0, g, toneMap) >= target) return 0
  let lo = 0, hi = 4
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2
    if (shownFor(mid, g, toneMap) < target) lo = mid; else hi = mid
  }
  return hi
}

/** What edge-on cave rock shows with nothing but the minimum lighting it, for the invariant test. */
export function caveMinimumShown(minimum: number, g: { gain: number; lift: number; contrast: number } = liveGrade, toneMap = liveTone.map): number {
  return shownFor(exposedForShown(minimum, g, toneMap), g, toneMap)
}

/**
 * What a cave cut from its hill's own rock (#819) shows at the very least, 0 to 1 on screen: about 2.5 of 255. Its
 * dark stone, and all of it seen from afar, wear less than light.caveMinimum (skyAccessNodes.ts ownRockGlow), and
 * unfloored that was 0.2 to 1 of 255 on Fire, Alpine, Desert and Obsidian: black, which the owner ruled out (#715).
 * Half of one 255th over the 2 it must keep, for what a stone's own hue takes off.
 */
export const OWN_ROCK_LEAST = 2.5 / 255
/** That least as a share of the radiance light.caveMinimum takes, under the grade and tone curve on screen. */
export function ownRockLeastShare(minimum: number, g: { gain: number; lift: number; contrast: number }, toneMap: number): number {
  const full = exposedForShown(minimum, g, toneMap)
  return full > 0 ? Math.min(1, exposedForShown(OWN_ROCK_LEAST, g, toneMap) / full) : 0
}

/** Sky access at passage distance `d`: exactly 1 at or outside an opening, never rising with `d`. */
export function skyAccess(d: number, falloff: number, floor: number): number {
  const f = !Number.isFinite(floor) || floor < 0 ? 0 : floor > 1 ? 1 : floor
  if (!(d > 0)) return 1
  const L = Number.isFinite(falloff) && falloff > 1e-3 ? falloff : 1e-3
  return f + (1 - f) * Math.exp(-d / L)
}

/**
 * Smooth subterranean depth-cue factor [0..1] derived from sky access: 0 in open air or directly
 * beneath a skylight shaft, rising smoothly toward 1 in deep side branches and rear chambers (#805).
 */
export function cavernDepthCue(access: number): number {
  if (!Number.isFinite(access)) return 0
  const a = access < 0 ? 0 : access > 1 ? 1 : access
  const t = 1 - a
  return t * t * (3 - 2 * t)
}

/** Grid cell size in metres. Sky access changes over metres, and the texture is filtered. */
export const ACCESS_CELL = 1
/** Rock kept round the carved plan, so walls with relief past the plan still read the passage's value. */
export const ROCK_MARGIN = 6
/** Passage distance written where no opening can be reached (a sealed pocket): deep dark. */
export const ACCESS_SEALED = 250
/** Largest grid side in cells: a cave longer than this is clamped (none is today). */
export const MAX_SIDE = 512
/** A point this far below the hill's surface is under it. Hill skin lies on the surface itself. */
export const ROOF_SKIN = 0.75
/**
 * Metres outside a cave's threshold the grid keeps counting (#817): an open cell holds minus its
 * distance to the nearest covered passage, no further than this. Every reader of the passage
 * distance clamps at 0, so sky access is unchanged; the mouth's materials read the sign.
 */
export const THRESHOLD_OUTSIDE = 12
/** Cells from a grid's edge over which the threshold eases to fully outside, so no blend ends at the grid's box. */
export const THRESHOLD_EDGE = 3

/**
 * The cave mouth's one surface (#817). The owner, 24 December 2026: "Cave entrance textures are
 * still not continuous... I want textures blended perfectly smoothly." The terrain's ground and the
 * cave's rock read one number, the signed distance to the threshold (negative outside, positive
 * inside), and both turn it into the same two weights with these settings (mouthBlend.ts).
 */
export const caveMouthBare = defineParam({
  id: 'terrain.caveMouthBare', label: 'Cave mouth: metres outside where grass starts giving way to bare earth', group: 'Terrain', scope: 'client',
  default: 6, min: 1, max: THRESHOLD_OUTSIDE, step: 0.5,
})
export const caveMouthStone = defineParam({
  id: 'terrain.caveMouthStone', label: 'Cave mouth: metres outside where earth starts giving way to cave stone', group: 'Terrain', scope: 'client',
  default: 3, min: 0.5, max: THRESHOLD_OUTSIDE, step: 0.5,
})
export const caveMouthBreakup = defineParam({
  id: 'terrain.caveMouthBreakup', label: 'Cave mouth: metres the blend wanders by its noise', group: 'Terrain', scope: 'client',
  default: 1.6, min: 0, max: 4, step: 0.1,
})
export const caveMouthStain = defineParam({
  id: 'terrain.caveMouthStain', label: 'Cave mouth: damp staining under the brow and below joints', group: 'Terrain', scope: 'client',
  default: 0.3, min: 0, max: 1, step: 0.05,
})

/** One cavern's plan grid, in its own (s along, t across) frame. */
export interface AccessGrid {
  /** Placement origin (the entry mouth) and unit direction into the hill, canonical tile metres. */
  x: number
  z: number
  dirX: number
  dirZ: number
  /** Local coordinates of cell (0, 0)'s centre. */
  s0: number
  t0: number
  /** Cells along s and across t. */
  ns: number
  nt: number
  /** Height every roof value is relative to: the placement's mouth floor. */
  baseY: number
  /** Plan centre and radius that holds the whole grid, for picking the caves near the camera. */
  centreX: number
  centreZ: number
  radius: number
  /** Passage distance in metres, row-major (t rows of s). */
  d: Float32Array
  /** The hill's height over each cell, relative to `baseY`. */
  roof: Float32Array
  /**
   * Where the terrain runs inside as the floor, and the height it is inside under (#1202). Used only by terrain.
   * Absent for a cave of its hill's own rock, whose `roof` already stands well over its ground.
   */
  terrain?: { crown: Float32Array; passage: Uint8Array }
  /**
   * Metres on the map from the threshold, whatever lies between, up to THRESHOLD_OUTSIDE: how far
   * outside the hill over the cave and beside it counts as. The passage distance where absent.
   */
  outside?: Float32Array
  /** The cave is cut from its hill's own rock (#819): its doorway keeps the hill's stone, and only level ground turns to earth. */
  own?: boolean
}

/** Bilinear read of a grid layer at fractional cell (fi, fj), clamped to the grid. */
export function sampleGrid(g: AccessGrid, layer: ArrayLike<number>, fi: number, fj: number): number {
  if (!Number.isFinite(fi + fj) || g.ns <= 0 || g.nt <= 0) return 0
  fi = fi < 0 ? 0 : fi > g.ns - 1 ? g.ns - 1 : fi
  fj = fj < 0 ? 0 : fj > g.nt - 1 ? g.nt - 1 : fj
  const i0 = Math.min(Math.floor(fi), g.ns - 2 < 0 ? 0 : g.ns - 2), j0 = Math.min(Math.floor(fj), g.nt - 2 < 0 ? 0 : g.nt - 2)
  const i1 = Math.min(i0 + 1, g.ns - 1), j1 = Math.min(j0 + 1, g.nt - 1)
  const fx = fi - i0, fz = fj - j0
  const a = layer[j0 * g.ns + i0], b = layer[j0 * g.ns + i1], c = layer[j1 * g.ns + i0], e = layer[j1 * g.ns + i1]
  return (a * (1 - fx) + b * fx) * (1 - fz) + (c * (1 - fx) + e * fx) * fz
}

/** The share of a carved floor's cell from which the sky's light counts as shut out over it, half way in from the open cell beside it. */
export const FLOOR_COVER = 0.5
/** The share from which the threshold counts from its floor (#817): almost none, so the ground's materials cross a doorway without a step. */
export const FLOOR_COVER_SEEN = 0.02
/**
 * The height a point is under cover below at cell (fi, fj), as the shader reads it; -Infinity where nothing covers it.
 * The hill's surface for everything but terrain. Terrain is under cover only as a cave's own carved floor (#1202),
 * which has `least` of its cell there; a cave of its hill's own rock (#819) goes by its roof for the terrain too.
 */
function coverAt(g: AccessGrid, fi: number, fj: number, terrain: boolean, least: number): number {
  const floor = terrain ? g.terrain : undefined
  if (!floor) return g.baseY + sampleGrid(g, g.roof, fi, fj) - ROOF_SKIN
  const share = sampleGrid(g, floor.passage, fi, fj)
  return share > least ? g.baseY + sampleGrid(g, floor.crown, fi, fj) / share : -Infinity
}

const _l = { s: 0, t: 0 }
/**
 * Passage distance at a point in tile metres, by one grid, as the shader reads it: 0 outside the
 * grid's plan or above the hill. For terrain, the native surface must also be below the roof.
 * Callers handle world wrap before this.
 */
export function gridDistanceAt(g: AccessGrid, x: number, y: number, z: number, nativeTerrainY?: number): number {
  if (!Number.isFinite(x + y + z) || (nativeTerrainY !== undefined && !Number.isFinite(nativeTerrainY))) return 0
  const dx = x - g.x, dz = z - g.z
  _l.s = dx * g.dirX + dz * g.dirZ
  _l.t = -dx * g.dirZ + dz * g.dirX
  const fi = (_l.s - g.s0) / ACCESS_CELL, fj = (_l.t - g.t0) / ACCESS_CELL
  if (fi < 0 || fj < 0 || fi > g.ns - 1 || fj > g.nt - 1) return 0
  if (Math.max(y, nativeTerrainY ?? y) >= coverAt(g, fi, fj, nativeTerrainY !== undefined, FLOOR_COVER)) return 0
  // Open cells hold a negative distance (#817, THRESHOLD_OUTSIDE): open sky is 0 here, as the shader clamps it.
  return Math.max(0, sampleGrid(g, g.d, fi, fj))
}

/**
 * Signed distance to a cave's threshold by one grid, as the shader reads it (#817, caveSkyField):
 * positive under cover (the passage distance), negative outside, -THRESHOLD_OUTSIDE at the grid's
 * edge and beyond. On the hill over a cave it is minus the passage distance under it, so the brow
 * reads 0 where it meets the mouth and the hilltop reads far outside. A cave of its hill's own rock
 * counts the height over its roof too: a cliff that goes straight up from the door is soon far from it.
 * Callers handle world wrap.
 */
export function gridThresholdAt(g: AccessGrid, x: number, y: number, z: number, nativeTerrainY?: number): number {
  if (!Number.isFinite(x + y + z) || (nativeTerrainY !== undefined && !Number.isFinite(nativeTerrainY))) return -THRESHOLD_OUTSIDE
  const dx = x - g.x, dz = z - g.z
  const s = dx * g.dirX + dz * g.dirZ
  const t = -dx * g.dirZ + dz * g.dirX
  const fi = (s - g.s0) / ACCESS_CELL, fj = (t - g.t0) / ACCESS_CELL
  if (fi < 0 || fj < 0 || fi > g.ns - 1 || fj > g.nt - 1) return -THRESHOLD_OUTSIDE
  const roof = g.baseY + sampleGrid(g, g.roof, fi, fj), stands = Math.max(y, nativeTerrainY ?? y)
  const under = stands < coverAt(g, fi, fj, nativeTerrainY !== undefined, FLOOR_COVER_SEEN)
  const d = sampleGrid(g, g.d, fi, fj)
  const away = g.outside ? sampleGrid(g, g.outside, fi, fj) + (g.own ? Math.max(0, stands - roof) : 0) : Math.abs(d)
  const signed = Math.min(THRESHOLD_OUTSIDE, Math.max(-THRESHOLD_OUTSIDE, under ? d : -away))
  const edge = Math.min(1, Math.max(0, Math.min(fi, fj, g.ns - 1 - fi, g.nt - 1 - fj) / THRESHOLD_EDGE))
  return -THRESHOLD_OUTSIDE + (signed + THRESHOLD_OUTSIDE) * edge
}

