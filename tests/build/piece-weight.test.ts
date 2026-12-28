// A world may be full of anything (#542). Every device in it keeps every piece at three levels of
// detail, so a piece must count for what it costs: 240 gardens at one each were 380 MB, which a
// phone does not have. A new piece that is heavier than what it counts as fails here.
import { expect, it } from 'vitest'
import { PIECE_KINDS, PlacementCache, parseSave, type BuildPiece } from '../../src/build/playerBase'
import { buildGlassBuffer, buildMergedSolidBuffer, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { BUILD_SPAN_MOST, BUILD_SPAN_PER_PIECE, MAX_BUILD_PIECES, cleanBuildPieces, cleanBuildRows, pieceWeight } from '../../shared/buildState'

/** The most a full world's pieces may take on a device that holds them all, MB. */
const FULL_WORLD_MB = 160

type Buffers = { attributes: Record<string, { array: ArrayLike<number> }>; index: { array: ArrayLike<number> } | null } | null
const bytes = (g: Buffers): number => g ? [...Object.values(g.attributes), g.index].reduce((n, a) => n + ((a?.array as Uint8Array | undefined)?.byteLength ?? 0), 0) : 0
function megabytes(piece: BuildPiece): number {
  let n = 0
  for (const base of new PlacementCache().placements({ v: 1, n: 2, pieces: [piece] }, { look: 0, ground: () => 0 })) for (const lod of [1, 2, 3] as const) {
    const built = buildSpaceBaseGeometry(base.plan!, lod, false, () => 0)
    n += bytes(buildMergedSolidBuffer(built) as unknown as Buffers) + bytes(buildGlassBuffer(built) as unknown as Buffers)
  }
  return n / 2 ** 20
}

it('a world full of any one piece is one a phone can hold', () => {
  const heaviest: Record<string, number> = {}
  for (const kind of PIECE_KINDS) {
    const at = (more: Partial<BuildPiece>): BuildPiece => ({ id: 1, k: kind.id, x: 0, y: 0, z: 0, r: 0, s: 1, g: 1, ...more })
    const forms = kind.form === 'span'
      ? [BUILD_SPAN_PER_PIECE, 100, BUILD_SPAN_MOST].flatMap(run => [at({ x2: run, y2: 0, z2: 0, g2: 1 }), at({ x2: run, y2: run * 0.4, z2: 0, g2: 0 }), at({ y: 40, g: 0, x2: run, y2: 40, z2: 0, g2: 0 })])
      : kind.form === 'base' ? [1, 2, 3].map(seed => at({ seed: seed * 7919 })) : [at({}), at({ s: 1.8 })]
    heaviest[kind.id] = Math.max(...forms.map(p => Math.floor(MAX_BUILD_PIECES / pieceWeight(p)) * megabytes(p)))
  }
  expect(Object.entries(heaviest).filter(([, mb]) => !(mb < FULL_WORLD_MB))).toEqual([])
}, 30_000)

it('counts a bridge by its length, wherever it stands', () => {
  for (const pieces of [1, 2, 3, 4]) for (let i = 0; i < 4000; i++) {
    // -561.58 and its like: places where the ends are a hair more than 50 m apart in floating point.
    const x = -1000 + i * 0.51, long = { id: 1, k: 'span', y: 0, r: 0, s: 1, g: 1 as const, z: 0, z2: 0, y2: 0 }
    expect(pieceWeight({ ...long, x, x2: x + pieces * BUILD_SPAN_PER_PIECE }), `${x}`).toBe(pieces)
    expect(pieceWeight({ ...long, x, x2: x + pieces * BUILD_SPAN_PER_PIECE + 0.02 }), `${x}`).toBe(pieces + 1)
  }
})

it('counts gardens and long bridges the same in a save, in a whole send and in the room', () => {
  const heavy = Array.from({ length: MAX_BUILD_PIECES }, (_, i) => i % 2
    ? { id: i + 1, k: 'garden', x: i * 30, y: 0, z: 0, r: 0, s: 1, g: 1 as const }
    : { id: i + 1, k: 'span', x: i * 30, y: 9, z: 0, r: 0, s: 1, g: 0 as const, x2: i * 30, y2: 9, z2: 100.004, g2: 0 as const })
  const kept = cleanBuildPieces(heavy)
  expect(kept.reduce((n, p) => n + pieceWeight(p), 0)).toBeLessThanOrEqual(MAX_BUILD_PIECES)
  expect(kept.length).toBeLessThan(MAX_BUILD_PIECES / 2)
  const ids = kept.map(p => p.id)
  expect(parseSave({ v: 1, n: 999, pieces: heavy }, 0).pieces.map(p => p.id)).toEqual(ids)
  expect(cleanBuildRows('p', { d: heavy, ns: heavy.map(p => p.id), as: heavy.map(() => 0) }).map(r => r.n)).toEqual(ids)
})
