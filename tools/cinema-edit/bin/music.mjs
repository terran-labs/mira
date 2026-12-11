#!/usr/bin/env node
// Generate and compare Eleven Music candidates for a week, one per seed, from the week's brief.
//
//   node tools/cinema-edit/bin/music.mjs 2026-W50 --brief music/brief-edm.json --seeds 11,12 [--dry-run] [--name edm-a]
//
// Each candidate is archived by music.mjs (original audio, brief, exact request without the key,
// response metadata, date) and then measured: tempo and how steady it is, where the strongest hit
// lands against the brief's drop, integrated loudness and true peak, and how it starts and ends.
// Nothing here listens: read the numbers, then listen before choosing. Results go to
// music/candidates.json. Credits used are read from the account before and after.
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync } from 'node:fs'
import { join, basename } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { weekPaths, ensureDirs, PYTHON, TOOL, isoWeek } from '../lib/paths.mjs'
import { fromElevenLabs } from '../lib/music.mjs'
import * as eleven from '../lib/elevenlabs.mjs'
import { ffmpeg } from '../lib/ff.mjs'
import { measure } from '../lib/audio.mjs'
import { wholeBarShift, shiftOpening } from '../lib/correct.mjs'

const execFileP = promisify(execFile)
const argv = process.argv.slice(2)
const opt = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }
const week = argv.find(a => /^\d{4}-W\d{2}$/.test(a)) ?? isoWeek()
const paths = weekPaths(week)
ensureDirs(paths)
const briefPath = join(paths.root, opt('brief') ?? 'music/brief.json')
const base = JSON.parse(readFileSync(briefPath, 'utf8'))
const seeds = (opt('seeds') ?? String(base.seed ?? 1)).split(',').map(Number)
const dryRun = argv.includes('--dry-run')

const full = eleven.loadBrief(base, paths.root)
const sections = eleven.fitStructure(full, full.targetSeconds ?? 60)
const target = sections.reduce((s, x) => s + x.ms, 0) / 1000
let at = 0
const marks = sections.map(s => { const m = { name: s.name, start: at / 1000 }; at += s.ms; return m })
const drop = marks.find(m => /drop/i.test(m.name))
console.log(`brief ${briefPath}: ${full.tempo} BPM, ${target.toFixed(2)} s, sections ${marks.map(m => `${m.name}@${m.start.toFixed(2)}`).join(' ')}`)

let key = null, before = null
if (!dryRun) {
  key = await eleven.apiKey()
  before = await eleven.subscriptionUsage(key).catch(e => ({ error: e.message }))
}

const results = []
for (const seed of seeds) {
  const music = { brief: { ...base, seed } }
  let r
  try {
    r = await fromElevenLabs(music, paths, target, { dryRun })
  } catch (e) {
    console.log(`seed ${seed}: ${e.message}`)
    if (dryRun) continue
    results.push({ seed, error: e.message })
    continue
  }
  const wav = join(r.archive, 'track.wav')
  if (!existsSync(wav)) await ffmpeg(['-i', r.src, '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s24le', wav], { label: 'candidate to wav' })
  const an = join(r.archive, 'analysis.json')
  if (!existsSync(an)) await execFileP(PYTHON, ['-I', join(TOOL, 'py/beats.py'), wav, an], { env: { ...process.env, TORCH_HOME: join(TOOL, '.cache/torch') }, maxBuffer: 1 << 24 })
  const a = JSON.parse(readFileSync(an, 'utf8'))
  const ibi = a.beats.slice(1).map((b, i) => b - a.beats[i])
  const med = [...ibi].sort((x, y) => x - y)[Math.floor(ibi.length / 2)]
  const steady = ibi.filter(d => Math.abs(d - med) / med < 0.04).length / ibi.length
  const loud = await measure(wav)
  // Start and end: level of the first and last half second against the track's loudness.
  const edge = async (args) => { const err = await ffmpeg([...args, '-i', wav, '-af', 'volumedetect', '-f', 'null', '-'], { label: 'edge level' }); return +(/mean_volume:\s*(-?[\d.]+|-inf)/.exec(err)?.[1] ?? -99) }
  const headDb = await edge(['-t', '0.5']), tailDb = await edge(['-sseof', '-0.5'])
  const hit = a.hits[0]?.t
  const row = {
    seed, archive: r.archive, duration: a.duration, bpm: a.bpm, beatSteady: +steady.toFixed(3), tracker: a.tracker,
    strongestHit: hit, expectedDrop: drop?.start ?? null, dropError: drop && hit != null ? +(hit - drop.start).toFixed(3) : null,
    hitsNearDrop: drop ? a.hits.filter(h => Math.abs(h.t - drop.start) < 2).slice(0, 3) : [],
    lufs: loud.I, truePeak: loud.TP, lra: loud.LRA, firstHalfSecondDb: headDb, lastHalfSecondDb: tailDb,
    downbeatsNearDrop: drop ? a.downbeats.filter(d => Math.abs(d - drop.start) < 2) : [],
  }
  // --plan: measure where the keyframes of a shared plan land (py/keyframes.py) and how the track moves.
  const planPath = opt('plan') ? join(paths.root, opt('plan')) : null
  const plan = planPath ? JSON.parse(readFileSync(planPath, 'utf8')) : null
  if (plan) {
    const { stdout } = await execFileP(PYTHON, ['-I', join(TOOL, 'py/keyframes.py'), wav, planPath, an], { maxBuffer: 1 << 22 })
    row.keyframes = JSON.parse(stdout)
    const k = row.keyframes
    console.log(`  keyframes: ${k.keyframes.map(x => `${x.name} ${x.offset >= 0 ? '+' : ''}${x.offset} s`).join(', ')}; mean error ${k.timingError} s; movement ${k.movementMean}`)
    // --correct: remove or repeat whole bars of the opening when every clear keyframe is off by the same
    // whole number of bars (lib/correct.mjs), then measure again. Recorded beside the archive.
    if (argv.includes('--correct')) {
      const shift = wholeBarShift(k.keyframes, plan)
      let how = 'none'
      if (shift.bars !== 0) {
        const a = JSON.parse(readFileSync(an, 'utf8'))
        const fixed = join(r.archive, `corrected-${shift.bars > 0 ? 'minus' : 'plus'}${Math.abs(shift.bars)}bar.wav`)
        how = await shiftOpening(wav, a.downbeats, shift.bars, fixed, a.beats)
        const { stdout: again } = await execFileP(PYTHON, ['-I', join(TOOL, 'py/keyframes.py'), fixed, planPath, an], { maxBuffer: 1 << 22 })
        row.keyframesBefore = k
        row.keyframes = JSON.parse(again)
        row.publishWav = fixed
        console.log(`  corrected (${how}); keyframes now: ${row.keyframes.keyframes.map(x => `${x.name} ${x.offset >= 0 ? '+' : ''}${x.offset} s`).join(', ')}; mean error ${row.keyframes.timingError} s`)
      }
      row.correction = { shiftBars: shift.bars, reason: shift.reason, applied: how }
      writeFileSync(join(r.archive, 'correction.json'), JSON.stringify({ plan: basename(planPath), ...row.correction, before: row.keyframesBefore?.keyframes ?? k.keyframes, after: row.keyframes.keyframes }, null, 2))
    }
  }
  // --name edm-a: a playable copy in music/<dir>/ and a one-line, measured description. With --trial
  // it goes to <dir>/trials/<name>-seed<seed>.mp3, so several seeds of one style can be compared before
  // one is promoted (run again without --trial: the archived generation is reused, nothing is sent).
  const name = opt('name')
  if (name) {
    const { stdout } = await execFileP(PYTHON, ['-I', join(TOOL, 'py/describe.py'), wav, an], { maxBuffer: 1 << 22 })
    const desc = JSON.parse(stdout)
    row.description = desc
    const trial = argv.includes('--trial')
    const dir = join(paths.music, opt('dir') ?? 'candidates', trial ? 'trials' : '')
    mkdirSync(dir, { recursive: true })
    const file = `${name}${trial ? `-seed${seed}` : ''}.mp3`
    const mp3 = join(dir, file)
    // The service's own MP3 is already 192 kb/s; copy it untouched, else encode one.
    if (row.publishWav) await ffmpeg(['-i', row.publishWav, '-c:a', 'libmp3lame', '-b:a', '192k', mp3], { label: 'corrected mp3' })
    else if (/\.mp3$/i.test(r.src)) copyFileSync(r.src, mp3)
    else await ffmpeg(['-i', r.src, '-c:a', 'libmp3lame', '-b:a', '192k', mp3], { label: 'candidate mp3' })
    let line
    if (plan) {
      const k = row.keyframes
      const kf = k.keyframes.map(x => `${x.name} at ${x.measured} s (${x.offset >= 0 ? '+' : ''}${x.offset} s, ${x.loudnessChangeDb >= 0 ? '+' : ''}${x.loudnessChangeDb} dB)`).join('; ')
      const bright = k.sections.map(x => `${x.name} ${x.brightnessHz} Hz/${x.loudnessDb} dB`).join(', ')
      line = `${file}: ${full.label ?? full.lane}. ${k.tempo?.bpm ?? desc.bpm} BPM (beats within ${k.tempo?.beatDriftMs ?? desc.beatDriftMs} ms of a steady grid). Keyframes measured against the plan: ${kf}. Mean timing error ${k.timingError} s. Movement per bar ${k.movementMean}. Brightness and loudness by section: ${bright}. ${k.length} s long, first bar ${k.firstBarLoudnessDb} dB, sound ends ${k.soundEnds} s. Corrections: ${row.correction ? (row.correction.applied === 'none' ? `none (${row.correction.reason})` : `${row.correction.applied}, because ${row.correction.reason}`) : 'none'}. Model ${full.model}, brief ${basename(briefPath)}, seed ${seed}.`
    } else {
      line = `${file}: ${full.label ?? full.lane}. ${desc.bpm} BPM (every beat within ${desc.beatDriftMs} ms of a steady grid), drop at ${desc.drop} s (${desc.dropHow}), ${desc.length} s long, sound ends ${desc.soundEnds} s. Brief ${basename(briefPath)}, seed ${seed}.`
    }
    const readme = join(dir, 'README.txt')
    const planText = plan ? `Shared timing plan (${basename(planPath)}): ${plan.bpm} BPM, ${plan.beatsPerBar} beats a bar, bar ${plan.barSeconds} s, beat ${plan.beatSeconds} s.\n${plan.sections.map(s => `  bar ${s.fromBar} (${(s.fromBar * plan.barSeconds).toFixed(1)} s): ${s.name}, ${s.bars} bars, ${s.role}`).join('\n')}\n  bar ${plan.end.bar} (${plan.end.seconds.toFixed(1)} s): end\n\nKeyframes are measured where the two bars after differ most from the two before (loudness, low end, brightness, onsets), within two bars of the plan. Movement per bar: how much each bar differs from the one before (a loop that sits still scores low). Measured, not listened to.\n\n` : 'Measured, not listened to: tempo from a straight-line fit of the beats, the drop from where the kick returns after a break.\n\n'
    const head = `Eleven Music candidates. Archives with the exact request and the response are under music/archive/.\n\n${planText}`
    const lines = existsSync(readme) ? readFileSync(readme, 'utf8').split('\n').filter(l => /^\S+\.mp3:/.test(l) && !l.startsWith(`${file}:`)) : []
    lines.push(line)
    lines.sort()
    writeFileSync(readme, head + lines.join('\n') + '\n')
    console.log(`published ${mp3}`)
  }
  results.push(row)
  console.log(`seed ${seed}: ${row.duration.toFixed(2)} s, ${row.bpm.toFixed(1)} BPM, ${(row.beatSteady * 100).toFixed(0)}% beats within 4% of the median, strongest hit ${hit?.toFixed(2)} s (drop planned ${drop?.start.toFixed(2)} s), ${loud.I} LUFS, ${loud.TP} dBTP, head ${headDb} dB, tail ${tailDb} dB`)
}

let after = null
if (!dryRun && key) after = await eleven.subscriptionUsage(key).catch(e => ({ error: e.message }))
const out = { week, brief: briefPath, generatedAt: new Date().toISOString(), sections: marks, target, results, credits: before && after && !before.error && !after.error ? { tier: after.tier, used: after.characterCount - before.characterCount, before: before.characterCount, after: after.characterCount, limit: after.characterLimit } : { before, after } }
if (!dryRun) {
  const file = join(paths.music, 'candidates.json')
  const prev = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { runs: [] }
  prev.runs.push(out)
  writeFileSync(file, JSON.stringify(prev, null, 2))
  console.log(`credits: ${JSON.stringify(out.credits)}\nwritten: ${file}`)
}
