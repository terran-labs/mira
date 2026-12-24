// The mix: the music window for the cut, optional game sound with the music ducked under it, then
// two-pass loudness normalisation to -14 LUFS integrated with a -1.5 dBTP ceiling at 48 kHz.
//
// Pass 1 measures with loudnorm; pass 2 applies loudnorm in linear mode with those measurements (one
// gain for the whole piece, so the music's dynamics survive), then a 4x oversampled limiter at
// -2.5 dBFS as a true-peak guard (AAC at review bitrates adds about a decibel of overshoot). The result is measured again with ebur128 for qc.json.
import { ffmpeg, sec } from './ff.mjs'

export const TARGET = { I: -14, TP: -1.5, LRA: 11 }

function parseLoudnorm(stderr) {
  const m = stderr.match(/\{[\s\S]*?"input_i"[\s\S]*?\}/g)
  if (!m) throw new Error(`loudnorm printed no measurement:\n${stderr.slice(-1500)}`)
  return JSON.parse(m[m.length - 1])
}

/** Integrated loudness, true peak and loudness range of an audio stream, with ebur128. */
export async function measure(file, { stream = '0:a:0' } = {}) {
  const err = await ffmpeg(['-i', file, '-map', stream, '-af', 'ebur128=peak=true:framelog=quiet', '-f', 'null', '-'], { label: 'measure loudness' })
  const summary = err.slice(err.lastIndexOf('Summary:'))
  const num = re => { const m = re.exec(summary); return m ? +m[1] : null }
  return { I: num(/I:\s+(-?[\d.]+|-inf) LUFS/), LRA: num(/LRA:\s+(-?[\d.]+) LU/), TP: num(/Peak:\s+(-?[\d.]+|-inf) dBFS/) }
}

/**
 * Build the cut's final mix as 48 kHz 24-bit WAV.
 * @param picture the joined picture (its audio is the game sound, silent when off)
 */
export async function mix(plan, music, picture, out, { gameAudio = null } = {}) {
  const D = plan.duration
  const fadeOut = plan.musicFadeOut ?? (plan.cut === 'teaser' ? 1.2 : Math.max(2, Math.min(4, (D - plan.cardStart) * 0.8)))
  const fadeIn = plan.musicFadeIn ?? 0.03
  const musicChain = `[0:a]atrim=start=${sec(plan.musicIn)}:duration=${sec(D)},asetpts=PTS-STARTPTS,aresample=48000,aformat=channel_layouts=stereo,afade=t=in:d=${sec(fadeIn)}:curve=qsin,afade=t=out:st=${sec(D - fadeOut)}:d=${sec(fadeOut)}:curve=qsin`
  let graph
  if (gameAudio?.enabled) {
    const g = gameAudio.gainDb ?? -8
    const duck = gameAudio.duck ?? 0.5 // 0 = no ducking, 1 = strong
    const ratio = (1 + duck * 9).toFixed(2)
    graph = `${musicChain}[m];[1:a]aresample=48000,aformat=channel_layouts=stereo,volume=${g}dB,asplit[g][key];` +
      (duck > 0 ? `[m][key]sidechaincompress=threshold=0.02:ratio=${ratio}:attack=15:release=400:makeup=1[md];[md][g]` : `[m][g]`) +
      `amix=inputs=2:normalize=0:duration=first[mx]`
  } else {
    graph = `${musicChain}[mx]`
  }
  const inputs = ['-i', music, '-i', picture]
  const target = `I=${TARGET.I}:TP=${TARGET.TP}:LRA=${TARGET.LRA}`
  const measureGraph = async (pre, label) => parseLoudnorm(await ffmpeg([...inputs, '-filter_complex', `${graph};[mx]${pre}loudnorm=${target}:print_format=json[o]`, '-map', '[o]', '-f', 'null', '-'], { label }))
  let m = await measureGraph('', `loudness pass 1 ${plan.cut}`)
  const pass1 = { I: +m.input_i, TP: +m.input_tp, LRA: +m.input_lra }
  // loudnorm only stays linear (one gain for the whole piece) when that gain keeps the true peak under
  // the ceiling. When it would not, limit the peaks first, 4x oversampled, to exactly what the gain
  // allows, and measure again: the music keeps its dynamics and no gain rides on it.
  let pre = ''
  const gain = TARGET.I - pass1.I
  if (pass1.TP + gain > TARGET.TP - 0.3) {
    const ceilingDb = TARGET.TP - 0.6 - gain
    pre = `aresample=192000,alimiter=limit=${Math.pow(10, ceilingDb / 20).toFixed(5)}:attack=1:release=80:level=false,aresample=48000,`
    m = await measureGraph(pre, `loudness pass 1b ${plan.cut}`)
  }
  const measured = `measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}`
  const p2 = await ffmpeg([...inputs, '-filter_complex',
    `${graph};[mx]${pre}loudnorm=${target}:${measured}:linear=true:print_format=json,aresample=192000,alimiter=limit=${Math.pow(10, -2.5 / 20).toFixed(4)}:attack=1:release=60:level=false,aresample=48000[o]`,
    '-map', '[o]', '-c:a', 'pcm_s24le', '-ar', '48000', '-t', sec(D), out], { label: `loudness pass 2 ${plan.cut}` })
  const applied = parseLoudnorm(p2)
  const result = await measure(out)
  return { file: out, pass1, peakLimitedFirst: !!pre, normalization: applied.normalization_type, measured: result }
}
