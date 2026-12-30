import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { cameraPosition, normalView, positionViewDirection, positionWorld, time } from 'three/tsl'
import { params } from '../../shared/params'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { mineralSpring, springMaterial, springStandIn } from '../../src/world/terrain/caves/mineralSpring'
import { buildStages } from '../lib/shaderScope'

type Val = number | number[]
interface EvalCtx {
  flow: [number, number, number, number]
  time: number
  normalView: [number, number, number]
  viewDir: [number, number, number]
  posWorld: [number, number, number]
  camPos: [number, number, number]
}

const asVec = (v: Val, len: number): number[] => (Array.isArray(v) ? v : Array(len).fill(v))
const mapBin = (a: Val, b: Val, fn: (x: number, y: number) => number): Val => {
  if (!Array.isArray(a) && !Array.isArray(b)) return fn(a, b)
  const n = Array.isArray(a) ? a.length : (b as number[]).length
  const va = asVec(a, n), vb = asVec(b, n)
  return va.map((x, i) => fn(x, vb[i]))
}
const mapTri = (a: Val, b: Val, c: Val, fn: (x: number, y: number, z: number) => number): Val => {
  if (!Array.isArray(a) && !Array.isArray(b) && !Array.isArray(c)) return fn(a, b, c)
  const n = Math.max(Array.isArray(a) ? a.length : 1, Array.isArray(b) ? b.length : 1, Array.isArray(c) ? c.length : 1)
  const va = asVec(a, n), vb = asVec(b, n), vc = asVec(c, n)
  return va.map((x, i) => fn(x, vb[i], vc[i]))
}
const mapUn = (a: Val, fn: (x: number) => number): Val => (Array.isArray(a) ? a.map(fn) : fn(a))
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/** Directly evaluate a TSL expression graph from `springMaterial()` with zero duplicated shader math. */
function evalTsl(node: unknown, ctx: EvalCtx): Val {
  if (node === time) return ctx.time
  if (node === normalView) return [...ctx.normalView]
  if (node === positionViewDirection) return [...ctx.viewDir]
  if (node === positionWorld) return [...ctx.posWorld]
  if (node === cameraPosition) return [...ctx.camPos]
  const n = node as Record<string, unknown>
  const type = String(n.type ?? n.constructor?.name ?? '')
  if (n.isConstNode || type === 'ConstNode') {
    const v = n.value as number | { toArray?: () => number[] }
    if (typeof v === 'number') return v
    if (v && typeof v === 'object' && typeof v.toArray === 'function') return v.toArray()
    throw new Error(`Unsupported ConstNode value: ${String(v)}`)
  }
  if (n.isAttributeNode || type === 'AttributeNode') {
    if (n._attributeName === 'springFlow' || n.attributeName === 'springFlow') return [...ctx.flow]
    throw new Error(`Unsupported AttributeNode: ${String(n._attributeName ?? n.attributeName)}`)
  }
  if (n.isConvertNode || type === 'ConvertNode') {
    const v = evalTsl(n.node, ctx)
    const ct = String(n.convertTo ?? '')
    if (ct === 'vec3') return asVec(v, 3)
    if (ct === 'vec2') return asVec(v, 2)
    if (ct === 'float') return Array.isArray(v) ? v[0] : v
    return v
  }
  if (n.isJoinNode || type === 'JoinNode') {
    const out: number[] = []
    for (const child of n.nodes as unknown[]) {
      const v = evalTsl(child, ctx)
      if (Array.isArray(v)) out.push(...v)
      else out.push(v)
    }
    return out
  }
  if (n.isSplitNode || type === 'SplitNode') {
    const v = asVec(evalTsl(n.node, ctx), 4)
    const comps = String(n.components ?? '')
    const idx = (ch: string) => ({ x: 0, y: 1, z: 2, w: 3, r: 0, g: 1, b: 2, a: 3 }[ch] ?? 0)
    if (comps.length === 1) return v[idx(comps)]
    return [...comps].map(c => v[idx(c)])
  }
  if (n.isOperatorNode || type === 'OperatorNode') {
    const a = evalTsl(n.aNode, ctx), b = evalTsl(n.bNode, ctx)
    switch (n.op) {
      case '+': return mapBin(a, b, (x, y) => x + y)
      case '-': return mapBin(a, b, (x, y) => x - y)
      case '*': return mapBin(a, b, (x, y) => x * y)
      case '/': return mapBin(a, b, (x, y) => x / y)
      case '<': return (a as number) < (b as number) ? 1 : 0
      case '>': return (a as number) > (b as number) ? 1 : 0
      default: throw new Error(`Unsupported OperatorNode op: ${String(n.op)}`)
    }
  }
  if (n.isConditionalNode || n.isCondNode || type === 'ConditionalNode' || type === 'CondNode') {
    const cond = evalTsl(n.condNode, ctx)
    return (Array.isArray(cond) ? cond[0] : cond) ? evalTsl(n.ifNode, ctx) : evalTsl(n.elseNode, ctx)
  }
  if (n.isMathNode || type === 'MathNode') {
    const a = evalTsl(n.aNode, ctx)
    const b = n.bNode ? evalTsl(n.bNode, ctx) : undefined
    const c = n.cNode ? evalTsl(n.cNode, ctx) : undefined
    switch (n.method) {
      case 'abs': return mapUn(a, Math.abs)
      case 'sin': return mapUn(a, Math.sin)
      case 'negate': return mapUn(a, x => -x)
      case 'oneMinus': return mapUn(a, x => 1 - x)
      case 'clamp': return mapTri(a, b!, c!, (x, lo, hi) => Math.max(lo, Math.min(hi, x)))
      case 'max': return mapBin(a, b!, Math.max)
      case 'min': return mapBin(a, b!, Math.min)
      case 'pow': return mapBin(a, b!, Math.pow)
      case 'mix': return mapTri(a, b!, c!, (x, y, t) => x + (y - x) * t)
      case 'smoothstep': return mapTri(a, b!, c!, (e0, e1, x) => smooth(e0, e1, x))
      case 'length': {
        const va = asVec(a, 1)
        return Math.hypot(...va)
      }
      case 'normalize': {
        const va = asVec(a, 3)
        const l = Math.hypot(...va) || 1
        return va.map(x => x / l)
      }
      case 'dot': {
        const va = asVec(a, 3), vb = asVec(b!, va.length)
        return va.reduce((s, x, i) => s + x * vb[i], 0)
      }
      case 'refract': {
        const I = asVec(a, 3), N = asVec(b!, 3), eta = c as number
        const dni = N[0] * I[0] + N[1] * I[1] + N[2] * I[2]
        const k = 1 - eta * eta * (1 - dni * dni)
        if (k < 0) return [0, 0, 0]
        const s = eta * dni + Math.sqrt(k)
        return [eta * I[0] - s * N[0], eta * I[1] - s * N[1], eta * I[2] - s * N[2]]
      }
      default: throw new Error(`Unsupported MathNode method: ${String(n.method)}`)
    }
  }
  if (n.isVarNode || n.isTempNode) {
    if (n.node) return evalTsl(n.node, ctx)
  }
  throw new Error(`Unsupported TSL node type: ${type}`)
}

const original = params.snapshot('all')
afterAll(() => { params.applySnapshot(original, 'preset'); snapSeaLevel() })

describe('cave wall spring film never paints self-lit or striped patches onto a dark wall (#1561)', () => {
  it('emits zero light and stays stripe-free across every wall-film vertex of Mire 562949', () => {
    applyPlanet('swamp', 562949, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed('swamp') })
    snapSeaLevel()
    const data = generateTerrain(562949, currentTerrainSettings())
    sealSeam(data)
    applyRealHoleOpenings(data)
    const cave = data.caverns!.find(c => Math.hypot(c.x - 639, c.z - 399) < 3)!
    const vol = buildCavernVolume(data, cave, 1)
    const spring = mineralSpring(cave, vol)
    const mat = springMaterial()
    try {
      const flow = spring.geometry.getAttribute('springFlow')
      let filmChecked = 0
      const baseCtx = (f: [number, number, number, number], time: number, nz: number): EvalCtx => ({
        flow: f,
        time,
        normalView: [0, 0, 1],
        viewDir: [Math.sqrt(1 - nz * nz), 0, nz],
        posWorld: [0, 2, -18],
        camPos: [0, 2, 0],
      })
      for (let i = 0; i < flow.count; i++) {
        const fz = flow.getZ(i), fw = flow.getW(i)
        if (fz > -1.9 || fw <= 0.01) continue
        filmChecked++
        for (const t of [0, 0.37, 1.13, 2.51]) {
          const ctx = baseCtx([flow.getX(i), flow.getY(i), fz, fw], t, 0.75)
          const em = asVec(evalTsl(mat.emissiveNode, ctx), 3)
          expect(em[0]).toBe(0)
          expect(em[1]).toBe(0)
          expect(em[2]).toBe(0)
          const op = evalTsl(mat.opacityNode, ctx) as number
          expect(Number.isFinite(op)).toBe(true)
          expect(op).toBeGreaterThanOrEqual(0)
          expect(op).toBeLessThanOrEqual(0.35)
        }
      }
      expect(filmChecked).toBeGreaterThan(20)

      // At fixed film weight and view angle, opacity must not oscillate as a periodic grating across wall depth, height, or time.
      const samples: number[] = []
      for (let u = 8; u <= 13; u += 0.1) {
        for (const h of [1.2, 3.5, 6.4]) {
          for (const t of [0, 0.5, 1.2]) {
            samples.push(evalTsl(mat.opacityNode, baseCtx([0.8, u, -2 - h, 0.7], t, 0.8)) as number)
          }
        }
      }
      expect(Math.max(...samples) - Math.min(...samples)).toBeLessThan(1e-6)
    } finally {
      spring.geometry.dispose()
    }
  }, 20_000)

  it('preserves pool grazing reflections and legacy waterfall emission while compiling cleanly with zero textures', () => {
    const mat = springMaterial()
    // Pool surface below lip at grazing angle (f.z = -1 desert, -1.5 Mire) keeps its reflection and absorption.
    for (const fz of [-1, -1.5]) {
      const ctx: EvalCtx = {
        flow: [-3.5, 0.1, fz, 0.4],
        time: 0.2,
        normalView: [0, 1, 0],
        viewDir: [0, 0.15, 0.988],
        posWorld: [0, 0, -10],
        camPos: [0, 1.5, 0],
      }
      const em = asVec(evalTsl(mat.emissiveNode, ctx), 3)
      expect(Math.max(...em)).toBeGreaterThan(0.005)
      expect(evalTsl(mat.opacityNode, ctx) as number).toBeGreaterThan(0.5)
    }
    // Legacy free-falling curtain (f.z > 1) keeps its reflected sheen.
    const curtainEm = asVec(evalTsl(mat.emissiveNode, {
      flow: [0.2, 0.3, 2.5, 0.6],
      time: 0.4,
      normalView: [0, 0, 1],
      viewDir: [0, 0.2, 0.98],
      posWorld: [0, 3, -8],
      camPos: [0, 2, 0],
    }), 3)
    expect(Math.max(...curtainEm)).toBeGreaterThan(0.01)

    // Compiles on both WebGPU (WGSL) and WebGL 2 (GLSL) with zero texture bindings of its own.
    const mesh = springStandIn()
    try {
      const wgsl = buildStages(mesh, THREE.WGSLNodeBuilder).fragment
      const glsl = buildStages(mesh, THREE.GLSLNodeBuilder).fragment
      expect(wgsl.length).toBeGreaterThan(100)
      expect(glsl.length).toBeGreaterThan(100)
      for (const node of [mat.colorNode, mat.emissiveNode, mat.opacityNode, mat.roughnessNode, mat.normalNode]) {
        let textures = 0
        node?.traverse((n: unknown) => { if ((n as { isTextureNode?: boolean }).isTextureNode) textures++ })
        expect(textures).toBe(0)
      }
    } finally {
      mesh.geometry.dispose()
    }
  })
})
