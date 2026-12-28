import type { AbyssalFauna } from './AbyssalFauna'

/** The deep sea's animals in the world in play, for Search (#1155), which loads no renderer. */
export let activeAbyssalFauna: AbyssalFauna | null = null

export function setActiveAbyssalFauna(fauna: AbyssalFauna | null): void { activeAbyssalFauna = fauna }
