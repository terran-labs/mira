// Eleven Music (ElevenLabs) as a music source, built only from the official API reference as read on
// 9 December 2026 (https://elevenlabs.io/docs/api-reference/music/compose and its siblings):
//
//   POST https://api.elevenlabs.io/v1/music/detailed?output_format=<fmt>   JSON body, multipart/mixed reply
//        (JSON metadata part + audio part). Body: composition_plan | prompt, model_id, seed (plan only),
//        force_instrumental (prompt only), music_length_ms (prompt only, 3000..600000),
//        respect_sections_durations (plan, music_v1 only).
//   POST https://api.elevenlabs.io/v1/music/stem-separation?output_format=<fmt>   multipart/form-data `file`,
//        reply: a ZIP of stems.
//   POST https://api.elevenlabs.io/v1/music/upload   multipart/form-data `file` (+ `with_timestamps`),
//        reply JSON { song_id, words_timestamps? }. Priced like a generation (read 11 December 2026).
//        The song_id then works in a music_v2 / music_v2_5 composition plan as an audio-reference chunk
//        { song_id, range: { start_ms, end_ms } }, kept as it is, between new generation chunks
//        (inpainting; the guide's generation chunks take context_adherence, default high, for smooth joins).
//   Header: xi-api-key (as in the reference's request examples).
//
// Composition plans: music_v2 / music_v2_5 take { chunks: [{ text, duration_ms (3000..120000),
// positive_styles, negative_styles }] }; music_v1 takes { positive_global_styles, negative_global_styles,
// sections: [{ section_name, positive_local_styles, negative_local_styles, duration_ms, lines }] }.
// The docs disagree on the longest track (600000 ms in the API reference, 5 minutes on the capability
// and pricing pages), so this caps a request at 300000 ms.
//
// Only the brief is sent: style traits, tempo, key, instruments, mood and section shape. No names,
// addresses, accounts or project details. The key is read at run time and never printed or stored.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { TOOL } from './paths.mjs'

const execFileP = promisify(execFile)
export const API = 'https://api.elevenlabs.io'
export const MAX_TRACK_MS = 300000
export const SECTION_MS = [3000, 120000]
export const MODELS = ['music_v1', 'music_v2', 'music_v2_5']

/** The API key from the macOS Keychain (service mira-elevenlabs), else ELEVENLABS_API_KEY. Never logged. */
export async function apiKey() {
  try {
    const { stdout } = await execFileP('security', ['find-generic-password', '-s', 'mira-elevenlabs', '-w'])
    if (stdout.trim()) return stdout.trim()
  } catch { /* not in the Keychain */ }
  if (process.env.ELEVENLABS_API_KEY?.trim()) return process.env.ELEVENLABS_API_KEY.trim()
  throw new Error([
    'No ElevenLabs API key. The elevenlabs music source needs one:',
    '  security add-generic-password -s mira-elevenlabs -a mira -w      (prompts for the key; stored in your login Keychain)',
    '  or export ELEVENLABS_API_KEY for one run.',
    'To edit this week without it, set music.source to "file" (drop a WAV or MP3 into the week\'s music/ folder) or "mira".',
    'To see the exact request without sending it, add --music-dry-run.',
  ].join('\n'))
}

/** Load a brief: a lane template (briefs/<template>.json) with the week's overrides on top. */
export function loadBrief(briefOrPath, weekRoot) {
  let week = briefOrPath ?? {}
  if (typeof week === 'string') {
    const p = week.startsWith('/') ? week : join(weekRoot, week)
    if (!existsSync(p)) throw new Error(`Music brief not found: ${p}`)
    week = JSON.parse(readFileSync(p, 'utf8'))
  }
  const template = week.template ?? 'upbeat-edm.v1'
  const file = join(TOOL, 'briefs', `${template}.json`)
  if (!existsSync(file)) throw new Error(`Unknown brief template ${template} (have: upbeat-edm.v1, melodic-trance.v1, japanese-lofi.v1, soviet-sawtooth.v1)`)
  return { ...JSON.parse(readFileSync(file, 'utf8')), ...week, template }
}

/** Fit the brief's sections to the edit: scale bar counts (in fours) so the track lasts about targetSeconds. */
export function fitStructure(brief, targetSeconds) {
  const bar = (4 * 60) / brief.tempo
  // exactBars: the brief's bar counts are the edit's, so section boundaries land where the cut needs
  // them (a drop on a given frame). Only the per-section limit still applies.
  if (brief.exactBars) {
    const sections = brief.structure.map(s => ({ ...s, ms: Math.round(s.bars * bar * 1000) }))
    for (const s of sections) if (s.ms < SECTION_MS[0] || s.ms > SECTION_MS[1]) throw new Error(`Section ${s.name}: ${s.ms} ms is outside the documented ${SECTION_MS[0]} to ${SECTION_MS[1]} ms`)
    return sections
  }
  const total = brief.structure.reduce((s, x) => s + x.bars, 0)
  const want = Math.min(targetSeconds, MAX_TRACK_MS / 1000) / bar
  const k = want / total
  let sections = brief.structure.map(s => ({ ...s, bars: Math.max(4, Math.round((s.bars * k) / 4) * 4) }))
  // Correct rounding drift on the longest section.
  const drift = Math.round((want - sections.reduce((s, x) => s + x.bars, 0)) / 4) * 4
  const longest = sections.reduce((a, b, i, arr) => (b.bars > arr[a].bars ? i : a), 0)
  sections[longest].bars = Math.max(4, sections[longest].bars + drift)
  // Rounding up to whole fours can overshoot the cap: take bars back from the longest sections.
  const capBars = Math.floor(MAX_TRACK_MS / 1000 / bar)
  while (sections.reduce((s, x) => s + x.bars, 0) > capBars) {
    const i = sections.reduce((a, b, j, arr) => (b.bars > arr[a].bars ? j : a), 0)
    if (sections[i].bars <= 4) break
    sections[i].bars -= 4
  }
  // Split any section longer than the API's per-section limit.
  const maxBars = Math.floor(SECTION_MS[1] / 1000 / bar / 4) * 4
  sections = sections.flatMap(s => {
    if (s.bars <= maxBars) return [s]
    const parts = Math.ceil(s.bars / maxBars)
    return Array.from({ length: parts }, (_, i) => ({ ...s, name: `${s.name} ${i + 1}`, bars: i < parts - 1 ? maxBars : s.bars - maxBars * (parts - 1) }))
  })
  return sections.map(s => ({ ...s, ms: Math.max(SECTION_MS[0], Math.round(s.bars * bar * 1000)) }))
}

// Terms that must never reach the service. Artist names cannot be listed exhaustively; briefs describe
// styles by traits, and the music terms forbid naming artists, songs or labels in a prompt.
const DENY = [/@/, /https?:/i, /\bmira\b/i, /\bterran\b/i, /\bsyn3h\b/i]
export function lintBrief(texts, allow = []) {
  const allowed = re => allow.some(term => re.test(term))
  const extra = (process.env.MIRA_MUSIC_DENY ?? '').split(',').map(s => s.trim()).filter(Boolean).map(s => new RegExp(`\\b${s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i'))
  const bad = []
  // allowTerms: a lyric brief may name the product's own public name (the play link); every other rule holds.
  for (const t of texts) for (const re of [...DENY, ...extra]) if (re.test(t) && !(allowed(re) && !/@|https?:/i.test(t))) bad.push(`"${t}" matches ${re}`)
  if (bad.length) throw new Error(`Music brief has text that must not be sent:\n  ${bad.join('\n  ')}`)
}

const cap = s => s.charAt(0).toUpperCase() + s.slice(1)

/** The request for a brief: { path, query, body }. Pure: no key, no network. */
export function buildRequest(brief, targetSeconds) {
  if (!MODELS.includes(brief.model)) throw new Error(`brief.model must be one of ${MODELS.join(', ')}`)
  const sections = fitStructure(brief, targetSeconds)
  // vocals: a song with supplied lyrics. Lyrics go in each section's text after its [Section] header
  // (v2, v2.5) or its lines (v1), as the API reference documents; word timestamps are requested so the
  // sung words can be checked against the plan.
  const vocals = !!brief.vocals
  const global = [...brief.traits, `${brief.tempo} BPM`, `${brief.key}`, ...brief.instruments, ...brief.mood.map(m => `${m} mood`), ...(vocals ? [] : ['instrumental'])]
  const avoid = [...brief.avoid]
  const lines = sections.flatMap(s => s.lines ?? [])
  if (!vocals && lines.length) throw new Error('A brief with lyric lines needs vocals: true')
  for (const s of sections) {
    if ((s.lines ?? []).length > 30) throw new Error(`Section ${s.name}: at most 30 lyric lines`)
    for (const l of s.lines ?? []) if (l.length > 200) throw new Error(`Section ${s.name}: a lyric line is over 200 characters`)
  }
  const texts = [...global, ...avoid, ...sections.flatMap(s => [s.name, ...(s.styles ?? []), ...(s.avoid ?? [])]), ...lines]
  lintBrief(texts, brief.allowTerms ?? [])
  let body
  if (brief.mode === 'prompt') {
    const shape = sections.map(s => `${s.name} ${s.bars} bars`).join(', ')
    body = {
      prompt: `${cap(brief.traits.join(', '))}. ${brief.tempo} BPM in ${brief.key}. Instruments: ${brief.instruments.join(', ')}. Mood: ${brief.mood.join(', ')}. Structure: ${shape}. Instrumental only, no ${avoid.join(', no ')}.`,
      music_length_ms: sections.reduce((s, x) => s + x.ms, 0),
      force_instrumental: true,
      model_id: brief.model,
    }
    lintBrief([body.prompt])
  } else if (brief.model === 'music_v1') {
    body = {
      composition_plan: {
        positive_global_styles: global,
        negative_global_styles: avoid,
        sections: sections.map(s => ({ section_name: cap(s.name), positive_local_styles: s.styles ?? [], negative_local_styles: s.avoid ?? [], duration_ms: s.ms, lines: s.lines ?? [] })),
      },
      respect_sections_durations: true,
      model_id: 'music_v1',
    }
  } else {
    body = {
      composition_plan: {
        chunks: sections.map(s => ({ text: [`[${cap(s.name)}]`, ...(s.lines ?? [])].join('\n'), duration_ms: s.ms, positive_styles: [...global, ...(s.styles ?? [])], negative_styles: [...avoid, ...(s.avoid ?? [])] })),
      },
      model_id: brief.model,
    }
  }
  if (brief.seed != null && !body.prompt) body.seed = brief.seed
  if (vocals) body.with_timestamps = true
  const total = sections.reduce((s, x) => s + x.ms, 0)
  if (total > MAX_TRACK_MS) throw new Error(`Brief asks for ${total} ms; the cap is ${MAX_TRACK_MS} ms`)
  return { path: '/v1/music/detailed', query: { output_format: brief.outputFormat }, body, sections }
}

/** Split a multipart/mixed body into parts: [{ headers, body: Buffer }]. */
export function parseMultipart(buf, contentType) {
  const m = /boundary="?([^";]+)"?/i.exec(contentType ?? '')
  if (!m) throw new Error(`Expected a multipart reply, got ${contentType}`)
  const delim = Buffer.from(`--${m[1]}`)
  const parts = []
  let at = buf.indexOf(delim)
  while (at >= 0) {
    let start = at + delim.length
    if (buf.slice(start, start + 2).toString() === '--') break
    if (buf.slice(start, start + 2).toString() === '\r\n') start += 2
    const next = buf.indexOf(delim, start)
    if (next < 0) break
    let chunk = buf.slice(start, next)
    if (chunk.slice(-2).toString() === '\r\n') chunk = chunk.slice(0, -2)
    const split = chunk.indexOf('\r\n\r\n')
    const head = split >= 0 ? chunk.slice(0, split).toString() : ''
    const headers = Object.fromEntries(head.split('\r\n').filter(Boolean).map(l => { const i = l.indexOf(':'); return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()] }))
    parts.push({ headers, body: split >= 0 ? chunk.slice(split + 4) : chunk })
    at = next
  }
  return parts
}

// Response headers worth keeping in the archive. Nothing that could carry a credential.
const keepHeader = name => (/^(content-type|date|request-id|x-request-id|song-id|x-song-id|x-character-count|history-item-id|x-region)$/i.test(name) || /^x-.*(id|model|region|credits?|cost|characters?|count)$/i.test(name)) && !/key|auth|token|cookie/i.test(name)

/** Compose a track. Returns { audio: Buffer, audioType, metadata, headers, status }. */
export async function compose(req, { key, fetchImpl = fetch, timeoutMs = 600000 } = {}) {
  const url = `${API}${req.path}?${new URLSearchParams(req.query)}`
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'multipart/mixed, audio/*, application/json' },
    body: JSON.stringify(req.body),
    signal: AbortSignal.timeout(timeoutMs),
  })
  const headers = Object.fromEntries([...res.headers].filter(([k]) => keepHeader(k)))
  const buf = Buffer.from(await res.arrayBuffer())
  if (!res.ok) {
    let detail = buf.toString('utf8').slice(0, 2000)
    try { detail = JSON.stringify(JSON.parse(detail).detail ?? JSON.parse(detail)) } catch { /* plain text */ }
    throw new Error(`ElevenLabs ${req.path} returned ${res.status}: ${detail}`)
  }
  const type = res.headers.get('content-type') ?? ''
  if (/^audio\//i.test(type)) return { audio: buf, audioType: type, metadata: null, headers, status: res.status }
  const parts = parseMultipart(buf, type)
  const json = parts.find(p => /json/i.test(p.headers['content-type'] ?? ''))
  const audio = parts.find(p => /audio|octet-stream/i.test(p.headers['content-type'] ?? ''))
  if (!audio) throw new Error(`ElevenLabs reply had no audio part (parts: ${parts.map(p => p.headers['content-type']).join(', ')})`)
  return { audio: audio.body, audioType: audio.headers['content-type'], metadata: json ? JSON.parse(json.body.toString('utf8')) : null, headers, status: res.status }
}

/**
 * Credits used and the plan, from GET /v1/user/subscription (documented account endpoint). Only these
 * numbers are kept: no names, emails or ids.
 */
export async function subscriptionUsage(key, { fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${API}/v1/user/subscription`, { headers: { 'xi-api-key': key }, signal: AbortSignal.timeout(30000) })
  if (!res.ok) throw new Error(`ElevenLabs subscription returned ${res.status}`)
  const j = await res.json()
  return { tier: j.tier, status: j.status, characterCount: j.character_count, characterLimit: j.character_limit, nextReset: j.next_character_count_reset_unix }
}

/** Store an existing track for inpainting. Returns the reply JSON ({ song_id, words_timestamps? }). */
export async function uploadSong(audio, filename, { key, withTimestamps = false, fetchImpl = fetch, timeoutMs = 600000 } = {}) {
  const form = new FormData()
  form.append('file', new Blob([audio]), filename)
  if (withTimestamps) form.append('with_timestamps', 'true')
  const res = await fetchImpl(`${API}/v1/music/upload`, { method: 'POST', headers: { 'xi-api-key': key }, body: form, signal: AbortSignal.timeout(timeoutMs) })
  const text = await res.text()
  if (!res.ok) throw new Error(`ElevenLabs upload returned ${res.status}: ${text.slice(0, 1000)}`)
  return JSON.parse(text)
}

/** Separate a track into stems. Returns the ZIP as a Buffer. */
export async function separateStems(audio, filename, { key, outputFormat = 'mp3_44100_192', fetchImpl = fetch, timeoutMs = 900000 } = {}) {
  const form = new FormData()
  form.append('file', new Blob([audio]), filename)
  const res = await fetchImpl(`${API}/v1/music/stem-separation?${new URLSearchParams({ output_format: outputFormat })}`, {
    method: 'POST', headers: { 'xi-api-key': key }, body: form, signal: AbortSignal.timeout(timeoutMs),
  })
  const buf = Buffer.from(await res.arrayBuffer())
  if (!res.ok) throw new Error(`ElevenLabs stem separation returned ${res.status}: ${buf.toString('utf8').slice(0, 1000)}`)
  return buf
}

export const extensionFor = type => /mpeg|mp3/i.test(type) ? 'mp3' : /wav/i.test(type) ? 'wav' : /opus|ogg/i.test(type) ? 'opus' : /pcm|L16/i.test(type) ? 'pcm' : 'bin'
