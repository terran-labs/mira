/** Every home vignette, by the id its card names (buildManifest.ts). Each is fetched when it is about to be drawn. */
import type { VignetteSet } from './set'

const sets = {
  'yeti-camp': () => import('./yetiCamp'),
  waft: () => import('./waft'),
  'glacial-sea': () => import('./glacialSea'),
  'tropic-reef': () => import('./tropicReef'),
  'sky-floor': () => import('./skyFloor'),
  'basalt-tortoises': () => import('./basaltTortoises'),
  capybaras: () => import('./capybaras'),
  'polar-bears': () => import('./polarBears'),
  'desert-fox': () => import('./desertFox'),
  redwoods: () => import('./redwoods'),
  'moon-marker': () => import('./moonMarker'),
  'merged-worlds': () => import('./mergedWorlds'),
  dusk: () => import('./dusk'),
  voices: () => import('./voices'),
} satisfies Record<string, () => Promise<{ default: VignetteSet }>>

export type VignetteId = keyof typeof sets
export const vignetteIds = Object.keys(sets) as VignetteId[]
export const loadVignette = async (id: VignetteId): Promise<VignetteSet> => (await sets[id]()).default
