// Deliveries and quality control. Each video delivery is made from the cut's archive master (graded,
// no titles, no grain): scaled to its size, given fine grain at that size, the titles laid over with
// alpha fades, tagged BT.709 limited range and encoded. Then every output is measured into qc.json.
import { join } from 'node:path'
import { ffmpeg, probe, sec } from './ff.mjs'
import { grainFilter } from './look.mjs'
import { renderPlanTitles } from './titles.mjs'
import { measure } from './audio.mjs'
import { resolveMedia } from './paths.mjs'

function videoArgs(v) {
  const a = ['-c:v', v.codec]
  if (v.codec === 'libx264') a.push('-preset', v.preset ?? 'slow', '-crf', String(v.crf ?? 18), ...(v.profile ? ['-profile:v', v.profile] : []), ...(v.maxrate ? ['-maxrate', v.maxrate, '-bufsize', v.bufsize ?? v.maxrate] : []), '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709')
  else if (v.codec === 'libx265') a.push('-preset', v.preset ?? 'slow', '-crf', String(v.crf ?? 18), '-x265-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709:log-level=error')
  else if (/videotoolbox/.test(v.codec)) a.push('-b:v', v.bitrate, '-allow_sw', '0', ...(v.profile ? ['-profile:v', v.profile] : []))
  if (v.tag) a.push('-tag:v', v.tag)
  a.push('-pix_fmt', v.pixFmt)
  return a
}

/** Encode one video delivery. Returns its path. */
export async function encodeDelivery(preset, plan, master, mixWav, titleCards, look, outDir, overlayFile = null) {
  const { width: W, height: H, fps } = preset
  const tenBit = /p010|10le/.test(preset.video.pixFmt)
  const inputs = ['-i', master, '-i', mixWav]
  // A full-length alpha overlay from the series title renderer (tools/cinema-titles), laid from frame 0.
  if (overlayFile) inputs.push('-i', overlayFile)
  const chain = [`[0:v]scale=${W}:${H}:flags=lanczos:in_range=tv:out_range=tv,fps=${fps},format=${tenBit ? 'yuv420p10le' : 'yuv420p'}`]
  const grain = preset.grain === false ? '' : grainFilter(look, W)
  if (grain) chain[0] += `,${grain}`
  chain[0] += '[b0]'
  let cur = 'b0'
  if (overlayFile) {
    chain.push(`[2:v]scale=${W}:${H}:flags=lanczos,fps=${fps},format=yuva444p10le,setpts=PTS-STARTPTS[ov]`)
    chain.push(`[b0][ov]overlay=eof_action=pass:format=${tenBit ? 'yuv420p10' : 'yuv420'}[ovd]`)
    cur = 'ovd'
  }
  const first = overlayFile ? 3 : 2
  titleCards.forEach((c, k) => {
    const idx = k + first, dur = c.end - c.start
    inputs.push('-loop', '1', '-framerate', String(fps), '-t', sec(dur), '-i', c.file)
    chain.push(`[${idx}:v]format=rgba,fade=t=in:st=0:d=${sec(c.fade)}:alpha=1,fade=t=out:st=${sec(Math.max(0, dur - c.fade))}:d=${sec(c.fade)}:alpha=1,setpts=PTS-STARTPTS+${sec(c.start)}/TB[t${k}]`)
    chain.push(`[${cur}][t${k}]overlay=eof_action=pass:format=${tenBit ? 'yuv420p10' : 'yuv420'}[o${k}]`)
    cur = `o${k}`
  })
  chain.push(`[${cur}]setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv[v]`)
  const file = join(outDir, preset.file)
  await ffmpeg([...inputs, '-filter_complex', chain.join(';'), '-map', '[v]', '-map', '1:a', ...videoArgs(preset.video),
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-c:a', preset.audio.codec, '-b:a', preset.audio.bitrate, '-ar', '48000', '-ac', '2',
    '-t', sec(plan.duration), '-movflags', '+faststart', file], { label: `export ${preset.id}`, timeoutS: 7200 })
  return file
}

/** Render titles for every video preset size, encode every delivery and the poster. */
export async function deliver(plan, presets, master, mixWav, copy, look, dirs) {
  const done = {}
  // plan.overlay: { "16x9": file, "9x16": file } (week-relative), the renderer's alpha overlays. When the
  // cut's shape has one, it replaces this tool's own title cards in every delivery of the cut.
  const shape = plan.format.height > plan.format.width ? '9x16' : '16x9'
  const overlayFile = plan.overlay?.[shape] ? resolveMedia(plan.overlay[shape], dirs.root) : null
  for (const p of presets.filter(p => p.kind !== 'poster')) {
    const cards = overlayFile ? [] : await renderPlanTitles(plan, p.width, p.height, copy, join(dirs.work, `${plan.cut}-titles-${p.width}x${p.height}`))
    const t0 = Date.now()
    done[p.id] = { file: await encodeDelivery(p, plan, master, mixWav, cards, look, dirs.out, overlayFile), seconds: (Date.now() - t0) / 1000, preset: p }
    console.log(`  ${p.id}: ${done[p.id].file} (${done[p.id].seconds.toFixed(0)} s)`)
  }
  for (const p of presets.filter(p => p.kind === 'poster')) {
    const src = done[p.from]?.file
    if (!src) continue
    const at = Math.min(plan.duration - 0.1, plan.posterAt ?? plan.titleAt + 1.2)
    const file = join(dirs.out, p.file)
    await ffmpeg(['-ss', sec(at), '-i', src, '-frames:v', '1', '-q:v', '2', '-update', '1', file], { label: 'poster' })
    done[p.id] = { file, preset: p, at }
  }
  return done
}

function intervals(stderr, startKey, endKey) {
  const out = []
  const re = new RegExp(`${startKey}:\\s*(-?[\\d.]+)[\\s\\S]*?${endKey}:\\s*(-?[\\d.]+)`, 'g')
  let m
  while ((m = re.exec(stderr))) out.push([+m[1], +m[2]])
  return out
}

/** Black and silent stretches, with the planned fade in and end card allowed. */
async function blackAndSilence(file, plan, spec, hasAudio) {
  const err = await ffmpeg(['-i', file, '-map', '0:v:0', '-vf', `scale=480:-2,blackdetect=d=${spec.blackMaxSeconds}:pix_th=0.08:pic_th=0.98`, ...(hasAudio ? ['-map', '0:a:0', '-af', `silencedetect=n=${spec.silenceFloorDb}dB:d=${spec.silenceMaxSeconds}`] : []), '-f', 'null', '-'], { label: 'black and silence' })
  const blacks = intervals(err, 'black_start', 'black_end')
  const silences = []
  const re = /silence_start:\s*(-?[\d.]+)[\s\S]*?silence_end:\s*(-?[\d.]+)/g
  let m
  while ((m = re.exec(err))) silences.push([+m[1], +m[2]])
  const tail = err.match(/silence_start:\s*(-?[\d.]+)(?![\s\S]*silence_end)/)
  if (tail) silences.push([+tail[1], plan.duration])
  // Planned black: the fade in, the end card and any black card (title or chapter hold) with its dips.
  const cards = plan.segments.filter(s => s.card)
  const allowedBlack = ([a, b]) => b <= plan.fadeIn + 0.3 || a >= plan.cardStart - 0.6 || cards.some(s => a >= s.start - s.headPad - 0.1 && b <= s.end + s.tailPad + 0.1)
  // A song may open from near silence (the slow-burn intro); up to 6 s of it at the start is planned.
  const allowedSilence = ([a, b]) => (a <= 0.1 && b <= 6) || b <= 0.5 || a >= plan.duration - 2
  return {
    black: blacks, unexpectedBlack: blacks.filter(x => !allowedBlack(x)),
    silence: silences, unexpectedSilence: silences.filter(x => !allowedSilence(x)),
  }
}

/** Measure one output against the spec. */
export async function qcFile(file, plan, spec, expect) {
  const info = await probe(file)
  const checks = []
  const check = (name, pass, value, want) => checks.push({ name, pass: !!pass, value, want })
  if (expect.width) check('resolution', info.video?.width === expect.width && info.video?.height === expect.height, `${info.video?.width}x${info.video?.height}`, `${expect.width}x${expect.height}`)
  if (expect.fps) check('frame rate', Math.abs((info.video?.fps ?? 0) - expect.fps) < 0.01, +(info.video?.fps ?? 0).toFixed(3), expect.fps)
  if (expect.durationRange) check('duration', info.duration >= expect.durationRange[0] && info.duration <= expect.durationRange[1], +info.duration.toFixed(3), expect.durationRange)
  if (expect.bt709) check('BT.709 tags', info.video?.colorPrimaries === 'bt709' && info.video?.colorTransfer === 'bt709' && info.video?.colorSpace === 'bt709' && info.video?.colorRange === 'tv', `${info.video?.colorPrimaries}/${info.video?.colorTransfer}/${info.video?.colorSpace}/${info.video?.colorRange}`, 'bt709/bt709/bt709/tv')
  let loud = null
  if (info.audio) {
    check('sample rate', info.audio.sampleRate === spec.sampleRate, info.audio.sampleRate, spec.sampleRate)
    loud = await measure(file)
    check('integrated loudness (LUFS)', loud.I != null && Math.abs(loud.I - spec.lufs) <= spec.lufsTolerance, loud.I, `${spec.lufs} ± ${spec.lufsTolerance}`)
    check('true peak (dBTP)', loud.TP != null && loud.TP <= spec.truePeakMax, loud.TP, `<= ${spec.truePeakMax}`)
  } else if (expect.audio) check('audio stream', false, 'none', 'stereo 48 kHz')
  let bs = null
  if (expect.blackSilence) {
    bs = await blackAndSilence(file, plan, spec, !!info.audio)
    check('no unexpected black', bs.unexpectedBlack.length === 0, bs.unexpectedBlack, `none longer than ${spec.blackMaxSeconds} s outside the fade in and end card`)
    if (info.audio) check('no unexpected silence', bs.unexpectedSilence.length === 0, bs.unexpectedSilence, `none longer than ${spec.silenceMaxSeconds} s`)
  }
  return {
    file, pass: checks.every(c => c.pass), checks,
    measured: { width: info.video?.width, height: info.video?.height, fps: info.video?.fps, duration: info.duration, codec: info.video?.codec, profile: info.video?.profile, pixFmt: info.video?.pixFmt, videoBitrate: info.video?.bitRate, bytes: info.size, loudness: loud, black: bs?.black, silence: bs?.silence },
  }
}
