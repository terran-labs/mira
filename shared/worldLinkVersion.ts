/**
 * World link versions (#827). A share link (`alpine.894493~terrain.alpineRevision=2`) names only the
 * settings that differ from what a fresh world of its biome would have. So when a new world setting
 * starts life switched on for fresh worlds (a stamp, like Alpine's ALPINE_SIERRA_SETTINGS), every
 * link written before it would silently pick it up, and open on different ground.
 *
 * Each such setting is one row here, with the link version it arrived in. Links written now carry a
 * one-character marker, `v=N` (N the newest version, below), and the reader gives a link every row up
 * to its version at the row's fresh value and every later row at the value worlds had before it
 * (`legacy`). A link with no marker is version 0: it opens exactly the ground it opened on
 * v26.12.2307. Settings a link names outright always win.
 *
 * Version 0 includes the eroded Alpine ranges (terrain.alpineGeomorph 1, #807). A compact Alpine link
 * written before #807 shipped cannot be told from one written after it, and the owner decided on
 * 23 December 2026 (#827): "Open the new eroded ranges". So an unmarked Alpine link opens them, and
 * alpineGeomorph has no row here. Saved worlds are a different case and keep their own ground.
 *
 * Adding a feature: append one row with the next version number at the time the branch merges
 * (two branches that both took the same number must renumber the second to merge). Never edit or
 * remove a row once it has shipped: links in the wild carry its number.
 *
 * Marker cost: `,v=1` is 4 bytes in the link and `%2Cv%3D1` 8 bytes in an invite URL. Written only
 * when a row applies to the link's biome, so links are unchanged until a feature uses it.
 */

export interface LinkVersionRow {
  /** The link version this setting arrived in (1 and up). */
  version: number
  /** The world setting's id. */
  id: string
  /** Its value on a fresh world from this version on. */
  value: number
  /** Its value on worlds made before (usually the registry default). */
  legacy: number
  /** Biomes (recipe ids) it applies to; absent for every biome. */
  recipes?: readonly string[]
  /** Only Alpine worlds opened through the compact Sierra preset (terrain.alpineRevision=1 or 2). */
  sierra?: boolean
}

/** The link marker's key. Not a world setting, so readers before #827 skip it. */
export const LINK_VERSION_KEY = 'v'

/** The version the new Alpine river banks (#816) ship in. Assigned at acceptance, in shipping order. */
export const ALPINE_RIVER_BANKS_VERSION = 1

/**
 * The spring caves' link version (#819). The Alpine lane's numbers, assigned once (23 December 2026):
 * 1 river banks (#816), 2 shelves, ledges and fissures (#820), 3 spring caves (#819). A number ships
 * only with or after every lower one; a feature that would ship ahead of a lower number is renumbered
 * on that train, before any link carries it.
 */
export const SPRING_CAVES_LINK_VERSION = 3

/** Every versioned world setting, oldest first. */
export const LINK_VERSIONS: readonly LinkVersionRow[] = [
  { version: ALPINE_RIVER_BANKS_VERSION, id: 'terrain.alpineRiverBanks', value: 1, legacy: 0, recipes: ['alpine'], sierra: true },
  // #819: spring cave mouths cut as real openings, every biome with springs.
  { version: SPRING_CAVES_LINK_VERSION, id: 'terrain.springRevision', value: 1, legacy: 0 },
]

/** The newest link version (0 while no row exists). */
export function currentLinkVersion(rows: readonly LinkVersionRow[] = LINK_VERSIONS): number {
  let v = 0
  for (const row of rows) if (row.version > v) v = row.version
  return v
}

/** Rows that apply to a link of `recipe`, given whether it opens through the Sierra preset. */
export function linkRowsFor(recipe: string, sierra: boolean, rows: readonly LinkVersionRow[] = LINK_VERSIONS): LinkVersionRow[] {
  return rows.filter(row => (!row.recipes || row.recipes.includes(recipe)) && (!row.sierra || sierra))
}

/** The versioned settings a link of `version` opens with: fresh values up to it, legacy values after. */
export function linkVersionValues(recipe: string, sierra: boolean, version: number, rows: readonly LinkVersionRow[] = LINK_VERSIONS): Record<string, number> {
  const out: Record<string, number> = {}
  for (const row of linkRowsFor(recipe, sierra, rows)) out[row.id] = version >= row.version ? row.value : row.legacy
  return out
}

/**
 * The link version to write for a world (#827): the newest version, among those where a row that
 * applies to its biome changes (and 0), whose values the world has. So an old Ice world writes no
 * marker even when Alpine has a newer row, and a fresh one writes its own row's version. Null when
 * no version matches: the link then names the current version and the settings that differ.
 */
export function matchingLinkVersion(recipe: string, sierra: boolean, value: (id: string) => unknown, rows: readonly LinkVersionRow[] = LINK_VERSIONS): number | null {
  const applicable = linkRowsFor(recipe, sierra, rows)
  const candidates = [...new Set([0, ...applicable.map(row => row.version)])].sort((a, b) => b - a)
  for (const v of candidates) if (applicable.every(row => value(row.id) === (v >= row.version ? row.value : row.legacy))) return v
  return null
}

/** Read a link's version marker value; 0 when absent or malformed. */
export function parseLinkVersion(raw: string): number {
  const n = Number(raw.trim())
  return Number.isInteger(n) && n >= 0 && n <= 9999 ? n : 0
}
