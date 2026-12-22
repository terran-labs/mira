// Small, transparent timing corrections so a generated track's keyframes land on the shared plan.
//
// Eleven Music does not hold section boundaries exactly (the API keeps exact section durations only on
// music_v1, and music_v1 did not hold them either in week 50's test). A track whose changes all arrive
// the same whole number of bars early or late is corrected by removing or repeating whole bars of its
// opening, cut on the track's own downbeats with a short crossfade. Nothing is time-stretched. Every
// correction is returned in words for the candidate's README and recorded beside its archive.
import { ffmpeg, sec } from './ff.mjs'

/**
 * Work out the whole-bar shift. `keyframes` are py/keyframes.py results; only those with a clear change
 * (not stuck at the search window's edge) vote. Returns { bars, reason } with bars > 0 meaning the
 * track is late (remove bars) and bars < 0 early (repeat bars).
 */
export function wholeBarShift(keyframes, plan) {
  const bar = plan.barSeconds
  const usable = keyframes.filter(k => Math.abs(k.offset) < 1.9 * bar)
  if (usable.length < 3) return { bars: 0, reason: `only ${usable.length} keyframes showed a clear change; left as generated` }
  const offs = usable.map(k => k.offset).sort((a, b) => a - b)
  const median = offs[Math.floor(offs.length / 2)]
  const bars = Math.round(median / bar)
  const agree = usable.filter(k => Math.abs(k.offset - bars * bar) <= bar / 2).length
  if (bars === 0) return { bars: 0, reason: `keyframes already within half a bar of the plan at the median (${median.toFixed(2)} s)` }
  if (agree < Math.ceil(usable.length / 2)) return { bars: 0, reason: `no consistent whole-bar offset (median ${median.toFixed(2)} s, ${agree} of ${usable.length} agree); left as generated` }
  return { bars, reason: `${agree} of ${usable.length} clear keyframes sit ${bars > 0 ? 'late' : 'early'} by about ${Math.abs(bars)} bar${Math.abs(bars) > 1 ? 's' : ''} (median ${median.toFixed(2)} s)` }
}

/**
 * The track's bar grid. The bar is four times the beat period from a straight-line fit of the beats (a
 * downbeat tracker can skip one, and fitting downbeat number against time then bends the whole grid:
 * week 50 saw 1.371 s fitted for a 2.143 s bar). The phase is the circular median of the downbeats
 * modulo that bar, taken back to the first bar line at or after 0 s.
 */
export function barGrid(downbeats, beats = null) {
  const fit = xs => {
    const n = xs.length, mk = (n - 1) / 2, md = xs.reduce((a, b) => a + b, 0) / n
    let num = 0, den = 0
    xs.forEach((d, i) => { num += (i - mk) * (d - md); den += (i - mk) ** 2 })
    return num / den
  }
  const bar = beats && beats.length > 8 ? 4 * fit(beats) : fit(downbeats)
  const angles = downbeats.map(d => ((d % bar) + bar) % bar / bar * 2 * Math.PI)
  const mean = Math.atan2(angles.reduce((a, x) => a + Math.sin(x), 0), angles.reduce((a, x) => a + Math.cos(x), 0))
  const phase = (((mean / (2 * Math.PI)) * bar) % bar + bar) % bar
  return { bar, phase }
}

/**
 * Apply a whole-bar shift to the opening, on the fitted bar grid so the new bar lines fall on the plan's.
 * Late: start from bar line `bars` (a 50 ms fade in, the intro starts near silence). Early: repeat the
 * first `-bars` bars, joined on a bar line with a 30 ms crossfade. Writes 48 kHz 24-bit WAV to `out`.
 */
export async function shiftOpening(wav, downbeats, bars, out, beats = null) {
  const { bar, phase } = barGrid(downbeats, beats)
  if (bars > 0) {
    const from = phase + bars * bar
    await ffmpeg(['-i', wav, '-af', `atrim=start=${sec(from)},asetpts=PTS-STARTPTS,afade=t=in:d=0.05`, '-ar', '48000', '-c:a', 'pcm_s24le', out], { label: 'trim opening bars' })
    return `removed the first ${bars} bar${bars > 1 ? 's' : ''} of the intro (0 to ${from.toFixed(2)} s, on the track's bar grid of ${bar.toFixed(3)} s, 50 ms fade in); no time-stretch`
  }
  if (bars < 0) {
    const n = -bars, a = phase, b = phase + n * bar
    await ffmpeg(['-i', wav, '-filter_complex', `[0:a]asplit[x][y];[x]atrim=start=${sec(a)}:end=${sec(b + 0.03)},asetpts=PTS-STARTPTS[head];[y]atrim=start=${sec(a)},asetpts=PTS-STARTPTS[all];[head][all]acrossfade=d=0.03:c1=tri:c2=tri[o]`, '-map', '[o]', '-ar', '48000', '-c:a', 'pcm_s24le', out], { label: 'repeat opening bars' })
    return `repeated the first ${n} bar${n > 1 ? 's' : ''} of the intro (${a.toFixed(2)} to ${b.toFixed(2)} s on the track's bar grid, joined with a 30 ms crossfade); no time-stretch`
  }
  return 'none'
}
