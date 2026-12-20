/**
 * Tile-periodic noise for the ground (#784): the same function at a place and at that place one
 * world tile away, so crossing the seam of a wrapping world changes nothing on screen.
 *
 * Why. A wrapping world moves the player and the camera back a whole tile when they cross its
 * seam (ProceduralTerrain.keepSeam). The ground's height wraps, so the land is continuous; but its
 * shading noise read the unwrapped world position, so at the moment of the shift every pixel's
 * noise jumped 2048 m and the rock, soil and snow breakup under the whole view changed at once.
 * World-scale fields were already made periodic the same way (the Kalraith obsidian veins, #690).
 *
 * What. 3D gradient noise on an axis-aligned lattice, wrapped in x and z over a whole number of
 * cells per tile; y is continuous. A frequency `k` (cells per metre) becomes the nearest whole
 * number of cells across the tile, `round(size * k) / size`: under 2 percent for anything finer
 * than about 25 cells a tile, more for the slowest fields (a few cells a tile), which keep their
 * character. Its statistics are MaterialX Perlin's (the same fade, the same twelve gradients and
 * the 0.982 scale), which `fastNoise3` (core/shaderF16.ts) is calibrated to. Its hash is a PCG step
 * per lattice axis, four corners at a time.
 *
 * Cost. One hand-written function per shader (WGSL on WebGPU, GLSL on WebGL 2), about 2 KB,
 * whatever the number of calls; each call passes the world point, the frequency and the tile. It
 * samples no texture.
 */
import { Fn, float, floor, glslFn, max, sin, uniform, vec2, vec3, wgslFn } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any

/**
 * The world's tile in metres, for every ground shader: set with the world (TerrainMaterial.setRoads).
 * One world is drawn at a time, so one uniform serves every material.
 */
export const worldTile: N = uniform(2048)

/** Whole lattice cells across a tile of `size` metres for a frequency of `k` cells per metre (at least one). */
export function tileCells(size: number, k: number): number {
  return Math.max(1, Math.round(size * k))
}

// The body is the same in both languages: wrap the lattice in x and z over whole cells per tile,
// hash z, then y onto it, then x onto that (PCG RXS-M-XS; constants below 2^31 so GLSL ES takes
// them as written), MaterialX's gradients and quintic fade, a trilinear blend, x 0.982.
const tileNoiseWgsl = wgslFn(`
fn tileNoise(at : vec3<f32>, k : vec2<f32>, offset : f32, tile : f32) -> f32 {
  let cells = max(floor(tile * k + vec2<f32>(0.5)), vec2<f32>(1.0));
  let q = vec3<f32>(at.x * cells.x / tile, at.y, at.z * cells.y / tile) + vec3<f32>(offset);
  let i = floor(q);
  let f = q - i;
  let x0 = i.x - cells.x * floor(i.x / cells.x);
  let z0 = i.z - cells.y * floor(i.z / cells.y);
  let x1 = select(x0 + 1.0, 0.0, x0 + 1.0 >= cells.x);
  let z1 = select(z0 + 1.0, 0.0, z0 + 1.0 >= cells.y);
  let y0 = u32(i32(i.y));
  let ux = vec4<u32>(u32(i32(x0)), u32(i32(x1)), u32(i32(x0)), u32(i32(x1)));
  var v = vec4<u32>(u32(i32(z0)), u32(i32(z1)), 0u, 0u);
  var s = v * 747796405u + vec4<u32>(1013904223u);
  var w = ((s >> ((s >> vec4<u32>(28u)) + vec4<u32>(4u))) ^ s) * 277803737u;
  let hz = (w >> vec4<u32>(22u)) ^ w;
  v = vec4<u32>(y0, y0 + 1u, y0, y0 + 1u) + vec4<u32>(hz.x, hz.x, hz.y, hz.y);
  s = v * 747796405u + vec4<u32>(1013904223u);
  w = ((s >> ((s >> vec4<u32>(28u)) + vec4<u32>(4u))) ^ s) * 277803737u;
  let hy = (w >> vec4<u32>(22u)) ^ w;
  v = ux + vec4<u32>(hy.x, hy.x, hy.y, hy.y);
  s = v * 747796405u + vec4<u32>(1013904223u);
  w = ((s >> ((s >> vec4<u32>(28u)) + vec4<u32>(4u))) ^ s) * 277803737u;
  let a = ((w >> vec4<u32>(22u)) ^ w) & vec4<u32>(15u);
  v = ux + vec4<u32>(hy.z, hy.z, hy.w, hy.w);
  s = v * 747796405u + vec4<u32>(1013904223u);
  w = ((s >> ((s >> vec4<u32>(28u)) + vec4<u32>(4u))) ^ s) * 277803737u;
  let b = ((w >> vec4<u32>(22u)) ^ w) & vec4<u32>(15u);
  let g = f - vec3<f32>(1.0);
  let t = f * f * f * (f * (f * 6.0 - vec3<f32>(15.0)) + vec3<f32>(10.0));
  let cx = vec4<f32>(f.x, g.x, f.x, g.x);
  let cy = vec4<f32>(f.y, f.y, g.y, g.y);
  let ua = select(cy, cx, a < vec4<u32>(8u));
  let va = select(select(vec4<f32>(f.z), cx, (a == vec4<u32>(12u)) | (a == vec4<u32>(14u))), cy, a < vec4<u32>(4u));
  let ub = select(cy, cx, b < vec4<u32>(8u));
  let vb = select(select(vec4<f32>(g.z), cx, (b == vec4<u32>(12u)) | (b == vec4<u32>(14u))), cy, b < vec4<u32>(4u));
  let ga = select(ua, -ua, (a & vec4<u32>(1u)) != vec4<u32>(0u)) + select(va, -va, (a & vec4<u32>(2u)) != vec4<u32>(0u));
  let gb = select(ub, -ub, (b & vec4<u32>(1u)) != vec4<u32>(0u)) + select(vb, -vb, (b & vec4<u32>(2u)) != vec4<u32>(0u));
  let n0 = mix(mix(ga.x, ga.y, t.x), mix(ga.z, ga.w, t.x), t.y);
  let n1 = mix(mix(gb.x, gb.y, t.x), mix(gb.z, gb.w, t.x), t.y);
  return mix(n0, n1, t.z) * 0.982;
}
`)

const tileNoiseGlsl = glslFn(`
float tileNoise(vec3 at, vec2 k, float offset, float tile) {
  vec2 cells = max(floor(tile * k + 0.5), vec2(1.0));
  vec3 q = vec3(at.x * cells.x / tile, at.y, at.z * cells.y / tile) + vec3(offset);
  vec3 i = floor(q);
  vec3 f = q - i;
  float x0 = i.x - cells.x * floor(i.x / cells.x);
  float z0 = i.z - cells.y * floor(i.z / cells.y);
  float x1 = x0 + 1.0 >= cells.x ? 0.0 : x0 + 1.0;
  float z1 = z0 + 1.0 >= cells.y ? 0.0 : z0 + 1.0;
  uint y0 = uint(int(i.y));
  uvec4 ux = uvec4(uint(int(x0)), uint(int(x1)), uint(int(x0)), uint(int(x1)));
  uvec4 v = uvec4(uint(int(z0)), uint(int(z1)), 0u, 0u);
  uvec4 s = v * 747796405u + 1013904223u;
  uvec4 w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  uvec4 hz = (w >> 22u) ^ w;
  v = uvec4(y0, y0 + 1u, y0, y0 + 1u) + uvec4(hz.x, hz.x, hz.y, hz.y);
  s = v * 747796405u + 1013904223u; w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  uvec4 hy = (w >> 22u) ^ w;
  v = ux + uvec4(hy.x, hy.x, hy.y, hy.y);
  s = v * 747796405u + 1013904223u; w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  uvec4 a = ((w >> 22u) ^ w) & 15u;
  v = ux + uvec4(hy.z, hy.z, hy.w, hy.w);
  s = v * 747796405u + 1013904223u; w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  uvec4 b = ((w >> 22u) ^ w) & 15u;
  vec3 g = f - 1.0;
  vec3 t = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec4 cx = vec4(f.x, g.x, f.x, g.x), cy = vec4(f.y, f.y, g.y, g.y);
  vec4 ua = mix(cy, cx, lessThan(a, uvec4(8u)));
  vec4 va = mix(mix(vec4(f.z), cx, bvec4(uvec4(equal(a, uvec4(12u))) | uvec4(equal(a, uvec4(14u))))), cy, lessThan(a, uvec4(4u)));
  vec4 ub = mix(cy, cx, lessThan(b, uvec4(8u)));
  vec4 vb = mix(mix(vec4(g.z), cx, bvec4(uvec4(equal(b, uvec4(12u))) | uvec4(equal(b, uvec4(14u))))), cy, lessThan(b, uvec4(4u)));
  vec4 ga = mix(ua, -ua, notEqual(a & 1u, uvec4(0u))) + mix(va, -va, notEqual(a & 2u, uvec4(0u)));
  vec4 gb = mix(ub, -ub, notEqual(b & 1u, uvec4(0u))) + mix(vb, -vb, notEqual(b & 2u, uvec4(0u)));
  float n0 = mix(mix(ga.x, ga.y, t.x), mix(ga.z, ga.w, t.x), t.y);
  float n1 = mix(mix(gb.x, gb.y, t.x), mix(gb.z, gb.w, t.x), t.y);
  return mix(n0, n1, t.z) * 0.982;
}
`)

/**
 * Tile-periodic noise of a world point: the periodic counterpart of
 * `fastNoise3(vec3(at.x * kx, ay, at.z * kz).add(offset))`. `at` is the world position (x and z wrap
 * over `size`), `k` the noise's frequency in cells per metre (one number, or `[kx, kz]` for a grain
 * stretched along one axis), `size` the tile in metres as a node (`worldTile`), `ay` the noise's y
 * coordinate as the caller computes it (often `at.y * k`, another scale or a constant: y does not
 * wrap), and `offset` added to all three coordinates.
 */
export function tileNoise(at: N, k: number | readonly [number, number], size: N, ay: N, offset: number | N = 0): N {
  const [kx, kz] = typeof k === 'number' ? [k, k] : k
  const args = { at: vec3(at.x, ay, at.z), k: vec2(kx, kz), offset: float(offset), tile: size }
  return Fn((_: unknown[], builder: N) =>
    typeof builder?.enableDirective === 'function' ? tileNoiseWgsl(args) : tileNoiseGlsl(args))()
}

/** `tileNoise` with the y coordinate scaled like x and z, as `fastNoise3(at.mul(k).add(offset))` does. */
export function tileNoise3(at: N, k: number, size: N, offset: number | N = 0): N {
  return tileNoise(at, k, size, at.y.mul(k), offset)
}

/**
 * A wave `sin(x * k)` along one horizontal axis, with `k` moved to a whole number of periods per
 * tile so the wave is continuous across the seam.
 */
export function tileSin(x: N, k: number, size: N): N {
  const turns = max(floor(size.mul(k / (2 * Math.PI)).add(0.5)), float(1))
  return sin(x.mul(turns.mul(2 * Math.PI).div(size)))
}

/**
 * Cell `cell` (a vec2 of whole cell indices) of a pattern `period` cells round, wrapped into
 * [0, period): hash this, not the raw index, and a cell pattern repeats exactly with the tile.
 */
export function wrapCells(cell: N, period: N): N {
  return cell.sub(floor(cell.div(period)).mul(period))
}

/** Whole cells of `size` metres across the tile (at least one), as a node. */
export function tileCellsNode(size: N, tile: N = worldTile): N {
  return max(floor(tile.div(size).add(0.5)), float(1))
}

/** For tests: the share by which `tileCells` moves a frequency on a tile (`|kEff / k - 1|`). */
export function tileFrequencyShift(size: number, k: number): number {
  return Math.abs(tileCells(size, k) / (size * k) - 1)
}
