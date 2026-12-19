/**
 * Land animals (issue #762): how much of them this screen draws. Client-scoped: where an
 * animal is and what it does never depends on these, so every player still sees the same
 * animal in the same place; only whether this screen draws it, and how finely.
 *
 * No renderer imports here.
 */
import { defineParam } from './params'

const C = { group: 'World: Animals', scope: 'client' as const }

/** Scales every animal's draw distance (set by the quality level, `PRESET_TABLE`). 0 draws none. */
export const faunaRange = defineParam<number>({
  ...C, id: 'fauna.range', label: 'Animal draw distance (scale)', default: 1, min: 0, max: 1.5, step: 0.05,
})
/** Close-range extras such as the shade under each planted hoof. 0 off, 1 on (set by the quality level). */
export const faunaDetail = defineParam<number>({
  ...C, id: 'fauna.detail', label: 'Animal close detail', default: 1, min: 0, max: 1, step: 1,
})
