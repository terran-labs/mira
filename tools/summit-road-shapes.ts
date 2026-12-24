/**
 * Summit road shapes (#1017): what the road up each world's primary mountain looks like from
 * above, over many seeds per biome, and how many different shapes there are.
 *
 * It runs only the layout and the roads pass on a blank height grid. That is enough today because
 * the climb (massifRoads in src/world/terrain/roads.ts) lays its line from the layout alone and
 * reads the ground only for heights. The tool checks that claim: if a world's climb is not the
 * massif climb it says so and that world is left out of the count. When the climb starts to read
 * the ground, pass --full to build each world's shape pass first.
 *
 * Per biome it prints the number of hairpins, the reach of each leg in mountain radii, which hand
 * the first leg goes to, and how far the lines sit from each other once turned into the
 * mountain's own frame and mirrored onto one hand. With --out it writes one contact sheet per
 * biome (every seed north up, at one scale, and all of them overlaid) and one summary sheet.
 *
 *   npx tsx tools/summit-road-shapes.ts                         every biome, 40 seeds
 *   npx tsx tools/summit-road-shapes.ts --count 12 --only ice   fewer worlds
 *   npx tsx tools/summit-road-shapes.ts --out /tmp/shapes       also write PNG sheets there
 *   npx tsx tools/summit-road-shapes.ts --full                  build the ground first (slow)
 *
 * A report, not a check.
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { applyPlanet, PLANETS } from '../src/world/planets'
import { generateTerrain, shapePass } from '../src/world/terrain/generate'
import { roadsPass } from '../src/world/terrain/roads'
import { currentTerrainSettings } from '../src/world/terrain/settings'

const arg = (name: string) => { const i = process.argv.indexOf(name); return i < 0 ? undefined : process.argv[i + 1] }
const flag = (name: string) => process.argv.includes(name)
const count = Number(arg('--count') ?? 40)
const only = arg('--only')?.split(',')
const out = arg('--out')
const full = flag('--full')
// Seeds spread over the range a rolled world can have, the same for every biome.
const seeds = Array.from({ length: count }, (_, i) => 1 + (i * 24989 + 349433) % 999983)

interface Shape {
  seed: number
  /** World metres, relative to the mountain's centre. */
  world: [number, number][]
  /** Mountain frame, in mountain radii: along the arrival axis, and across it with the first leg positive. */
  frame: [number, number][]
  radius: number
  hairpins: number
  /** Reach of each leg across the arrival axis, mountain radii. */
  legs: number[]
  hand: 1 | -1
  lengthM: number
}

/** Turning points of the line across the arrival axis: each is one hairpin. */
function turningPoints(across: number[]): number[] {
  const tips: number[] = []
  let dir = 0, extreme = across[0]
  for (const w of across) {
    if (dir >= 0 && w > extreme) extreme = w
    if (dir <= 0 && w < extreme) extreme = w
    // A reversal counts once the line has come back a twentieth of a radius.
    if (dir >= 0 && extreme - w > 0.05 && extreme - across[0] > 0.05) { if (dir > 0 || tips.length === 0) tips.push(extreme); dir = -1; extreme = w }
    else if (dir <= 0 && w - extreme > 0.05 && across[0] - extreme > 0.05) { if (dir < 0 || tips.length === 0) tips.push(extreme); dir = 1; extreme = w }
    else if (dir === 0 && Math.abs(w - across[0]) > 0.05) dir = w > across[0] ? 1 : -1
  }
  return tips
}

function resample(line: [number, number][], n: number): [number, number][] {
  const arc = [0]
  for (let i = 1; i < line.length; i++) arc.push(arc[i - 1] + Math.hypot(line[i][0] - line[i - 1][0], line[i][1] - line[i - 1][1]))
  const total = arc[arc.length - 1]
  const result: [number, number][] = []
  let k = 0
  for (let i = 0; i < n; i++) {
    const s = total * i / (n - 1)
    while (k < arc.length - 2 && arc[k + 1] < s) k++
    const t = arc[k + 1] > arc[k] ? (s - arc[k]) / (arc[k + 1] - arc[k]) : 0
    result.push([line[k][0] + (line[k + 1][0] - line[k][0]) * t, line[k][1] + (line[k + 1][1] - line[k][1]) * t])
  }
  return result
}

function shapeOf(kind: string, seed: number): Shape | string {
  applyPlanet(kind, seed, { nameSeed: 0, fresh: true })
  const data = generateTerrain(seed, currentTerrainSettings(), { passes: full ? [shapePass, roadsPass] : [roadsPass] })
  if (!data.layout.massif && !full) return 'the climb reads the ground on this world (classic cone): run with --full'
  const main = data.roads.find(r => r.kind === 'volcano')
  if (!main) return 'no primary climb'
  const v = data.layout.volcano
  const world = main.points.map(p => [p.x - v.x, p.z - v.z] as [number, number])
  const raw = world.map(([x, z]) => [(x * v.gentleX + z * v.gentleZ) / v.radius, (-x * v.gentleZ + z * v.gentleX) / v.radius] as [number, number])
  const tips = turningPoints(raw.map(p => p[1]))
  const hand = (tips[0] ?? 1) >= 0 ? 1 : -1
  const frame = raw.map(([a, w]) => [a, w * hand] as [number, number])
  let lengthM = 0
  for (let i = 1; i < world.length; i++) lengthM += Math.hypot(world[i][0] - world[i - 1][0], world[i][1] - world[i - 1][1])
  return { seed, world, frame, radius: v.radius, hairpins: tips.length, legs: tips.map(t => Math.abs(t)), hand, lengthM }
}

const path = (line: [number, number][], sx: number, sy: number, ox: number, oy: number) =>
  line.map(([x, y], i) => `${i ? 'L' : 'M'}${(ox + x * sx).toFixed(1)} ${(oy + y * sy).toFixed(1)}`).join('')

const INK = '#1c2530', FAINT = '#c9d1d9', ROAD = '#b4451f', PAPER = '#fbfaf7'

/** One biome: every seed north up at one scale, and all of them overlaid in the mountain's frame. */
function biomeSheet(label: string, shapes: Shape[], caption: string): string {
  const cols = 8, tile = 150, rows = Math.ceil(shapes.length / cols), top = 64, side = tile * 4
  const width = cols * tile + side + 24, height = top + rows * tile + 16
  const maxR = Math.max(...shapes.map(s => s.radius))
  const reach = Math.max(...shapes.flatMap(s => s.world.map(p => Math.hypot(p[0], p[1]))), maxR)
  const scale = (tile / 2 - 10) / reach
  let body = ''
  shapes.forEach((s, i) => {
    const cx = (i % cols) * tile + tile / 2, cy = top + Math.floor(i / cols) * tile + tile / 2
    body += `<circle cx="${cx}" cy="${cy}" r="${(s.radius * scale).toFixed(1)}" fill="none" stroke="${FAINT}"/>`
    body += `<path d="${path(s.world, scale, scale, cx, cy)}" fill="none" stroke="${ROAD}" stroke-width="2" stroke-linejoin="round"/>`
    body += `<circle cx="${cx}" cy="${cy}" r="2.5" fill="${INK}"/>`
    body += `<text x="${cx - tile / 2 + 6}" y="${cy - tile / 2 + 14}" font-size="10" fill="${INK}">${s.seed}</text>`
  })
  const ox = cols * tile + 12 + side / 2, oy = top + (rows * tile) / 2
  const fs = (side / 2 - 16) / Math.max(...shapes.flatMap(s => s.frame.map(p => Math.hypot(p[0], p[1]))), 1)
  body += `<rect x="${cols * tile + 12}" y="${top}" width="${side}" height="${rows * tile}" fill="#ffffff" stroke="${FAINT}"/>`
  body += `<circle cx="${ox}" cy="${oy}" r="${fs.toFixed(1)}" fill="none" stroke="${FAINT}"/>`
  // Arrival axis up the sheet: the pad is at the bottom, the summit in the middle.
  for (const s of shapes) body += `<path d="${path(s.frame.map(([a, w]) => [w, a]), fs, fs, ox, oy)}" fill="none" stroke="${ROAD}" stroke-opacity="0.35" stroke-width="1.5"/>`
  body += `<circle cx="${ox}" cy="${oy}" r="3" fill="${INK}"/>`
  body += `<text x="${cols * tile + 20}" y="${top + 18}" font-size="12" fill="${INK}">All ${shapes.length} overlaid: turned to the arrival side, mirrored to one hand</text>`
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Helvetica, Arial, sans-serif">` +
    `<rect width="100%" height="100%" fill="${PAPER}"/>` +
    `<text x="12" y="26" font-size="20" font-weight="bold" fill="${INK}">${label}: the road up the primary mountain, ${shapes.length} seeds, from above</text>` +
    `<text x="12" y="48" font-size="13" fill="${INK}">${caption}</text>${body}</svg>`
}

/** Every biome's overlay side by side. */
function summarySheet(rows: { label: string; shapes: Shape[]; note: string }[]): string {
  const cols = 5, tile = 280, top = 56
  const width = cols * tile, height = top + Math.ceil(rows.length / cols) * (tile + 36)
  let body = ''
  rows.forEach((row, i) => {
    const cx = (i % cols) * tile + tile / 2, cy = top + Math.floor(i / cols) * (tile + 36) + tile / 2 + 30
    const fs = (tile / 2 - 14) / Math.max(...row.shapes.flatMap(s => s.frame.map(p => Math.hypot(p[0], p[1]))), 1)
    body += `<circle cx="${cx}" cy="${cy}" r="${fs.toFixed(1)}" fill="#ffffff" stroke="${FAINT}"/>`
    for (const s of row.shapes) body += `<path d="${path(s.frame.map(([a, w]) => [w, a]), fs, fs, cx, cy)}" fill="none" stroke="${ROAD}" stroke-opacity="0.3" stroke-width="1.5"/>`
    body += `<circle cx="${cx}" cy="${cy}" r="3" fill="${INK}"/>`
    body += `<text x="${cx - tile / 2 + 10}" y="${cy - tile / 2 - 12}" font-size="15" font-weight="bold" fill="${INK}">${row.label}</text>`
    body += `<text x="${cx - tile / 2 + 10}" y="${cy - tile / 2 + 4}" font-size="11" fill="${INK}">${row.note}</text>`
  })
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" font-family="Helvetica, Arial, sans-serif">` +
    `<rect width="100%" height="100%" fill="${PAPER}"/>` +
    `<text x="12" y="26" font-size="20" font-weight="bold" fill="${INK}">Summit roads by biome: ${rows[0]?.shapes.length ?? 0} seeds each, overlaid in the mountain's own frame</text>` +
    `<text x="12" y="46" font-size="13" fill="${INK}">Arrival pad at the bottom, summit at the dot, circle is the mountain's radius. Each line is one world, mirrored to one hand.</text>${body}</svg>`
}

async function main() {
  if (out) mkdirSync(out, { recursive: true })
  const table: Record<string, string | number>[] = []
  const summary: { label: string; shapes: Shape[]; note: string }[] = []
  for (const planet of PLANETS) {
    if (only && !only.includes(planet.id)) continue
    const shapes: Shape[] = []
    const skipped = new Map<string, number>()
    for (const seed of seeds) {
      const s = shapeOf(planet.id, seed)
      if (typeof s === 'string') skipped.set(s, (skipped.get(s) ?? 0) + 1)
      else shapes.push(s)
    }
    for (const [why, n] of skipped) console.log(`${planet.id}: ${n} worlds left out: ${why}`)
    if (!shapes.length) continue
    const hairpinCounts = [...new Set(shapes.map(s => s.hairpins))].sort((a, b) => a - b)
    const firstLeg = shapes.map(s => s.legs[0] ?? 0)
    // How far apart the lines are once mirrored: each against the mean line, in mountain radii.
    const lines = shapes.map(s => resample(s.frame, 96))
    const mean = lines[0].map((_, i) => [lines.reduce((t, l) => t + l[i][0], 0) / lines.length, lines.reduce((t, l) => t + l[i][1], 0) / lines.length])
    const spread = lines.map(l => Math.sqrt(l.reduce((t, p, i) => t + (p[0] - mean[i][0]) ** 2 + (p[1] - mean[i][1]) ** 2, 0) / l.length))
    const right = shapes.filter(s => s.hand > 0).length
    const row = {
      biome: planet.id,
      worlds: shapes.length,
      hairpins: hairpinCounts.join(' or '),
      legs: hairpinCounts.map(h => h + 1).join(' or '),
      'first leg reach (radii)': `${Math.min(...firstLeg).toFixed(2)} to ${Math.max(...firstLeg).toFixed(2)}`,
      'hands (one way : other)': `${right} : ${shapes.length - right}`,
      'mean offset from the average line (radii)': (spread.reduce((t, v) => t + v, 0) / spread.length).toFixed(3),
      'worst offset (radii)': Math.max(...spread).toFixed(3),
      'length (m)': `${Math.round(Math.min(...shapes.map(s => s.lengthM)))} to ${Math.round(Math.max(...shapes.map(s => s.lengthM)))}`,
    }
    table.push(row)
    const note = `${row.hairpins} hairpins on every seed, lines within ${row['worst offset (radii)']} radii of the average`
    summary.push({ label: planet.label, shapes, note })
    if (out) {
      const caption = `${row.hairpins} hairpins on every seed. Left: each world as the map shows it, north up, one scale; grey circle is the mountain. Right: the same ${shapes.length} lines laid over each other.`
      await sharp(Buffer.from(biomeSheet(planet.label, shapes, caption))).png().toFile(join(out, `summit-roads-${planet.id}.png`))
    }
  }
  console.log(`Seeds: ${seeds.join(', ')}`)
  console.table(table)
  if (out && summary.length) {
    await sharp(Buffer.from(summarySheet(summary))).png().toFile(join(out, 'summit-roads-summary.png'))
    console.log(`Sheets written to ${out}`)
  }
}

void main()
