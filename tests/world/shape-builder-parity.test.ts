// Reef, grotto and sunken shapes built through SolidBuilder (src/world/terrain/reefShapes.ts),
// pinned to the bit. Bugs it catches: a builder reading another's leftover vertex buffers (the
// buffers are reused from one builder to the next), and any change to what the generators make
// (a deliberate change updates the hashes here; a performance change must not move them).
import { describe, expect, it } from 'vitest'
import { REEF_KIND_COUNT, SolidBuilder, buildReefShape, type SolidMesh } from '../../src/world/terrain/reefShapes'
import { GROTTO_LODS, GROTTO_STYLES, buildGrottoContactShape, buildGrottoShroom } from '../../src/world/terrain/grottoShapes'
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
const fold = (meshes: Iterable<SolidMesh>): string => {
  let h = 2166136261
  for (const m of meshes) h = Math.imul(h ^ hashMesh(m), 16777619) >>> 0
  return h.toString(16)
}
function* reefShapes() {
  for (const seed of [1, 4, 17, 99, 12345]) for (const look of [0, 1, 2, 3, 4]) for (let k = 0; k < REEF_KIND_COUNT; k++) yield buildReefShape(k, seed, look)
}
function* grottoShapes() {
  for (const seed of [1, 4, 17, 99]) for (let s = 0; s < GROTTO_STYLES; s++) for (let v = 0; v < 4; v++) {
    for (let d = 0; d < GROTTO_LODS; d++) yield buildGrottoShroom(s, v, seed, d)
  }
}
/** The contact samples apart from the drawn shapes, so a collider change (#625) leaves the drawn pin standing. */
function* grottoContacts() {
  for (const seed of [1, 4, 17, 99]) for (let s = 0; s < GROTTO_STYLES; s++) for (let v = 0; v < 4; v++) {
    const c = buildGrottoContactShape(s, v, seed)
    yield { ...c.shape, hulls: [...c.shape.hulls, c.profile.capHull, ...(c.profile.capWedges ?? []), Float32Array.from([...c.profile.foot, ...c.profile.mid, ...c.profile.neck, c.profile.stemRadius, c.profile.capRadius])] }
  }
}
function* sunkenShapes() {
  for (const seed of [1, 4, 17, 99]) for (const look of [0, 2, 4]) for (let k = 0; k < SUNKEN_KIND_COUNT; k++) yield buildSunkenShape({ kind: k, seed, look })
}

describe('shape builders', () => {
  it('build every reef, grotto and sunken shape to the bit as before', () => {
    expect(fold(reefShapes())).toBe('746ee9d7')
    expect(fold(grottoShapes())).toBe('1cee375b')
    // Contact samples from the finest level with sector hulls (#625); the drawn pin above did not move.
    expect(fold(grottoContacts())).toBe('a7957b46')
    expect(fold(sunkenShapes())).toBe('32f1ef8a')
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
