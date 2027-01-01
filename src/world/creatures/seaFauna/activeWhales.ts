import type { GreatWhales } from './whales'

/** The minimap reads the live watch without loading the sea models. */
let active: GreatWhales | null = null

export function activeTropicWhales() { return active }

export function setActiveTropicWhales(family: GreatWhales | null) { active = family }
