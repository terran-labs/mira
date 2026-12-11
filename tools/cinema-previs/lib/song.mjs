/**
 * The song side of the previs: sung lines from word timings, and where a scene's timeline sits
 * on the song. Pure functions; node and the browser.
 */

const r2 = (n) => Math.round(n * 100) / 100

/**
 * Words from any of the timing files the edit tools read (tools/cinema-titles README, lyrics.timings):
 * Eleven Music's `metadata.words_timestamps`, `{ words }` or a list, each word with `word` or `text`
 * and `start`/`end` in seconds or `start_ms`/`end_ms`. Returns [{ text, start, end }] by start.
 */
export function readWords(raw) {
  const list = Array.isArray(raw) ? raw : raw?.metadata?.words_timestamps ?? raw?.words ?? []
  return list.map((w) => ({
    text: String(w.word ?? w.text ?? '').trim(),
    start: w.start_ms !== undefined ? w.start_ms / 1000 : Number(w.start),
    end: w.end_ms !== undefined ? w.end_ms / 1000 : Number(w.end),
  })).filter((w) => w.text && Number.isFinite(w.start) && Number.isFinite(w.end)).sort((a, b) => a.start - b.start)
}

/**
 * Sung lines. A file that already has lines (`{ lines: [{ text, start, end }] }`, as
 * py/lyrics_align.py writes) is used as it is. Otherwise words are grouped: a new line after a
 * pause longer than `gap` seconds, after a word ending a sentence, or at `maxWords`. Each line is
 * shown from its first word to 0.4 s after its last, never into the next (bin/lyric-preview.mjs).
 * Returns [{ text, start, end, words }].
 */
export function sungLines(raw, { gap = 0.6, maxWords = 10 } = {}) {
  if (Array.isArray(raw?.lines)) {
    return raw.lines.filter((l) => Number.isFinite(l.start)).map((l) => ({ text: String(l.text).replace(/\.\.\./g, ''), start: l.start, end: Number.isFinite(l.end) ? l.end : l.start + 2, words: [] }))
  }
  const words = readWords(raw), groups = []
  let line = []
  for (const w of words) {
    const last = line[line.length - 1]
    if (last && (w.start - last.end > gap || /[.?!]$/.test(last.text) || line.length >= maxWords)) { groups.push(line); line = [] }
    line.push(w)
  }
  if (line.length) groups.push(line)
  return groups.map((ws, i) => {
    const next = groups[i + 1]
    const end = ws[ws.length - 1].end
    return { text: ws.map((w) => w.text).join(' ').replace(/\.\.\./g, ''), start: r2(ws[0].start), end: r2(Math.min(end + 0.4, next ? next[0].start - 0.05 : end + 0.4)), words: ws }
  })
}

/** The line being sung at song time `s`, or null. */
export function lineAt(lines, s) {
  for (const l of lines) if (s >= l.start && s < l.end) return l
  return null
}

/**
 * A scene's `timeScale` as keys [{ at, scale }] in recorded seconds (tools/lib/cinema-scene.mjs:
 * a number, keys, or absent for real time), sorted.
 */
export function scaleKeys(raw) {
  if (raw === undefined || raw === null) return [{ at: 0, scale: 1 }]
  if (typeof raw === 'number') return [{ at: 0, scale: raw }]
  const keys = (Array.isArray(raw) ? raw : []).map((k) => ({ at: Number(k.at), scale: Number(k.scale) })).filter((k) => Number.isFinite(k.at) && k.scale > 0)
  return keys.length ? keys.sort((a, b) => a.at - b.at) : [{ at: 0, scale: 1 }]
}

/** Simulated seconds per recorded second at recorded time r: linear between keys, held past the ends (timeScaleAt). */
export function scaleAt(keys, r) {
  if (r <= keys[0].at) return keys[0].scale
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1], b = keys[i]
    if (r <= b.at) return b.at > a.at ? a.scale + (b.scale - a.scale) * (r - a.at) / (b.at - a.at) : b.scale
  }
  return keys[keys.length - 1].scale
}

/** Simulated seconds from frame 0 to recorded time r: the integral of the time scale (r < 0 is real time). */
export function simOfRecorded(keys, r) {
  if (r <= 0) return r
  const edges = [0, ...keys.map((k) => k.at).filter((a) => a > 0 && a < r), r]
  let sum = 0
  for (let i = 1; i < edges.length; i++) {
    const a = edges[i - 1], b = edges[i]
    // Linear inside each piece, so the trapezoid is exact; the end of a piece is read just inside it.
    sum += (b - a) * (scaleAt(keys, a + 1e-9) + scaleAt(keys, b - 1e-9)) / 2
  }
  return sum
}

/** The recorded time whose simulated time is S: simOfRecorded inverted (it only increases). */
export function recordedOfSim(keys, S) {
  if (S <= 0) return S
  let lo = 0, hi = S / Math.min(...keys.map((k) => k.scale)) + 1
  for (let i = 0; i < 60; i++) { const mid = (lo + hi) / 2; if (simOfRecorded(keys, mid) < S) lo = mid; else hi = mid }
  return (lo + hi) / 2
}

/**
 * Where a scene sits in the film: `songAt`, the song time of the shot's first shown frame; `clipIn`,
 * the recorded clip's seconds shown first (a shot list's `in`); `speed`, clip seconds per song
 * second; `songOut`, the song time of the cut out. Recorded second 0 is timeline time `lead`
 * (tools/lib/cinema-scene.mjs), and a scene `timeScale` sets how many simulated (timeline) seconds
 * each recorded second covers, so a timeline time T plays at song time
 * songAt + (recorded(T - lead) - clipIn) / speed.
 */
export function placement(scene, entry = {}) {
  const duration = Number(scene?.duration ?? 10)
  const songAt = Number(entry.songAt ?? entry.at ?? 0), clipIn = Number(entry.clipIn ?? entry.in ?? 0), speed = Number(entry.speed ?? 1) || 1
  const songOut = Number(entry.songOut ?? entry.out ?? songAt + (duration - clipIn) / speed)
  return { songAt, clipIn, speed, songOut, lead: Number(scene?.lead ?? 0), keys: scaleKeys(scene?.timeScale) }
}

export const timelineToSong = (p, T) => p.songAt + (recordedOfSim(p.keys, T - p.lead) - p.clipIn) / p.speed
export const songToTimeline = (p, s) => p.lead + simOfRecorded(p.keys, p.clipIn + (s - p.songAt) * p.speed)
/** The timeline times of the shot's in and out. */
export const shotInOut = (p) => [songToTimeline(p, p.songAt), songToTimeline(p, p.songOut)]
/**
 * Simulated seconds per real second at timeline time T, so the picture keeps time with the song
 * playing at its own speed: the scene's time scale (real time before frame 0) times the shot's speed.
 */
export const gameScale = (p, T) => p.speed * (T < p.lead ? 1 : scaleAt(p.keys, recordedOfSim(p.keys, T - p.lead)))

/** Peaks for a waveform: the largest absolute sample in each of `bins` slices of a channel. */
export function peaks(samples, bins) {
  const out = new Float32Array(bins), per = samples.length / bins
  for (let b = 0; b < bins; b++) {
    let m = 0
    const from = Math.floor(b * per), to = Math.min(samples.length, Math.floor((b + 1) * per))
    for (let i = from; i < to; i++) { const v = Math.abs(samples[i]); if (v > m) m = v }
    out[b] = m
  }
  return out
}
