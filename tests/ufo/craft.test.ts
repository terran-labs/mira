/**
 * UFO craft generator invariants (#630). Each failure here is something a player or the
 * motion code would hit: a craft that changes between visits with the same seed, a mesh with
 * non-finite vertices, a level of detail over its budget, or an anchor missing.
 * No tuning is pinned: sizes, proportions and light counts may change freely.
 */
import { describe, expect, it } from 'vitest'
import {
  CRAFT_CLASS_IDS, CRAFT_FORMS, CRAFT_TRIANGLE_BUDGET, CRAFT_STYLE_IDS, generateCraft, type Craft, type CraftLod, type Vec3,
} from '../../src/world/ufo/craft'

const finite3 = (v: Vec3) => v.length === 3 && v.every(Number.isFinite)

function positions(c: Craft): Float32Array[] {
  return c.parts.filter(p => p.role === 'hull' || p.role === 'trim' || p.role === 'glow')
    .map(p => p.mesh.geometry.getAttribute('position').array as Float32Array)
}

describe('UFO craft generator', () => {
  it('builds the same craft from the same seed', () => {
    for (const classId of CRAFT_CLASS_IDS) {
      const a = generateCraft({ classId, seed: 4242 })
      const b = generateCraft({ classId, seed: 4242 })
      expect(b.form).toBe(a.form)
      expect(b.scale).toBe(a.scale)
      expect(b.triangles).toBe(a.triangles)
      expect(positions(b)).toEqual(positions(a))
      expect(b.anchors).toEqual(a.anchors)
      a.dispose(); b.dispose()
    }
  })

  it('draws different craft from different seeds in every class', () => {
    for (const classId of CRAFT_CLASS_IDS) {
      const keys = new Set<string>()
      for (let seed = 1; seed <= 6; seed++) {
        const c = generateCraft({ classId, seed, scale: 100 })
        const p = positions(c)
        keys.add(c.form + ':' + p.map(x => x.length + ':' + x.slice(0, 30).join(',')).join('|') + ':' + c.anchors.lights.length)
        c.dispose()
      }
      expect(keys.size, classId).toBeGreaterThan(1)
    }
  })

  it('builds every form at every level with finite geometry inside its budget and all its anchors', () => {
    for (const classId of CRAFT_CLASS_IDS) for (const form of CRAFT_FORMS[classId]) for (const seed of [1, 99]) {
      const triangles: number[] = []
      for (const lod of [0, 1, 2] as CraftLod[]) {
        const c = generateCraft({ classId, form, seed, lod })
        const label = `${classId}/${form}/seed ${seed}/level ${lod}`
        expect(c.form, label).toBe(form)
        expect(c.triangles, label).toBeGreaterThan(0)
        expect(c.triangles, label).toBeLessThanOrEqual(CRAFT_TRIANGLE_BUDGET[lod])
        triangles.push(c.triangles)
        for (const p of c.parts) {
          const g = p.mesh.geometry
          const pos = g.getAttribute('position').array as Float32Array
          expect(pos.every(Number.isFinite), label + ' positions').toBe(true)
          const n = g.getAttribute('normal')
          if (n) expect((n.array as Float32Array).every(Number.isFinite), label + ' normals').toBe(true)
          const idx = g.getIndex()
          if (idx) expect(Math.max(...(idx.array as ArrayLike<number> as number[])) < pos.length / 3, label + ' indices').toBe(true)
        }
        const { centreOfLift, undersideEmitter, lights, hullEnvelope: env } = c.anchors
        expect(finite3(centreOfLift), label).toBe(true)
        expect(finite3(undersideEmitter.position) && finite3(undersideEmitter.normal), label).toBe(true)
        expect(undersideEmitter.radius, label).toBeGreaterThan(0)
        for (const l of lights) expect(finite3(l.position) && finite3(l.colour) && l.size > 0, label + ' light').toBe(true)
        expect(env.sections.length, label).toBeGreaterThanOrEqual(2)
        for (let i = 1; i < env.sections.length; i++) expect(env.sections[i].y, label).toBeGreaterThanOrEqual(env.sections[i - 1].y)
        for (const s of env.sections) expect(Number.isFinite(s.rx) && Number.isFinite(s.rz) && s.rx >= 0 && s.rz >= 0, label).toBe(true)
        expect(env.topY, label).toBeGreaterThanOrEqual(env.bottomY)
        expect(env.crest.length, label).toBeGreaterThan(0)
        expect(env.crest.every(finite3), label).toBe(true)
        expect(env.boundingRadius > 0 && Number.isFinite(env.boundingRadius), label).toBe(true)
        // Everything the craft draws lies inside its bounding radius.
        for (const arr of positions(c)) for (let i = 0; i < arr.length; i += 3)
          expect(Math.hypot(arr[i], arr[i + 1], arr[i + 2]) * c.scale, label).toBeLessThanOrEqual(env.boundingRadius * 1.0001)
        c.dispose()
      }
      // Levels of detail are separate meshes, and a far level never costs more than a near one.
      expect(triangles[1], `${classId}/${form}`).toBeLessThanOrEqual(triangles[0])
      expect(triangles[2], `${classId}/${form}`).toBeLessThanOrEqual(triangles[1])
    }
  })

  it('honours a requested size and swaps style without rebuilding geometry', () => {
    const c = generateCraft({ classId: 'saucer', seed: 3, scale: 250 })
    expect(c.scale).toBe(250)
    const before = c.parts.map(p => p.mesh.geometry)
    for (const style of CRAFT_STYLE_IDS) {
      c.setStyle(style)
      expect(c.style).toBe(style)
    }
    expect(c.parts.map(p => p.mesh.geometry)).toEqual(before)
    c.dispose()
  })

  it('takes presence, light levels and formation morphs without rebuilding or breaking geometry', () => {
    for (const classId of CRAFT_CLASS_IDS) {
      const c = generateCraft({ classId, seed: 5, form: classId === 'orb' ? 'formation' : undefined })
      const geometries = c.parts.map(p => p.mesh.geometry)
      const materials = c.parts.map(p => p.mesh.material)
      const before = positions(c).map(a => a.slice())
      c.setPresence(0.4, 0.6, 1)
      for (const p of c.parts) expect(p.mesh.userData.ufoPresence, classId).toBe(0.4)
      c.setLightLevels(c.anchors.lights.map((_, i) => i % 2))
      c.setLightLevels([NaN, -1])
      for (const m of [1, 0.5, 0]) {
        c.setFormation(m)
        for (const a of positions(c)) expect(a.every(Number.isFinite), classId).toBe(true)
      }
      // Back at morph 0 every vertex is where the seed put it.
      expect(positions(c), classId).toEqual(before)
      expect(c.parts.map(p => p.mesh.geometry)).toEqual(geometries)
      expect(c.parts.map(p => p.mesh.material)).toEqual(materials)
      c.dispose()
    }
  })
})
