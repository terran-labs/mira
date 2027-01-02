/** Device calls only. Three and the game's caches may have done work without asking the device. */
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { canonicalizeWgsl } from '../../../src/core/shaderModuleCache.ts'

/** Installed before navigation. Classify at the call, even when the pipeline resolves after the first playable draw.
 * Listening goes on in play: animals are still being built there, and a list that ends at the first frame to drive in
 * leaves out whichever of them came late.
 * On WebGL 2 a shader's source stands for a module and a program's link for a render pipeline, under the same names. */
export function watchShaders() {
  const calls = [], codes = [], modules = new WeakMap()
  const phase = () => { const t = window.miraStartup; return t?.playRequestMs == null ? 'lobby' : t.firstPlayableFrameMs == null ? 'entry' : 'play' }
  window.__entryShaders = { calls, codes }
  const gl = globalThis.WebGL2RenderingContext?.prototype
  if (gl) {
    const { shaderSource, linkProgram, getAttachedShaders, getShaderParameter } = gl
    const row = method => {
      const made = { method, phase: phase(), at: performance.now(), label: 'webgl' }
      calls.push(made)
      return made
    }
    gl.shaderSource = function (shader, code) {
      const made = row('createShaderModule')
      made.index = codes.push(code) - 1
      modules.set(shader, made.index)
      return shaderSource.call(this, shader, code)
    }
    gl.linkProgram = function (program) {
      const made = row('createRenderPipeline')
      for (const shader of getAttachedShaders.call(this, program) ?? []) {
        const index = modules.get(shader)
        if (index !== undefined) made[getShaderParameter.call(this, shader, this.SHADER_TYPE) === this.VERTEX_SHADER ? 'vertex' : 'fragment'] = { index, entry: '' }
      }
      return linkProgram.call(this, program)
    }
  }
  const proto = globalThis.GPUDevice?.prototype
  if (!proto) return
  for (const method of ['createShaderModule', 'createRenderPipeline', 'createRenderPipelineAsync', 'createComputePipeline', 'createComputePipelineAsync']) {
    const create = proto[method]
    proto[method] = function (desc) {
      const row = { method, phase: phase(), at: performance.now(), label: desc.label ?? '' }
      calls.push(row)
      if (method === 'createShaderModule') {
        // Three refills the same descriptor for its next program.
        row.index = codes.push(desc.code) - 1
        const module = create.apply(this, arguments)
        modules.set(module, row.index)
        return module
      }
      for (const stage of ['vertex', 'fragment', 'compute']) {
        const part = desc[stage]
        if (part) row[stage] = { index: modules.get(part.module), entry: part.entryPoint ?? '' }
      }
      return create.apply(this, arguments)
    }
  }
}

const hash = code => createHash('sha256').update(code).digest('hex')
const file = (dir, id) => path.join(dir, id + '.wgsl')
const stages = ['vertex', 'fragment', 'compute']

/** Animals and boulders are built one after another once the world is on show. A recording cut off among them misses
 * the last ones, and they read as a difference between two equal builds. Wait for eight quiet seconds, a minute at most. */
export async function shadersSettled(page) {
  let count = -1, quiet = 0
  for (let second = 0; second < 60 && quiet < 8; second++) {
    await new Promise(resolve => setTimeout(resolve, 1000))
    const now = await page.evaluate(() => window.__entryShaders?.calls.length ?? 0)
    quiet = now === count ? quiet + 1 : 0
    count = now
  }
  console.log(`SETTLED ${quiet >= 8 ? 'yes' : 'NO, still building after a minute'}, ${count} calls`)
}

/** Transfer the texts in batches after play. Only the exact device text decides set membership.
 * The game's key is a second comparison, so a renumbered variable need not look like new work. */
export async function saveShaders(page, out, run) {
  const dir = path.join(out, 'shaders')
  await mkdir(dir, { recursive: true })
  const calls = await page.evaluate(() => window.__entryShaders?.calls)
  if (!calls?.length) throw Error('No shader calls recorded')
  const made = calls.filter(c => c.method === 'createShaderModule'), texts = new Map()
  for (let i = 0; i < made.length;) {
    const chunk = await page.evaluate(start => {
      const { codes } = window.__entryShaders
      let end = start, size = 0
      while (end < codes.length && size < 1000000) size += codes[end++].length
      return codes.slice(start, end)
    }, i)
    if (!chunk.length) throw Error('Missing device shader text')
    // The page is still playing and may have built more since the calls were read.
    for (const code of chunk.slice(0, made.length - i)) {
      const module = made[i++], id = module.text = hash(code)
      if (texts.has(id)) continue
      texts.set(id, { code, key: hash(canonicalizeWgsl(code)), chars: code.length })
      await writeFile(file(dir, id), code)
    }
  }
  for (const call of calls) {
    call.step = call.phase !== 'entry' ? call.phase : run.steps.find(s => s.endMs >= call.at)?.name ?? 'to play'
    for (const stage of stages) if (call[stage]) {
      const source = made[call[stage].index]
      if (!source) throw Error('Missing module for ' + call.label)
      call[stage].text = source.text
    }
  }
  const name = [run.recipe, run.called, run.backend, run.build].join('-')
  const report = { ...run, calls, texts: Object.fromEntries([...texts].map(([id, { key, chars }]) => [id, { key, chars }])) }
  await writeFile(path.join(dir, name + '.json'), JSON.stringify(report, null, 2))
  if (!made.some(c => c.phase === 'entry') || !calls.some(c => c.phase === 'entry' && c.vertex)) throw Error('No render work recorded during entry')
  return { calls, texts, name }
}

function summary({ calls, texts, name }, phase) {
  const count = { createShaderModule: 0, createRenderPipeline: 0, createRenderPipelineAsync: 0, createComputePipeline: 0, createComputePipelineAsync: 0 }
  const labels = new Map(), keys = new Set(), programs = new Map(), steps = {}
  let chars = 0, submitted = 0
  for (const call of calls) {
    if (phase !== 'total' && call.phase !== phase) continue
    count[call.method]++
    const step = steps[call.step] ??= { modules: 0, pipelines: 0 }
    if (call.text) {
      const { key, chars: length } = texts.get(call.text)
      step.modules++
      submitted += length
      if (!labels.has(call.text)) { chars += length; labels.set(call.text, new Set()) }
      labels.get(call.text).add(call.label || '(unlabelled)')
      keys.add(key)
    } else {
      step.pipelines++
      // Count uses of each combination of stages, including a lobby module reused at entry.
      // A stage combination alone does not identify pipeline layout or render state.
      const program = stages.map(s => call[s] ? texts.get(call[s].text).key + ':' + call[s].entry : '').join('/')
      programs.set(program, (programs.get(program) ?? 0) + 1)
    }
  }
  const { createShaderModule: modules, createRenderPipeline: r, createRenderPipelineAsync: ra, createComputePipeline: c, createComputePipelineAsync: ca } = count
  const pipelines = r + ra + c + ca
  console.log(`SHADERS ${name} ${phase}: ${modules} modules, ${labels.size} texts, ${keys.size} cache keys, ${chars} distinct characters, ${submitted} submitted, ${pipelines} pipelines (render ${r} sync ${ra} async, compute ${c} sync ${ca} async)`)
  return { count, pipelines, chars, submitted, labels, keys, programs, steps }
}

// Find a neighbour for reading the diff, never for deciding whether two texts are the same.
function closest(source, other) {
  const lines = t => t.lines ??= new Set(t.code.split('\n').map(l => l.trim()).filter(Boolean))
  const stage = t => t.code.match(/@(vertex|fragment|compute)\b/)?.[1] ?? (t.code.includes('gl_Position') ? 'vertex' : 'fragment')
  const a = lines(source)
  let best = null, score = 0
  for (const [id, t] of other) {
    if (t.key === source.key) return id
    if (stage(t) !== stage(source)) continue
    const b = lines(t)
    if (2 * Math.min(a.size, b.size) <= score * (a.size + b.size)) continue
    let same = 0
    for (const l of b) if (a.has(l)) same++
    const share = 2 * same / (a.size + b.size)
    if (share > score) { best = id; score = share }
  }
  return best
}

export async function compareShaders(out, name, before, after) {
  const dir = path.join(out, 'shaders'), report = {}, shown = new Set()
  for (const phase of ['lobby', 'entry', 'play', 'total']) {
    const a = summary(before, phase), b = summary(after, phase)
    const compare = (own, other, arm) => {
      const only = [...own.labels].filter(([id]) => !other.labels.has(id))
        .map(([id, labels]) => ({ id, labels: [...labels], chars: arm.texts.get(id).chars, sameKey: other.keys.has(arm.texts.get(id).key) }))
        .sort((x, y) => y.chars - x.chars || x.id.localeCompare(y.id))
      const changed = [...own.programs].reduce((n, [key, uses]) => n + Math.max(0, uses - (other.programs.get(key) ?? 0)), 0)
      const chars = only.reduce((n, t) => n + t.chars, 0), n = only.filter(t => !t.sameKey).length
      console.log(`ONLY ${arm.name} ${phase}: ${only.length} texts, ${chars} characters, ${n} texts without a matching cache key, ${changed} unmatched pipeline calls by shader stages`)
      for (const t of only) console.log(`  ${t.id.slice(0, 12)} ${t.chars} chars ${t.labels.join(', ')}${t.sameKey ? ' (same cache key)' : ''}`)
      const { count, pipelines, submitted, steps } = own
      return { count, distinct: own.labels.size, keys: own.keys.size, characters: own.chars, submitted, pipelines, steps, unmatchedCalls: changed, only }
    }
    const left = compare(a, b, before), right = compare(b, a, after)
    report[phase] = { before: left, after: right }
    console.log(`PIPELINES ${name} ${phase}: ${left.pipelines} to ${right.pipelines}, change ${right.pipelines - left.pipelines}`)
    // A text that one build asked for before the first frame to drive in and the other after it is the same work: the whole visit decides.
    if (phase === 'total') console.log(`WHOLE VISIT ${name}: ${left.only.length || right.only.length ? `${left.only.length} texts only before, ${right.only.length} only after` : 'the same texts in both'}`)
    for (const [from, to, rows] of [[before, after, left.only], [after, before, right.only]]) {
      const candidates = new Map([...to.texts].filter(([id]) => (to === before ? a : b).labels.has(id)))
      for (const row of rows.slice(0, 10)) {
        const near = row.closest = closest(from.texts.get(row.id), candidates)
        const [x, y] = from === before ? [row.id, near] : [near, row.id]
        const pair = (x ?? 'none') + '-' + (y ?? 'none')
        if (shown.has(pair)) continue
        shown.add(pair)
        const arg = id => id ? file(dir, id) : '/dev/null'
        const diff = spawnSync('git', ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U0', arg(x), arg(y)], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 })
        if (diff.status !== 1) throw Error('Cannot compare shaders: ' + (diff.error ?? diff.stderr))
        await writeFile(path.join(dir, pair + '.diff'), diff.stdout)
        const lines = diff.stdout.split('\n').filter(l => /^[+-]/.test(l) && !/^(---|\+\+\+) /.test(l))
        console.log(`DIFF ${name} ${phase} nearest ${x?.slice(0, 12) ?? 'none'} to ${y?.slice(0, 12) ?? 'none'}, ${lines.length} lines (full diff saved)`)
        for (const line of lines.slice(0, 8)) console.log(line.slice(0, 320))
      }
    }
  }
  await writeFile(path.join(dir, name + '.json'), JSON.stringify(report, null, 2))
}
