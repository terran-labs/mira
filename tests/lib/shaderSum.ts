/**
 * The sum a piece of a shader comes to, worked out from its own nodes: no renderer, no hand copy of the formula
 * that could say something else than the shader does. It knows the few kinds of node that arithmetic is made of,
 * with functions, branches and assignments, and refuses any other by name.
 */
import { getCurrentStack, setCurrentStack, stack } from 'three/tsl'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any
const each = (f: (...v: number[]) => number, ...parts: number[][]): number[] =>
  Array.from({ length: Math.max(...parts.map(part => part.length)) }, (_, i) => f(...parts.map(part => part[part.length === 1 ? 0 : i])))
const clamp = (v: number) => Math.min(1, Math.max(0, v))
const OPERATORS: Record<string, (a: number, b: number) => number> = {
  '+': (a, b) => a + b, '-': (a, b) => a - b, '*': (a, b) => a * b, '/': (a, b) => a / b,
  '<': (a, b) => +(a < b), '>': (a, b) => +(a > b), '<=': (a, b) => +(a <= b), '>=': (a, b) => +(a >= b), '&&': (a, b) => a && b, '||': (a, b) => a || b,
}
const METHODS: Record<string, (...v: number[]) => number> = {
  // One pixel, with no neighbour for anything to change towards.
  dFdx: () => 0, dFdy: () => 0,
  max: Math.max, min: Math.min, sqrt: Math.sqrt, abs: Math.abs, floor: Math.floor, fract: v => v - Math.floor(v), sin: Math.sin, cos: Math.cos,
  pow: Math.pow, negate: v => -v, oneMinus: v => 1 - v, clamp: (v, low = 0, high = 1) => Math.min(high, Math.max(low, v)),
  mix: (a, b, t) => a + (b - a) * t,
  smoothstep: (low, high, x) => { const t = clamp((x - low) / (high - low)); return t * t * (3 - 2 * t) },
}

/** What a pixel has been given, and what the shader has written since: by node, by name for a property and a mesh's own attribute, or by the image for a texture, which is then that one colour all over. */
export type Known = Map<unknown, number[]>
const keyOf = (node: N): unknown => node.isPropertyNode && node.name ? node.name : node.type === 'AttributeNode' ? node.getAttributeName() : node
/** What a uniform's own update asks of a frame. With no camera, view space is the world's own. */
const FRAME: N = { renderer: { toneMappingExposure: 1 }, camera: null }

/** Runs a piece of a shader's own code, statement by statement, and gives what it returns. */
export function runShader(code: (...inputs: N[]) => N, known: Known = new Map(), inputs: N[] = []): number[] {
  const before = getCurrentStack(), own: N = stack()
  setCurrentStack(own)
  let result: N
  try { result = code(...inputs) } finally { setCurrentStack(before) }
  for (const node of own.nodes as N[]) sumOf(node, known)
  return result === undefined || result === null ? [] : sumOf(result, known)
}

export function sumOf(node: N, known: Known = new Map()): number[] {
  if (typeof node === 'number') return [node]
  const held = known.get(keyOf(node))
  if (held) return held
  const sum = (part: N) => sumOf(part, known)
  if (node.isTextureNode) {
    const colour = known.get(node.value)
    if (!colour) throw new Error(`no colour given for the texture ${node.value?.name}`)
    return colour
  }
  if (node.isUniformNode) node.update?.(FRAME)
  if (node.isConstNode || node.isUniformNode) return typeof node.value === 'number' ? [node.value] : node.value.toArray()
  if (node.node?.type === 'UniformArrayNode') {
    const list = node.node
    list.value ??= [] // its update copies into a buffer that only a built shader has
    list.update(FRAME)
    const one = list.array[sum(node.indexNode)[0]]
    return typeof one === 'number' ? [one] : one.toArray()
  }
  if (node.isVarNode) { const value = sum(node.node); known.set(node, value); return value }
  // A struct is the row of its members' numbers, and knows each by name.
  if (node.type === 'StructNode') {
    const members = new Map(Object.entries(node.values as Record<string, N>).map(([name, value]) => [name, sum(value)]))
    return Object.assign([...members.values()].flat(), { members })
  }
  if (node.isMemberNode) return (sum(node.structNode) as N).members.get(node.property)
  if (node.type === 'ConvertNode') return sum(node.node)
  if (node.isSplitNode || node.type === 'SplitNode') { const from = sum(node.node); return [...node.components as string].map(c => from['xyzwrgba'.indexOf(c) % 4]) }
  if (node.type === 'JoinNode') return (node.nodes as N[]).flatMap(sum)
  if (node.isAssignNode) {
    const value = sum(node.sourceNode), to = node.targetNode
    if (!(to.isSplitNode || to.type === 'SplitNode')) { known.set(keyOf(to), value); return value }
    const whole = [...sum(to.node)]
    ;[...to.components as string].forEach((c, i) => { whole['xyzwrgba'.indexOf(c) % 4] = value[value.length === 1 ? 0 : i] })
    known.set(keyOf(to.node), whole)
    return value
  }
  if (node.isShaderCallNodeInternal) {
    const { jsFunc } = node.shaderNode, inputs = node.rawInputs
    return runShader(() => inputs?.length || jsFunc.length > 1 ? jsFunc(inputs ?? [], {}) : jsFunc({}), known)
  }
  if (node.type === 'ConditionalNode') {
    const way = sum(node.condNode)[0] ? node.ifNode : node.elseNode
    if (!way) return []
    return way.jsFunc ? runShader(way.jsFunc, known) : sum(way)
  }
  if (node.isOperatorNode && node.op === '*') {
    const a = sum(node.aNode), b = sum(node.bNode)
    // A matrix, column by column, times a vector.
    if (a.length === 16 && b.length === 4) return b.map((_, row) => b.reduce((total, v, column) => total + a[column * 4 + row] * v, 0))
    return each(OPERATORS['*'], a, b)
  }
  if (node.isOperatorNode && OPERATORS[node.op]) return each(OPERATORS[node.op], sum(node.aNode), sum(node.bNode))
  if (node.isMathNode) {
    const parts = [node.aNode, node.bNode, node.cNode].filter(part => part !== null && part !== undefined).map(sum)
    if (node.method === 'dot') return [parts[0].reduce((total, v, i) => total + v * parts[1][i], 0)]
    if (node.method === 'length') return [Math.hypot(...parts[0])]
    if (node.method === 'normalize') { const long = Math.hypot(...parts[0]); return parts[0].map(v => v / long) }
    if (METHODS[node.method]) return each(METHODS[node.method], ...parts)
  }
  throw new Error(`no sum for a ${node.type} ${node.op ?? node.method ?? ''}`)
}
