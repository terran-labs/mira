/**
 * The sum a piece of a shader comes to, worked out from its own nodes: no renderer, no hand copy of the formula
 * that could say something else than the shader does. It knows the few kinds of node that arithmetic is made of
 * and refuses any other by name.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
const each = (f: (...v: number[]) => number, ...parts: number[][]): number[] =>
  Array.from({ length: Math.max(...parts.map(part => part.length)) }, (_, i) => f(...parts.map(part => part[part.length === 1 ? 0 : i])))
const clamp = (v: number) => Math.min(1, Math.max(0, v))
const OPERATORS: Record<string, (a: number, b: number) => number> = { '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b }
const METHODS: Record<string, (...v: number[]) => number> = {
  max: Math.max, min: Math.min, pow: Math.pow, clamp: (v, low, high) => Math.min(high, Math.max(low, v)), sqrt: Math.sqrt, abs: Math.abs, negate: v => -v, sin: Math.sin, cos: Math.cos,
  mix: (a, b, t) => a + (b - a) * t,
  smoothstep: (low, high, x) => { const t = clamp((x - low) / (high - low)); return t * t * (3 - 2 * t) },
}

export function sumOf(node: N): number[] {
  if (typeof node === 'number') return [node]
  if (node.isConstNode || node.isUniformNode) return typeof node.value === 'number' ? [node.value] : node.value.toArray()
  if (node.isVarNode || node.type === 'ConvertNode') return sumOf(node.node)
  if (node.isSplitNode || node.type === 'SplitNode') { const from = sumOf(node.node); return [...node.components as string].map(c => from['xyzwrgba'.indexOf(c) % 4]) }
  if (node.type === 'JoinNode') return (node.nodes as N[]).flatMap(sumOf)
  if (node.isOperatorNode && OPERATORS[node.op]) return each(OPERATORS[node.op], sumOf(node.aNode), sumOf(node.bNode))
  if (node.isMathNode) {
    const parts = [node.aNode, node.bNode, node.cNode].filter(Boolean).map(sumOf)
    if (node.method === 'dot') return [parts[0].reduce((sum, v, i) => sum + v * parts[1][i], 0)]
    if (METHODS[node.method]) return each(METHODS[node.method], ...parts)
  }
  throw new Error(`no sum for a ${node.type} ${node.op ?? node.method ?? ''}`)
}
