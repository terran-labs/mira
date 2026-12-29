/**
 * World-agnostic registry for large wildlife minimap marks (#799).
 *
 * Any biome's large fauna system (Alpine deer today; future bears, elk, and other large fauna)
 * registers a zero-allocation emitter on creation and unregisters it on dispose. The minimap
 * iterates active sources without importing terrain, physics, or creature systems.
 */

export type WildlifeMarkKind = 'deer' | 'goat' | 'bear' | 'elk' | 'seal' | 'yeti' | 'capybara'
  | 'dolphin'
  | 'manatee'
  | 'glow-shrimp' | 'archerfish'
  | 'chime'
  | 'flamingos' | 'dew-carriers'
  | 'glasswing' | 'emberling'
  | 'waft'
  | 'gecko'
  | 'bigfoot'
  | 'murmur'
  | 'beluga'
  | 'golden-trout'
  | 'walrus'
  | 'dust-skimmer' | 'rust-tumbler'

export interface WildlifeMark {
  x: number
  z: number
  /** Optional world heading in radians. */
  heading?: number
  kind: WildlifeMarkKind
  /** Optional stable herd or family identifier for cluster grouping. */
  groupId?: number
}

export type WildlifeMarkEmit = (mark: Readonly<WildlifeMark>) => void

/**
 * Emits active large-animal marks for one biome fauna system.
 * Implementations should reuse a single scratch object so minimap draws allocate nothing;
 * callers must read any needed fields immediately rather than retaining the object reference.
 */
export type WildlifeMarkSource = (emit: WildlifeMarkEmit) => void

const sources = new Set<WildlifeMarkSource>()

/** Register a live large-wildlife minimap source. Returns an idempotent unregister callback. */
export function registerWildlifeMarkSource(source: WildlifeMarkSource): () => void {
  sources.add(source)
  return () => { sources.delete(source) }
}

/** Iterate every active wildlife mark across all registered biome sources without allocating. */
export function forEachWildlifeMark(emit: WildlifeMarkEmit): void {
  for (const source of sources) source(emit)
}

/** Number of currently registered wildlife mark sources (useful for tests and diagnostics). */
export function wildlifeMarkSourceCount(): number {
  return sources.size
}
