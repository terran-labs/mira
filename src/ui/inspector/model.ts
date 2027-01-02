import { formatInt, formatNumber } from '../formatNumber'
/**
 * The world inspector's data, with no DOM in it: every registered property arranged into
 * logical sections and groups, a plain-language description and the limits of each, and a
 * world written out as JSON and read back in safely.
 *
 * Nothing here knows any particular property. A property defined anywhere in the game
 * appears in the tree; one whose group is not listed below lands in the section for its
 * scope. Descriptions come from the definition when a lane has written one, then from the
 * table in descriptions.ts, and always end with the limits, which are worked out here.
 */
import { DESCRIPTIONS } from './descriptions'
import { isVehicleAvailable } from '../../vehicles/available'

/** The part of a parameter definition the inspector reads. Matches shared/params.ts. */
export interface PropertyDef {
  id: string; label: string; group: string; scope: 'world' | 'client'
  /** Set on settings that shape only the lobby (ui/lobby-scene-settings); never shown in play. */
  lobbyGroup?: string
  default: number | boolean; min?: number; max?: number; step?: number; deferred?: boolean
  /** Synced and saved, but no panel shows it (shared/params.ts). */
  hidden?: boolean
  /** The range in words, for a control whose stored numbers are not what it shows. */
  limitsText?: string
  /** Optional, written by the lane that owns the property. */
  description?: string
  /** Shown = (value - offset) * scale, or scale * power^(value - offset); see ParamDef.display. Stored and sent values never change. */
  display?: { offset: number; scale: number; power?: number; step?: number }
}
/** A stored value as the settings UI shows it. */
export function shownValue(def: Pick<PropertyDef, 'display'>, value: number): number {
  const d = def.display
  if (!d) return value
  return d.power ? d.scale * d.power ** (value - d.offset) : (value - d.offset) * d.scale
}
/** The value to store for one typed or slid in display units. */
export function storedValue(def: Pick<PropertyDef, 'display'>, shown: number): number {
  // Rounded off at the tenth place so -0.3 shown is -0.7 stored, not -0.7000000000000001.
  const d = def.display
  if (!d) return shown
  const raw = d.power ? Math.log(shown / d.scale) / Math.log(d.power) + d.offset : shown / d.scale + d.offset
  return Number.isFinite(raw) ? Number(raw.toFixed(10)) : NaN
}
/**
 * The definition as the settings UI sees it: limits and default in display units, low to
 * high. For properties without a display mapping it is the definition itself.
 */
export function shownDef<T extends PropertyDef>(def: T): T {
  if (!def.display || typeof def.default !== 'number') return def
  const sMin = def.min === undefined ? undefined : shownValue(def, def.min)
  const sMax = def.max === undefined ? undefined : shownValue(def, def.max)
  const both = sMin !== undefined && sMax !== undefined
  const lo = both ? Math.min(sMin, sMax) : sMin
  const hi = both ? Math.max(sMin, sMax) : sMax
  const step = def.display.step ?? (def.step === undefined ? undefined : Math.abs(def.step * def.display.scale))
  return { ...def, default: shownValue(def, def.default), min: lo, max: hi, step, display: undefined }
}
/**
 * One collapsible section inside a card: the groups it holds (definition groups), and any
 * single properties placed here whatever their group. With more than one group, each group is
 * a fold of its own inside the section.
 */
export interface PartSpec {
  title: string
  groups?: readonly string[]
  /** Properties pinned to the top of this section in listed order before its groups. */
  leadIds?: readonly string[]
  ids?: readonly string[]
  /** Open for a player who has never touched it. */
  open?: boolean
  /** Old names it went by, so a search for them still finds its rows. */
  aliases?: string
  /** One list of rows, with no fold per group (a short section, or one made of single rows). */
  flat?: boolean
  /** Shown names for groups inside this section; groups given the same name share one fold. */
  titles?: Readonly<Record<string, string>>
}
export interface SectionSpec {
  id: string; title: string; blurb: string; scope: 'world' | 'client'
  parts: readonly PartSpec[]
  /** Every group its parts hold, in order. */
  groups: readonly string[]
  /** Old card names, for search. */
  aliases?: string
}
const card = (spec: Omit<SectionSpec, 'groups'>): SectionSpec => ({ ...spec, groups: spec.parts.flatMap(part => part.groups ?? []) })

/**
 * The in-play sidebar's cards, top to bottom (the owner, 25 November 2026): Game, Players,
 * World, Settings, Chat. Players and Chat are built elsewhere (Shell.ts, chat/ChatCard.ts);
 * Settings' own top half is PerformancePanel.ts, which keeps the stable id 'performance'.
 * Game is what you are doing now; World holds nearly every tweakable setting; Settings is
 * this device: how the game is drawn, heard and controlled. Ids are stable: other code opens cards by them.
 */
/** The in-play card for this device (stable id 'performance'; was Performance, then Rendering). The owner, 25 November 2026. */
export const SETTINGS_TITLE = 'Settings'
export const CARD_ORDER = ['game', 'players', 'world', 'build', 'performance', 'chat'] as const
/** Card ids that no longer exist, and the card that took over each (stored open cards, deep links). */
export const RETIRED_CARDS: Readonly<Record<string, string>> = { you: 'game', vehicles: 'world', voice: 'chat' }

/** Logical sections (cards) built from the registry, in the order shown. */
export const SECTIONS: readonly SectionSpec[] = [
  card({ id: 'game', title: 'Game', blurb: '', scope: 'world', aliases: 'me', parts: [
    { title: 'Vehicle', open: true, flat: true },
    { title: 'Mode', ids: ['game.mode', 'race.auto'], open: true, flat: true },
    { title: 'Player', groups: ['Me', 'Privacy'], leadIds: ['bots.playWithMe', 'net.shareLocation'], open: true, flat: true },
    { title: 'Audio', leadIds: ['audio.muted', 'audio.musicMuted'], open: true, flat: true },
  ] }),
  card({ id: 'world', title: 'World', blurb: 'The world and everything in it. Most of it is shared with the room.', scope: 'world', aliases: 'vehicles game', parts: [
    { title: 'This world', leadIds: ['sun.timeOfDay', 'world.gravity', 'world.atmosphere'], groups: ['World'], open: true, flat: true },
    { title: 'Time and weather', groups: ['Sun', 'Sky', 'Weather'] },
    {
      title: 'Water', groups: ['Water', 'Liquid', 'Water: Sky floor', 'Water: Seafloor'],
      titles: { Water: 'Water and floating', Liquid: 'Wings in water', 'Water: Sky floor': 'Seafloor', 'Water: Seafloor': 'Seafloor' },
    },
    { title: 'Terrain', groups: ['Terrain', 'Lava', 'Arrival'] },
    {
      title: 'Players', aliases: 'vehicles characters handling paint looks',
      groups: ['Buggy', 'Jet', 'Hovercraft', 'Tank', 'Cyber', 'Omega', 'Rey', 'Vehicle', 'Launch mode', 'Zorb', 'Wheels', 'Canopy', 'Surfaces', 'Vehicle looks', 'Vehicle paint'],
      titles: { Vehicle: 'Shared handling', 'Vehicle looks': 'Paint and looks', 'Vehicle paint': 'Paint and looks' },
    },
    {
      title: 'Characters', aliases: 'NPCs wildlife fauna',
      groups: ['Chime', 'World: Animals', 'Water: Whale sharks', 'Water: Whale Sharks', 'Mars: Murmur', 'Caves'],
      titles: { 'World: Animals': 'Animals', 'Water: Whale sharks': 'Animals', 'Water: Whale Sharks': 'Animals', 'Mars: Murmur': 'Murmur', Caves: 'Glow worms' },
    },
    { title: 'Gear', groups: ['Tag beams', 'Plasma Tag', 'Gear: Yoink', 'Gear: Chaser', 'Gear: Grapple', 'Gear: Plasma Thunder', 'Gear: Impact push', 'Gear effects'], aliases: 'game', titles: { 'Gear: Yoink': 'Yoink', 'Gear: Chaser': 'Chaser', 'Gear: Grapple': 'Grapple', 'Gear: Plasma Thunder': 'Plasma Thunder', 'Gear: Impact push': 'Impact push', 'Gear effects': 'Effects' } },
    { title: 'Bots', groups: ['Bots'], aliases: 'game' },
    { title: 'Minimap', groups: ['Map'], aliases: 'map radar landmarks bases', flat: true },
    // Only room permissions belong here. Personal Build controls stay in Settings.
    { title: 'Modes and rules', groups: ['Game', 'Tag'], ids: ['build.everyone', 'build.guestShare', 'build.guestBrush', 'build.clearance'], aliases: 'game', titles: { Game: 'Hill and room' } },
  ] }),
  // Below PerformancePanel's level, Auto and fine rows, above its Diagnostics.
  card({ id: 'performance', title: SETTINGS_TITLE, blurb: '', scope: 'client', aliases: 'performance rendering me', parts: [
    { title: 'Graphics', groups: ['Graphics'] },
    { title: 'Post effects', groups: ['Post'] },
    { title: 'Light', groups: ['Light'] },
    { title: 'Interface', groups: ['Interface', 'Chat', 'Glass', 'Clear lens'], flat: true },
    {
      title: 'Minimap', aliases: 'map radar landmarks caves whale sharks deer wildlife',
      groups: ['Map navigation', 'Map places', 'Map entrances', 'Map vehicles', 'Map surface'],
      titles: { 'Map navigation': 'Navigation', 'Map places': 'Places and wildlife', 'Map entrances': 'Caves and tunnels', 'Map vehicles': 'Vehicles and games', 'Map surface': 'Surface' },
    },
    // Sound, Camera and Controls live here, in the renamed card (the owner, 25 November 2026).
    { title: 'Sound', groups: ['Audio', 'Adaptive score'] },
    { title: 'Camera', leadIds: ['camera.mode', 'camera.autoFollow'], groups: ['Camera'] },
    { title: 'Controls', groups: ['Input', 'Daydream'], flat: true },
    { title: 'Network', groups: ['Network'] },
  ] }),
]
/**
 * Shown by a custom control elsewhere, so never as a generic row too: the Players card's bot
 * count and Connection diagnostics switch (the Players card claims bots.count with its own
 * row; until it does, the count stays in World > Bots).
 */
export const SHOWN_ELSEWHERE: readonly string[] = ['hud.diagnostics']
const SHOWN_ELSEWHERE_SET = new Set(SHOWN_ELSEWHERE)

const STATIC_BY_ID = new Map<string, readonly [number, number]>()
const STATIC_BY_GROUP = new Map<string, readonly [number, number]>()
const SECTION_GROUP_RANK = SECTIONS.map(spec => {
  const m = new Map<string, number>()
  for (let i = 0; i < spec.groups.length; i++) if (!m.has(spec.groups[i])) m.set(spec.groups[i], i)
  return m
})
const WORLD_SECTION_IDX = SECTIONS.findIndex(s => s.id === 'world')
const PERF_SECTION_IDX = SECTIONS.findIndex(s => s.id === 'performance')
SECTIONS.forEach((spec, s) => spec.parts.forEach((part, p) => {
  const loc = [s, p] as const
  for (const id of part.leadIds ?? []) STATIC_BY_ID.set(id, loc)
  for (const id of part.ids ?? []) STATIC_BY_ID.set(id, loc)
  for (const group of part.groups ?? []) if (!STATIC_BY_GROUP.has(group)) STATIC_BY_GROUP.set(group, loc)
}))

/**
 * Settings that shape only the lobby (the galaxy, the Mira name, the opening and the lobby's
 * music). They belong in the lobby's Settings and never appear in a card in a world. Tagged
 * with lobbyGroup by their lanes; the id rules catch any not yet tagged.
 */
export function isLobbyOnly(def: Pick<PropertyDef, 'id'> & { lobbyGroup?: string }): boolean {
  return !!def.lobbyGroup || def.id.startsWith('lobby.') || def.id.startsWith('audio.score.lobby') || def.id === 'audio.leadLobby'
}

/**
 * Open cards stored by an earlier version: retired ids become the card that took them over,
 * anything else that is not a string is dropped, and each id appears once (the newest place).
 */
export function migrateOpenCards(saved: unknown): string[] {
  if (!Array.isArray(saved)) return []
  const ids = saved.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length < 64).map(id => RETIRED_CARDS[id] ?? id)
  return ids.filter((id, i) => ids.lastIndexOf(id) === i)
}

export interface GroupNode { name: string; properties: PropertyDef[] }
export interface PartNode { title: string; open: boolean; aliases: string; flat: boolean; titles: Readonly<Record<string, string>>; groups: GroupNode[]; count: number }
export interface SectionNode extends Omit<SectionSpec, 'parts'> { groups: readonly string[]; tree: GroupNode[]; parts: PartNode[]; count: number }

/**
 * Arrange definitions into cards, sections and groups. Order within a group is definition
 * order. A property listed by id goes there; otherwise its group decides; a group nobody
 * listed becomes a section of its own at the end of World (shared) or Settings (yours only).
 * Lobby-only settings are left out: this tree is the in-play sidebar's.
 */
export function buildTree(defs: readonly PropertyDef[]): SectionNode[] {
  const sections = SECTIONS.map(spec => ({ ...spec, tree: [] as GroupNode[], parts: spec.parts.map(part => ({ title: part.title, open: !!part.open, aliases: part.aliases ?? '', flat: !!part.flat, titles: part.titles ?? {}, groups: [] as GroupNode[], count: 0 })), count: 0 }))
  const tankAvailable = isVehicleAvailable('tank')
  for (let di = 0; di < defs.length; di++) {
    const def = defs[di]
    if (isLobbyOnly(def) || SHOWN_ELSEWHERE_SET.has(def.id)) continue
    // A hidden vehicle's handling is hidden with it (src/vehicles/available.ts).
    if (def.group === 'Tank' && !tankAvailable) continue
    let at = STATIC_BY_ID.get(def.id) ?? STATIC_BY_GROUP.get(def.group)
    let sIdx: number, pIdx: number
    if (at) {
      sIdx = at[0]; pIdx = at[1]
    } else {
      sIdx = def.scope === 'world' ? WORLD_SECTION_IDX : PERF_SECTION_IDX
      const parts = sections[sIdx].parts
      pIdx = -1
      for (let i = 0; i < parts.length; i++) if (parts[i].title === def.group) { pIdx = i; break }
      if (pIdx < 0) pIdx = parts.push({ title: def.group, open: false, aliases: '', flat: false, titles: {}, groups: [], count: 0 }) - 1
    }
    const section = sections[sIdx], part = section.parts[pIdx]
    let group: GroupNode | undefined
    for (let i = 0; i < part.groups.length; i++) if (part.groups[i].name === def.group) { group = part.groups[i]; break }
    if (!group) { group = { name: def.group, properties: [] }; part.groups.push(group) }
    group.properties.push(def); part.count++; section.count++
  }
  for (let si = 0; si < sections.length; si++) {
    const section = sections[si]
    // Lead-pinned groups first in leadIds order, then listed groups, then unlisted groups.
    const spec = SECTIONS[si]
    const rankMap = SECTION_GROUP_RANK[si]
    const fallbackRank = section.groups.length
    for (let pi = 0; pi < section.parts.length; pi++) {
      const part = section.parts[pi]
      const lead = spec?.parts[pi]?.leadIds
      const rankOf = (id: string) => {
        const rank = lead?.indexOf(id) ?? -1
        return rank < 0 ? Infinity : rank
      }
      if (lead?.length) for (const group of part.groups) {
        group.properties.sort((a, b) => Math.min(lead.length, rankOf(a.id)) - Math.min(lead.length, rankOf(b.id)))
      }
      if (part.groups.length <= 1) continue
      const leadRank = (g: GroupNode) => {
        if (!lead?.length) return Infinity
        let best = Infinity
        for (const def of g.properties) best = Math.min(best, rankOf(def.id))
        return best
      }
      part.groups.sort((a, b) => {
        const la = leadRank(a), lb = leadRank(b)
        if (la !== lb) return la - lb
        return (rankMap.get(a.name) ?? fallbackRank) - (rankMap.get(b.name) ?? fallbackRank)
      })
    }
    // Vehicle and name controls are built outside the registry.
    section.parts = section.parts.filter(part => part.count > 0 || section.id === 'game' && (part.title === 'Vehicle' || part.title === 'Player'))
    const tree: GroupNode[] = []
    for (let pi = 0; pi < section.parts.length; pi++) {
      const groups = section.parts[pi].groups
      for (let gi = 0; gi < groups.length; gi++) tree.push(groups[gi])
    }
    section.tree = tree
  }
  return sections.filter(section => section.count > 0 || section.id === 'game')
}

/** Boolean params whose UI switch is inverted: `false` (audible) displays as checked/`on`, `true` (silenced) as unchecked/`muted` (#1353). */
export const INVERTED_SWITCH_IDS: ReadonlySet<string> = new Set(['audio.muted', 'audio.musicMuted'])

/** Map a stored boolean value to its rendered switch checked state and status word. */
export function switchDisplayState(id: string, stored: boolean): { checked: boolean; word: 'on' | 'off' | 'muted' } {
  if (INVERTED_SWITCH_IDS.has(id)) {
    const on = !stored
    return { checked: on, word: on ? 'on' : 'muted' }
  }
  return { checked: stored, word: stored ? 'on' : 'off' }
}

/** A number as a person would read it: no trailing noise, small values kept precise. */
export function show(value: number | boolean, def?: Pick<PropertyDef, 'step'>): string {
  if (typeof value === 'boolean') return value ? 'on' : 'off'
  if (!Number.isFinite(value)) return 'Unavailable'
  const step = def?.step ?? 0
  const places = step >= 1 || Number.isInteger(value) && step === 0 ? 0 : Math.min(6, Math.max(1, Math.ceil(-Math.log10(step || Math.max(1e-6, Math.abs(value) / 1000)))))
  return formatNumber(value, 0, places)
}
/** What the property is for, in a sentence, or an empty string if nobody has written one. */
export function describe(def: PropertyDef): string { return def.description ?? DESCRIPTIONS[def.id] ?? '' }
/** The guardrails in plain words: range, default, and who it affects. */
export function limits(def: PropertyDef): string {
  if (def.display) def = shownDef(def)
  const parts: string[] = []
  const inverted = INVERTED_SWITCH_IDS.has(def.id)
  if (def.limitsText) parts.push(def.limitsText)
  else if (typeof def.default === 'number' && def.min !== undefined && def.max !== undefined) parts.push(`${show(Math.min(def.min, def.max), def)} to ${show(Math.max(def.min, def.max), def)}`)
  else if (typeof def.default === 'boolean') parts.push(inverted ? 'on or muted' : 'on or off')
  if (!def.limitsText) parts.push(`default ${typeof def.default === 'boolean' && inverted ? switchDisplayState(def.id, def.default).word : show(def.default, def)}`)
  parts.push(def.scope === 'world' ? 'shared with everyone in the room' : 'yours only')
  if (def.deferred) parts.push('applies when you let go')
  return parts.join(' · ')
}
/** Where a value sits between its limits, 0 to 1, for the guard bar. Null without limits. */
export function fraction(def: PropertyDef, value: number | boolean): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || def.min === undefined || def.max === undefined || def.max === def.min) return null
  const v = def.display ? shownValue(def, value) : value
  const a = def.display ? shownValue(def, def.min) : def.min
  const b = def.display ? shownValue(def, def.max) : def.max
  if (!Number.isFinite(v) || !Number.isFinite(a) || !Number.isFinite(b) || a === b) return null
  const lo = Math.min(a, b), hi = Math.max(a, b)
  return Math.min(1, Math.max(0, (v - lo) / (hi - lo)))
}

// ---------------------------------------------------------------------------------------
// A world as JSON
// ---------------------------------------------------------------------------------------

export interface WorldJson {
  /** Says what this is, so a paste of something else is refused politely. */
  mira: 'world' | 'section'
  version: 1
  /** For a section copy: which one. */
  section?: string
  /** Property id to value. A world holds every shared property; a section holds its own. */
  values: Record<string, number | boolean>
}
/** Write out a world: every shared property, so the JSON stands alone. */
export function exportWorld(defs: readonly PropertyDef[], valueOf: (id: string) => number | boolean | undefined): WorldJson {
  const values: Record<string, number | boolean> = {}
  for (const def of defs) { const value = valueOf(def.id); if (def.scope === 'world' && value !== undefined) values[def.id] = value }
  return { mira: 'world', version: 1, values }
}
/** Write out one section, shared or personal. */
export function exportSection(section: SectionNode, valueOf: (id: string) => number | boolean | undefined): WorldJson {
  const values: Record<string, number | boolean> = {}
  for (const group of section.tree) for (const def of group.properties) { const value = valueOf(def.id); if (value !== undefined) values[def.id] = value }
  return { mira: 'section', version: 1, section: section.id, values }
}
/** Write out an explicit list of settings as a section JSON block. */
export function exportDefs(section: string, defs: readonly PropertyDef[], valueOf: (id: string) => number | boolean | undefined): WorldJson {
  const values: Record<string, number | boolean> = {}
  for (const def of defs) { const value = valueOf(def.id); if (value !== undefined) values[def.id] = value }
  return { mira: 'section', version: 1, section, values }
}
export interface PasteEntry { id: string; value: number | boolean; adjusted: boolean }
export type PasteResult =
  | { ok: true; kind: 'world' | 'section'; entries: PasteEntry[]; skipped: { id: string; why: string }[] }
  | { ok: false; why: string }

/**
 * Read pasted text. Never trusts it: only known properties are accepted, each value must be
 * the right kind, numbers are pulled inside their limits (and reported as adjusted), and a
 * pasted world may only carry shared properties, so it can never change someone's own
 * camera, sound or graphics. `personal` allows personal properties, for a section the
 * player copied from their own "Me" card.
 */
export function parseWorld(text: string, defs: readonly PropertyDef[], options: { personal?: boolean } = {}): PasteResult {
  let data: unknown
  try { data = JSON.parse(text) } catch { return { ok: false, why: 'That is not JSON.' } }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, why: 'That JSON is not a world.' }
  const record = data as Record<string, unknown>
  // Copies made before the rename to Mira carry the old tag; they still paste. rename-keep
  const tag = record.mira ?? record.syn3h // rename-keep
  const kind = tag === 'section' || (tag === undefined && options.personal) ? 'section' : 'world'
  // Accept the wrapped form and a bare { id: value } object.
  const values = record.values && typeof record.values === 'object' && !Array.isArray(record.values) ? record.values as Record<string, unknown> : tag === undefined ? record : null
  if (!values) return { ok: false, why: 'That JSON has no values in it.' }
  const byId = new Map(defs.map(def => [def.id, def]))
  const entries: PasteEntry[] = [], skipped: { id: string; why: string }[] = []
  const ids = Object.keys(values)
  if (ids.length > 2000) return { ok: false, why: 'That JSON is too large to be a world.' }
  for (const id of ids) {
    const def = byId.get(id), raw = values[id]
    if (!def) { skipped.push({ id, why: 'not a property of this game' }); continue }
    if (def.scope === 'client' && !(options.personal && kind === 'section')) { skipped.push({ id, why: 'personal settings are not pasted' }); continue }
    if (typeof def.default === 'boolean') {
      if (typeof raw !== 'boolean') { skipped.push({ id, why: 'needs on or off' }); continue }
      entries.push({ id, value: raw, adjusted: false }); continue
    }
    if (typeof raw !== 'number' || !Number.isFinite(raw)) { skipped.push({ id, why: 'needs a number' }); continue }
    let value = raw
    if (def.min !== undefined && def.max !== undefined) value = Math.min(Math.max(def.min, def.max), Math.max(Math.min(def.min, def.max), value))
    entries.push({ id, value, adjusted: value !== raw })
  }
  if (!entries.length) return { ok: false, why: skipped.length ? 'Nothing in that JSON can be pasted here.' : 'That JSON is empty.' }
  return { ok: true, kind, entries, skipped }
}
/** One line saying what a paste did. */
export function pasteSummary(result: Extract<PasteResult, { ok: true }>): string {
  const adjusted = result.entries.filter(entry => entry.adjusted).length
  return [`${formatInt(result.entries.length)} ${result.entries.length === 1 ? 'property' : 'properties'} pasted`, adjusted ? `${formatInt(adjusted)} pulled inside limits` : '', result.skipped.length ? `${formatInt(result.skipped.length)} left out` : ''].filter(Boolean).join(', ') + '.'
}
