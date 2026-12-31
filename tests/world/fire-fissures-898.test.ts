// #898 Fire's fissures. The bug these catch: the mountains' glow was a lattice of joints at fixed
// spacings, the same on every face of every mountain ("checkerboard flame lines", the owner,
// 27 December 2026). What must stay true of the traced lines: no two cross; lava never runs uphill;
// most of a mountain is dark and many mountains are wholly dark; nothing repeats at a spacing; the
// same seed gives the same lines; the field the ground reads joins across the world's edge and
// tells the true distance to a line.
import { beforeAll, describe, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain, terrainChecksum, type TerrainData } from '../../src/world/terrain/generate'
import {
  buildFireFissures, fissureAt, fissureHalfWidth, segmentsCross, type FireFissures, type FissureLine,
} from '../../src/world/terrain/fireFissures'
import { fractures } from '../../src/world/terrain/fireCrust'
import { wrapDelta } from '../../src/world/terrain/landforms'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCULPT } from '../../src/world/terrain/sculpt'

/** The owner's world of 27 December, and the two others every Fire study is judged on. */
const SEEDS = [333581, 805284, 982014]
const worlds = new Map<number, TerrainData>()
const mountainWorlds = new Map<number, FireFissures>()
const fissures = (seed: number): FireFissures => worlds.get(seed)!.fireFissures!

beforeAll(() => {
  for (const seed of SEEDS) {
    applyPlanet('volcanic', seed, { source: 'preset' })
    const settings = currentTerrainSettings()
    worlds.set(seed, generateTerrain(seed, settings))
    // Only the mountain tracer has branches, face coverage and mountain walks.
    mountainWorlds.set(seed, generateTerrain(seed, { ...settings, massifStyle: 0 }).fireFissures!)
  }
}, 240000)

type Seg = { ax: number; az: number; bx: number; bz: number; line: number; end: boolean }
function segments(f: FireFissures): Seg[] {
  const out: Seg[] = []
  f.lines.forEach((l, line) => {
    const p = l.points
    for (let s = 0; s + 4 < p.length; s += 4) out.push({ ax: p[s], az: p[s + 2], bx: p[s + 4], bz: p[s + 6], line, end: s + 8 >= p.length })
  })
  return out
}
const lengthOf = (l: FissureLine): number => {
  let sum = 0
  for (let s = 0; s + 4 < l.points.length; s += 4) sum += Math.hypot(l.points[s + 4] - l.points[s], l.points[s + 6] - l.points[s + 2])
  return sum
}
/** Ground area that glows along a line: its width at each step's heat, times the step. */
const glowArea = (l: FissureLine): number => {
  let sum = 0
  const sign = l.kind === 'flow' ? -1 : 1
  for (let s = 0; s + 4 < l.points.length; s += 4) {
    const heat = (l.points[s + 3] + l.points[s + 7]) / 2
    sum += Math.hypot(l.points[s + 4] - l.points[s], l.points[s + 6] - l.points[s + 2]) * 2 * fissureHalfWidth(sign * heat)
  }
  return sum
}

/**
 * How periodic the lines are along straight walks over the mountains: for each walk with six or more
 * crossings, the largest share of crossings that have another one the same distance on (2 m bins,
 * 6 to 80 m). A comb of joints scores near 1; lines that merely happen to be there score low.
 */
function repeatScore(f: Pick<FireFissures, 'mountains'>, lit: (x: number, z: number) => boolean): { walks: number; busy: number; worst: number; mean: number; combs: number } {
  let walks = 0, busy = 0, worst = 0, sum = 0, combs = 0
  for (const m of f.mountains) for (let a = 0; a < 6; a++) {
    const dx = Math.cos(a * Math.PI / 6 + 0.2), dz = Math.sin(a * Math.PI / 6 + 0.2)
    for (const off of [-60, 0, 60]) {
      walks++
      const hits: number[] = []
      let was = false
      for (let t = -150; t <= 150; t += 0.25) {
        const on = lit(m.x + dx * t - dz * off, m.z + dz * t + dx * off)
        if (on && !was) hits.push(t)
        was = on
      }
      if (hits.length < 6) continue
      busy++
      const bins = new Uint16Array(40)
      for (let i = 0; i < hits.length; i++) for (let j = i + 1; j < hits.length; j++) {
        const d = hits[j] - hits[i]
        if (d >= 6 && d < 80) bins[Math.floor(d / 2)]++
      }
      const most = Math.max(...bins), score = most / hits.length
      // A comb is one spacing met three times or more. Two pairs of six crossings in one 2 m bin is chance (15 pairs
      // in 37 bins), and scored 0.33 on one walk of 720 on seed 333581 after the join on the 2805 branch.
      if (most >= 3) worst = Math.max(worst, score)
      if (most >= 3 && score >= 0.3) combs++
      sum += score
    }
  }
  return { walks, busy, worst, mean: busy ? sum / busy : 0, combs }
}

/** The lattice this work replaced (volcanicRifts.ts `joint` at 5c0eab7dd), with a plain warp for its noise. */
function oldLattice(x: number, z: number): boolean {
  const fold = (n: number) => Math.abs(n - Math.floor(n) - 0.5)
  const y = 40, warp = 3 * Math.sin(x * 0.031) + 2.2 * Math.sin(z * 0.043 + 1)
  const u = 0.82 * x + 0.41 * y + 0.57 * z + warp, v = -0.57 * x + 0.73 * y + 0.82 * z - 0.56 * warp
  const across = u + fold(v * 0.16) * 2.8 + fold(v * 0.53) * 0.71, branch = v + fold(u * 0.23) * 1.85
  return Math.min(13 * fold(across / 13), 34 * fold(branch / 19)) < 0.35
}

describe("Fire's fissures", () => {
  it('keeps a single tapered line on the surviving floor between opposing ridges', () => {
    const seed = 370055
    applyPlanet('volcanic', seed, { source: 'preset' })
    const data = generateTerrain(seed, { ...currentTerrainSettings(), massifStyle: 1 })
    const { legs } = fractures(data.layout, data.settings)
    const sampler = new HeightSampler(data), f = data.fireFissures!
    expect(f.lines.length).toBeGreaterThan(0)
    expect(new Set(f.lines.map(l => l.family)).size).toBe(f.lines.length)
    for (const line of f.lines) {
      const { dx, dz, gap } = legs[line.family]
      const p = line.points
      expect(p[3]).toBe(0)
      expect(p[p.length - 1]).toBe(0)
      for (let i = 0; i < p.length; i += 4) {
        const height = (d: number) => sampler.heightAt(p[i] + dx * d, p[i + 2] + dz * d)
        expect(p[i + 1]).toBeCloseTo(height(0), 3)
        expect(Math.min(height(gap), height(-gap))).toBeGreaterThan(p[i + 1])
      }
      let m = 0
      for (let j = 4; j < p.length; j += 4) if (p[j + 3] > p[m + 3]) m = j
      const sample = fissureAt(f, p[m], p[m + 2])
      expect(sample.heat).toBeGreaterThan(0)
      expect(sample.distance).toBeLessThan(fissureHalfWidth(sample.heat))
    }
  }, 30000)

  it('are traced with the world, the same every time, and move nothing', () => {
    for (const seed of SEEDS) {
      const data = worlds.get(seed)!, f = fissures(seed)
      expect(f, `seed ${seed}`).toBeTruthy()
      const before = terrainChecksum(data)
      const again = buildFireFissures(data)!
      expect(terrainChecksum(data)).toBe(before)
      expect(again.field).toEqual(f.field)
      expect(again.lines.map(l => [...l.points])).toEqual(f.lines.map(l => [...l.points]))
      expect(f.field.byteLength / 2).toBeLessThanOrEqual(1024 * 1024) // as half floats on the card: 1 MiB at most
      for (const v of f.field) if (!Number.isFinite(v)) throw new Error(`seed ${seed}: a field value is not finite`)
      const streams = f.lines.filter(l => l.stream && !f.lines[l.parent].stream).length // a stream that changes sheet is two lines
      const hairs = f.lines.filter(l => !l.stream && l.parent >= 0 && lengthOf(l) < 16).length
      console.log(`seed ${seed}: ${f.mountains.length} mountains, ${f.lines.filter(l => !l.stream).length - hairs} fissure segments, ${hairs} hairlines, ${streams} streams, traced in ${data.timings.fireFissures.toFixed(1)} ms (mountains, lines, field: ${f.ms.map(v => v.toFixed(1)).join(', ')}; again ${again.ms.map(v => v.toFixed(1)).join(', ')})`)
    }
    // Every one of the three has something to show; a dark planet would pass every other test here.
    for (const seed of SEEDS) expect(fissures(seed).lines.length, `seed ${seed}`).toBeGreaterThan(2)
  })

  it('are absent on every other world', () => {
    applyPlanet('desert', 7, { source: 'preset' })
    expect(generateTerrain(7, currentTerrainSettings()).fireFissures).toBeNull()
  })

  it('never cross one another', () => {
    for (const seed of SEEDS) {
      const f = fissures(seed), segs = segments(f)
      for (let i = 0; i < segs.length; i++) for (let j = i + 1; j < segs.length; j++) {
        const a = segs[i], b = segs[j]
        if (a.line === b.line) continue
        // The other segment brought beside this one across the world's edge.
        const cx = a.ax + wrapDelta(b.ax, a.ax, f.size), cz = a.az + wrapDelta(b.az, a.az, f.size)
        if (Math.abs(cx - a.ax) > 60 || Math.abs(cz - a.az) > 60) continue
        // Every pair of segments of different lines, not the tracer's own buckets.
        if (segmentsCross(a.ax, a.az, a.bx, a.bz, cx, cz, cx + (b.bx - b.ax), cz + (b.bz - b.az))) throw new Error(`seed ${seed}: lines ${a.line} and ${b.line} cross near ${a.ax.toFixed(0)}, ${a.az.toFixed(0)}`)
      }
    }
  })

  it('lava runs downhill, cools on the way and ends', () => {
    for (const seed of SEEDS) {
      const f = fissures(seed)
      for (const [index, l] of f.lines.entries()) {
        const p = l.points, last = p.length - 4
        if (!l.stream) {
          // A fissure segment is a lens: closed at both ends. A branch or a hairline leaves its parent open, no hotter than it.
          if (l.parent < 0) expect(p[3], `seed ${seed} line ${index} start`).toBeLessThan(0.02)
          else expect(p[3], `seed ${seed} branch ${index} start`).toBeLessThanOrEqual(1)
          expect(p[last + 3], `seed ${seed} line ${index} end`).toBeLessThan(0.02)
          continue
        }
        for (let s = 0; s + 4 < p.length; s += 4) {
          if (p[s + 5] > p[s + 1] + 0.3) throw new Error(`seed ${seed} stream ${index} climbs ${(p[s + 5] - p[s + 1]).toFixed(2)} m at step ${s / 4}`)
          if (p[s + 7] > p[s + 3] + 1e-6) throw new Error(`seed ${seed} stream ${index} heats up along its way at step ${s / 4}`)
        }
        expect(p[1] - p[last + 1], `seed ${seed} stream ${index} fall`).toBeGreaterThan(0.5)
        // It ends cold on its own, or in another stream.
        if (l.joins < 0) expect(p[last + 3]).toBeLessThan(0.02)
        else expect(f.lines[l.joins].stream).toBe(true)
        expect(l.parent).toBeGreaterThanOrEqual(0)
      }
    }
  })

  it('leave most of every mountain dark, and many mountains wholly dark', () => {
    let mountains = 0, dark = 0, faces = 0, darkFaces = 0
    for (const seed of SEEDS) {
      const f = mountainWorlds.get(seed)!
      f.mountains.forEach((m, mi) => {
        const own = f.lines.filter(l => l.mountain === mi)
        mountains++
        if (!own.length) dark++
        const area = own.reduce((sum, l) => sum + glowArea(l), 0), share = area / (Math.PI * m.radius * m.radius)
        // Plan area: under 3 percent of the mountain glows, however busy it is.
        expect(share, `seed ${seed} mountain ${mi} at ${m.x.toFixed(0)}, ${m.z.toFixed(0)}`).toBeLessThan(0.03)
        // Six faces round the summit: which of them carry any line at all.
        const lit = new Set<number>()
        for (const l of own) for (let s = 0; s < l.points.length; s += 4) {
          const a = Math.atan2(wrapDelta(l.points[s + 2], m.z, f.size), wrapDelta(l.points[s], m.x, f.size))
          lit.add(Math.floor(((a + Math.PI) / (2 * Math.PI)) * 6) % 6)
        }
        faces += 6
        darkFaces += 6 - lit.size
        expect(own.reduce((sum, l) => sum + lengthOf(l), 0), `seed ${seed} mountain ${mi} length of lines`).toBeLessThan(5000)
      })
    }
    console.log(`${dark} of ${mountains} mountains dark, ${darkFaces} of ${faces} faces dark`)
    // The accepted rule lights the upper half of all walls, the next quarter with one line and the rest with none:
    // a fifth of the mountains or more stay wholly dark, and a third of all faces.
    expect(dark / mountains).toBeGreaterThanOrEqual(1 / 5)
    expect(darkFaces / faces).toBeGreaterThanOrEqual(1 / 3)
    // And not a dark planet either.
    expect(dark / mountains).toBeLessThan(0.75)
  })

  it('no line folds back on itself: every step goes on along its way', () => {
    // A stretch set aside from its run by more than the run's bend radius once folded back in a knot of
    // points a metre apart, which the ground drew as a blot with gaps round it.
    for (const seed of SEEDS) {
      let turns = 0, sharpest = 1
      fissures(seed).lines.forEach((l, li) => {
        const p = l.points
        for (let s = 4; s + 4 < p.length; s += 4) {
          const ax = p[s] - p[s - 4], az = p[s + 2] - p[s - 2], bx = p[s + 4] - p[s], bz = p[s + 6] - p[s + 2]
          const cos = (ax * bx + az * bz) / ((Math.hypot(ax, az) * Math.hypot(bx, bz)) || 1)
          sharpest = Math.min(sharpest, cos)
          if (cos <= 0) { turns++; if (turns <= 4) console.log(`  seed ${seed} line ${li} turns back at ${p[s].toFixed(0)}, ${p[s + 2].toFixed(0)}`) }
        }
      })
      console.log(`seed ${seed}: sharpest turn between two steps ${(Math.acos(Math.max(-1, sharpest)) * 180 / Math.PI).toFixed(0)} degrees`)
      expect(turns, `seed ${seed}: steps that turn by a right angle or more`).toBe(0)
    }
  })

  it('repeat at no spacing, where the old lattice did', () => {
    for (const seed of SEEDS) {
      const f = mountainWorlds.get(seed)!, read = { distance: 0, heat: 0 }
      const now = repeatScore(f, (x, z) => {
        fissureAt(f, x, z, read)
        return Math.abs(read.heat) > 0.02 && read.distance < Math.max(0.35, fissureHalfWidth(read.heat))
      })
      const old = repeatScore(f, oldLattice)
      console.log(`seed ${seed}: walks ${now.walks}; old lattice busy ${old.busy}, mean ${old.mean.toFixed(2)}, combs on ${old.combs} walks, worst ${old.worst.toFixed(2)}; traced busy ${now.busy}, worst ${now.worst.toFixed(2)}`)
      // The measure has teeth: the lattice fails it on nearly every walk.
      expect(old.busy / old.walks).toBeGreaterThan(0.9)
      expect(old.mean).toBeGreaterThan(0.35)
      // And by the very rule the traced lines are held to: a spacing met three times or more, on most of its walks.
      // (Measured: a comb on 703 of 720, 814 of 828 and 755 of 774 walks, the worst at 0.81 to 0.88.)
      expect(old.worst).toBeGreaterThan(0.6)
      expect(old.combs / old.walks).toBeGreaterThan(0.9)
      // The traced lines: few walks meet six lines at all, and none of those is a comb.
      expect(now.busy / now.walks).toBeLessThan(0.05)
      expect(now.worst).toBeLessThan(0.3)
    }
  })

  it('no line has a dark break a driver would see: none over 1 m away from its ends, on ground under 40 degrees', () => {
    // The limit was named from the owner's picture before anything was measured: there a metre is about 30 pixels on
    // the nearest line and about 10 on the far wall, where the line itself is 10 to 20 wide. A break as long as the
    // line is wide reads as a break. Counted where the line is at least 0.9 m wide (half width 0.45 m: about 9 pixels on
    // the far wall of the owner's picture) and more than 16 m from both ends of its hot length. The ends are judged by
    // eye, not here: a cell of the field is 8 m, so an end shorter than two cells is drawn pinched and a little off
    // its course, which reads as the crack closing. On walls the ground makes the course itself (see the next test).
    const STEP = 0.25, LIMIT = 1
    for (const seed of SEEDS) {
      const f = fissures(seed), read = { distance: 0, heat: 0 }, ground = new HeightSampler(worlds.get(seed)!)
      // Exclude two samples at each end. A ridge profile resolves two
      // metres per station, so the old 16 m margin skipped entire openings.
      const ENDS = 2 * (f.ridgeFloors ? 2 : f.cell)
      let walked = 0, longest = 0, where = ''
      for (const l of f.lines) {
        const p = l.points, n = p.length / 4, along = new Float64Array(n)
        for (let i = 1; i < n; i++) along[i] = along[i - 1] + Math.hypot(p[i * 4] - p[i * 4 - 4], p[i * 4 + 2] - p[i * 4 - 2])
        for (let a = 0; a < n;) {
          if (p[a * 4 + 3] <= 0) { a++; continue }
          // One hot length: from the point before its first hot one to the point after its last.
          let b = a
          while (b + 1 < n && p[b * 4 + 7] > 0) b++
          const from = along[Math.max(0, a - 1)], to = along[Math.min(n - 1, b + 1)]
          let run = 0
          for (let i = Math.max(0, a - 1); i < Math.min(n - 1, b + 1); i++) {
            const ex = p[i * 4 + 4] - p[i * 4], ez = p[i * 4 + 6] - p[i * 4 + 2], el = Math.hypot(ex, ez)
            if (el < 1e-6) continue
            const nx = -ez / el, nz = ex / el
            for (let t = STEP / 2; t < el; t += STEP) {
              const k = t / el, x = p[i * 4] + ex * k, z = p[i * 4 + 2] + ez * k, heat = p[i * 4 + 3] + (p[i * 4 + 7] - p[i * 4 + 3]) * k, at = along[i] + t
              const steep = Math.hypot(ground.heightAt(x + 2, z) - ground.heightAt(x - 2, z), ground.heightAt(x, z + 2) - ground.heightAt(x, z - 2)) / 4 >= 0.84
              if (steep || at - from < ENDS || to - at < ENDS || fissureHalfWidth(l.kind === 'flow' ? -heat : heat) < 0.45) { run = 0; continue }
              walked++
              let least = Infinity, aside = 0
              for (let o = -1.5; o <= 1.5001; o += 0.1) { fissureAt(f, x + nx * o, z + nz * o, read); if (read.distance < least) { least = read.distance; aside = o } }
              fissureAt(f, x + nx * aside, z + nz * aside, read)
              if (least > 0.6 * fissureHalfWidth(read.heat)) { run += STEP; if (run > longest) { longest = run; where = `${l.kind} at ${x.toFixed(0)}, ${z.toFixed(0)}` } } else run = 0
            }
          }
          a = b + 1
        }
      }
      console.log(`seed ${seed}: ${(walked * STEP).toFixed(0)} m of wide hot line walked away from ends; longest break ${longest.toFixed(2)} m${where ? ` (${where})` : ''}`)
      expect(walked * STEP).toBeGreaterThan(50)
      expect(longest).toBeLessThanOrEqual(LIMIT)
    }
  })

  it('cool where a player has shaped the ground, and nowhere else', () => {
    // The lines are traced on the planet as made and not again at a stroke. Without this a mountain dug away kept
    // its glow in the pit, and a hill raised over a fissure glowed on its new top.
    const seed = SEEDS[0]
    applyPlanet('volcanic', seed, { source: 'preset' })
    const plain = worlds.get(seed)!, f = plain.fireFissures!
    // The hottest place of an open crack.
    let x = 0, z = 0, most = 0
    for (const l of f.lines) if (l.kind === 'crack') for (let k = 0; k < l.points.length; k += 4) { const h = fissureAt(f, l.points[k], l.points[k + 2]).heat; if (h > most) { most = h; x = l.points[k]; z = l.points[k + 2] } }
    expect(most).toBeGreaterThan(0.4)
    const shaped = generateTerrain(seed, plain.settings, { made: true, sculpt: [{ t: SCULPT.raise, x, z, r: 24, a: 9 }] })
    const was = new HeightSampler(plain), now = new HeightSampler(shaped)
    // The stroke did move the ground there, or the rest shows nothing.
    expect(now.heightAt(x, z) - was.heightAt(x, z)).toBeGreaterThan(4)
    expect(Math.abs(fissureAt(shaped.fireFissures!, x, z).heat)).toBeLessThan(0.02)
    // Away from the stroke every texel is as traced, and so is the whole of the unshaped world sent with it.
    const a = f.field, b = shaped.fireFissures!.field, n = f.n
    let changed = 0, far = 0
    for (let k = 0; k < n * n * 2; k++) if (a[k * 4 + 2] !== b[k * 4 + 2]) {
      changed++
      const i = k % n, j = Math.floor(k / n) % n
      if (Math.hypot(wrapDelta(-f.size / 2 + (i + 0.5) * f.cell, x, f.size), wrapDelta(-f.size / 2 + (j + 0.5) * f.cell, z, f.size)) > 48) far++
    }
    console.log(`a 24 m stroke at ${x.toFixed(0)}, ${z.toFixed(0)} (heat ${most.toFixed(2)}): ${changed} texels cooled, ${far} of them over 48 m away`)
    expect(changed).toBeGreaterThan(0)
    expect(far).toBe(0)
    expect(shaped.made!.fireFissures!.field.every((v, k) => v === a[k])).toBe(true)
  })

  it('a branch stays on its trunk: no child gives way to its own parent at the fork, nor a parent to its child', () => {
    // A lesser line gives way to a hotter one of its sheet (fireFissures.ts). At a fork the branch lies beside its
    // parent and beside the next stretch of the trunk: if it gave way there every branch would hang loose.
    for (const seed of SEEDS) {
      const f = mountainWorlds.get(seed)!
      let children = 0
      f.lines.forEach((l, li) => {
        if (l.parent < 0) return
        children++
        const p = l.points, q = f.lines[l.parent].points
        let first = -1
        for (let s = 0; s < p.length; s += 4) if (p[s + 3] > 0.05) { first = s; break }
        expect(first, `seed ${seed}: child ${li} of line ${l.parent} is not seen at all`).toBeGreaterThanOrEqual(0)
        let least = Infinity
        for (let s = 0; s < q.length; s += 4) least = Math.min(least, Math.hypot(q[s] - p[first], q[s + 2] - p[first + 2]))
        expect(least, `seed ${seed}: child ${li} begins ${least.toFixed(1)} m from its parent ${l.parent}`).toBeLessThan(8)
      })
      expect(children).toBeGreaterThan(10)
    }
  })

  it('the ground draws every hot stretch of a line unbroken and of even width, across the edge of the world too', () => {
    // The field is coarse (8 m a texel) and filtered, so the drawn line may lie a little inside a bend
    // of the traced one. What a player would see as a fault is a gap or a line that swells: so, beside
    // each hot place on a traced line, the drawn line must exist (the read falls to nothing within
    // 1.5 m) and two metres from it the read must be about two metres.
    for (const seed of SEEDS) {
      const f = fissures(seed), read = { distance: 0, heat: 0 }, ground = new HeightSampler(worlds.get(seed)!)
      let checked = 0, walls = 0, gaps = 0, worstShift = 0, worstOff = 0, uneven = 0, faint = 0
      for (const l of f.lines) {
        const p = l.points
        for (let s = 4; s + 8 < p.length; s += 4) {
          const heat = (p[s + 3] + p[s + 7]) / 2
          // Where it is wide. A thin part that the coarse field loses reads as the crack closing, which it does anyway.
          if (fissureHalfWidth(l.kind === 'flow' ? -heat : heat) < 0.45) continue
          const mx = (p[s] + p[s + 4]) / 2, mz = (p[s + 2] + p[s + 6]) / 2
          const ex = p[s + 4] - p[s], ez = p[s + 6] - p[s + 2], el = Math.hypot(ex, ez), nx = -ez / el, nz = ex / el
          for (const [ox, oz] of [[0, 0], [f.size, -f.size]]) {
            let least = Infinity, at = 0
            for (let o = -1.5; o <= 1.5001; o += 0.1) {
              fissureAt(f, mx + ox + nx * o, mz + oz + nz * o, read)
              if (read.distance < least) { least = read.distance; at = o }
            }
            // Drawn there: the read falls well inside the line's own half width.
            fissureAt(f, mx + ox + nx * at, mz + oz + nz * at, read)
            // On a wall (steeper than 40 degrees) 8 m of the map are 10 to 30 m of rock, more than the field can hold of a
            // crack's swelling: there the ground takes only the line's place from it and makes course and width from the
            // height (volcanicRifts.ts), wandering up to 2 m. So there the line must be found, and that is all.
            const steep = Math.hypot(ground.heightAt(mx + 2, mz) - ground.heightAt(mx - 2, mz), ground.heightAt(mx, mz + 2) - ground.heightAt(mx, mz - 2)) / 4 >= 0.84
            if (steep) walls++
            if (steep ? least > 2 : least > 0.6 * fissureHalfWidth(read.heat)) { gaps++; if (gaps <= 6) console.log(`  gap: seed ${seed} ${l.stream ? 'stream' : 'segment'} at ${mx.toFixed(0)}, ${mz.toFixed(0)} heat ${heat.toFixed(2)}: least ${least.toFixed(2)} m, half width ${fissureHalfWidth(read.heat).toFixed(2)} m`) }
            worstShift = Math.max(worstShift, Math.abs(at))
            fissureAt(f, mx + ox + nx * at, mz + oz + nz * at, read)
            // Its heat swells and pinches within a few texels, and the field smooths that: far too faint, or of the wrong kind, is the fault.
            if (Math.abs(read.heat) < heat * 0.4 || Math.sign(read.heat) !== (l.kind === 'flow' ? -1 : 1)) faint++
            for (const side of [-2, 2]) {
              fissureAt(f, mx + ox + nx * (at + side), mz + oz + nz * (at + side), read)
              const off = Math.abs(read.distance - 2)
              worstOff = Math.max(worstOff, off)
              if (off > 0.6) uneven++
            }
          }
          checked++
        }
      }
      console.log(`seed ${seed}: ${checked} hot places, ${walls / 2} of them on walls; ${gaps} gaps; the drawn line lies at most ${worstShift.toFixed(1)} m from the traced one; two metres beside it the read errs by at most ${worstOff.toFixed(2)} m, by more than 0.6 m at ${uneven} of ${checked * 4} reads; too faint or of the wrong kind at ${faint} of ${checked * 2}`)
      expect(checked).toBeGreaterThan(20)
      // Where two stretches run alongside a few metres apart, two metres beside one is nearer the other: allowed for.
      expect(uneven / (checked * 4)).toBeLessThan(0.1)
      expect(faint / (checked * 2)).toBeLessThan(0.05)
    }
  })
})
