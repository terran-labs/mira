// Reef, grotto and sunken shapes built through SolidBuilder (src/world/terrain/reefShapes.ts).
//
// Until issue 710 these were pinned to the bit by a checksum per family. The pins were added with the
// SolidBuilder performance refactors of 9 December 2026 (0ba0c7efc, reusing the vertex buffers
// from one builder to the next; 3bc3c8548, indexed lofts), which had to be bit-exact. Those are
// finished, and a pin then failed whenever a shape was improved (the staghorn's side limb, #710)
// while catching no fault a player would see. What a shape builder must keep true is held instead:
// the same inputs build the same shape to the bit; every position and normal is finite and every
// normal unit; no triangle is degenerate or indexes past its vertices; every closed part is wound
// outward; and a grotto's coarser level of detail is never heavier than its finer one. (No numeric
// triangle budget is stated for these shapes; the reuse bug the pins first guarded is held by the
// second test below.)
import { describe, expect, it } from 'vitest'
import { REEF_KIND_COUNT, SolidBuilder, buildReefShape, type SolidMesh } from '../../src/world/terrain/reefShapes'
import { GROTTO_LODS, GROTTO_STYLES, buildGrottoShroom } from '../../src/world/terrain/grottoShapes'
import { SUNKEN_KIND_COUNT, buildSunkenShape } from '../../src/world/terrain/sunkenStructures'

/** FNV-1a over the float32 bytes of every buffer of a mesh, its parts, top and hulls. */
const fnv = (h: number, a: ArrayLike<number>): number => {
  const b = new Uint8Array(new Float32Array(Array.from(a)).buffer)
  for (let i = 0; i < b.length; i++) h = Math.imul(h ^ b[i], 16777619) >>> 0
  return h
}
/** Expand an indexed attribute array to flat triangle-soup order for bit-exact parity against pre-indexed hashes. */
const expand = (src: Float32Array, index: Uint32Array, width: number): Float32Array => {
  const out = new Float32Array(index.length * width)
  for (let i = 0; i < index.length; i++) {
    const s = index[i] * width, d = i * width
    for (let k = 0; k < width; k++) out[d + k] = src[s + k]
  }
  return out
}
const hashMesh = (m: SolidMesh): number => {
  let h = 2166136261
  const pos = expand(m.position, m.index, 3)
  const nor = expand(m.normal, m.index, 3)
  const col = expand(m.color, m.index, 3)
  const surf = expand(m.surf, m.index, 2)
  const bio = expand(m.bio, m.index, 4)
  for (const a of [pos, nor, col, surf, bio, Array.from(m.indexParts), [m.top]]) h = fnv(h, a)
  for (const x of m.hulls) h = fnv(h, x)
  return h
}

/** Every fault a shape builder could hand a player, for one shape; empty when there is none. */
function faults(m: SolidMesh, name: string): string[] {
  const out: string[] = []
  const nv = m.position.length / 3
  for (let i = 0; i < m.position.length; i++) if (!Number.isFinite(m.position[i]) || !Number.isFinite(m.normal[i])) { out.push(`${name}: non-finite at ${i}`); break }
  for (let i = 0; i < nv; i++) {
    const l = Math.hypot(m.normal[i * 3], m.normal[i * 3 + 1], m.normal[i * 3 + 2])
    if (Math.abs(l - 1) > 1e-3) { out.push(`${name}: normal ${i} has length ${l}`); break }
  }
  if (m.index.length === 0 || m.index.length % 3) out.push(`${name}: ${m.index.length} indices`)
  let degenerate = 0
  for (let t = 0; t < m.index.length; t += 3) {
    const a = m.index[t], b = m.index[t + 1], c = m.index[t + 2]
    if (a >= nv || b >= nv || c >= nv) { out.push(`${name}: index past the vertices`); break }
    const ax = m.position[b * 3] - m.position[a * 3], ay = m.position[b * 3 + 1] - m.position[a * 3 + 1], az = m.position[b * 3 + 2] - m.position[a * 3 + 2]
    const bx = m.position[c * 3] - m.position[a * 3], by = m.position[c * 3 + 1] - m.position[a * 3 + 1], bz = m.position[c * 3 + 2] - m.position[a * 3 + 2]
    if (Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) < 1e-12) degenerate++
  }
  if (degenerate) out.push(`${name}: ${degenerate} degenerate triangles`)
  // Each closed part encloses positive volume when wound outward (the divergence theorem).
  for (let p = 0; p + 1 < m.indexParts.length; p += 2) {
    let v = 0
    for (let t = m.indexParts[p]; t + 2 < m.indexParts[p + 1]; t += 3) {
      const a = m.index[t] * 3, b = m.index[t + 1] * 3, c = m.index[t + 2] * 3, P = m.position
      v += P[a] * (P[b + 1] * P[c + 2] - P[b + 2] * P[c + 1]) - P[a + 1] * (P[b] * P[c + 2] - P[b + 2] * P[c]) + P[a + 2] * (P[b] * P[c + 1] - P[b + 1] * P[c])
    }
    if (!(v > 0)) { out.push(`${name}: part ${p / 2} is wound inward or open (volume ${(v / 6).toExponential(2)})`); break }
  }
  return out
}

describe('shape builders', () => {
  it('build every reef, grotto and sunken shape the same each time, finite, whole and wound outward', () => {
    const found: string[] = []
    const check = (name: string, build: () => SolidMesh) => {
      const a = build(), b = build()
      if (hashMesh(a) !== hashMesh(b)) found.push(`${name}: two builds differ`)
      found.push(...faults(a, name))
    }
    for (const seed of [1, 4, 17, 99, 12345]) for (const look of [0, 1, 2, 3, 4]) for (let k = 0; k < REEF_KIND_COUNT; k++) {
      check(`reef ${k} seed ${seed} look ${look}`, () => buildReefShape(k, seed, look))
    }
    for (const seed of [1, 4, 17, 99]) for (let s = 0; s < GROTTO_STYLES; s++) for (let v = 0; v < 4; v++) {
      let finer = Infinity
      for (let d = GROTTO_LODS - 1; d >= 0; d--) {
        check(`grotto ${s}.${v} seed ${seed} detail ${d}`, () => buildGrottoShroom(s, v, seed, d))
        const tris = buildGrottoShroom(s, v, seed, d).index.length / 3
        if (tris > finer) found.push(`grotto ${s}.${v} seed ${seed}: detail ${d} has ${tris} triangles, more than the finer level's ${finer}`)
        finer = tris
      }
    }
    for (const seed of [1, 4, 17, 99]) for (const look of [0, 2, 4]) for (let k = 0; k < SUNKEN_KIND_COUNT; k++) {
      check(`sunken ${k} seed ${seed} look ${look}`, () => buildSunkenShape({ kind: k, seed, look }))
    }
    expect(found.slice(0, 12)).toEqual([])
  })

  it('give the same shape however the builders before it were used, nested ones included', () => {
    const first = hashMesh(buildReefShape(5, 4, 3))
    // A large shape, then a builder left open while another builds, then the shape again.
    buildReefShape(11, 99, 1)
    const open = new SolidBuilder()
    const nested = hashMesh(buildReefShape(5, 4, 3))
    open.build()
    expect(nested).toBe(first)
    expect(hashMesh(buildReefShape(5, 4, 3))).toBe(first)
    // A builder used after it was built grows buffers of its own and gives the same answer.
    const reused = new SolidBuilder()
    reused.build()
    expect(hashMesh(reused.build())).toBe(hashMesh(new SolidBuilder().build()))
  })
})
