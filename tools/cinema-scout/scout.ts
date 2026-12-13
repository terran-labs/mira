/**
 * Computed location scout (issue 619, item 3).
 *
 *   npx tsx tools/cinema-scout/scout.ts <query> --world alpine --seed 7 [--hour 12.5] [--top 5]
 *        [--json out.json] [--map out.png] [--param world.spaceBases=0] [--<option> value]
 *   npx tsx tools/cinema-scout/scout.ts list
 *
 * Queries: shelf, rise, ramp, meadow, mushroom (see queries.ts). Options are passed to the query
 * (--speed 24, --runout 40, --width 6, --minDepth 3, --maxDepth 6, --clear 300, --allowStructures 1).
 * Prints a short table; --json writes every candidate with its reasons; --map writes a top-down
 * 8-bit PNG of the world with the candidates marked (rank 1 red, the rest yellow, cameras white).
 */
import { writeFileSync } from 'node:fs'
import { loadWorld } from './world'
import { QUERIES, type Candidate } from './queries'
import { renderMap } from './map'

export function parseArgs(argv: string[]) {
  const pos: string[] = [], opt: Record<string, string | string[]> = {}
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a.startsWith('--')) {
      const k = a.slice(2), v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : '1'
      if (k === 'param') opt.param = [...(opt.param as string[] ?? []), v]
      else opt[k] = v
    } else pos.push(a)
  }
  return { pos, opt }
}

export function worldParams(list: string[] | undefined): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {}
  for (const kv of list ?? []) {
    const [k, v] = kv.split('=')
    out[k] = v === 'true' ? true : v === 'false' ? false : Number.isFinite(Number(v)) ? Number(v) : v
  }
  return out
}

export function table(rows: Candidate[]): string {
  const head = 'rank  score   x        z        bearing  camera (x, y, z)            hour  tod     why'
  return [head, ...rows.map(c => [
    String(c.rank).padEnd(5), c.score.toFixed(1).padStart(6), String(c.place.x).padStart(8), String(c.place.z).padStart(8),
    `${Math.round(c.bearingDeg)}`.padStart(8), `(${c.camera.position.join(', ')})`.padEnd(28), String(c.hour).padStart(5), String(c.timeOfDay).padStart(6),
    '  ' + c.why[0],
  ].join(' '))].join('\n')
}

async function main() {
  const { pos, opt } = parseArgs(process.argv.slice(2))
  const q = pos[0]
  if (!q || q === 'list' || !QUERIES[q]) {
    for (const [k, v] of Object.entries(QUERIES)) console.log(`${k.padEnd(9)} ${v.about}`)
    if (q && q !== 'list') process.exitCode = 1
    return
  }
  const kind = String(opt.world ?? 'alpine'), seed = Number(opt.seed ?? 7)
  const t0 = Date.now()
  const channel = opt.channel === 'beta' ? 'beta' as const : 'production' as const
  const w = loadWorld({ kind, seed, channel, params: worldParams(opt.param as string[] | undefined) })
  const o: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(opt)) if (!['world', 'seed', 'json', 'map', 'param', 'channel'].includes(k)) o[k] = Number.isFinite(Number(v)) ? Number(v) : v
  if (typeof o.speeds === 'string') o.speeds = (o.speeds as string).split(',').map(Number)
  const rows = QUERIES[q].run(w, o)
  console.log(`${q} on ${kind} seed ${seed}: ${rows.length} candidates in ${((Date.now() - t0) / 1000).toFixed(1)} s`)
  console.log(table(rows))
  if (opt.json) writeFileSync(String(opt.json), JSON.stringify({ query: q, world: { kind, seed, channel, params: worldParams(opt.param as string[] | undefined) }, options: o, candidates: rows }, null, 2))
  if (opt.map) await renderMap(w, rows, String(opt.map))
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(e => { console.error(e); process.exit(1) })
