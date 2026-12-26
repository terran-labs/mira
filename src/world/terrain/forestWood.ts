import { ZONE_WIND } from './elevationZones'
import { SPECIES } from './forest'
import { REDWOOD_LOG, REDWOOD_STUMP } from './forestKinds'
import { SceneryCatalog } from './sceneryCatalog'
import { BUMPER } from './hardParts'

/** Stem dimensions in unscaled mesh space. Lean is the tip offset along local X. */
export const stems: Record<number, { height: number; radius: number; tip: number; lean: number }> = {
  [SPECIES.conifer]: SceneryCatalog.conifer.stem,
  [SPECIES.alpineFir]: SceneryCatalog.alpineFir.stem,
  [SPECIES.alpineHemlock]: SceneryCatalog.alpineHemlock.stem,
  [SPECIES.alpineKrum]: SceneryCatalog.alpineKrum.stem,
  [SPECIES.broadleaf]: SceneryCatalog.broadleaf.stem,
  [SPECIES.cactus]: SceneryCatalog.cactus.stem,
  [SPECIES.palm]: SceneryCatalog.palm.stem,
  [SPECIES.snag]: SceneryCatalog.snag.stem,
  [SPECIES.redwood]: SceneryCatalog.redwood.stem,
  [SPECIES.redwoodYoung]: SceneryCatalog.redwoodYoung.stem,
  [SPECIES.alpinePine]: SceneryCatalog.alpinePine.stem,
  [SPECIES.aspen]: SceneryCatalog.aspen.stem,
  [SPECIES.cottonwood]: SceneryCatalog.cottonwood.stem,
  [SPECIES.willow]: SceneryCatalog.willow.stem,
}

/** Metres each species' foot sinks below the ground, so plants on slopes do not hover. */
export const FOOT_SINK: Record<number, number> = {
  [SPECIES.alpineFir]: 0.4, [SPECIES.alpineHemlock]: 0.4, [SPECIES.alpineKrum]: 0.4,
  [SPECIES.conifer]: 0.4, [SPECIES.broadleaf]: 0.4, [SPECIES.bush]: 0.1, [SPECIES.cactus]: 0.3,
  [SPECIES.palm]: 0.3, [SPECIES.snag]: 0.2, [SPECIES.crystal]: 0.1,
  [SPECIES.redwood]: 0.4, [SPECIES.redwoodYoung]: 0.4, [SPECIES.alpinePine]: 0.4,
  [SPECIES.aspen]: 0.4, [SPECIES.cottonwood]: 0.4, [SPECIES.willow]: 0.4,
  [SPECIES.redwoodLog]: REDWOOD_LOG.sink, [SPECIES.redwoodStump]: REDWOOD_STUMP.sink,
}

export function flare(radius: number, cosine: number, decay: number) {
  return radius * 0.65 * (1 + 0.45 * cosine) * decay
}

/** Distance along the lean at the same height the car meets the bark. */
export function leanAtBumper(species: number, scale: number, girth: number) {
  const stem = stems[species]
  return stem.lean * girth * Math.min(1, (FOOT_SINK[species] + BUMPER / scale) / stem.height)
}

export function barkRadius(species: number, scale: number, girth: number) {
  const { height, radius, tip } = stems[species]
  const y = Math.min(height, FOOT_SINK[species] + BUMPER / scale)
  // The three river trees have their own lower rings in riparianTree.
  if (species === SPECIES.aspen) return girth * (.56 - .1 * Math.min(1, (y + .5) / 1.5))
  if (species === SPECIES.cottonwood) return girth * (.66 - .1 * Math.min(1, (y + .5) / 1.7))
  if (species === SPECIES.willow) return girth * (.62 - .1 * Math.min(1, (y + .5) / 2))
  if (species === SPECIES.redwood || species === SPECIES.redwoodYoung) return radius * girth
  // The foot is buried. Measuring from the mesh origin here counts the underground flare.
  return girth * (radius + (tip - radius) * y / height + flare(radius, 1, Math.exp(-2 * y)))
}

/** Half the yaw that turns local +x (a krummholz's lean and flag) to the Alpine wind's downwind direction. */
const KRUM_WIND_HALF_YAW = -Math.atan2(ZONE_WIND[1], ZONE_WIND[0]) / 2

/**
 * A krummholz's turn, the same for its drawing and its collider. In Alpine worlds it
 * flags downwind with ZONE_WIND (elevationZones.ts), as the snow drifts do; elsewhere it
 * keeps its old fixed lean.
 */
export function krumHalfYaw(hash: number, alpine: boolean): number {
  const jitter = ((hash & 255) / 255 - 0.5) * 0.48
  return (alpine ? KRUM_WIND_HALF_YAW : -0.33) + jitter
}

/** One centre and radius for the physics post, the driver's route and the saved pose. */
export function stemCircle(species: number, scale: number, hash: number, sierra: boolean) {
  const girth = scale * (0.85 + 0.3 * (((hash >>> 8) & 255) / 255))
  const angle = species === SPECIES.alpineKrum ? 2 * krumHalfYaw(hash, sierra) : (hash & 255) * ((Math.PI * 2) / 255)
  const lean = leanAtBumper(species, scale, girth)
  return { x: lean * Math.cos(angle), z: -lean * Math.sin(angle), radius: barkRadius(species, scale, girth), girth }
}
