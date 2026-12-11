// The episode's titles as a timeline: every item with its in and out, its words with the moment
// each arrives, and its placement request. Pure functions of the episode JSON and the files it
// names (read by the caller), so they can be tested without a browser. See README.md.

/** Beat and downbeat times in the cut, sorted. From the editor's music analysis (Beat This!:
 *  { bpm, beats, downbeats }) shifted by musicIn, from explicit lists, or from a steady grid. */
export function beatGrid(music = {}, analysis = null, duration = 600) {
  const shift = (xs) => xs.map((x) => +(x - (music.musicIn ?? 0)).toFixed(4)).filter((x) => x >= -1e-6)
  let beats, downbeats
  if (analysis?.beats?.length) { beats = shift(analysis.beats); downbeats = shift(analysis.downbeats ?? []) }
  else if (Array.isArray(music.beats) && music.beats.length) { beats = music.beats.slice(); downbeats = (music.downbeats ?? []).slice() }
  else {
    const bpm = music.bpm ?? 112, per = music.beatsPerBar ?? 4, len = 60 / bpm
    beats = []; downbeats = []
    for (let i = 0, t = music.offset ?? 0; t <= duration + len; i++, t = (music.offset ?? 0) + i * len) {
      beats.push(+t.toFixed(4)); if (i % per === 0) downbeats.push(+t.toFixed(4))
    }
  }
  beats.sort((a, b) => a - b); downbeats.sort((a, b) => a - b)
  if (!downbeats.length) downbeats = beats.filter((_, i) => i % 4 === 0)
  const gaps = beats.slice(1).map((b, i) => b - beats[i]).sort((a, b) => a - b)
  const beat = gaps.length ? gaps[gaps.length >> 1] : 60 / 112
  return { beats, downbeats, beat }
}

/** A time in the cut: seconds, or { bar: n } (the n-th downbeat, from 0), or { beat: n }, with an optional `plus` in seconds. */
export function timeOf(v, grid) {
  if (typeof v === 'number') return v
  if (v && typeof v === 'object') {
    const plus = v.plus ?? 0
    if (Number.isInteger(v.bar)) { const t = grid.downbeats[v.bar]; if (t === undefined) throw new Error(`bar ${v.bar} is past the music's last downbeat`); return t + plus }
    if (Number.isInteger(v.beat)) { const t = grid.beats[v.beat]; if (t === undefined) throw new Error(`beat ${v.beat} is past the music's last beat`); return t + plus }
  }
  throw new Error(`not a time: ${JSON.stringify(v)} (seconds, { "bar": n } or { "beat": n })`)
}

/** Half beats of the grid, at or after `from`: where C's words land when nothing is sung. */
function halfBeats(grid, from) {
  const out = []
  for (let i = 0; i < grid.beats.length; i++) {
    const b = grid.beats[i], next = grid.beats[i + 1] ?? b + grid.beat
    for (const t of [b, (b + next) / 2]) if (t >= from - 1e-6) out.push(+t.toFixed(4))
  }
  return out
}

/** Split text into words, keeping `\n` as a break and `*word*` as emphasis. */
export function wordsOf(text) {
  const out = []
  String(text).split('\n').forEach((line, i) => {
    if (i > 0) out.push({ br: true })
    // A line marked with ` | ` may break only there: the words between the marks stay on one row
    // (glue: no break after the word). Without marks a line breaks between any words.
    const phrases = line.includes('|') ? line.split('|') : null
    for (const phrase of phrases ?? [line]) {
      const raws = phrase.trim().split(/\s+/).filter(Boolean)
      raws.forEach((raw, k) => {
        const emph = /^\*.+\*[.,!?;:]*$/.test(raw)
        out.push({ text: emph ? raw.replace(/\*/g, '') : raw, emph, ...(phrases && k < raws.length - 1 ? { glue: true } : {}) })
      })
    }
  })
  return out
}

/** C's words, arriving on half beats from `from`, or quarter beats when half beats would not fit in `within`. */
function onTheBeat(words, grid, from, within) {
  const spoken = words.filter((w) => !w.br)
  let grid2 = halfBeats(grid, from)
  if (grid2.length && grid2[Math.min(spoken.length - 1, grid2.length - 1)] - from > within) {
    grid2 = grid2.flatMap((t, i) => [t, i + 1 < grid2.length ? +((t + grid2[i + 1]) / 2).toFixed(4) : t + grid.beat / 4])
  }
  let k = 0
  return words.map((w) => w.br ? w : { ...w, at: grid2[k++] ?? from + k * grid.beat / 2 })
}

const norm = (s) => String(s).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '')

/** Word timings from the music service, in whatever shape arrives: { words: [...] }, Eleven Music's
 *  response ({ metadata: { words_timestamps: [...] } }) or a list, each with
 *  text or word, and start/end in seconds (start, start_s, startTime) or milliseconds (start_ms, startMs). */
export function readWordTimings(raw) {
  // Eleven Music's response keeps them in metadata.words_timestamps ({ word, start_ms, end_ms }).
  const list = Array.isArray(raw) ? raw : raw?.words ?? raw?.words_timestamps ?? raw?.word_timestamps ?? raw?.metadata?.words_timestamps ?? raw?.alignment?.words ?? []
  const sec = (w, k) => {
    for (const key of [k, `${k}_s`, `${k}Time`, `${k}_time`]) if (Number.isFinite(w[key])) return w[key]
    for (const key of [`${k}_ms`, `${k}Ms`]) if (Number.isFinite(w[key])) return w[key] / 1000
    return undefined
  }
  return list.map((w) => ({ text: String(w.text ?? w.word ?? ''), start: sec(w, 'start'), end: sec(w, 'end') }))
    .filter((w) => norm(w.text) && Number.isFinite(w.start))
}

/** The editor's lyrics file: "[name] A to B s (...)" opens a section; the lines under it until a
 *  blank line or a "facts:" note are the sung lines. */
export function parseLyrics(text) {
  const sections = []
  let cur = null
  for (const line of String(text).split('\n')) {
    const head = /^\[([^\]]+)\]\s+([\d.]+)\s+to\s+([\d.]+)\s*s/.exec(line)
    if (head) { cur = { name: head[1], start: +head[2], end: +head[3], lines: [], open: true }; sections.push(cur); continue }
    if (!cur || !cur.open) continue
    if (!line.trim() || /^\s*facts:/.test(line) || /^\s/.test(line)) { if (cur.lines.length) cur.open = false; continue }
    cur.lines.push(line.trim())
  }
  return sections.map(({ open, ...s }) => s)
}

/**
 * Each sung line with its words timed. Words are matched to the timing list in order (a word may
 * be missing from either side); a line with fewer than 60% of its words matched falls back to
 * line-level timing: the section's lines share its length from its start, words on the half beat.
 * The punchline's key word, the last word of every second line unless *marked*, gets emphasis.
 */
export function sungLines(sections, timings, grid, offset = 0) {
  const out = []
  let cursor = 0
  for (const section of sections) {
    const n = section.lines.length, slot = (section.end - section.start) / Math.max(1, n)
    // Start each section's search at its first word sung inside it (in song seconds): a section
    // picked on its own, or a song with words the lyrics leave out, cannot misalign the next one.
    const firstHere = timings.findIndex((w) => w.start >= section.start - 0.5)
    if (firstHere > cursor) cursor = firstHere
    section.lines.forEach((text, li) => {
      // A sung line is shown without an ellipsis: the lyrics may write a held pause as "all... slow",
      // which the singer needs and the caption does not (the owner, 11 December 2026).
      let words = wordsOf(text.replace(/\s*(\.{2,}|\u2026)/g, ' ')).filter((w) => !w.br)
      if (!words.some((w) => w.emph) && li % 2 === 1) words[words.length - 1].emph = true
      let matched = 0
      // A line's first word may be some way ahead (the end of the previous section, words the lyrics
      // leave out); the rest follow closely, so a common word cannot pull the match off course.
      words = words.map((w, wi) => {
        for (let j = cursor; j < Math.min(timings.length, cursor + (wi === 0 ? 24 : 8)); j++) {
          // A line's first word counts only where the line's second word follows it.
          const next = words[1]
          const follows = wi > 0 || !next || timings.slice(j + 1, j + 4).some((x) => norm(x.text) === norm(next.text))
          if (follows && norm(timings[j].text) === norm(w.text)) { cursor = j + 1; matched++; return { ...w, at: timings[j].start + offset, end: (timings[j].end ?? timings[j].start + 0.3) + offset } }
        }
        return { ...w }
      })
      const lineStart = section.start + offset + li * slot
      let timed = words.length && matched / words.length >= 0.6
      if (timed) {
        // Fill a missing word between its neighbours.
        words.forEach((w, i) => {
          if (Number.isFinite(w.at)) return
          const prev = words.slice(0, i).reverse().find((x) => Number.isFinite(x.at)), next = words.slice(i + 1).find((x) => Number.isFinite(x.at))
          w.at = prev && next ? (prev.at + next.at) / 2 : prev ? prev.at + 0.25 : next.at - 0.25
          w.end = w.at + 0.25
        })
      } else {
        words = onTheBeat(words, grid, lineStart, slot * 0.6).map((w) => ({ ...w, end: w.at + grid.beat / 2 }))
      }
      out.push({ section: section.name, sectionStart: section.start + offset, sectionEnd: section.end + offset, slotEnd: lineStart + slot, words, timed: Boolean(timed) })
    })
  }
  // One line at a time: each comes in just before its first word and holds until the next line
  // comes in, or a moment after its own last word.
  const ins = out.map((l) => Math.max(l.sectionStart, Math.min(...l.words.map((w) => w.at)) - 0.1))
  return out.map((l, i) => {
    const first = Math.min(...l.words.map((w) => w.at)), last = Math.max(...l.words.map((w) => w.end ?? w.at))
    const nextIn = ins[i + 1] ?? Infinity
    // Never past its section's end: the next section may be another card (the closing card).
    const outT = Math.min(nextIn, last + 0.9, l.sectionEnd, l.timed ? Infinity : l.slotEnd)
    return { ...l, in: ins[i], out: Math.min(nextIn, Math.max(outT, first + 0.4)) }
  })
}

/** A sung line in one or two parts: split near its middle (after a comma if one is close) when it has more than `over` words. */
export function splitLine(words, over, inT, outT) {
  if (words.length <= over) return [{ in: inT, out: outT, words }]
  const mid = words.length / 2
  let cut = Math.round(mid)
  for (let i = Math.max(2, Math.floor(mid) - 2); i <= Math.min(words.length - 2, Math.ceil(mid) + 2); i++) {
    if (/[,;:]$/.test(words[i - 1].text) && Math.abs(i - mid) < Math.abs(cut - mid) + 1.5) { cut = i; break }
  }
  const a = words.slice(0, cut), b = words.slice(cut)
  const bIn = Math.max(inT, b[0].at - 0.1)
  return [{ in: inT, out: bIn, words: a }, { in: bIn, out: outT, words: b }]
}

/** The placement request for one format: an anchor name, and a rectangle to keep clear of (0 to 1 of the frame). */
function placementFor(spec, format) {
  const pick = (v) => (v && !Array.isArray(v) && typeof v === 'object') ? v[format.name] : v
  return { anchor: pick(spec.anchor) ?? undefined, avoid: pick(spec.avoid) ?? null }
}

/** The whole episode for one format, ready for the page. */
export function episodeItems(ep, copy, grid, format, lyrics = null) {
  const items = []
  const o = ep.opening ?? {}
  if (o !== false) {
    const inT = timeOf(o.in ?? 0, grid), outT = timeOf(o.out, grid)
    // opening.sentence: false leaves the sentence off (the copy keeps it): the wordmark and the marker alone.
    const words = o.sentence === false ? [] : onTheBeat(wordsOf(o.text ?? copy.opening), grid, inT, (outT - inT) * 0.55)
    items.push({ kind: 'opening', in: inT, out: outT, words,
      marker: o.marker ?? copy.marker, ...placementFor(o, format) })
  }
  if ((ep.mode ?? 'titles') === 'titles') {
    for (const l of ep.lines ?? []) {
      const text = l.text ?? copy.features[l.feature]
      if (!text) throw new Error(`No line for feature "${l.feature}"; known: ${Object.keys(copy.features).join(', ')}`)
      const inT = timeOf(l.in, grid), outT = timeOf(l.out, grid)
      items.push({ kind: 'label', in: inT, out: outT, words: onTheBeat(wordsOf(text), grid, inT, (outT - inT) * 0.55), ...placementFor(l, format) })
    }
  } else {
    const place = ep.lyrics?.place ?? {}
    // In 9:16 a long sung line is shown in two halves, one after the other, so each half sets
    // larger in the narrow frame (still one line on screen at a time). 16:9 keeps whole lines.
    const splitOver = format.name === '9x16' ? (ep.lyrics?.splitOver ?? 7) : Infinity
    for (const [li, line] of (lyrics ?? []).entries()) {
      const req = placementFor(place[line.section] ?? place.default ?? {}, format)
      const words = line.words.map(({ text, at, emph }) => ({ text, at, emph }))
      for (const part of splitLine(words, splitOver, line.in, line.out)) {
        items.push({ kind: 'lyric', in: part.in, out: part.out, words: part.words, timed: line.timed, section: line.section, group: `${line.section}:${li}`, ...req })
      }
    }
  }
  const e = ep.end ?? {}
  if (e !== false) {
    // The copy's small line starts with the domain; the rest is the small line itself, which breaks
    // only at its dots: each phrase between them is kept whole ("No install").
    const small = e.small ?? copy.small, [url, ...rest] = small.split(' · ').map((p) => p.replace(/ /g, '\u00a0'))
    // Centred unless the episode asks otherwise; `avoid` keeps it off a subject in the middle, as for lines.
    const req = placementFor(e, format)
    items.push({ kind: 'end', in: timeOf(e.in, grid), out: timeOf(e.out ?? ep.duration, grid), words: wordsOf(e.close ?? copy.close), url, small: rest.join(' · '),
      anchor: req.anchor ?? 'center', avoid: req.avoid,
      // A centred card sits above the middle, in the sky and clear of a horizon: raised by this many
      // wordmark heights (the owner, 11 December 2026: about one). end.raise changes it, per format or for both; 0 is dead centre.
      // How the domain is dressed (README.md lists the treatments); the page's default when absent.
      domainStyle: e.domainStyle ?? undefined,
      // The icon beside the domain and whether it is white or in the lettering's colours; the page's defaults when absent.
      domainIcon: e.domainIcon ?? undefined, domainIconInk: e.domainIconInk ?? undefined,
      raise: ((v) => (v && typeof v === 'object' ? v[format.name] : v) ?? 1)(e.raise),
      // Or centred in a band of the frame, [top, bottom] as shares of its height: the sky down to the
      // horizon of the closing shot, which every shot puts somewhere else. Per format or for both.
      band: ((v) => (Array.isArray(v) ? v : v?.[format.name]) ?? null)(e.band),
      // Where the mark and the credit stand, per format or for both: { y, layout } (README.md).
      creditsAt: ((v) => (v && (v['16x9'] || v['9x16']) ? v[format.name] : v) ?? null)(e.credits),
      // The credit, quiet in the lower right (the logo, lower left, is added by episode.mjs). The
      // only place a name appears. end.credit: false leaves it off.
      credit: e.credit === false ? null : (e.credit ?? copy.credit ?? null) })
  }
  return items
}
