/**
 * #904: pipeline requests kept from one visit to the next, and handed to the browser at the tap.
 *
 * The bugs these catch: an entry that breaks, waits or draws from a bad shader because the store was
 * missing, full, cut short, changed or left by another build; pipelines built twice because the entry's
 * request no longer equals the one handed over; a dive that stutters because requests were handed over
 * in its busiest frames; a ground built for a seed it does not fit; a store that grows without end.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeptStore, serveKept, type KeptBackend, type KeptReply, type KeptRequest, type KeptRow, type KeptText } from '../../src/core/keptPipelineStore'
import { KeptPipelines, type KeptWorker } from '../../src/core/keptPipelines'
import { installRenderPipelineCache } from '../../src/core/renderPipelineCache'
import { installShaderModuleCache } from '../../src/core/shaderModuleCache'

/** Real time, for the worker's unpacking and hashing, which the faked clock does not move. */
const realTimeout = setTimeout, real = (ms: number) => new Promise<void>(done => { realTimeout(done, ms) })

type Table = Map<string, unknown>
const backend = (table: Table): KeptBackend => ({
  keys: async () => [...table.keys()],
  get: async keys => keys.map(k => structuredClone(table.get(k))),
  change: async (put, drop) => { for (const k of drop) table.delete(k); for (const [k, v] of put) table.set(k, structuredClone(v)) },
})

/** A page: a device with the game's two caches over it, and the kept requests over those. */
function visit(connect: () => Promise<KeptBackend>, build = 'build-1') {
  const native = { modules: [] as string[], pipelines: [] as string[] }
  const device = {
    createShaderModule: ({ code }: { code?: string }) => { native.modules.push(code!); return { code } },
    createBindGroupLayout: (desc: { entries: object[] }) => ({ desc }),
    createPipelineLayout: (desc: object) => ({ desc }),
    createRenderPipeline: (desc: { label?: string }) => ({ desc }),
    createRenderPipelineAsync: async (desc: { label?: string }) => { native.pipelines.push(desc.label!); return { label: desc.label } },
  }
  const made = new WeakMap<object, { module?: { module: object; entryPoint: string } }>()
  const gpu = {
    isWebGPUBackend: true, device,
    get(key: object) { let v = made.get(key); if (!v) made.set(key, v = {}); return v },
    createProgram(p: { code: string }) { this.get(p).module = { module: this.device.createShaderModule({ code: p.code }), entryPoint: 'main' } },
  }
  const renderer = { backend: gpu } as never
  installShaderModuleCache(renderer)
  installRenderPipelineCache(renderer)
  let work: Promise<unknown> = Promise.resolve()
  const worker: KeptWorker = { postMessage: q => { work = Promise.all([work, serve(structuredClone(q))]) }, onmessage: null, onerror: null }
  const serve = serveKept(connect, reply => worker.onmessage?.({ data: structuredClone(reply) as KeptReply }))
  const kept = KeptPipelines.install(renderer, build, () => worker)!
  /** What three does for one material during an entry. */
  const ask = (name: string, body: string, binding = 0) => {
    const vs = { code: `@vertex fn main() { ${name} }` }, fs = { code: `@fragment fn main() { ${body} }` }
    gpu.createProgram(vs); gpu.createProgram(fs)
    const layout = device.createPipelineLayout({ bindGroupLayouts: [device.createBindGroupLayout({ entries: [{ binding, visibility: 3, buffer: { type: 'uniform' } }] })] })
    return device.createRenderPipelineAsync({
      label: `renderPipeline_${name}_7`, layout, vertex: { ...gpu.get(vs).module!, buffers: [{ arrayStride: 12, attributes: [] }] },
      fragment: { ...gpu.get(fs).module!, targets: [{ format: 'rgba16float' }] }, primitive: { topology: 'triangle-list', stripIndexFormat: undefined },
    } as never)
  }
  /** Let the worker and the page finish everything they have to do. The worker may be waiting for the page's next frame. */
  const settle = async () => {
    for (let i = 0, quiet = 0; i < 600 && quiet < 12; i++) {
      const done = await Promise.race([work.then(() => true), real(1).then(() => false)])
      quiet = done ? quiet + 1 : 0
      await vi.advanceTimersByTimeAsync(done ? 1000 : 50)
    }
  }
  return { native, kept, ask, settle }
}
type Visit = ReturnType<typeof visit>
const WORLD: [string, string][] = [['sky-dome', 'let sky = 1.0;'], ['terrain', 'let ground = 2.0;'], ['thruster', 'let flame = 3.0;']]
async function enter(v: Visit, planet = 'alpine', world = WORLD, level = '2-0', seed = '7') {
  const report = v.kept.tap(level, planet, seed)
  await v.settle()
  const handed = [...v.native.pipelines]
  v.kept.cover()
  await Promise.all(world.map(([name, body]) => v.ask(name, body)))
  v.kept.entered(level, planet, seed)
  await v.settle()
  return { report, handed }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 16))
  vi.stubGlobal('requestIdleCallback', undefined)
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('a second visit', () => {
  it('hands over what the last entry asked for, the ground first, and builds nothing twice', async () => {
    const table: Table = new Map()
    const first = await enter(visit(async () => backend(table)))
    expect(first.report).toMatchObject({ from: 'none', handed: 0, asked: 3 })
    const again = visit(async () => backend(table)), { report, handed } = await enter(again)
    expect(handed).toHaveLength(3)
    expect(handed[0]).toBe('renderPipeline_terrain_7')
    expect(report).toMatchObject({ from: 'own', handed: 3, used: 3, asked: 3, wasted: [] })
    expect(again.native.pipelines).toHaveLength(3)
  })

  it('names what was built for nothing, and does not hand it over again', async () => {
    const table: Table = new Map()
    await enter(visit(async () => backend(table)))
    const { report } = await enter(visit(async () => backend(table)), 'alpine', WORLD.slice(0, 2))
    expect(report.wasted).toEqual(['thruster'])
    expect((await enter(visit(async () => backend(table)), 'alpine', WORLD.slice(0, 2))).report).toMatchObject({ handed: 2, wasted: [] })
  })

  it('learns nothing from a visit whose shaders the next one will not ask for', async () => {
    const table: Table = new Map(), late = WORLD.map(([n, b]): [string, string] => [n, n === 'terrain' ? 'let ground = generated;' : b])
    await enter(visit(async () => backend(table)))
    const v = visit(async () => backend(table)), report = v.kept.tap('2-0', 'alpine', '7')
    await v.settle()
    await Promise.all(late.map(([name, body]) => v.ask(name, body)))
    v.kept.entered('2-0', 'alpine', '7', false)
    await v.settle()
    expect(report).toMatchObject({ handed: 3, used: 2, wasted: ['terrain'] })
    expect((await enter(visit(async () => backend(table)), 'alpine', WORLD, '2-0', '8')).report).toMatchObject({ handed: 3, wasted: [] })
  })

  it('keeps each graphics level apart', async () => {
    const table: Table = new Map()
    await enter(visit(async () => backend(table)))
    expect((await enter(visit(async () => backend(table)), 'alpine', WORLD, '3-0')).report).toMatchObject({ from: 'none', handed: 0 })
    expect((await enter(visit(async () => backend(table)))).report).toMatchObject({ from: 'own', handed: 3 })
  })

  it('keeps the busy frames of the dive free: the ground goes ahead in the tap, the rest once it runs evenly', async () => {
    const table: Table = new Map(), world = [...WORLD, ...Array.from({ length: 20 }, (_, i): [string, string] => [`thing${i}`, `let x = ${i}.0;`])]
    await enter(visit(async () => backend(table)), 'alpine', world)
    const v = visit(async () => backend(table))
    v.kept.open('2-0')
    await v.settle()
    // The dive's frames, in milliseconds: three long ones among the first, as on a phone.
    const frames = [75, 75, 16, 16, 16, 80], start = performance.now()
    let next: (() => void)[] = []
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => { next.push(fn) })
    const report = v.kept.tap('2-0', 'alpine', '7')
    const seen: number[] = []
    for (let i = 0; i < 40; i++) {
      await real(2)
      await vi.advanceTimersByTimeAsync(frames[i] ?? 16)
      const due = next; next = []
      for (const fn of due) fn()
      seen.push(v.native.pipelines.length)
    }
    expect(v.native.pipelines[0]).toBe('renderPipeline_terrain_7')
    expect(report.groundAt).toBeLessThan(75)
    expect(report.firstAt!).toBeGreaterThan(frames.reduce((n, ms) => n + ms, 0))
    // Never two in one frame, and the ground not twice.
    expect(Math.max(...seen.slice(1).map((n, i) => n - seen[i]))).toBe(1)
    expect(v.native.pipelines.filter(n => n.includes('terrain'))).toHaveLength(1)
    expect(performance.now() - start).toBeLessThan(2000)
  })

  it('hands over in the end on a device whose frames are all long, and at once under a cover', async () => {
    const table: Table = new Map()
    await enter(visit(async () => backend(table)))
    vi.stubGlobal('requestAnimationFrame', (fn: () => void) => setTimeout(fn, 60))
    const slow = visit(async () => backend(table))
    slow.kept.tap('2-0', 'alpine', '7')
    await slow.settle()
    expect(slow.native.pipelines).toHaveLength(3)
    vi.stubGlobal('requestAnimationFrame', () => {})
    const direct = visit(async () => backend(table))
    direct.kept.tap('2-0', 'alpine', '7', true)
    await direct.settle()
    expect(direct.native.pipelines).toHaveLength(3)
  })

  it('hands a ground that depends on the seed over only for its own seed, once an entry has found that out', async () => {
    const table: Table = new Map(), moon = (seed: string): [string, string][] => WORLD.map(([n, b]) => [n, n === 'terrain' ? `let ground = ${seed}.0;` : b])
    const go = async (seed: string) => { const v = visit(async () => backend(table)); v.kept.open('2-0'); await v.settle(); return (await enter(v, 'moon', moon(seed), '2-0', seed)).report }
    await go('1')
    expect(await go('2')).toMatchObject({ handed: 3, wasted: ['terrain'] })
    expect(await go('3')).toMatchObject({ handed: 2, wasted: [] })
    expect(await go('3')).toMatchObject({ handed: 3, wasted: [] })
  })

  it('does not tie a ground to its seed because something else changed it, a setting for one', async () => {
    const table: Table = new Map()
    const go = async (seed: string, look: string) => (await enter(visit(async () => backend(table)), 'alpine', WORLD.map(([n, b]) => [n, n === 'terrain' ? `let ground = ${look};` : b]), '2-0', seed)).report
    await go('1', 'photographs')
    expect(await go('1', 'generated')).toMatchObject({ wasted: ['terrain'] })
    expect(await go('2', 'generated')).toMatchObject({ handed: 3, wasted: [] })
  })

  it('is kept on a phone that is never idle, before the player has gone again', async () => {
    vi.stubGlobal('requestIdleCallback', (fn: () => void, { timeout }: { timeout: number }) => setTimeout(fn, timeout))
    const table: Table = new Map(), world = Array.from({ length: 60 }, (_, i): [string, string] => [`thing${i}`, `let x = ${i}.0;`])
    await enter(visit(async () => backend(table)), 'alpine', world)
    expect((await enter(visit(async () => backend(table)), 'alpine', world)).report).toMatchObject({ from: 'own', handed: 60, wasted: [] })
  })

  it('never holds the entry up, nor the save after it, when the page gets no more frames halfway (a tab in the background)', async () => {
    const table: Table = new Map(), world = Array.from({ length: 30 }, (_, i): [string, string] => [`thing${i}`, `let x = ${i}.0;`])
    await enter(visit(async () => backend(table)), 'alpine', world)
    const v = visit(async () => backend(table)), report = v.kept.tap('2-0', 'alpine', '7')
    for (let i = 0; i < 25; i++) { await real(2); await vi.advanceTimersByTimeAsync(16) }
    const before = v.native.pipelines.length
    expect(before).toBeGreaterThan(0)
    expect(before).toBeLessThan(30)
    vi.stubGlobal('requestAnimationFrame', () => {})
    await real(5)
    await vi.advanceTimersByTimeAsync(60000)
    // The entry asks for everything itself, and is answered without the rest of the list.
    await Promise.all(world.map(([name, body]) => v.ask(name, body)))
    expect(new Set(v.native.pipelines).size).toBe(30)
    expect(v.native.pipelines).toHaveLength(30)
    v.kept.entered('2-0', 'alpine', '7')
    await v.settle()
    expect(report.used).toBe(report.handed)
    expect(report.storeBytes).toBeGreaterThan(0)
  })

  it('hands over nothing once the way in is over', async () => {
    const table: Table = new Map()
    await enter(visit(async () => backend(table)))
    const v = visit(async () => backend(table))
    v.kept.tap('2-0', 'alpine', '7')
    v.kept.stop()
    await v.settle()
    expect(v.native.pipelines).toEqual([])
    // Halfway through: the worker stops too, and the next tap is served.
    v.kept.tap('2-0', 'alpine', '7')
    await vi.advanceTimersByTimeAsync(250)
    v.kept.stop()
    expect((await enter(v)).report).toMatchObject({ from: 'own', used: 3, wasted: [] })
    expect(new Set(v.native.pipelines).size).toBe(v.native.pipelines.length)
  })
})

describe('the entry is today\'s', () => {
  const plain = async (v: Visit) => {
    const { report } = await enter(v)
    expect(report).toMatchObject({ handed: 0, used: 0, asked: 3 })
    expect(v.native.pipelines).toEqual(WORLD.map(([n]) => `renderPipeline_${n}_7`))
  }
  it('where there is no store (blocked storage, some private windows)', async () => {
    await plain(visit(async () => { throw new Error('SecurityError') }))
  })
  it('where the disk is full', async () => {
    const table: Table = new Map(), full = async (): Promise<KeptBackend> => ({ ...backend(table), change: async () => { throw new Error('QuotaExceededError') } })
    await plain(visit(full))
    await plain(visit(full))
  })
  it('where the worker cannot start', async () => {
    const v = visit(async () => backend(new Map()))
    const dead = KeptPipelines.install({ backend: { isWebGPUBackend: true, device: { createRenderPipelineAsync: async () => ({}), createRenderPipeline: () => ({}), createPipelineLayout: () => ({}), createBindGroupLayout: () => ({}), createShaderModule: () => ({}) } } } as never, 'b', () => { throw new Error('no worker') })!
    expect(dead.tap('2-0', 'alpine', '7').from).toBe('none')
    await plain(v)
  })
  it('where what is kept came from another build, whose records go once this one has its own', async () => {
    const table: Table = new Map()
    await enter(visit(async () => backend(table), 'build-1'))
    const old = [...table.keys()]
    await plain(visit(async () => backend(table), 'build-2'))
    expect(table.size).toBeGreaterThan(0)
    expect(old.filter(k => table.has(k))).toEqual([])
  })
})

describe('a damaged record', () => {
  const damaged = (change: (data: Uint8Array) => Uint8Array, which: string) => async () => {
    const table: Table = new Map()
    await enter(visit(async () => backend(table)))
    const key = [...table.keys()].filter(k => k.includes(which))[0], record = table.get(key) as { data: Uint8Array }
    record.data = change(record.data)
    const v = visit(async () => backend(table)), { report } = await enter(v)
    const known = new Set(WORLD.flatMap(([n, b]) => [`@vertex fn main() { ${n} }`, `@fragment fn main() { ${b} }`]))
    expect(v.native.modules.filter(code => !known.has(code))).toEqual([])
    expect(report.handed).toBeLessThan(3)
    expect(report.asked).toBe(3)
    expect(new Set(v.native.pipelines).size).toBe(3)
    // And the entry puts it right.
    expect((await enter(visit(async () => backend(table)))).report.handed).toBe(3)
  }
  const cut = (d: Uint8Array) => d.slice(0, d.length >> 1)
  const flip = (d: Uint8Array) => { const c = d.slice(); c[c.length >> 1] ^= 0x55; return c }
  it('cut short: that text is not handed over', damaged(cut, '/text/'))
  it('changed: that text is not handed over', damaged(flip, '/text/'))
  it('a cut list hands over nothing', damaged(cut, '/set/'))
})

describe('the store', () => {
  const row = (name: string, fs: string): KeptRow => ({ label: `renderPipeline_${name}_1`, vs: 'v', fs, layouts: '[]', state: '{}', ms: 10 })
  const world = async (store: KeptStore, level: string, planet: string, texts: Record<string, string>, cap?: number) => {
    const codes = new Map<string, string>(), rows: KeptRow[] = [], vs = await store.hash('vertex')
    codes.set(vs, 'vertex')
    for (const [name, code] of Object.entries(texts)) { const sum = await store.hash(code); codes.set(sum, code); rows.push({ ...row(name, sum), vs }) }
    return store.save(level, planet, '7', false, rows, codes, cap)
  }
  const names = async (store: KeptStore, level: string, planet: string) => { const out: string[] = []; const { from } = await store.load(level, planet, '7', true, (r: KeptRow, _: KeptText[]) => { out.push(r.label.split('_')[1]) }); return { from, out: out.sort() } }

  it('gives a planet or a level not entered yet nothing', async () => {
    const store = await KeptStore.open(backend(new Map()), 'b', 'd')
    await world(store, '2', 'ice', { terrain: 'ground', sky: 'sky' })
    expect(await names(store, '2', 'ice')).toEqual({ from: 'own', out: ['sky', 'terrain'] })
    expect(await names(store, '2', 'alpine')).toEqual({ from: 'none', out: [] })
    expect(await names(store, '3', 'ice')).toEqual({ from: 'none', out: [] })
  })

  it('stays under its cap: the planet entered longest ago goes, with the texts only it used', async () => {
    const table: Table = new Map(), store = await KeptStore.open(backend(table), 'b', 'd')
    // Digits of a seeded generator: text that does not pack to nothing.
    let seed = 1
    const long = () => { let s = ''; while (s.length < 20000) { seed = seed * 48271 % 2147483647; s += seed.toString(36) } return s }
    const clock = vi.spyOn(Date, 'now')
    let last: Awaited<ReturnType<typeof world>> = null
    for (const [i, planet] of ['ice', 'moon', 'swamp'].entries()) { clock.mockReturnValue(1000 + i); last = await world(store, '2', planet, { sky: 'sky', [planet]: long() }, 35000) }
    clock.mockRestore()
    expect(last!.bytes).toBeLessThanOrEqual(35000)
    expect(last!.sets.sort()).toEqual(['2/moon', '2/swamp'])
    expect(await names(store, '2', 'swamp')).toEqual({ from: 'own', out: ['sky', 'swamp'] })
    expect([...table.keys()].filter(k => k.includes('/text/'))).toHaveLength(4)
  })
})

it('answers every request even when the store fails under it', async () => {
  const replies: KeptReply[] = [], broken = { keys: async () => { throw new Error('gone') }, get: async () => { throw new Error('gone') }, change: async () => { throw new Error('gone') } } as KeptBackend
  const serve = serveKept(async () => broken, r => replies.push(r))
  for (const q of [{ type: 'open', build: 'b', device: 'd' }, { type: 'grounds', level: '2' }, { type: 'load', id: 1, level: '2', planet: 'ice', seed: '7', ground: true }, { type: 'save', level: '2', planet: 'ice', seed: '7', missed: false, rows: [] }] as KeptRequest[]) await serve(q)
  expect(replies).toMatchObject([{ type: 'loaded', from: 'none' }])
})
