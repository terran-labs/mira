/**
 * World link versions (#827). A share link (`alpine.894493~terrain.alpineRevision=2`) names only the
 * settings that differ from what a fresh world of its biome would have. A row here says that a setting
 * came later, so links written before it open with the value worlds had then.
 *
 * Better terrain gets no row. The owner, 24 December 2026 (#819): "In cases where we're improving the
 * terrain with things that are just better in every way, like this, saving a world should take you to
 * that world with the improved terrain. If you want to play things exactly as they were, that's what
 * the previous version system is for."
 *
 * When a change is better in every way: give it no setting at all, or make the improved value the
 * setting's registry default. Then every world that says nothing about it gets it: new worlds, old
 * links and old saves. No row, no legacy value, no code that keeps or rebuilds the old ground.
 *
 * When a row is still right: the change is a matter of taste, so both worlds are worth having, or it
 * would wreck something a player made or chose. Append one row in the merge that stages the branch for
 * a train, with the trunk's highest number plus one. Never edit or remove a row once it has shipped:
 * links in the wild carry its number.
 *
 * How a row works: links written now carry a one-character marker, `v=N` (N the newest version, below),
 * and the reader gives a link every row up to its version at the row's fresh value and every later row
 * at `legacy`. A link with no marker is version 0. Settings a link names outright always win.
 *
 * Version 0 includes the eroded Alpine ranges (terrain.alpineGeomorph 1, #807): the owner, 23 December
 * 2026 (#827), "Open the new eroded ranges". A sparse save from before #807 still opens without them,
 * because the setting's registry default is 0.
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

/** Every versioned world setting, oldest first. */
export const LINK_VERSIONS: readonly LinkVersionRow[] = [
  { version: ALPINE_RIVER_BANKS_VERSION, id: 'terrain.alpineRiverBanks', value: 1, legacy: 0, recipes: ['alpine'], sierra: true },
  { version: 2, id: 'terrain.yetiCavern', value: 1, legacy: 0, recipes: ['ice'] },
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

/**
 * What is wrong with a row as the room server would meet it (#1036), given the room's own registry
 * lookup and its validation: nothing when the room declares the setting as a world setting and
 * stores both the fresh and the legacy value exactly. A row whose setting is declared only in a
 * module the room never imports, or whose fresh value lies outside the declared range, would be
 * dropped or changed by the room while every client builds from it.
 */
export function linkRowProblems(
  row: LinkVersionRow,
  lookup: (id: string) => { scope?: string } | undefined,
  store: (id: string, value: number) => unknown,
): string[] {
  const def = lookup(row.id)
  if (!def) return [`${row.id}: the room does not declare this setting`]
  if (def.scope !== 'world') return [`${row.id}: not a world setting, so the room never shares it`]
  const problems: string[] = []
  for (const [name, value] of [['value', row.value], ['legacy', row.legacy]] as const) {
    const stored = store(row.id, value)
    if (stored !== value) problems.push(`${row.id}: the room stores ${name} ${value} as ${String(stored)}`)
  }
  return problems
}

/** Read a link's version marker value; 0 when absent or malformed. */
export function parseLinkVersion(raw: string): number {
  const n = Number(raw.trim())
  return Number.isInteger(n) && n >= 0 && n <= 9999 ? n : 0
}
