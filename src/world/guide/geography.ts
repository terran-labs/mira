/**
 * A world's named geography (#1155): its summits, ranges, lakes, islands and waterfalls, read off
 * the plan that shaped the ground. Each has a name built from the world's seed and where it
 * stands, so every player in a room reads the same one and nothing is sent.
 *
 * Pure: no renderer and no DOM.
 */
import { hash2 } from '../terrain/noise'
import { generatedWorldName } from '../worldName'
import { wrapDelta } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'
import { centralLandformFor, resolveBiomeContext, riverDropExposure } from '../biomeCanon'

export type GeographyKind = 'range' | 'summit' | 'volcano' | 'peak' | 'mesa' | 'crater' | 'lake' | 'lava-lake' | 'isle' | 'waterfall' | 'lavafall' | 'icefall'

export interface GeographyPlace {
  kind: GeographyKind
  name: string
  x: number
  /** The ground there, or the surface of a lake. */
  y: number
  z: number
  /** Metres from the middle that still count as being there. */
  radius: number
}

export interface GeographyWorld {
  data: Pick<TerrainData, 'seed' | 'size' | 'settings' | 'layout' | 'lava' | 'inlandLakes'>
  heightAt(x: number, z: number): number
  /** The sea's level, or -Infinity where the world has none. */
  sea: number
  seaFrozen?: boolean
  /** What the rivers and the summit lake hold. */
  liquid: 'water' | 'lava' | null
}

/** A summit must stand this far over the sea to be one. */
const PEAK_CLEAR = 12
/** Falls closer than this are one waterfall. */
const FALL_APART = 90
/** Falls shorter than this are rapids. */
const FALL_LEAST = 5
const FALLS_MOST = 12

/** The name's root for a place: one word, the same on every client. */
export function placeRoot(seed: number, x: number, z: number, salt: number, taken: Set<string>): string {
  for (let attempt = 0; ; attempt++) {
    const h = hash2(Math.round(x) + attempt * 7919, Math.round(z) + salt * 104729, seed | 0)
    // Without the numeral or word a planet's name may carry: "Velmora", never "Velmora Prime".
    const root = generatedWorldName(1 + h % 999999997).split(' ')[0]
    if (attempt < 12 && taken.has(root)) continue
    taken.add(root)
    return root
  }
}

const TITLE: Record<GeographyKind, (root: string) => string> = {
  range: r => `${r} Range`,
  summit: r => `Mount ${r}`,
  volcano: r => `Mount ${r}`,
  peak: r => `${r} Peak`,
  mesa: r => `${r} Mesa`,
  crater: r => `${r} Crater`,
  lake: r => `Lake ${r}`,
  'lava-lake': r => `${r} Caldera`,
  isle: r => `${r} Isle`,
  waterfall: r => `${r} Falls`,
  lavafall: r => `${r} Lavafall`,
  icefall: r => `${r} Icefall`,
}

const SALT = Object.keys(TITLE) as GeographyKind[]

export function geographyOf(world: GeographyWorld): GeographyPlace[] {
  const { data, heightAt, sea, liquid } = world
  const { layout, size, seed } = data
  const out: GeographyPlace[] = [], taken = new Set<string>()
  const add = (kind: GeographyKind, x: number, z: number, radius: number, y = heightAt(x, z), root?: string) => {
    if (!Number.isFinite(x + y + z)) return
    out.push({ kind, x, y, z, radius, name: TITLE[kind](root ?? placeRoot(seed, x, z, SALT.indexOf(kind) + 2, taken)) })
  }
  const apart = (ax: number, az: number, bx: number, bz: number) => Math.hypot(wrapDelta(ax, bx, size), wrapDelta(az, bz, size))

  // The great mountain at the centre. A massif is a range as well, under the same name.
  // Name the central landform from Biome Canon (#1296 P1): Moon is an impact crater, Mars/Fire/Obsidian
  // are volcanoes, and other worlds are summits (never infer volcano from shape 0 alone).
  const ctx = resolveBiomeContext({ settings: data.settings, layout: data.layout, sea, seaFrozen: world.seaFrozen })
  const v = layout.volcano
  const root = placeRoot(seed, v.x, v.z, 1, taken)
  if (layout.massif) add('range', v.x, v.z, v.radius * 0.6, layout.summitHeight, root)
  const centreKind = centralLandformFor(ctx)
  add(centreKind, v.x, v.z, Math.max(60, v.calderaRadius * 1.4), layout.summitHeight, root)
  const lake = data.lava.lake
  const aboveSea = (surface: number) => ctx.dry || ctx.landlocked || !Number.isFinite(sea) || surface > sea + 0.02
  if (lake && liquid && aboveSea(lake.surface)) add(liquid === 'lava' ? 'lava-lake' : 'lake', v.x, v.z, lake.radius, lake.surface, root)

  const peaks = layout.peaks.map(p => ({ ...p, y: heightAt(p.x, p.z) })).filter(p => p.y > sea + PEAK_CLEAR)
  for (const p of peaks) add(p.type === 'mesa' ? 'mesa' : p.type === 'crater' ? 'crater' : 'peak', p.x, p.z, Math.max(40, p.radius * 0.35), p.y)
  // Three or more mountains whose feet meet are a range, found at its highest.
  const seen = new Set<number>()
  for (let i = 0; i < peaks.length; i++) {
    if (seen.has(i)) continue
    const group = [i]; seen.add(i)
    for (let g = 0; g < group.length; g++) {
      const a = peaks[group[g]]
      for (let j = 0; j < peaks.length; j++) {
        if (!seen.has(j) && apart(a.x, a.z, peaks[j].x, peaks[j].z) < (a.radius + peaks[j].radius) * 1.1) { seen.add(j); group.push(j) }
      }
    }
    if (group.length < 3) continue
    const top = peaks[group.reduce((best, k) => peaks[k].y > peaks[best].y ? k : best)]
    add('range', top.x, top.z, top.radius, top.y)
  }

  for (const l of data.inlandLakes ?? []) if (aboveSea(l.surface)) add('lake', l.x, l.z, l.radius, l.surface)
  for (const i of layout.isles) if (heightAt(i.x, i.z) > sea + 1) add('isle', i.x, i.z, i.radius * 0.6)

  if (liquid && !(liquid === 'water' && data.settings.dry > 0)) {
    const isLava = liquid === 'lava'
    const falls: { x: number; y: number; z: number; height: number; kind: 'waterfall' | 'lavafall' | 'icefall' }[] = []
    for (const r of data.lava.rivers) for (const d of r.drops) {
      // Derive finds strictly from exposed reaches (#1296 P1): skip drowned drops and label
      // wholly frozen drops above the inland ice line as icefalls, never liquid waterfalls.
      const exposure = riverDropExposure(r, d, sea, ctx.iceLine, isLava, FALL_LEAST)
      if (exposure === 'hidden') continue
      const foot = r.points[d.steepest.end]
      if (!foot) continue
      const fallKind = isLava ? 'lavafall' : exposure === 'icefall' ? 'icefall' : 'waterfall'
      falls.push({ x: foot.x, y: Math.max(foot.y, Number.isFinite(sea) ? sea : -Infinity), z: foot.z, height: d.height, kind: fallKind })
    }
    falls.sort((a, b) => b.height - a.height)
    const kept: typeof falls = []
    for (const f of falls) {
      if (kept.length >= FALLS_MOST) break
      if (kept.some(k => apart(k.x, k.z, f.x, f.z) < FALL_APART)) continue
      kept.push(f); add(f.kind, f.x, f.z, 25, f.y)
    }
  }
  return out
}
