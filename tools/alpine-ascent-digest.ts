/**
 * A digest of the Alpine ascent (#1009), to show that a change to the roads pass moved none of
 * its joins. Run it on the tip before and the tip after and compare the lines: the file imports
 * nothing the summit work added, so it can be copied onto an older tip as it is.
 *
 * The ascent pass runs on one world only: the authored seed 373048 with terrain.alpineAscent 1
 * and terrain.alpineRelief under 3 (alpineAscentActive, alpineValley.ts), which is what the lab's
 * ascent playtest sets (src/dev/theLab/alpine/entry.ts). A lobby Alpine world is stamped with
 * relief 4 and has no ascent, so on any other seed every line reads "ascent none". That world
 * is the default here:
 *
 *   npx tsx tools/alpine-ascent-digest.ts                classic roads
 *   npx tsx tools/alpine-ascent-digest.ts --arrive       roads that arrive
 *   npx tsx tools/alpine-ascent-digest.ts --arrive --seeds 4,7 --set=terrain.alpineGeomorph:2
 *                                                        other worlds and settings (the two
 *                                                        ascent settings are always applied
 *                                                        first, and --set can override them)
 *
 * One line a world: a hash of everything in data.alpineAscent (numbers to the millimetre, so a
 * join that moves shows and float dust does not), then the parts a person can read: the crest,
 * the lookout, each branch's turnaround, and how many roads of each kind the world has. `ascent`
 * is the hash to compare. `heights` is a hash of the whole ground, which the summit place is
 * meant to change near the summit, so it is there to be read and not to match.
 */
import { params } from '../shared/params'
import { applyPlanet } from '../src/world/planets'
import { generateTerrain, terrainChecksum } from '../src/world/terrain/generate'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const seeds = (arg('--seeds')?.split(',').map(Number).filter(Number.isFinite)) ?? [373048]
const sets = (process.argv.find(a => a.startsWith('--set='))?.slice(6) ?? '').split(',').filter(Boolean)
  .map(kv => { const [id, v] = kv.split(':'); return [id, Number(v)] as const })
const arrive = process.argv.includes('--arrive')

/** Everything in a value as text, numbers to the millimetre, arrays of numbers folded to a sum. */
function flat(value: unknown, depth = 0): string {
  if (typeof value === 'number') return Number.isFinite(value) ? (Math.round(value * 1000) / 1000).toString() : String(value)
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'string') return String(value)
  if (ArrayBuffer.isView(value)) {
    const a = value as unknown as ArrayLike<number>
    let sum = 0
    for (let i = 0; i < a.length; i++) sum += Math.round(a[i] * 1000) * ((i % 251) + 1)
    return `[${a.length}:${sum}]`
  }
  if (depth > 12 || typeof value === 'function') return '?'
  if (Array.isArray(value)) return `[${value.map(v => flat(v, depth + 1)).join(',')}]`
  return `{${Object.keys(value as object).sort().map(k => `${k}:${flat((value as Record<string, unknown>)[k], depth + 1)}`).join(',')}}`
}
function hash(text: string): string {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return (h >>> 0).toString(16).padStart(8, '0')
}
const at = (p: { x: number; z: number } | undefined | null) => p ? `${Math.round(p.x)},${Math.round(p.z)}` : 'none'

console.log(`alpine, ${arrive ? 'roads that arrive' : 'classic roads'}${sets.length ? ', ' + sets.map(([id, v]) => `${id} ${v}`).join(', ') : ''}`)
for (const seed of seeds) {
  applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
  // What the ascent playtest sets on top of a fresh Alpine world.
  params.set('terrain.alpineAscent', 1)
  params.set('terrain.alpineRelief', 2)
  params.set('terrain.treeCover', 0.7)
  for (const [id, value] of sets) params.set(id, value)
  const data = generateTerrain(seed, { ...currentTerrainSettings(), ...(arrive && { roadArrivals: 1 }) })
  const ascent = data.alpineAscent
  const kinds = new Map<string, number>()
  for (const road of data.roads) {
    const key = `${road.kind}${road.surface ? ' ' + road.surface : ''}`
    kinds.set(key, (kinds.get(key) ?? 0) + 1)
  }
  // The ascent's own roads, as laid: where each starts and ends and how many points it has.
  const granite = data.roads.filter(r => r.surface === 'granite' && r.kind !== 'volcano')
    .map(r => `${r.kind} ${r.points.length}pt ${at(r.points[0])} to ${at(r.points[r.points.length - 1])}`)
  console.log(`seed ${seed}: ascent ${ascent ? hash(flat(ascent)) : 'none'}` +
    (ascent ? `, crest ${at(ascent.crest)}, lookout ${at(ascent.lookout)}, branches ${ascent.branches.map(b => at(b.turnaround)).join(' ')}` : '') +
    `, granite roads [${granite.join('; ')}], roads ${[...kinds].sort().map(([k, n]) => `${k} ${n}`).join(', ')}, heights ${(terrainChecksum(data) >>> 0).toString(16)}`)
}
