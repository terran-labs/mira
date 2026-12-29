/**
 * World arch (#993): does leaving a layer out where a sight line passes over all its land change the painted picture?
 *
 *   npx tsx tools/dev/world-arch/farview-skip.ts [recipe:seed ...] [--lines 100000] [--made-up] [--old <another FarView.ts>]
 *
 * With no worlds named: Desert and Fire. Each world is generated and painted here as the game's painter does it
 * (FarView.ts `paintPiece`: twelve pieces, one sample a pixel, smoothed down, eight bits), from both sides of its arch.
 * Then `--lines` sight lines a side go through the opening, from eyes all about it, and each is looked up twice by the
 * opening's own shader: `landAt`'s nodes turned into plain JavaScript, every step rounded to the 32 bits a GPU has.
 * Once as it is, and once with every layer searched. `--old` takes the second from another copy of the file instead.
 * SAME or DIFFERENT for each side, by how much at most, and how many times a line reads the pictures each way.
 *
 * `--made-up` generates no world: every pixel up to where a layer is said to be clear is random land, and so are the rows and the planet;
 * then the painter's own picture of some plain round hills by a sea.
 * Real worlds take a build machine; made up ones a few seconds anywhere. No GPU, no browser.
 */
import { registerHooks } from 'node:module'
import * as THREE from 'three/webgpu'
import { getCurrentStack, setCurrentStack, stack, uniform } from 'three/tsl'
import { canonicalSeed } from '../../../shared/publicWorldIdentity'
import { orthonormalPortalFrame } from '../../../src/gear/portal/portalMath'
import { ARCH_OPENING_HEIGHT, ARCH_RING_CENTRE_Y, ARCH_RING_RADIUS, archExitPose, type ArchDestination, type ArchSite } from '../../../src/world/arch/contract'
import { FAR_LAYERS, FAR_LAYERS_ARC, FAR_LAYERS_HEIGHT, FAR_LAYERS_SLICES, FAR_LAYERS_WIDTH, FAR_PICTURE_BACK, FAR_PICTURE_EYE, farRows, farWorldRows, type FarRows } from '../../../src/world/arch/farLayers'
import { FAR_FINE_CUT, FAR_FINE_REACH, FAR_MESH_SIDE, buildFarDeck, buildFarFineMesh, buildFarMesh, farMeshIndices } from '../../../src/world/arch/farMesh'
import { horizonFall } from '../../../src/world/arch/farSight'
import { FAR_PAINT_GROW, FAR_PAINT_ROWS } from '../../../src/world/arch/farViewParams'
import { FAR_FINE_SIDE, buildFarWorld, farPlanetRadius, farRecipe } from '../../../src/world/arch/farWorld'

type N = any
const args = process.argv.slice(2), take = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args.splice(i, 2)[1] }
const LINES = Number(take('--lines') ?? 100000), OLD = take('--old'), madeUp = args.includes('--made-up'), named = args.filter(a => !a.startsWith('--'))
const W = FAR_LAYERS_WIDTH, H = FAR_LAYERS_HEIGHT

// -------------------------------------------------------------------------------------
// The shader's nodes as plain JavaScript.
// -------------------------------------------------------------------------------------

// Its stylesheets, and Vite's own flag, are nothing to Node.
registerHooks({ load: (url, context, next) => {
  if (/\.css(\?|$)/.test(url)) return { format: 'module', source: 'export default ""', shortCircuit: true }
  const got = next(url, context)
  return got.source && /\/src\/.*\.ts/.test(url) ? { ...got, source: String(got.source).replaceAll('import.meta.env.DEV', 'false') } : got
} })

interface Picture { light: Float32Array; places: Float32Array; spare: Float32Array }
type LandAt = (inputs: Record<string, readonly number[]>, picture: Picture) => number[]
const reads = { count: 0 }
/** A read between pixels as a GPU makes it: shares of 1/256, no farther than the edge. */
function read(from: Float32Array, wide: number, u: number, v: number): number[] {
  reads.count++
  const x = Math.round((Math.fround(u * W) - 0.5) * 256) / 256, y = Math.round((Math.fround(v * H) - 0.5) * 256) / 256, x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0
  const at = (i: number, j: number): number => (Math.min(H - 1, Math.max(0, j)) * W + Math.min(W - 1, Math.max(0, i))) * wide
  const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1), out = [0, 0, 0, 1]
  for (let k = 0; k < wide; k++) out[k] = Math.fround((from[a + k] * (1 - fx) + from[b + k] * fx) * (1 - fy) + (from[c + k] * (1 - fx) + from[d + k] * fx) * fy)
  return out
}

const VIEWS = ['uView', 'uPainter', 'uInvR', 'uSpare'] as const
async function compile(file: string): Promise<LandAt> {
  const { FarView } = await import(file) as { FarView: new (options: unknown) => N }
  const renderer = { coordinateSystem: THREE.WebGPUCoordinateSystem, toneMappingExposure: 1, autoClear: true, getRenderTarget: () => null, setRenderTarget() {}, render() {}, getClearColor() {}, getClearAlpha: () => 1, setClearColor() {} }
  const view = new FarView({ renderer, tier: () => 0, worker: false, holdGround: true, curve: false }), sight = { across: uniform(0), up: uniform(0), out: uniform(1) } as Record<string, N>
  const known = new Map<N, string>([...Object.entries(sight), ...VIEWS.map(name => [name, view[name]] as const), ...view.uRows.map((rows: N, k: number) => [`rows${k}`, rows] as const)].map(([name, node]) => [node, name]))
  const pictures = new Map<unknown, string>([[view.layers.textures[0], 'light'], [view.layers.textures[1], 'places'], [view.spare.texture, 'spare']])
  let names = 0
  const vars = new Map<N, string[]>(), out: string[] = []
  /** The numbers of an expression, each under a name of its own: what is asked for twice in one statement is worked out once. */
  const read1 = (root: N): string[] => {
    const done = new Map<N, string[]>()
    const keep = (parts: string[], round = true): string[] => parts.map(p => { const name = `v${names++}`; out.push(`const ${name} = ${round ? `R(${p})` : p}`); return name })
    const wide = (a: string[], n: number): string[] => { if (a.length === n) return a; if (a.length === 1) return Array(n).fill(a[0]); throw new Error(`${a.length} numbers for ${n}`) }
    const go = (n: N): string[] => {
      const had = vars.get(n) ?? done.get(n)
      if (had) return had
      const type: string = n.constructor.name, input = known.get(n)
      let r: string[]
      if (input) { const v = n.value; r = typeof v === 'number' ? [`I.${input}[0]`] : v.toArray().map((_: number, k: number) => `I.${input}[${k}]`) }
      else if (n.isConstNode) { const v = n.value; r = (typeof v === 'number' ? [v] : typeof v === 'boolean' ? [Number(v)] : v.toArray()).map((x: number) => `R(${x})`) }
      else if (n.isTextureNode) {
        const at = go(n.uvNode), name = pictures.get(n.value), t = `v${names++}`
        if (!name) throw new Error('a picture that is not one of the painted ones')
        out.push(`const ${t} = T(P.${name}, ${name === 'places' ? 1 : 4}, ${at[0]}, ${at[1]})`)
        r = [0, 1, 2, 3].map(k => `${t}[${k}]`)
      } else if (type === 'SplitNode') { const a = go(n.node); r = [...n.components].map((c: string) => a['xyzwrgba'.indexOf(c) % 4]) }
      else if (type === 'JoinNode') r = n.nodes.flatMap((x: N) => go(x))
      else if (type === 'ConvertNode') { const a = go(n.node), w = Number(/\d/.exec(n.convertTo)?.[0] ?? 1); r = a.length > w ? a.slice(0, w) : wide(a, w) }
      else if (type === 'OperatorNode') {
        const a = go(n.aNode), b = n.bNode ? go(n.bNode) : [], w = Math.max(a.length, b.length), x = wide(a, w), y = b.length ? wide(b, w) : []
        r = /^[-+*/]$/.test(n.op) ? keep(x.map((v, k) => `${v} ${n.op} ${y[k]}`)) : keep(x.map((v, k) => (b.length ? `(${v} ${n.op} ${y[k]})` : `${n.op}${v}`)), false)
      } else if (type === 'MathNode') {
        const m: string = n.method, a = go(n.aNode), b = n.bNode ? go(n.bNode) : [], c = n.cNode ? go(n.cNode) : [], w = Math.max(a.length, b.length, c.length), [x, y, z] = [a, b, c].map(p => (p.length ? wide(p, w) : []))
        if (m === 'length') r = keep([`Math.sqrt(${a.map(v => `R(${v} * ${v})`).join(' + ')})`])
        else if (m === 'dot') r = keep([a.map((v, k) => `R(${v} * ${y[k]})`).join(' + ')])
        else if (m === 'negate') r = keep(x.map(v => `-${v}`))
        else if (m === 'not') r = keep(x.map(v => `!${v}`), false)
        else if (m === 'atan' && b.length) r = keep(x.map((v, k) => `Math.atan2(${v}, ${y[k]})`))
        else if (m === 'clamp') r = keep(x.map((v, k) => `Math.min(Math.max(${v}, ${y[k]}), ${z[k]})`))
        else if (m === 'step') r = keep(x.map((v, k) => `${y[k]} >= ${v} ? 1 : 0`))
        else if (['max', 'min', 'sqrt', 'abs', 'sin', 'cos', 'exp'].includes(m)) r = keep(x.map((v, k) => `Math.${m}(${b.length ? `${v}, ${y[k]}` : v})`))
        else throw new Error(`no ${m} here yet`)
      } else if (type === 'ConditionalNode') {
        const test = go(n.condNode)[0], a = go(n.ifNode), b = go(n.elseNode), w = Math.max(a.length, b.length), x = wide(a, w), y = wide(b, w)
        r = keep(x.map((v, k) => `${test} ? ${v} : ${y[k]}`), false)
      } else if (n.isShaderCallNodeInternal) {
        // One of the shader's own functions: its lines written here, for these inputs.
        const given = n.rawInputs.map((x: N) => { const parts = go(x), stand = uniform(parts.length === 1 ? 0 : parts.length === 2 ? new THREE.Vector2() : parts.length === 3 ? new THREE.Vector3() : new THREE.Vector4()); vars.set(stand, parts); return stand })
        r = go(within(() => n.shaderNode.jsFunc(given)))
      } else if (n.node) r = go(n.node)
      else throw new Error(`no ${type} here yet`)
      done.set(n, r)
      return r
    }
    return go(root)
  }
  /** What `body` adds to a shader's list of statements, in its order. */
  const within = (body: () => N): N => {
    const list: N = stack(), before = getCurrentStack()
    let last: N
    setCurrentStack(list)
    try { last = body() } finally { setCurrentStack(before) }
    for (const s of list.nodes) {
      const type: string = s.constructor.name
      if (type === 'VarNode') {
        const parts = read1(s.node), own = parts.map(() => `x${names++}`)
        own.forEach((name, k) => out.push(`let ${name} = ${parts[k]}`))
        vars.set(s, own)
      } else if (type === 'AssignNode') {
        const parts = read1(s.sourceNode), to = vars.get(s.targetNode)
        if (!to) throw new Error('something other than a variable is set')
        to.forEach((name, k) => out.push(`${name} = ${parts[parts.length === 1 ? 0 : k]}`))
      } else if (type === 'ConditionalNode' && s.ifNode.jsFunc) {
        out.push(`if (${read1(s.condNode)[0]}) {`)
        within(s.ifNode.jsFunc)
        out.push('}')
        if (s.elseNode) throw new Error('no other branch here yet')
      } else if (!/^(Join|Operator|Math|Split|Convert|Texture|Const|Conditional|ShaderCall)Node(Internal)?$/.test(type)) throw new Error(`no statement ${type} here yet`) // those are worked out where they are used
    }
    return last
  }
  const result = within(() => view.landAt(view.layers, view.spare.texture, sight.across, sight.up, sight.out)), at = read1(result)
  view.dispose()
  const run = new Function('R', 'T', 'I', 'P', `${out.join('\n')}\nreturn [${at.join(', ')}]`)
  return (inputs, picture) => run(Math.fround, read, inputs, picture)
}

// -------------------------------------------------------------------------------------
// The painter.
// -------------------------------------------------------------------------------------

/** A shape's corners: across and out from the painter on flat ground, their true height, and where the planet's curve draws them. */
interface Shape { at: Float32Array; indices: ArrayLike<number>; cut: 'sea' | 'coarse' | null; deep: boolean }
const eight = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 255) / 255
const half = (v: number): number => THREE.DataUtils.fromHalfFloat(THREE.DataUtils.toHalfFloat(v))

interface Land { positions: ArrayLike<number>; indices: ArrayLike<number>; cut: Shape['cut']; deep: boolean }
/** One side of a world's arch, painted. The colours are only told apart by place: nothing here is lit. */
function paint(shapes: readonly Land[], rows: FarRows, eye: { y: number; right: readonly number[]; n: readonly number[] }, radius: number, sea: number): Picture {
  const light = new Float32Array(W * H * 4), places = new Float32Array(W * H), spare = new Float32Array(W * H * 4)
  const drawn: Shape[] = shapes.map(({ positions, indices, cut, deep }) => {
    const at = new Float32Array(positions.length / 3 * 5)
    for (let i = 0, o = 0; i < positions.length; i += 3, o += 5) {
      const x = positions[i] + eye.n[0] * FAR_PICTURE_BACK, y = positions[i + 1], z = positions[i + 2] + eye.n[2] * FAR_PICTURE_BACK
      const across = -(x * eye.right[0] + z * eye.right[2]), out = x * eye.n[0] + z * eye.n[2], d = Math.max(Math.hypot(across, out), 1e-4), t = Math.min(d / radius, Math.PI), k = radius > 0 && radius < 1e8 ? (radius + y) * Math.sin(t) / d : 1
      at[o] = across; at[o + 1] = out; at[o + 2] = y; at[o + 3] = k; at[o + 4] = (radius < 1e8 ? (radius + y) * Math.cos(t) - radius : y) - eye.y
    }
    return { at, indices, cut, deep }
  })
  const slice = W / FAR_LAYERS_SLICES, wide = Math.round(slice * FAR_PAINT_GROW), tall = Math.round(FAR_PAINT_ROWS * FAR_PAINT_GROW), side = Math.tan(FAR_LAYERS_ARC / FAR_LAYERS_SLICES / 2), spread = 1 / Math.cos(FAR_LAYERS_ARC / FAR_LAYERS_SLICES / 2)
  const through = new Float32Array(wide * tall * 4), far = new Float32Array(wide * tall), depth = new Float32Array(wide * tall)
  for (let s = 0; s < FAR_LAYERS_SLICES; s++) FAR_LAYERS.forEach((layer, k) => {
    const middle = (s + 0.5) / FAR_LAYERS_SLICES, turn = (middle - 0.5) * FAR_LAYERS_ARC, c = Math.cos(turn), sn = Math.sin(turn), [low, high] = rows[k]
    const under = Math.min(low, low * spread), over = Math.max(high, high * spread), used = Math.round(layer.rows * FAR_PAINT_GROW), end = k < FAR_LAYERS.length - 1 ? layer.to : 60000
    through.fill(0); far.fill(0); depth.fill(Infinity)
    for (const { at, indices, cut, deep } of drawn) {
      // Corners as the slice's camera has them: across, up, ahead, then flat across, flat out and true height.
      const corner = (i: number): number[] => { const o = i * 5, m = at[o + 3], x = at[o] * m, z = at[o + 1] * m; return [x * c - z * sn, at[o + 4], x * sn + z * c, at[o], at[o + 1], at[o + 2]] }
      for (let i = 0; i < indices.length; i += 3) {
        const three = [corner(indices[i]), corner(indices[i + 1]), corner(indices[i + 2])]
        if (three.every(p => p[2] < layer.from) || three.every(p => p[2] > end) || three.every(p => p[0] > side * p[2]) || three.every(p => p[0] < -side * p[2])) continue
        const poly: number[][] = []
        three.forEach((p, j) => {
          const q = three[(j + 1) % 3], pin = p[2] >= layer.from, qin = q[2] >= layer.from
          if (pin) poly.push(p)
          if (pin !== qin) { const f = (layer.from - p[2]) / (q[2] - p[2]); poly.push(p.map((v, a) => v + (q[a] - v) * f)) }
        })
        for (let j = 1; j + 1 < poly.length; j++) fillTriangle(poly[0], poly[j], poly[j + 1], cut, deep)
      }
    }
    function fillTriangle(a: number[], b: number[], d: number[], cut: Shape['cut'], deep: boolean): void {
      const put = (p: number[]): [number, number, number] => [(p[0] / p[2] / side + 1) / 2 * wide, (over - p[1] / p[2]) / (over - under) * used, 1 / p[2]]
      const A = put(a), B = put(b), D = put(d), area = (B[0] - A[0]) * (D[1] - A[1]) - (B[1] - A[1]) * (D[0] - A[0])
      if (!(Math.abs(area) > 1e-9)) return
      const top = Math.max(0, Math.ceil(Math.min(A[1], B[1], D[1]) - 0.5)), foot = Math.min(used - 1, Math.floor(Math.max(A[1], B[1], D[1]) - 0.5))
      const left = Math.max(0, Math.ceil(Math.min(A[0], B[0], D[0]) - 0.5)), right = Math.min(wide - 1, Math.floor(Math.max(A[0], B[0], D[0]) - 0.5))
      for (let y = top; y <= foot; y++) for (let x = left; x <= right; x++) {
        const px = x + 0.5, py = y + 0.5, u = ((px - A[0]) * (D[1] - A[1]) - (py - A[1]) * (D[0] - A[0])) / area, v = ((B[0] - A[0]) * (py - A[1]) - (B[1] - A[1]) * (px - A[0])) / area, w = 1 - u - v
        if (u < 0 || v < 0 || w < 0) continue
        const z = 1 / (w * A[2] + u * B[2] + v * D[2]), at = y * wide + x
        if (z > end || z > depth[at]) continue
        const flat = (n: number): number => (w * A[2] * a[n] + u * B[2] * b[n] + v * D[2] * d[n]) * z, across = flat(3), out = flat(4), high = flat(5)
        if (cut && high < sea) continue
        if (cut === 'coarse') { const gx = -across * eye.right[0] + (out - FAR_PICTURE_BACK) * eye.n[0], gz = -across * eye.right[2] + (out - FAR_PICTURE_BACK) * eye.n[2]; if (Math.max(Math.abs(gx), Math.abs(gz)) < FAR_FINE_REACH - FAR_FINE_CUT) continue }
        if (deep) depth[at] = z
        const off = Math.max(Math.hypot(across, out), 0.5)
        far[at] = half(1 / off)
        through.set([eight(0.5 + 0.4 * Math.sin(across * 0.7)), eight(0.5 + 0.4 * Math.sin(off * 0.31)), eight(0.5 + 0.4 * Math.sin(high * 1.3)), 1], at * 4)
      }
    }
    for (let y = 0; y < layer.rows; y++) for (let x = 0; x < slice; x++) {
      const column = s * slice + x, angle = ((column + 0.5) / W - middle) * FAR_LAYERS_ARC, rise = high + (low - high) * (y + 0.5) / layer.rows, ahead = Math.cos(angle)
      const px = (Math.sin(angle) / ahead / side * 0.5 + 0.5) * wide - 0.5, py = Math.min((over - rise / ahead) / (over - under) * used, used - 0.5) - 0.5
      const x0 = Math.floor(px), y0 = Math.floor(py), fx = px - x0, fy = py - y0, into = (layer.top + y) * W + column
      const from = (i: number, j: number): number => Math.min(tall - 1, Math.max(0, j)) * wide + Math.min(wide - 1, Math.max(0, i))
      const four = [[from(x0, y0), (1 - fx) * (1 - fy)], [from(x0 + 1, y0), fx * (1 - fy)], [from(x0, y0 + 1), (1 - fx) * fy], [from(x0 + 1, y0 + 1), fx * fy]]
      for (let n = 0; n < 4; n++) light[into * 4 + n] = eight(four.reduce((sum, [i, share]) => sum + through[i * 4 + n] * share, 0))
      places[into] = half(four.reduce((sum, [i, share]) => sum + far[i] * share, 0))
    }
  })
  // The next hour's light: other colours on the same land.
  for (let i = 0; i < spare.length; i++) spare[i] = i % 4 === 3 ? light[i] : light[i - (i % 4) + 3] - light[i]
  return { light, places, spare }
}

// -------------------------------------------------------------------------------------

const random = (() => { let s = 20261225; return (from = 0, to = 1): number => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return from + (to - from) * (((t ^ (t >>> 14)) >>> 0) / 4294967296) } })()

/** The far sea, as fine near the eye as the game's. */
function seaDisc(level: number): Land {
  const rings = 48, spokes = 96, positions = [0, level, 0], indices: number[] = []
  for (let i = 0; i < rings; i++) for (let j = 0; j < spokes; j++) { const r = 3 * (4000 / 3) ** (i / (rings - 1)), a = j / spokes * 2 * Math.PI; positions.push(Math.cos(a) * r, level, Math.sin(a) * r) }
  for (let j = 0; j < spokes; j++) indices.push(0, 1 + (j + 1) % spokes, 1 + j)
  for (let i = 0; i + 1 < rings; i++) for (let j = 0; j < spokes; j++) { const a = 1 + i * spokes + j, b = 1 + i * spokes + (j + 1) % spokes; indices.push(a, b, a + spokes, b, b + spokes, a + spokes) }
  return { positions, indices, cut: null, deep: false }
}
function bothSides(text: string, shapes: readonly Land[], sides: readonly [FarRows, FarRows], site: ArchSite, radius: number, sea: number): void {
  for (const front of [true, false]) {
    const exit = archExitPose(site.pose, front), frame = orthonormalPortalFrame(exit.n, exit.up), sill = site.pose.p[1] - ARCH_OPENING_HEIGHT / 2, rows = sides[front ? 0 : 1]
    const picture = paint(shapes, rows, { y: sill + FAR_PICTURE_EYE, right: frame.right, n: frame.n }, Number.isFinite(radius) && radius > 0 ? radius : 1e9, sea)
    compare(`${text}, ${front ? 'front' : 'back'}, ${tops(rows)}`, now, all, picture, rows, radius, sill)
  }
}

let faults = 0
function compare(text: string, now: LandAt, all: LandAt, picture: Picture, rows: FarRows, radius: number, sill: number): void {
  const round = Number.isFinite(radius) && radius > 0, k = round ? 1 + sill / radius : 1
  let different = 0, most = 0, sky = 0, land = 0, spared = 0
  const count = { now: [0, 0], all: [0, 0] }
  for (let i = 0; i < LINES; i++) {
    // An eye anywhere a driver, a camera or a flier has one, and a line through the ring, some of them leant on its surface.
    const depth = 0.25 + 120 * random() ** 2, a = random(-1, 1) * (6 + depth), over = random() < 0.8 ? random(0.3, 9) : random(0.05, 40)
    const way = random(0, 2 * Math.PI), r = ARCH_RING_RADIUS * Math.sqrt(random()), x = Math.cos(way) * r, y = Math.max(0, Math.sin(way) * r + ARCH_RING_CENTRE_Y + ARCH_OPENING_HEIGHT / 2)
    const d = [x - a, y - over, depth], size = Math.hypot(d[0], d[1], d[2]), lean = random() < 0.5 ? 0 : 0.06, fade = i % 4 === 0 ? random() : i % 4 === 1 ? 1 : 0
    const base = { across: [d[0] / size + random(-lean, lean)], up: [d[1] / size + random(-lean, lean)], out: [Math.max(d[2] / size, 1e-4)], uView: [a, over / k, depth, horizonFall(over, radius, sill)], uPainter: [FAR_PICTURE_EYE / k], uInvR: [round ? 1 / radius : 0], uSpare: [fade] }
    const inputs = Object.fromEntries(Object.entries(base).map(([name, v]) => [name, v.map(Math.fround)])) as Record<string, number[]>
    const given = (skip: boolean): Record<string, number[]> => ({ ...inputs, ...Object.fromEntries(rows.map(([low, high, clear], n) => [`rows${n}`, [low, high, skip ? clear : 1e9].map(Math.fround)])) })
    reads.count = 0
    const one = now(given(true), picture), nowReads = reads.count
    reads.count = 0
    const two = all(given(false), picture), allReads = reads.count, off = Math.max(...one.map((v, n) => Math.abs(v - two[n])))
    if (!one.every((v, n) => Object.is(v, two[n]) || v === two[n])) { different++; most = Math.max(most, Number.isNaN(off) ? Infinity : off) }
    const open = two[3] === 0 ? 0 : 1
    open ? land++ : sky++
    count.now[open] += nowReads; count.all[open] += allReads
    if (nowReads < allReads) spared++
  }
  if (different) faults++
  const mean = (sum: number, n: number): string => (n ? (sum / n).toFixed(1) : 'none')
  // The skip rests on this alone: no land in any row over `clear`, and one more for the reads between two.
  const clear = FAR_LAYERS.map((layer, n) => { let first = layer.rows; for (let y = layer.rows - 1; y >= 0; y--) for (let x = 0; x < W; x++) if (picture.light[((layer.top + y) * W + x) * 4 + 3] > 0) first = y; const [low, high, over] = rows[n], from = (high - over) / (high - low) * layer.rows; return over > 1e8 ? 'always searched' : `${(first - from).toFixed(1)} rows${first - from < 1 ? ' TOO FEW' : ''}` })
  console.log(`${different ? 'DIFFERENT' : 'SAME'} ${text}: ${different} of ${LINES} lines differ${different ? `, by ${most} at most` : ''}; ${(100 * spared / LINES).toFixed(0)}% read less. Reads a line: open sky ${mean(count.all[0], sky)} to ${mean(count.now[0], sky)} (${sky} lines), land ${mean(count.all[1], land)} to ${mean(count.now[1], land)} (${land}). Room over the land, near to far: ${clear.join(', ')}`)
}

const here = new URL('../../../src/world/arch/FarView.ts', import.meta.url).href
const now = await compile(here), all = OLD ? await compile(new URL(OLD, `file://${process.cwd()}/`).href) : now
if (madeUp) {
  for (let i = 0; i < 6; i++) {
    const rows = FAR_LAYERS.map((layer): readonly [number, number, number] => { const low = random(-0.7, 0.05), high = i === 5 ? 1.73 : low + random(layer.rows / 900, 1.2); return [low, high, i === 5 ? 1e9 : high - random(0, 0.3) * (high - low)] }), radius = [400, 900, 2500, 6000, Infinity, 1200][i]
    const light = new Float32Array(W * H * 4), places = new Float32Array(W * H), spare = new Float32Array(W * H * 4)
    // The last one has land right to the top of rows that go as high as any: there every layer has to be searched.
    FAR_LAYERS.forEach((layer, k) => { const [low, high, clear] = rows[k]; for (let y = i === 5 ? 0 : Math.ceil((high - clear) / (high - low) * layer.rows) + 1; y < layer.rows; y++) for (let x = 0; x < W; x++) {
      const o = (layer.top + y) * W + x, share = random() < 0.1 ? eight(random()) : random() < y / layer.rows * 1.5 ? 1 : 0
      for (let n = 0; n < 4; n++) { light[o * 4 + n] = n === 3 ? share : eight(share * random()); spare[o * 4 + n] = n === 3 ? share : eight(share * random()) }
      places[o] = half(share / random(layer.from, layer.to))
    } })
    compare(`made up ${i + 1}, ${tops(rows)}, radius ${radius}`, now, all, { light, places, spare }, rows, radius, random(-20, 200))
  }
  const side = 241, cell = 7, positions: number[] = [], radius = 1400, site = { pose: { p: [0, 30, 0], n: [0.6, 0, 0.8], up: [0, 1, 0] }, groundY: 17, wet: false } as unknown as ArchSite
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) {
    const x = (i - (side - 1) / 2) * cell, z = (j - (side - 1) / 2) * cell, off = Math.hypot(x, z)
    positions.push(x, 17 + Math.min(1, Math.max(0, off - 25) / 60) * (30 * Math.sin(x * 0.021) * Math.cos(z * 0.017 + 1) + 9 * Math.sin(x * 0.07 + z * 0.05)), z)
  }
  bothSides('made up hills', [seaDisc(6), { positions, indices: farMeshIndices(side), cut: 'sea', deep: true }], [true, false].map(front => farRows([new Float32Array(positions)], site, front, radius, 6)) as unknown as [FarRows, FarRows], site, radius, 6)
} else for (const text of named.length ? named : ['desert', 'volcanic'].map(name => `${name}:${canonicalSeed(name)}`)) {
  const [recipe, seed] = text.split(':'), dest = { recipe, seed: Number(seed ?? canonicalSeed(recipe)) } as ArchDestination, began = performance.now()
  const world = buildFarWorld(dest), { site } = world, { p } = site.pose, radius = farPlanetRadius(farRecipe(dest)), sea = world.liquid.kind === 'none' ? -Infinity : world.liquid.level
  const mesh = buildFarMesh(world, p[0], p[2]), fine = buildFarFineMesh(world, p[0], p[2], site), deck = buildFarDeck(world, site), sides = farWorldRows(world, mesh, fine, deck, radius)
  const shapes = [
    seaDisc(world.liquid.kind === 'none' ? world.lowest - 1 : world.liquid.level), { positions: mesh.positions, indices: farMeshIndices(FAR_MESH_SIDE), cut: 'coarse', deep: true }, { positions: fine.positions, indices: farMeshIndices(FAR_FINE_SIDE), cut: 'sea', deep: true },
    { positions: deck.positions, indices: deck.indices, cut: null, deep: true }, { positions: world.standing.positions, indices: world.standing.indices, cut: null, deep: true },
  ] as const
  bothSides(text, shapes, sides, site, radius, sea)
  console.log(`${text}: ${((performance.now() - began) / 1000).toFixed(1)} s`)
}
function tops(rows: FarRows): string { return `rows to ${rows.map(([, high, clear]) => `${high.toFixed(2)}${clear > 1e8 ? '' : ` (clear over ${clear.toFixed(2)})`}`).join(', ')}` }
console.log(faults ? `${faults} DIFFERENT` : 'the same picture everywhere')
process.exit(faults ? 1 : 0)
