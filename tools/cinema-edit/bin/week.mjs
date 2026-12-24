#!/usr/bin/env node
// One command for the week: music, beat analysis, plan, conform, grade, titles, mix, exports, QC.
//
//   node tools/cinema-edit/bin/week.mjs [2026-W50] [options]
//
//   --only long|teaser   render one cut
//   --draft              quarter size at 30 fps, review proxies only (minutes instead of tens of minutes)
//   --format WxH@fps     render every cut at this size and rate (e.g. 1920x1080@30 for a share copy)
//   --presets <group>    deliver with this group from presets/export.json instead of the cut's own
//   --music-dry-run      for the elevenlabs source: write the exact request to music/ and stop
//   --plan-only          stop after printing the plans
//   --segments-only      render (or reuse) the segments and stop: no join, mix, exports or clean-up
//   --keep-work          keep the rendered segments after a passing run (a segment cache for the next run)
//   --stills-only        render the look's reference stills and stop
//   --qc-only            measure the existing outputs again; render nothing
//   --shots <file>       use another edit description in the week folder (e.g. a draft)
//   --tag <name>         keep this run apart: work in work/<name>, output in out-<name>
//   --keep-work          keep segment intermediates (they are large) after a good run
//   --jobs N             segments rendered at once (default 3)
//
// Run it through the trunk's heavy-job queue on the shared machine:
//   MIRA_HEAVY_TIMEOUT_S=5400 /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/cinema-edit/bin/week.mjs 2026-W50
import { readFileSync, existsSync, writeFileSync, copyFileSync, rmSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import YAML from 'yaml'
import { isoWeek, weekPaths, ensureDirs, rangeText, weekRange, PYTHON, TOOL } from '../lib/paths.mjs'
import { probe, pool } from '../lib/ff.mjs'
import { normaliseEdit, planCut, planManual, describePlan } from '../lib/plan.mjs'
import { contactSheet, timecode } from '../lib/contact.mjs'
import { resolveMedia } from '../lib/paths.mjs'
import { prepareMusic } from '../lib/music.mjs'
import { loadLook, ensureLut, renderStills } from '../lib/look.mjs'
import { renderSegment, joinSegments, segmentFile, BT709 } from '../lib/render.mjs'
import { mix, measure } from '../lib/audio.mjs'
import { deliver, qcFile } from '../lib/exports.mjs'
import { ffmpeg } from '../lib/ff.mjs'

const execFileP = promisify(execFile)
const argv = process.argv.slice(2)
const flag = name => argv.includes(`--${name}`)
const opt = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const week = argv.find(a => /^\d{4}-W\d{2}$/.test(a)) ?? isoWeek()
const draft = flag('draft')
const jobs = +(opt('jobs') ?? 3)
const only = opt('only')
const timings = {}
const timed = async (name, fn) => { const t = Date.now(); try { return await fn() } finally { timings[name] = +((Date.now() - t) / 1000).toFixed(1) } }

const paths = weekPaths(week)
// --tag: a separate working folder and output folder, so a draft never touches the deliverables or the
// cached segments of the real cut.
const tag = opt('tag')
if (tag) { paths.work = join(paths.work, tag); paths.out = join(paths.root, `out-${tag}`) }
ensureDirs(paths)
const started = Date.now()
console.log(`Mira weekly edit, ${week} (${rangeText(week)})${draft ? ', draft' : ''}\n  ${paths.root}`)

// The edit description.
const shotsFile = (opt('shots') ? [opt('shots')] : ['shots.yaml', 'shots.yml', 'shots.json']).map(f => join(paths.root, f)).find(existsSync)
if (!shotsFile) { console.error(`No edit description: write ${join(paths.root, 'shots.yaml')} (see tools/cinema-edit/README.md), or run bin/placeholder.mjs for a sample week.`); process.exit(2) }
const raw = shotsFile.endsWith('.json') ? JSON.parse(readFileSync(shotsFile, 'utf8')) : YAML.parse(readFileSync(shotsFile, 'utf8'))
const edit = normaliseEdit(raw, paths.root)
if (only) for (const k of Object.keys(edit.cuts)) if (k !== only) delete edit.cuts[k]
if (draft) for (const c of Object.values(edit.cuts)) c.format = { ...c.format, width: c.format.width / 4, height: c.format.height / 4, fps: 30 }
const forced = opt('format')?.match(/^(\d+)x(\d+)@(\d+)$/)
if (opt('format') && !forced) throw new Error('--format wants WxH@fps, e.g. 1920x1080@30')
if (forced) for (const c of Object.values(edit.cuts)) c.format = { ...c.format, width: +forced[1], height: +forced[2], fps: +forced[3] }

// Title copy: the same cards every week; only this changes.
const { number } = weekRange(week)
const copy = { weekLabel: `Week ${number}`, dateText: rangeText(week), url: 'mira.cc', endLine: '', ...(existsSync(paths.titles) ? JSON.parse(readFileSync(paths.titles, 'utf8')) : {}) }

// The look, its LUT and the reference stills.
const look = loadLook(edit.look?.version ?? 1, edit.look)
const lut = ensureLut(look, paths.look)
const stills = await timed('look stills', () => renderStills(look, lut, paths.look))
copyFileSync(stills.contact, join(paths.out, `look-v${look.version}-${lut.sha}-contact.png`))
console.log(`look: v${look.version} (${lut.name}, ${lut.sha}); reference stills in ${stills.dir}`)
if (flag('stills-only')) process.exit(0)

// Clips.
const clipInfo = new Map()
for (const shot of edit.shots.values()) for (const p of [shot.clipPath, shot.verticalPath].filter(Boolean)) {
  if (clipInfo.has(p)) continue
  if (!existsSync(p)) throw new Error(`Clip not found for shot ${shot.id}: ${p}`)
  const info = await probe(p)
  clipInfo.set(p, { path: p, width: info.video.width, height: info.video.height, duration: info.duration, hasAudio: !!info.audio, fps: info.video.fps, codec: info.video.codec })
}
const durations = new Map([...clipInfo].map(([p, c]) => [p, c.duration]))

// Music and its analysis.
const target = Math.max(...Object.values(edit.cuts).map(c => c.duration))
const music = await timed('music', () => prepareMusic(edit, paths, { targetSeconds: target, dryRun: flag('music-dry-run') }))
console.log(`music: ${music.source}, ${music.duration.toFixed(1)} s, archived in ${music.archive}`)
const tracker = edit.music?.tracker ?? 'beat_this'
const analysisFile = join(paths.work, `analysis-${music.digest.slice(0, 10)}-${tracker}.json`)
if (!existsSync(analysisFile)) {
  if (!existsSync(PYTHON)) throw new Error('Python environment missing: run `npm run setup` in tools/cinema-edit')
  await timed('beat analysis', () => execFileP(PYTHON, ['-I', join(TOOL, 'py/beats.py'), music.wav, analysisFile, '--tracker', tracker], { env: { ...process.env, TORCH_HOME: join(TOOL, '.cache/torch') }, maxBuffer: 1 << 24 }))
}
const analysis = JSON.parse(readFileSync(analysisFile, 'utf8'))
console.log(`beats: ${analysis.tracker}, ${analysis.bpm.toFixed(1)} BPM, ${analysis.downbeats.length} downbeats, ${analysis.sections.length} sections; biggest hits at ${analysis.hits.slice(0, 3).map(h => h.t.toFixed(1)).join(', ')} s`)

// Plans.
const plans = {}
for (const cut of Object.values(edit.cuts)) {
  if (!cut.manual && cut.duration > analysis.duration) console.log(`warning: ${cut.name} wants ${cut.duration} s but the track is ${analysis.duration.toFixed(1)} s`)
  const plan = cut.manual ? planManual(cut, durations) : planCut(cut, analysis, durations, { musicIn: edit.music?.in ?? 0 })
  // A card on a still from a clip (e.g. an end card that echoes the first shot).
  for (const seg of plan.segments) if (seg.background) {
    const path = resolveMedia(seg.background.clip, paths.root)
    const info = await probe(path)
    seg.background = { ...seg.background, path, info: { width: info.video.width, height: info.video.height } }
  }
  plans[cut.name] = plan
  writeFileSync(join(paths.work, `${cut.name}-plan.json`), JSON.stringify(plan, (k, v) => (k === 'shot' ? v.id : v), 2))
  console.log(describePlan(plan))
}
if (flag('plan-only')) process.exit(0)

// Render, mix, deliver and check each cut.
const exportPresets = JSON.parse(readFileSync(join(TOOL, 'presets/export.json'), 'utf8'))
const spec = exportPresets.spec
const qcFileOut = join(paths.out, 'qc.json')
const previous = existsSync(qcFileOut) ? JSON.parse(readFileSync(qcFileOut, 'utf8')) : null
const qc = { week, dates: rangeText(week), generatedAt: new Date().toISOString(), draft, look: { version: look.version, lut: lut.name, lutSha256_12: lut.sha, stills: stills.dir, overridden: look.overridden }, music: { source: music.source, archive: music.archive, duration: music.duration, tracker: analysis.tracker, bpm: analysis.bpm }, cuts: {}, timings, pass: true }
mkdirSync(join(paths.out, 'archive'), { recursive: true })
// Results for cuts not run this time (e.g. --only teaser) are kept from the last report of the same kind.
if (previous && previous.draft === draft) for (const [name, r] of Object.entries(previous.cuts ?? {})) if (!plans[name]) qc.cuts[name] = { ...r, fromEarlierRun: previous.generatedAt }
const writeQc = () => {
  qc.pass = Object.values(qc.cuts).every(c => c.pass)
  qc.totalSeconds = +((Date.now() - started) / 1000).toFixed(1)
  writeFileSync(qcFileOut, JSON.stringify(qc, null, 2))
}
const qcOnly = flag('qc-only')

for (const plan of Object.values(plans)) {
  const name = plan.cut
  const t0 = Date.now()
  const mixWav = join(paths.work, `${name}-mix.wav`)
  const master = join(paths.out, 'archive', `${name}-master-notitles-${plan.format.width}x${plan.format.height}p${plan.format.fps}.mov`)
  let presets = exportPresets[opt('presets') ?? name]
  if (!presets) throw new Error(`No export presets named ${opt('presets') ?? name}`)
  if (draft) presets = presets.filter(p => p.id === 'review-proxy' || (p.kind === 'poster')).map(p => (p.kind === 'poster' ? { ...p, from: 'review-proxy', file: p.file.replace(/\.jpg$/, '-draft.jpg') } : p))
  let files = [], picture = null, mixed, delivered
  if (qcOnly) {
    console.log(`\n${name}: checking existing outputs`)
    mixed = existsSync(mixWav) ? { file: mixWav, measured: await measure(mixWav) } : null
    delivered = Object.fromEntries(presets.map(p => [p.id, { file: join(paths.out, p.file), preset: p, at: Math.min(plan.duration - 0.1, plan.titleAt + 1.2) }]))
  } else {
    console.log(`\n${name}: rendering ${plan.segments.length} segments at ${plan.format.width}x${plan.format.height}p${plan.format.fps}`)
    files = await timed(`${name} segments`, () => pool(plan.segments, jobs, (seg, k) =>
      renderSegment(seg, plan, seg.card ? null : clipInfo.get(plan.format.aspect === '9:16' && seg.shot.verticalPath ? seg.shot.verticalPath : seg.shot.clipPath), look, lut, segmentFile(paths.work, plan, k), { gameAudio: edit.gameAudio?.enabled })))
    // --segments-only: render (or reuse) every segment into the work folder and stop there, to keep a
    // review cut's segment cache warm while takes are still arriving; nothing is joined, mixed or deleted.
    if (flag('segments-only')) { console.log(`${name}: ${files.length} segments ready in ${paths.work}`); continue }
    picture = join(paths.work, `${name}-picture.mov`)
    await timed(`${name} join`, () => joinSegments(plan, files, picture))
    mixed = await timed(`${name} mix`, () => mix(plan, music.wav, picture, mixWav, { gameAudio: edit.gameAudio }))
    console.log(`  mix: ${mixed.measured.I} LUFS, ${mixed.measured.TP} dBTP (${mixed.normalization})`)
    // Archive master: graded, no titles, no grain, final mix. For a year-end re-cut.
    await timed(`${name} master`, () => ffmpeg(['-i', picture, '-i', mixWav, '-map', '0:v', '-map', '1:a', '-c:v', 'copy', '-c:a', 'pcm_s24le', ...BT709, master], { label: 'archive master' }))
    delivered = await timed(`${name} exports`, () => deliver(plan, presets, master, mixWav, { ...copy, ...(plan.copy ?? {}) }, look, paths))
  }
  // QC.
  // A hand cut must come out exactly as planned; an automatic one within the preset range.
  const durationRange = plan.manual ? [plan.duration - 0.02, plan.duration + 0.02] : spec.duration[name]
  const results = []
  results.push({ id: 'archive-master', ...(await qcFile(master, plan, spec, { width: plan.format.width, height: plan.format.height, fps: plan.format.fps, durationRange, bt709: true, audio: true, blackSilence: false })) })
  for (const [id, d] of Object.entries(delivered)) {
    if (!existsSync(d.file)) { results.push({ id, file: d.file, pass: false, checks: [{ name: 'exists', pass: false, value: 'missing' }] }); continue }
    if (d.preset.kind === 'poster') { const info = await probe(d.file); results.push({ id, file: d.file, pass: !!info.video, checks: [{ name: 'poster frame', pass: !!info.video, value: `${info.video?.width}x${info.video?.height} at ${d.at.toFixed(2)} s` }] }); continue }
    results.push({ id, encodeSeconds: d.seconds, ...(await qcFile(d.file, plan, spec, { width: d.preset.width, height: d.preset.height, fps: d.preset.fps, durationRange, bt709: true, audio: true, blackSilence: true })) })
  }
  // Contact sheet: one frame per shot and per card, in order, with timecodes, from the main delivery.
  const main = Object.values(delivered).find(d => d.preset.kind !== 'poster' && d.preset.width >= 1000)?.file ?? Object.values(delivered).find(d => d.preset.kind !== 'poster')?.file
  if (main && existsSync(main)) {
    const cells = plan.segments.map((s, k) => {
      const mid = s.card ? s.start + (s.end - s.start) * 0.6 : s.start + (s.end - s.start) * 0.5
      const what = s.card ? `${s.cardKind ?? 'end'} card${s.entry?.text ? `: ${s.entry.text}` : ''}` : `${s.shot.id}${s.shot.lower ? ` · ${s.shot.lower}` : ''}`
      return { file: main, t: mid, label: `${String(k + 1).padStart(2, '0')}  ${timecode(s.start)} to ${timecode(s.end)}`, sub: `${what}${s.card ? '' : `  (source ${s.srcIn.toFixed(2)} s${s.speed !== 1 ? `, x${s.speed}` : ''})`}${s.transitionIn.type !== 'cut' ? `  ${s.transitionIn.type} in` : ''}` }
    })
    const portrait = plan.format.height > plan.format.width
    const sheet = join(paths.out, `${name}-contact-sheet.png`)
    await contactSheet(cells, sheet, portrait ? { tileW: 270, aspect: 9 / 16, columns: 5, title: `${week} ${name}, ${plan.duration.toFixed(2)} s` } : { tileW: 480, aspect: 16 / 9, columns: 4, title: `${week} ${name}, ${plan.duration.toFixed(2)} s` })
    console.log(`  contact sheet: ${sheet}`)
  }
  const pass = results.every(r => r.pass)
  qc.cuts[name] = { pass, timings: Object.fromEntries(Object.entries(timings).filter(([k]) => k.startsWith(`${name} `))), renderSeconds: +((Date.now() - t0) / 1000).toFixed(1), plan: { duration: plan.duration, musicIn: plan.musicIn, bpm: plan.bpm, titleAt: plan.titleAt, hit: plan.hit, cardStart: plan.cardStart, segments: plan.segments.length, warnings: plan.warnings }, mix: mixed, outputs: results }
  for (const r of results) console.log(`  ${r.pass ? 'pass' : 'FAIL'} ${r.id}${r.pass ? '' : ': ' + r.checks.filter(c => !c.pass).map(c => `${c.name} ${JSON.stringify(c.value)} (want ${JSON.stringify(c.want)})`).join('; ')}`)
  writeQc()
  if (pass && !qcOnly && !flag('keep-work')) { for (const f of files) { rmSync(f, { force: true }); rmSync(`${f}.key`, { force: true }) } rmSync(picture, { force: true }) }
}

writeQc()
console.log(`\n${qc.pass ? 'PASS' : 'FAIL'}: ${join(paths.out, 'qc.json')} (${qc.totalSeconds} s)`)
process.exit(qc.pass ? 0 : 1)
