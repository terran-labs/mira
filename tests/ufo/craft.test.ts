/**
 * UFO craft generator invariants (#630). Each failure here is something a player or the
 * motion code would hit: a craft that changes between visits with the same seed, a mesh with
 * non-finite vertices, a level of detail over its budget, a size that lies, a beam leaving the
 * top of a craft, a style that does not change the look, or a formation that does not move.
 * No tuning is pinned: proportions and light counts may change freely.
 */
import { describe, expect, it } from 'vitest'
import { OPAL_SHAPES } from '../../src/world/ufo/motion/opalVisitSwitch'
import {
  CRAFT_CLASS_IDS, CRAFT_FORMS, CRAFT_STYLE_IDS, CRAFT_TRIANGLE_BUDGET, generateCraft, styleMaterials,
  type Craft, type CraftLod,
} from '../../src/world/ufo/craft'

function bodyPositions(c: Craft): Float32Array[] {
  return c.parts.filter(p => p.role === 'hull' || p.role === 'trim' || p.role === 'glow')
    .map(p => p.mesh.geometry.getAttribute('position').array as Float32Array)
}

/** Everything wrong with one built craft, as text, in one pass over its buffers. */
function faults(c: Craft): string[] {
  const out: string[] = []
  if (!(c.triangles > 0)) out.push('draws nothing')
  if (c.triangles > CRAFT_TRIANGLE_BUDGET[c.lod]) out.push(`${c.triangles} triangles over ${CRAFT_TRIANGLE_BUDGET[c.lod]}`)
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  let reach = 0
  for (const p of c.parts) {
    const g = p.mesh.geometry
    for (const name of Object.keys(g.attributes)) {
      const a = g.getAttribute(name).array as ArrayLike<number>
      for (let i = 0; i < a.length; i++) if (!Number.isFinite(a[i])) { out.push(`${p.role} ${name} not finite`); break }
    }
    const idx = g.getIndex()
    if (idx) {
      const n = g.getAttribute('position').count, ia = idx.array as ArrayLike<number>
      for (let i = 0; i < ia.length; i++) if (ia[i] >= n) { out.push(`${p.role} index past its vertices`); break }
    }
  }
  for (const a of bodyPositions(c)) for (let i = 0; i < a.length; i += 3) {
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], a[i + k]); max[k] = Math.max(max[k], a[i + k]) }
    reach = Math.max(reach, Math.hypot(a[i], a[i + 1], a[i + 2]) * c.scale)
  }
  // `scale` is the greatest extent of the body: the height bar and horizon hiding rely on it.
  const extent = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * c.scale
  if (Math.abs(extent - c.scale) > c.scale * 1e-3) out.push(`extent ${extent} is not scale ${c.scale}`)
  const { centreOfLift, undersideEmitter: e, lights, hullEnvelope: env } = c.anchors
  const finite3 = (v: readonly number[]) => v.length === 3 && v.every(Number.isFinite)
  if (!finite3(centreOfLift) || !finite3(e.position) || !finite3(e.normal) || !(e.radius > 0)) out.push('emitter or centre of lift missing')
  for (const l of lights) if (!finite3(l.position) || !finite3(l.colour) || !(l.size > 0)) out.push('light not finite')
  if (env.sections.length < 2 || env.topY < env.bottomY || !env.crest.length || !(env.boundingRadius > 0)) out.push('envelope incomplete')
  for (let i = 1; i < env.sections.length; i++) if (env.sections[i].y < env.sections[i - 1].y) { out.push('envelope sections out of order'); break }
  if (reach > env.boundingRadius * 1.0001) out.push('body reaches past its bounding radius')
  // A beam or downwash leaves the underside, never the top of the hull.
  const hull = c.parts.find(p => p.role === 'hull')
  if (hull) {
    const box = hull.mesh.geometry.boundingBox!
    if (e.position[1] > ((box.min.y + box.max.y) / 2) * c.scale + 1e-6) out.push('underside emitter is above the middle of the hull')
  }
  return out
}

describe('UFO craft generator', () => {
  it('builds the same craft from the same seed', () => {
    for (const classId of CRAFT_CLASS_IDS) {
      const a = generateCraft({ classId, seed: 4242 })
      const b = generateCraft({ classId, seed: 4242 })
      expect(b.form).toBe(a.form)
      expect(b.scale).toBe(a.scale)
      expect(bodyPositions(b)).toEqual(bodyPositions(a))
      expect(b.anchors).toEqual(a.anchors)
      a.dispose(); b.dispose()
    }
  })

  it('draws different craft from different seeds in every class', () => {
    for (const classId of CRAFT_CLASS_IDS) {
      const keys = new Set<string>()
      for (let seed = 1; seed <= 6; seed++) {
        const c = generateCraft({ classId, seed, scale: 100 })
        keys.add(c.form + ':' + bodyPositions(c).map(x => x.length + ':' + x.slice(0, 30).join(',')).join('|') + ':' + c.anchors.lights.length)
        c.dispose()
      }
      expect(keys.size, classId).toBeGreaterThan(1)
    }
  })

  it.each(OPAL_SHAPES)('keeps the $id visit in scale with working lamps and beam at each detail', shape => {
    const { classId, form, seed, finish: style, visitScale: scale } = shape
    for (const opalHull of [0, 1, 2, 3]) {
      let lights: number | undefined
      for (const lod of [0, 1, 2] as const) {
        const c = generateCraft({ classId, form, seed, style, scale, lod, opalHull })
        expect(faults(c)).toEqual([])
        lights ??= c.anchors.lights.length
        expect(lights).toBeGreaterThan(0)
        expect(c.anchors.lights).toHaveLength(lights)
        c.dispose()
      }
    }
  })

  it('builds every form at every level whole, finite, true to size and inside its budget', () => {
    // The far level is the tight one (800 triangles), so it gets the wide sweep: in December
    // 2026 a formation and a banded cigar broke it on 41 and 143 of 300 seeds, both from seed 2.
    const found: string[] = []
    for (const classId of CRAFT_CLASS_IDS) for (const form of CRAFT_FORMS[classId]) {
      for (const lod of [0, 1, 2] as CraftLod[]) {
        const seeds = lod === 2 ? 160 : 4
        for (let seed = 0; seed < seeds; seed++) {
          const c = generateCraft({ classId, form, seed, lod })
          for (const f of faults(c)) found.push(`${classId}/${form} seed ${seed} level ${lod}: ${f}`)
          if (c.form !== form) found.push(`${classId}/${form}: built ${c.form}`)
          c.dispose()
        }
      }
      // Levels of detail are separate builds, and a far one never costs more than a near one.
      for (let seed = 0; seed < 4; seed++) {
        const t = ([0, 1, 2] as CraftLod[]).map(lod => { const c = generateCraft({ classId, form, seed, lod }); const n = c.triangles; c.dispose(); return n })
        if (t[1] > t[0] || t[2] > t[1]) found.push(`${classId}/${form} seed ${seed}: levels cost ${t.join(', ')}`)
      }
    }
    expect(found.slice(0, 12)).toEqual([])
  })

  it('changes hull and trim together without rebuilding the craft or replacing its lights', () => {
    const c = generateCraft({ classId: 'jellyfish', seed: 3, scale: 250 })
    const geometries = c.parts.map(p => p.mesh.geometry)
    const hull = c.parts.find(p => p.role === 'hull')!
    const trim = c.parts.find(p => p.role === 'trim')!
    const lights = c.parts.filter(p => p.role === 'glow' || p.role === 'halo')
    const initialLights = lights.map(p => p.mesh.material)
    try {
      for (const style of CRAFT_STYLE_IDS) {
        c.setStyle(style)
        const surfaces = styleMaterials(style)
        expect(hull.mesh.material, style).toBe(surfaces.hull)
        expect(trim.mesh.material, style).toBe(surfaces.trim)
        expect(trim.mesh.material, style).not.toBe(hull.mesh.material)
        expect(lights.map(p => p.mesh.material)).toEqual(initialLights)
      }
      expect(c.parts.map(p => p.mesh.geometry)).toEqual(geometries)
    } finally {
      c.dispose()
    }
  })

  it('moves formation lights and their halos, and sets each light level, without breaking geometry', () => {
    const c = generateCraft({ classId: 'orb', form: 'formation', seed: 5 })
    const halo = c.parts.find(p => p.role === 'halo')!.mesh.geometry
    const at = () => Array.from(halo.getAttribute('aLight').array as Float32Array)
    const before = bodyPositions(c).map(a => a.slice())
    const rest = at()
    c.setFormation(1)
    // A player sees the pattern rearrange: lights and their bodies are somewhere else.
    expect(at()).not.toEqual(rest)
    expect(bodyPositions(c)).not.toEqual(before)
    for (const a of bodyPositions(c)) expect(a.every(Number.isFinite)).toBe(true)
    c.setFormation(0)
    expect(at()).toEqual(rest)
    expect(bodyPositions(c)).toEqual(before)
    // Each light's level reaches the buffer the halo shader reads; bad values fall back to 1.
    c.setLightLevels(c.anchors.lights.map((_, i) => i % 2))
    const levels = Array.from(halo.getAttribute('aLevel').array as Float32Array)
    expect(levels).toEqual(c.anchors.lights.map((_, i) => i % 2))
    c.setLightLevels([NaN])
    expect((halo.getAttribute('aLevel').array as Float32Array)[0]).toBe(1)
    c.dispose()
  })
})
