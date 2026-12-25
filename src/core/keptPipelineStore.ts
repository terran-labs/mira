/**
 * Pipeline requests kept on the device from one visit to the next (#904). Runs in a worker
 * (keptPipelines.worker.ts): reading, unpacking, checking and packing never touch the main thread.
 *
 * What is kept: for each planet at each graphics level, the list of render pipelines its last entry
 * asked for, and the shader texts they use, each text once however many pipelines share it. Nothing
 * about the player or their world is in it.
 *
 * It never matters whether the store is there. A blocked or full store, a cut or changed record, or
 * one from another build ends in fewer requests handed over, and the entry builds the rest as always.
 *  - A text is stored under the hash of its content and handed out only if it still has that hash.
 *  - Every key starts with the build and the graphics device, and only this build's own are read.
 *  - Once this build has saved a set, every other build's records are deleted.
 *  - The whole store stays under KEPT_CAP_BYTES; the sets entered longest ago go first.
 */
import { canonicalizeWgsl } from './shaderModuleCache'

/** The packed size of everything kept. Ten planets at one level are about 3 MB (24 December 2026). */
export const KEPT_CAP_BYTES = 8 * 1024 * 1024
/** A planet not entered yet borrows what every visited one asked for, once this many agree. */
export const SHARED_AFTER_PLANETS = 3

/** One render pipeline request. `layouts` and `state` are JSON, so a row crosses to the worker cheaply. */
export interface KeptRow {
  label: string
  /** The texts, by hash; or '#n' for one sent to the worker in this visit. */
  vs: string
  fs: string
  layouts: string
  state: string
  /** How long the browser took the first time, to ask for the slowest first. */
  ms: number
}
export interface KeptText { hash: string; code: string; canon: string }
export type KeptFrom = 'own' | 'shared' | 'none'

export type KeptRequest =
  | { type: 'open'; build: string; device: string }
  | { type: 'load'; id: number; level: string; planet: string }
  | { type: 'text'; ref: string; code: string }
  | { type: 'save'; level: string; planet: string; rows: KeptRow[] }
export type KeptReply =
  | { type: 'index'; sets: { level: string; planet: string }[] }
  | { type: 'row'; id: number; row: KeptRow; texts: KeptText[] }
  | { type: 'loaded'; id: number; from: KeptFrom; rows: number; ms: number }
  | { type: 'saved'; bytes: number; sets: number; texts: number }

/** One table of string keys. `change` is a single transaction: all of it happens or none. */
export interface KeptBackend {
  keys(): Promise<string[]>
  get(keys: readonly string[]): Promise<unknown[]>
  change(put: readonly (readonly [string, unknown])[], drop: readonly string[]): Promise<void>
}

interface TextRecord { data: Uint8Array<ArrayBuffer> }
interface SetRecord { data: Uint8Array<ArrayBuffer>; sum: string; at: number; refs: [hash: string, bytes: number][] }

export const isGround = (row: Pick<KeptRow, 'label'>): boolean => /^renderPipeline_terrain_/.test(row.label)
const sameRequest = (r: KeptRow): string => `${r.vs}|${r.fs}|${r.layouts}|${r.state}`

async function hash(text: string): Promise<string> {
  const sum = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return Array.from(sum.subarray(0, 16), b => b.toString(16).padStart(2, '0')).join('')
}
async function pack(text: string): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer())
}
async function unpack(data: Uint8Array<ArrayBuffer>): Promise<string> {
  return new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).text()
}
/** The record's text if it is whole and still what was written, else null. */
async function intact(data: unknown, sum: string): Promise<string | null> {
  if (!(data instanceof Uint8Array)) return null
  try {
    const text = await unpack(data as Uint8Array<ArrayBuffer>)
    return await hash(text) === sum ? text : null
  } catch { return null }
}
function isRow(r: unknown): r is KeptRow {
  const x = r as KeptRow | null
  return !!x && [x.label, x.vs, x.fs, x.layouts, x.state].every(v => typeof v === 'string') && Number.isFinite(x.ms)
}

export class KeptStore {
  private constructor(private readonly db: KeptBackend, private readonly build: string, private readonly scope: string) {}

  static async open(db: KeptBackend, build: string, device: string): Promise<KeptStore> {
    const b = (await hash(build)).slice(0, 12)
    return new KeptStore(db, `${b}/`, `${b}/${(await hash(device)).slice(0, 12)}/`)
  }

  private setKey(level: string, planet: string): string { return `${this.scope}set/${level}/${planet}` }
  private textKey(sum: string): string { return `${this.scope}text/${sum}` }

  async index(): Promise<{ level: string; planet: string }[]> {
    const at = `${this.scope}set/`
    return (await this.db.keys()).filter(k => k.startsWith(at)).map(k => { const [level, planet] = k.slice(at.length).split('/'); return { level, planet } })
  }

  private async rows(record: unknown): Promise<KeptRow[]> {
    const r = record as SetRecord | undefined
    const text = r && typeof r.sum === 'string' ? await intact(r.data, r.sum) : null
    if (text === null) return []
    const rows: unknown = JSON.parse(text)
    return Array.isArray(rows) ? rows.filter(isRow) : []
  }

  /** What every visited planet at this level asked for. The ground is each planet's own. */
  private async shared(level: string): Promise<KeptRow[]> {
    const planets = (await this.index()).filter(s => s.level === level).map(s => this.setKey(level, s.planet))
    if (planets.length < SHARED_AFTER_PLANETS) return []
    const sets: KeptRow[][] = []
    for (const record of await this.db.get(planets)) sets.push(await this.rows(record))
    const seen = sets.slice(1).map(rows => new Set(rows.map(sameRequest)))
    return sets[0].filter(row => !isGround(row) && seen.every(s => s.has(sameRequest(row))))
  }

  /** Give out what is kept for a planet: the ground first, then the slowest first, each text once. */
  async load(level: string, planet: string, give: (row: KeptRow, texts: KeptText[]) => void): Promise<{ from: KeptFrom; rows: number }> {
    let from: KeptFrom = 'own'
    let rows = await this.rows((await this.db.get([this.setKey(level, planet)]))[0])
    if (!rows.length) { from = 'shared'; rows = await this.shared(level) }
    if (!rows.length) return { from: 'none', rows: 0 }
    rows.sort((a, b) => Number(isGround(b)) - Number(isGround(a)) || b.ms - a.ms)
    const sums = [...new Set(rows.flatMap(r => r.fs ? [r.vs, r.fs] : [r.vs]))]
    const records = new Map((await this.db.get(sums.map(s => this.textKey(s)))).map((r, i) => [sums[i], r as TextRecord | undefined]))
    const done = new Map<string, boolean>()
    let given = 0
    for (const row of rows) {
      const texts: KeptText[] = []
      for (const sum of row.fs ? [row.vs, row.fs] : [row.vs]) {
        if (done.has(sum)) continue
        const code = await intact(records.get(sum)?.data, sum)
        done.set(sum, code !== null)
        if (code !== null) texts.push({ hash: sum, code, canon: canonicalizeWgsl(code) })
      }
      if (!done.get(row.vs) || (row.fs && !done.get(row.fs))) continue
      give(row, texts)
      given++
    }
    return { from: given ? from : 'none', rows: given }
  }

  /** Replace a planet's set. `codes` holds the texts this visit wrote itself, by hash. */
  async save(level: string, planet: string, rows: KeptRow[], codes: ReadonlyMap<string, string>, cap = KEPT_CAP_BYTES): Promise<{ bytes: number; sets: number; texts: number } | null> {
    const keys = await this.db.keys(), there = new Set(keys)
    const setsAt = `${this.scope}set/`, textsAt = `${this.scope}text/`
    const own = this.setKey(level, planet)
    const stored = new Map<string, SetRecord>()
    const setKeys = keys.filter(k => k.startsWith(setsAt))
    for (const [i, r] of (await this.db.get(setKeys)).entries()) if (Array.isArray((r as SetRecord | undefined)?.refs)) stored.set(setKeys[i], r as SetRecord)
    const known = new Map<string, number>()
    for (const r of stored.values()) for (const [sum, bytes] of r.refs) if (there.has(this.textKey(sum))) known.set(sum, bytes)
    // The first time is the honest one: later the browser has its own copy and answers at once.
    const before = new Map((await this.rows(stored.get(own))).map(r => [sameRequest(r), r.ms]))
    const put: [string, unknown][] = []
    const whole = async (sum: string): Promise<boolean> => {
      if (known.has(sum)) return true
      const code = codes.get(sum)
      if (code === undefined) return false
      const data = await pack(code)
      known.set(sum, data.byteLength)
      put.push([this.textKey(sum), { data } satisfies TextRecord])
      return true
    }
    const kept: KeptRow[] = []
    for (const row of rows) if (await whole(row.vs) && (!row.fs || await whole(row.fs))) kept.push({ ...row, ms: before.get(sameRequest(row)) ?? row.ms })
    if (!kept.length) return null
    const text = JSON.stringify(kept)
    const refs = [...new Set(kept.flatMap(r => r.fs ? [r.vs, r.fs] : [r.vs]))].map((s): [string, number] => [s, known.get(s)!])
    const record: SetRecord = { data: await pack(text), sum: await hash(text), at: Date.now(), refs }
    stored.delete(own)
    // Newest first, as many as fit. A set that does not fit alone is not kept at all.
    const live = new Map(refs)
    let bytes = record.data.byteLength + refs.reduce((n, [, b]) => n + b, 0)
    if (bytes > cap) return null
    const drop: string[] = keys.filter(k => !k.startsWith(this.build))
    let sets = 1, full = false
    for (const [key, r] of [...stored].sort((a, b) => b[1].at - a[1].at)) {
      const more = r.refs.filter(([s]) => !live.has(s))
      const size = r.data.byteLength + more.reduce((n, [, b]) => n + b, 0)
      if (full || bytes + size > cap) { full = true; drop.push(key); continue }
      bytes += size; sets++
      for (const [s, b] of more) live.set(s, b)
    }
    for (const k of setKeys) if (k !== own && !stored.has(k)) drop.push(k)
    for (const k of keys) if (k.startsWith(textsAt) && !live.has(k.slice(textsAt.length))) drop.push(k)
    // Another graphics device's records of this build (a browser update, say) are not counted: keep one device.
    for (const k of keys) if (k.startsWith(this.build) && !k.startsWith(this.scope)) drop.push(k)
    put.push([own, record])
    await this.db.change(put, drop)
    return { bytes, sets, texts: live.size }
  }

  hash(text: string): Promise<string> { return hash(text) }
}

/** The worker's side: one request at a time, in order. A failure answers as if nothing were kept. */
export function serveKept(connect: () => Promise<KeptBackend>, post: (reply: KeptReply) => void): (request: KeptRequest) => Promise<void> {
  let store: Promise<KeptStore | null> = Promise.resolve(null)
  let turn: Promise<void> = Promise.resolve()
  const refs = new Map<string, string>(), codes = new Map<string, string>()
  const answer = async (q: KeptRequest): Promise<void> => {
    if (q.type === 'open') {
      store = connect().then(db => KeptStore.open(db, q.build, q.device)).catch(() => null)
      post({ type: 'index', sets: await (await store)?.index().catch(() => []) ?? [] })
    } else if (q.type === 'load') {
      const start = performance.now()
      const got = await (await store)?.load(q.level, q.planet, (row, texts) => post({ type: 'row', id: q.id, row, texts })).catch(() => null)
      post({ type: 'loaded', id: q.id, from: got?.from ?? 'none', rows: got?.rows ?? 0, ms: performance.now() - start })
    } else if (q.type === 'text') {
      const kept = await store
      if (!kept) return
      const sum = await kept.hash(q.code)
      refs.set(q.ref, sum); codes.set(sum, q.code)
    } else {
      const name = (ref: string): string => ref.startsWith('#') ? refs.get(ref) ?? '?' : ref
      const saved = await (await store)?.save(q.level, q.planet, q.rows.map(r => ({ ...r, vs: name(r.vs), fs: r.fs && name(r.fs) })), codes)
      codes.clear()
      if (saved) post({ type: 'saved', ...saved })
    }
  }
  return request => turn = turn.then(() => answer(request)).catch(() => {})
}

/** The browser's own store. Rejects where there is none (blocked storage, some private windows). */
export function openKeptDatabase(): Promise<KeptBackend> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('mira-pipelines', 1)
    open.onupgradeneeded = () => { open.result.createObjectStore('kept') }
    open.onerror = () => reject(open.error)
    open.onblocked = () => reject(new Error('blocked'))
    open.onsuccess = () => {
      const db = open.result
      db.onversionchange = () => db.close()
      const run = <T>(mode: IDBTransactionMode, work: (table: IDBObjectStore) => () => T) => new Promise<T>((ok, fail) => {
        const t = db.transaction('kept', mode), result = work(t.objectStore('kept'))
        t.oncomplete = () => ok(result())
        t.onerror = t.onabort = () => fail(t.error)
      })
      resolve({
        keys: () => run('readonly', table => { const r = table.getAllKeys(); return () => r.result.map(String) }),
        get: keys => run('readonly', table => { const r = keys.map(k => table.get(k)); return () => r.map(x => x.result as unknown) }),
        change: (put, drop) => run('readwrite', table => {
          for (const k of drop) table.delete(k)
          for (const [k, v] of put) table.put(v, k)
          return () => undefined
        }),
      })
    }
  })
}
