import type { RecipeId } from '../../../shared/recipes'

// The marks alone: biome-glyphs.css comes in with the cards that show them. The world arch cuts them into its stone from a file of its
// own (#993), and a stylesheet imported here would move ahead of the lobby's others in the built game.
const GLYPHS = {
  // Fire: a flame enclosing an ember.
  volcanic: '<path d="M13 2.7c1 4.5-2.5 5.7-2.5 8.3-1.6-.5-2.6-1.8-2.9-3.4C5.4 10.1 4 12.5 4 15a8 8 0 0 0 16 0c0-3.6-2.9-7.1-7-12.3Z"/><path d="M12.5 13.2c.5 2 3 2.8 3 5a3.5 3.5 0 0 1-7 0c0-1.6 1.2-2.9 4-5Z"/>',
  // Desert: wind-shaped dunes with a low sun.
  desert: '<circle cx="17.5" cy="6.5" r="2.5"/><path d="M2.5 16c2.8-3.4 5.4-5 8-5 4.2 0 6.5 6.1 11 6.1M2.5 20c3.4-2 6.6-2.8 9.7-2.8 3.3 0 5.7 1.8 9.3 1.8M6.2 14.2c2.1-.1 3.6.5 5.5 2.8"/>',
  // Alpine: a snow-capped summit and its shoulder.
  alpine: '<path d="m2.5 19.5 8.2-15 5.7 10.1 2.1-3.4 3 8.3H2.5Z"/><path d="m7.8 10 2.9 2.1 3-2.1m2.7 4.6 2.7 4.9"/>',
  // Tropic: a leaning palm on a strip of shoreline.
  archipelago: '<path d="M9 16.5c.8-3.7 2.3-6.7 4-9.4m0 0c-2-3.2-4.8-3.4-7-1.8m7 1.8c-.1-3 2.1-4.5 4.2-4.3M13 7.1c3.4-1.3 6.2.5 7.2 2.6M13 7.1c-3.7-.9-6.4.3-7.5 2.9M3 17.4c3.1-1.4 6.4-1.4 9.3 0 2.7 1.3 5.6 1.2 8.7-.2M4.5 21c2.4-1.1 5-1.1 7.4 0 2.5 1 5 1 7.6 0"/>',
  // Glacial: crevasses through a low shelf of jagged ice.
  ice: '<path d="M3 19v-7l4-4 3 4.1L13.5 6l3.8 5.4 2.2-2.2L22 13v6H3Z"/><path d="m10 12.1-1.3 3.2 1.6 1.2L9.5 19m7.8-7.6L15 14.9l1.5 1.5-.9 2.6M5.3 5.9V2.7M3.7 4.3h3.2"/>',
  // Obsidian: sharp, planar glass faces.
  obsidian: '<path d="m11.4 2.6 7.4 3.5 2.5 8.2-8.2 7.1-8.8-3-1.5-7.6 8.6-8.2Z"/><path d="m11.4 2.6 1.7 18.8m5.7-15.3-6.6 5.4-9.4-.7m9.4.7 9.1 2.8M4.3 18.4l7.9-6.9"/>',
  // Badlands: a layered mesa and its lower shelf.
  badlands: '<path d="M2.5 20h19l-2.3-3.7-3.2-1.6-2.4-6.8H7.2l-1.1 5.2-2.4 2.8L2.5 20Z"/><path d="M6.6 11.4h8.2M5 14.8h11.2m-12.5 2.8H20"/>',
  // Moon: a cratered crescent.
  moon: '<path d="M14.8 3.2a9 9 0 1 0 6.1 13.3A8.2 8.2 0 0 1 14.8 3.2Z"/><circle cx="7.9" cy="12.2" r="1.65"/><path d="M11 17.7h.1"/>',
  // Mire: reed heads rising above shallow water.
  swamp: '<path d="M7 16V6.3m5 9.6V3m5 13V7.5m-9.9 7L4 11.4m8.1 2.4 3.3-3.1M3 18c1.5-.8 3-.8 4.5 0s3 .8 4.5 0 3-.8 4.5 0 3 .8 4.5 0M6 21h12"/><path d="M7 5v2.4m5-4.6v3m5 .8v2.5" stroke-width="2.8"/>',
  // Mars: a round rocky disc with an impact basin and canyon.
  ares: '<circle cx="12" cy="12" r="8.8"/><ellipse cx="9.3" cy="9.4" rx="2.5" ry="1.6" transform="rotate(-24 9.3 9.4)"/><path d="m5.6 15.2 3.6 1.2 3.7-3.3 2.7 1.1 2.7-2.8m-3.1 7.4h.1"/>',
} satisfies Record<RecipeId, string>

/** Decorative trusted markup. Use alongside the visible biome or destination name. */
export function biomeGlyph(recipe: RecipeId): string {
  return `<svg class="biome-glyph" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${GLYPHS[recipe]}</svg>`
}
