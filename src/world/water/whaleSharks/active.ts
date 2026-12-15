import type { WhaleSharks } from './WhaleSharks'

/** Shared by the minimap and grapple. The map can read the active world without loading physics. */
export let activeWhaleSharks: WhaleSharks | null = null

export function setActiveWhaleSharks(system: WhaleSharks | null): void {
  activeWhaleSharks = system
}
