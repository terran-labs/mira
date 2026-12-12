// Merge player takes into one fleet take: each listed source take's `player` track (body and
// controls, every fixed step) replaces a subject of a template take, step for step by place on the
// timeline (meta.timelineSteps, as captureTake.ts startTake lines a replay up). The template supplies
// the fleet (keys, kinds, keyframes' internal state) and the recorded scene; the subject's keyframe
// body becomes the merged body at its step. So separately solved and flown vehicles replay together.
//
//   node tools/cinema-stunts/take-merge.mjs template.take.json.gz out.take.json.gz bot0=leader.take.json.gz bot1=left.take.json.gz ...
import { readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'

const BODY = 13, INPUT = 8
const [templatePath, outPath, ...pairs] = process.argv.slice(2)
const read = p => JSON.parse(gunzipSync(readFileSync(p)).toString())
const f32 = s => new Float32Array(Uint8Array.from(Buffer.from(s, 'base64')).buffer)
const f64 = s => new Float64Array(Uint8Array.from(Buffer.from(s, 'base64')).buffer)
const b64 = a => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64')

const tpl = read(templatePath)
const K = tpl.keys.length, N = tpl.steps
const body = f32(tpl.body), input = f64(tpl.input)
const t0 = Number(tpl.meta.timelineSteps ?? 0)
const report = []
for (const pair of pairs) {
  const [key, path] = pair.split('=')
  const ki = tpl.keys.indexOf(key)
  if (ki < 0) throw new Error(`${key} is not a subject of the template (${tpl.keys.join(', ')})`)
  const src = read(path), si = src.keys.indexOf('player')
  if (si < 0) throw new Error(`${path} has no player track`)
  const SK = src.keys.length, sb = f32(src.body), sin = f64(src.input), s0 = Number(src.meta.timelineSteps ?? 0)
  let copied = 0, first = -1
  for (let s = 0; s < N; s++) {
    const r = s - t0 + s0
    if (r < 0 || r >= src.steps) continue
    body.set(sb.subarray((r * SK + si) * BODY, (r * SK + si + 1) * BODY), (s * K + ki) * BODY)
    input.set(sin.subarray((r * SK + si) * INPUT, (r * SK + si + 1) * INPUT), (s * K + ki) * INPUT)
    if (first < 0) first = s
    copied++
  }
  for (const kf of tpl.keyframes) if (kf.key === key) kf.body = Array.from(body.subarray((kf.step * K + ki) * BODY, (kf.step * K + ki + 1) * BODY))
  report.push({ key, from: path.split('/').pop(), stepsCopied: copied, of: N, firstStep: first })
}
const out = { ...tpl, body: b64(body), input: b64(input), meta: { ...tpl.meta, merged: report } }
writeFileSync(outPath, gzipSync(JSON.stringify(out)))
console.log(JSON.stringify(report, null, 1))
