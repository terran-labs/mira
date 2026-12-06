/**
 * The lava and fire value noise is continuous: the four cells that share a lattice corner all
 * give that corner the same value.
 *
 * The bug this catches (issue 362, "a weird checkerboard pattern in the lava"): a rewrite derived
 * three of a cell's corner hashes by adding constants to the first corner's dot product. In
 * float32 that sum rounds differently from each neighbouring cell, the hash turns a last-bit
 * difference into a different random number, and the surface broke into hard-edged squares on
 * every GPU. The shader cannot run here, so this evaluates the same node graph the shader is
 * built from (sprites.ts valueNoiseGraph) in float32 arithmetic, one operation at a time.
 */
import { describe, expect, it } from 'vitest'
import { vec2 } from 'three/tsl'
import { valueNoiseGraph } from '../../src/vehicles/effects/sprites'

// TSL nodes are dynamically typed.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any
const f32 = Math.fround
const LANES = { x: 0, y: 1, z: 2, w: 3 } as const

/** Applies a float32 operation lane by lane; a single value serves every lane of a vector. */
const lanes = (fn: (...v: number[]) => number, ...args: number[][]): number[] =>
  Array.from({ length: Math.max(...args.map(a => a.length)) }, (_, k) => f32(fn(...args.map(a => a[a.length === 1 ? 0 : k]))))

const OPERATORS: Record<string, (a: number, b: number) => number> = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b }
const MATHS: Record<string, (...v: number[]) => number> = {
  floor: Math.floor,
  fract: v => v - Math.floor(v),
  sin: Math.sin,
  // Each step rounded, as a shader's own mix is no more exact than this.
  mix: (a, b, t) => f32(a) + f32(f32(f32(b) - f32(a)) * t),
}

/** The value of a node of the noise graph as float32 lanes, with `input` standing for `at`. */
function evaluate(node: N, input: N, at: number[], done = new Map<N, number[]>()): number[] {
  const known = done.get(node)
  if (known) return known
  const of = (n: N) => evaluate(n, input, at, done)
  let out: number[]
  if (node === input) out = at.map(f32)
  else if (node.isConstNode) out = (typeof node.value === 'number' ? [node.value] : node.value.toArray()).map(f32)
  else if (node.isVarNode) out = of(node.node)
  else if (node.isSplitNode) { const from = of(node.node); out = [...node.components].map((c: keyof typeof LANES) => from[LANES[c]]) }
  else if (node.constructor.name === 'JoinNode') out = node.nodes.flatMap(of)
  else if (node.isOperatorNode && OPERATORS[node.op]) out = lanes(OPERATORS[node.op], of(node.aNode), of(node.bNode))
  else if (node.isMathNode && node.method === 'dot') { const a = of(node.aNode), b = of(node.bNode); out = [a.reduce((sum, v, k) => f32(sum + f32(v * b[k])), 0)] }
  else if (node.isMathNode && MATHS[node.method]) out = lanes(MATHS[node.method], ...[node.aNode, node.bNode, node.cNode].filter(Boolean).map(of))
  else throw new Error(`value noise uses a node this test cannot evaluate: ${node.constructor.name} ${node.op ?? node.method ?? ''}`)
  done.set(node, out)
  return out
}

describe('lava and fire value noise', () => {
  const input = vec2(0, 0)
  const graph = valueNoiseGraph(input)
  const noise = (x: number, y: number) => evaluate(graph, input, [x, y])[0]

  it('gives a lattice corner one value from all four cells that share it', () => {
    // Just inside each of the four cells round a corner the noise is the corner's own hash, to
    // within 3 * EPS^2 of interpolation. A cell that disagrees is off by a random number.
    const EPS = 1 / 1024
    let worst = 0
    // Near the origin, across it, and out where a world's far side and a long clock put the pattern.
    for (const from of [-12, 0, 200, 2000]) for (let cy = from; cy < from + 24; cy++) for (let cx = from; cx < from + 24; cx++) {
      const round = [noise(cx - EPS, cy - EPS), noise(cx + EPS, cy - EPS), noise(cx - EPS, cy + EPS), noise(cx + EPS, cy + EPS)]
      for (const v of round) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThanOrEqual(1) }
      worst = Math.max(worst, Math.max(...round) - Math.min(...round))
    }
    expect(worst).toBeLessThan(1e-3)
  })

  it('varies from corner to corner', () => {
    // A noise that agreed with itself by being flat would pass the test above.
    const values = Array.from({ length: 64 }, (_, k) => noise((k % 8) + 0.001, Math.floor(k / 8) + 0.001))
    expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(0.5)
  })
})
