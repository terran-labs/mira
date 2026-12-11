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
 * Where a scene sits in the film: `songAt`, the song time of the shot's first shown frame; `clipIn`,
 * the recorded clip's seconds shown first (a shot list's `in`); `speed`, clip seconds per song
 * second; `songOut`, the song time of the cut out. Recorded second 0 is timeline time `lead`
 * (tools/lib/cinema-scene.mjs), so timeline time T plays at song time
 * songAt + (T - lead - clipIn) / speed. A scene `timeScale` is not modelled: the previs runs the
 * timeline at real time.
 */
export function placement(scene, entry = {}) {
  const duration = Number(scene?.duration ?? 10)
  const songAt = Number(entry.songAt ?? entry.at ?? 0), clipIn = Number(entry.clipIn ?? entry.in ?? 0), speed = Number(entry.speed ?? 1) || 1
  const songOut = Number(entry.songOut ?? entry.out ?? songAt + (duration - clipIn) / speed)
  return { songAt, clipIn, speed, songOut, lead: Number(scene?.lead ?? 0) }
}

export const timelineToSong = (p, T) => p.songAt + (T - p.lead - p.clipIn) / p.speed
export const songToTimeline = (p, s) => p.lead + p.clipIn + (s - p.songAt) * p.speed
/** The timeline times of the shot's in and out. */
export const shotInOut = (p) => [songToTimeline(p, p.songAt), songToTimeline(p, p.songOut)]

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
