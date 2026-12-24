/**
 * The mount contract for UFO Studies sections built on another branch (issue #630).
 *
 * `src/world/ufo/motion/labStudies.ts` and `src/audio/ufo/labStudies.ts` each export a
 * `studies` array of `UfoLabStudy`. The page gives each study an empty card body and calls
 * `mount(container, ctx)` once, after the card is on screen; the returned function is called
 * when the page closes and must release everything the study made (renderers, audio nodes,
 * listeners). A study builds its materials and pipelines before it shows anything.
 *
 * Craft come from `generateCraft` in `src/world/ufo/craft/index.ts`; read their anchors from
 * `Craft.anchors` (`src/world/ufo/craft/types.ts`).
 *
 * A study that draws in 3D draws through `ctx.views`, the page's one renderer, never its own:
 * each WebGPU device costs memory and compiles every shared style material again.
 */
import type { UfoViews } from './ufoStudiesViews'

/** The part of the page's renderer a study uses: its device, its sky reflections and its views. */
export type UfoLabViews = Pick<UfoViews, 'renderer' | 'environment' | 'add' | 'remove' | 'compile'>

export interface UfoLabContext {
  /** Aborted when the page closes. The returned dispose function is still called. */
  readonly signal: AbortSignal
  /** The page's query, read only. Keep study state under keys starting with `u.` */
  readonly query: URLSearchParams
  /** Save a study setting to the address bar under `u.<key>`, without reloading. */
  save(key: string, value: string): void
  /** True when the lab is shown inside the game's Forge portal. */
  readonly portal: boolean
  /** The page's shared renderer, already initialised. */
  readonly views: UfoLabViews
}

export type UfoLabMount = (container: HTMLElement, ctx: UfoLabContext) => () => void

export interface UfoLabStudy {
  /** Which reserved card it fills: 'arrivals', 'behaviour', 'tractor-beam' or 'sound'. */
  readonly slot: UfoLabSlot
  readonly mount: UfoLabMount
}

export type UfoLabSlot = 'arrivals' | 'behaviour' | 'tractor-beam' | 'sound'

export const UFO_LAB_SLOTS: readonly { readonly slot: UfoLabSlot; readonly title: string; readonly owner: 'motion' | 'audio' }[] = [
  { slot: 'arrivals', title: 'Arrivals and departures', owner: 'motion' },
  { slot: 'behaviour', title: 'Behaviour', owner: 'motion' },
  { slot: 'tractor-beam', title: 'Tractor beam', owner: 'motion' },
  { slot: 'sound', title: 'Sound', owner: 'audio' },
]
