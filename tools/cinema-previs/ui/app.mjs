/**
 * The previs page: a scene view (one scene, its frame guides, the song and its timeline) and a
 * film view (an edit's shots back to back against the song). See server.mjs for how it is served.
 */
import { GameView } from './drive.mjs'
import { Timeline } from './timeline.mjs'
import { moveKey } from './lib/adapter.mjs'
import { OPEN_GATE_ASPECT, crops } from './lib/cinema-scene.mjs'
import { gameScale, lineAt, recordedOfSim, peaks as songPeaks, placement, shotInOut, songToTimeline, timelineToSong } from './lib/song.mjs'

const $ = (id) => document.getElementById(id)
const api = async (path, init) => {
  const r = await fetch(`/__previs/api/${path}`, init)
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(body.error ?? `${path}: ${r.status}`)
  return body
}
const fmt = (s) => (s === null || !Number.isFinite(s) ? '--' : `${s < 0 ? '-' : ''}${Math.floor(Math.abs(s) / 60)}:${(Math.abs(s) % 60).toFixed(2).padStart(5, '0')}`)
let messageTimer = 0
const message = (text, sticky = false) => { $('message').textContent = text; clearTimeout(messageTimer); if (!sticky && text) messageTimer = setTimeout(() => { $('message').textContent = '' }, 6000) }

// ---------------------------------------------------------------- the song

class Song {
  constructor() { this.ctx = null; this.buffer = null; this.src = null; this.startCtx = 0; this.startSong = 0; this.peaks = null }
  get seconds() { return this.buffer?.duration ?? 0 }
  async load() {
    const r = await fetch('/__previs/api/song')
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'no song')
    this.ctx ??= new AudioContext()
    this.buffer = await this.ctx.decodeAudioData(await r.arrayBuffer())
    this.peaks = songPeaks(this.buffer.getChannelData(0), 4000)
    const max = this.peaks.reduce((m, v) => Math.max(m, v), 1e-6)
    for (let i = 0; i < this.peaks.length; i++) this.peaks[i] /= max
  }
  /** Play from song time `s` now; a negative `s` starts the song that many seconds later. */
  play(s) {
    if (!this.buffer) return
    this.stop()
    if (this.ctx.state === 'suspended') this.ctx.resume()
    const src = this.ctx.createBufferSource()
    src.buffer = this.buffer
    src.connect(this.ctx.destination)
    const now = this.ctx.currentTime
    if (s >= 0) src.start(now, Math.min(s, this.seconds))
    else src.start(now - s, 0)
    this.src = src; this.startCtx = now; this.startSong = s
  }
  stop() { if (this.src) { try { this.src.stop() } catch { /* stopped */ } this.src.disconnect(); this.src = null } }
  get playing() { return this.src !== null }
  /** The song time now (the clock of a film), or null when stopped. */
  get time() { return this.src ? this.startSong + (this.ctx.currentTime - this.startCtx) : null }
}

// ---------------------------------------------------------------- state

const song = new Song()
const views = [new GameView($('viewA')), new GameView($('viewB'))]
const state = {
  mode: 'scene',
  scenes: [], lines: [], film: null, filmFile: '',
  scene: null,         // the server's response for the scene in the scene view
  sceneRef: null,      // { file } or { path } or { embedded }
  place: null,         // placement in the film
  playing: false,
  guides: new Set(['16x9', '9x16', 'safe', 'captions', 'shade']),
  filmRun: null,       // the film view's schedule while playing
}

const timeline = new Timeline($('timeline'), {
  onMoveKey: (id, t) => moveSceneKey(id, t),
  onMoveInOut: (which, t, done) => {
    if (!state.place) return
    const p = state.place
    const s = timelineToSong(p, t)
    if (which === 'in') { state.place = { ...p, clipIn: Math.max(0, recordedOfSim(p.keys, t - p.lead)) } }
    else state.place = { ...p, songOut: Math.max(p.songAt + 0.1, s) }
    showPlacement()
    if (done) writeInOut(which).catch((e) => message(e.message, true))
  },
  onSeek: (t) => seekScene(t),
  onHover: (text) => { $('hover').textContent = text ?? '' },
})

// ---------------------------------------------------------------- layout and guides

function currentRead() {
  if (state.mode === 'film' && state.filmRun?.shown) return state.filmRun.shown.scene?.read ?? null
  return state.scene?.read ?? null
}

/** The stage: the largest box of the master's shape (4:3 for an open gate) in the space there is. */
function layout() {
  const wrap = document.querySelector('.stage-wrap'), stage = $('stage')
  const read = currentRead()
  const aspect = read ? read.width / read.height : 4 / 3
  const W = wrap.clientWidth - 16, H = wrap.clientHeight - 16
  let w = W, h = W / aspect
  if (h > H) { h = H; w = H * aspect }
  Object.assign(stage.style, { width: `${Math.round(w)}px`, height: `${Math.round(h)}px`, left: `${Math.round((wrap.clientWidth - w) / 2)}px`, top: `${Math.round((wrap.clientHeight - h) / 2)}px` })
  drawGuides()
}

const GUIDE_COLORS = { '16x9': '#4dd0e1', '9x16': '#f06292', '4x5': '#9ccc65', composed: '#ffffff' }
// Caption bands as shares of each crop: [left, top, right, bottom]. Inside the titles' safe area
// (6% at 16:9; at 9:16 clear of the top 10%, bottom 20% and right 11%; tools/cinema-titles).
const BANDS = { '16x9': [0.06, 0.72, 0.94, 0.94], '9x16': [0.06, 0.58, 0.89, 0.8], '4x5': [0.06, 0.7, 0.94, 0.92] }
let captionNodes = []

/**
 * The guides as shapes in the master's pixels, for the overlay and for stills alike:
 * { kind: shade | guide | safe | band, rect: [x, y, w, h], color?, label?, fontPx? }.
 */
function guideShapes(read) {
  const out = []
  if (!read?.crops) return out
  const order = ['16x9', '9x16', '4x5'].filter((f) => state.guides.has(f))
  // Shade outside the first frame shown: the delivery being judged.
  if (state.guides.has('shade') && order.length) {
    const [x, y, w, h] = read.crops[order[0]]
    for (const rect of [[0, 0, read.width, y], [0, y + h, read.width, read.height - y - h], [0, y, x, h], [x + w, y, read.width - x - w, h]]) out.push({ kind: 'shade', rect })
  }
  for (const f of order) {
    const [x, y, w, h] = read.crops[f]
    out.push({ kind: 'guide', rect: [x, y, w, h], color: GUIDE_COLORS[f], label: f.replace('x', ':') })
    if (f === '9x16' && state.guides.has('safe')) {
      for (const rect of [[x, y, w, h * 0.1], [x, y + h * 0.8, w, h * 0.2], [x + w * 0.89, y + h * 0.1, w * 0.11, h * 0.7]]) out.push({ kind: 'safe', rect })
    }
    if (state.guides.has('captions')) {
      const [l, t, r, b] = BANDS[f]
      out.push({ kind: 'band', rect: [x + l * w, y + t * h, (r - l) * w, (b - t) * h], fontPx: f === '16x9' ? h * 0.055 : w * 0.075 })
    }
  }
  if (read.openGate && read.crops.composed && !order.length) out.push({ kind: 'guide', rect: read.crops.composed, color: GUIDE_COLORS.composed, label: 'composed' })
  return out
}

function drawGuides() {
  const overlay = $('overlay'), read = currentRead()
  overlay.textContent = ''
  captionNodes = []
  if (!read?.crops) return
  const k = $('stage').clientWidth / read.width
  for (const g of guideShapes(read)) {
    const [x, y, w, h] = g.rect
    const d = document.createElement('div'); d.className = g.kind
    Object.assign(d.style, { left: `${x * k}px`, top: `${y * k}px`, width: `${w * k}px`, height: `${h * k}px` })
    if (g.color) d.style.borderColor = g.color
    if (g.label) { const name = document.createElement('span'); name.className = 'name'; name.style.color = g.color; name.textContent = g.label; d.append(name) }
    if (g.kind === 'band') {
      const text = document.createElement('div'); text.className = 'text'
      text.style.fontSize = `${Math.max(9, g.fontPx * k)}px`
      d.append(text); captionNodes.push(text)
    }
    overlay.append(d)
  }
  outsideNode = document.createElement('div'); outsideNode.className = 'outside'; outsideNode.hidden = true; overlay.append(outsideNode)
  lastCaption = null
}

/**
 * Save the picture on screen with its guides and caption as an 8-bit PNG in the week's
 * work/previs-stills/: the game's canvas is copied right after its next draw (drive.mjs), at the
 * canvas's own size, and the guides drawn over it. Returns { file }.
 */
async function still() {
  const run = state.filmRun
  const view = state.mode === 'film' && run?.shownEntry ? views[run.shownEntry.slot] : views[0]
  const read = currentRead()
  if (!view.ready || !read) throw new Error('Nothing on screen to save')
  const grab = await view.grab()
  const c = document.createElement('canvas'); c.width = grab.width; c.height = grab.height
  const g = c.getContext('2d')
  g.drawImage(grab, 0, 0)
  const k = c.width / read.width, s = currentSongTime()
  for (const sh of guideShapes(read)) {
    const [x, y, w, h] = sh.rect.map((v) => v * k)
    if (sh.kind === 'shade') { g.fillStyle = 'rgba(0,0,0,0.5)'; g.fillRect(x, y, w, h) }
    else if (sh.kind === 'safe') { g.fillStyle = 'rgba(255,60,60,0.18)'; g.fillRect(x, y, w, h) }
    else if (sh.kind === 'guide') {
      g.strokeStyle = sh.color; g.lineWidth = Math.max(1, 2 * k); g.strokeRect(x, y, w, h)
      g.fillStyle = sh.color; g.font = `${Math.round(Math.max(11, 22 * k))}px system-ui, sans-serif`; g.textBaseline = 'top'; g.fillText(sh.label, x + 6 * k, y + 4 * k)
    } else if (sh.kind === 'band') {
      g.setLineDash([6 * k, 4 * k]); g.strokeStyle = 'rgba(255,213,74,0.6)'; g.lineWidth = Math.max(1, k); g.strokeRect(x, y, w, h); g.setLineDash([])
      const line = s === null ? null : lineAt(state.lines, s)
      if (line) paintCaption(g, line, s, x, y, w, h, sh.fontPx * k)
    }
  }
  // Where and when, small, bottom left.
  const T = view.time
  // The lens, in numbers: a frame of sky over a cloud deck can read as looking up when it looks down.
  const cam = view.mira.game.camera, dir = new cam.position.constructor(0, 0, -1).applyQuaternion(cam.quaternion)
  const terrain = view.mira.terrain, below = Math.max(terrain.heightAt(cam.position.x, cam.position.z), terrain.liquidHeightAt?.(cam.position.x, cam.position.z) ?? -Infinity)
  const lens = `pitch ${(Math.asin(Math.max(-1, Math.min(1, dir.y))) * 180 / Math.PI).toFixed(1)} deg  ${(cam.position.y - below).toFixed(0)} m above the surface`
  const label = `${read.name}  timeline ${T === null ? '--' : T.toFixed(2)} s  song ${s === null ? '--' : s.toFixed(2)} s  ${lens}  quality ${view.quality}`
  g.font = `${Math.round(Math.max(11, 20 * k))}px system-ui, sans-serif`; g.textBaseline = 'bottom'
  g.fillStyle = 'rgba(0,0,0,0.6)'; g.fillRect(0, c.height - 30 * k - 6, g.measureText(label).width + 16 * k, 30 * k + 6)
  g.fillStyle = '#fff'; g.fillText(label, 8 * k, c.height - 6 * k)
  const blob = await new Promise((ok) => c.toBlob(ok, 'image/png'))
  const name = `${read.name}-t${T === null ? 'x' : T.toFixed(2)}`
  const saved = await api(`still?${new URLSearchParams({ name })}`, { method: 'POST', body: blob })
  message(`Saved ${saved.file}`)
  return saved
}

/** A sung line in a band: wrapped to the band, set from its bottom, words still to come dimmed. */
function paintCaption(g, line, s, x, y, w, h, px) {
  const words = line.words?.length ? line.words : line.text.split(' ').map((text) => ({ text, start: -Infinity }))
  g.font = `600 ${Math.round(px)}px system-ui, sans-serif`; g.textBaseline = 'alphabetic'
  const rows = [[]]
  let width = 0
  const space = g.measureText(' ').width
  for (const wd of words) {
    const ww = g.measureText(wd.text).width
    if (rows.at(-1).length && width + space + ww > w * 0.96) { rows.push([]); width = 0 }
    rows.at(-1).push(wd); width += (rows.at(-1).length > 1 ? space : 0) + ww
  }
  const lh = px * 1.15
  rows.forEach((row, i) => {
    const rw = row.reduce((a, wd, j) => a + g.measureText(wd.text).width + (j ? space : 0), 0)
    let cx = x + (w - rw) / 2
    const cy = y + h - px * 0.3 - (rows.length - 1 - i) * lh
    for (const wd of row) {
      g.shadowColor = 'rgba(0,0,0,0.8)'; g.shadowBlur = px * 0.25
      g.fillStyle = s < wd.start ? 'rgba(255,255,255,0.35)' : '#fff'
      g.fillText(wd.text, cx, cy)
      cx += g.measureText(wd.text).width + space
    }
    g.shadowBlur = 0
  })
}

let outsideNode = null, lastCaption = null

/** The sung line at song time `s`, words already sung bright. */
function showCaption(s) {
  const line = s === null ? null : lineAt(state.lines, s)
  let html = ''
  if (line) {
    if (line.words?.length) html = line.words.map((w) => `<span class="${s < w.start ? 'future' : ''}">${escape(w.text)}</span>`).join(' ')
    else html = escape(line.text)
  }
  if (html === lastCaption) return
  lastCaption = html
  for (const n of captionNodes) n.innerHTML = html
}
const escape = (t) => t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))

// ---------------------------------------------------------------- the scene view

/**
 * The master's shape as tools/cinema.mjs --open-gate films it (readScene with openGate true): 4:3
 * with the scene's own frame as the centre crop. Applied when the scene does not say so itself and
 * the Open gate switch is on, so the guides cut from the frame the edit will crop.
 */
function gated(resp) {
  resp.read0 ??= resp.read
  const read = resp.read0
  if (!read || read.openGate || !$('openGate').checked) { resp.read = read; return resp }
  const even = (n) => Math.round(n / 2) * 2
  let { width, height } = read
  const openGate = width / height
  if (width >= height) height = even(width / OPEN_GATE_ASPECT); else width = even(height / OPEN_GATE_ASPECT)
  resp.read = { ...read, width, height, openGate, crops: crops(width, height, openGate) }
  return resp
}

async function openScene(ref, chosen = null) {
  stopAll()
  state.sceneRef = ref
  const scene = ref.embedded
    ? await api('embedded', { method: 'POST', body: JSON.stringify(ref.embedded) })
    : await api(`scene?${new URLSearchParams(ref.file ? { file: ref.file } : { path: ref.path })}`)
  state.scene = gated(scene)
  if (scene.problem) message(scene.problem, true)
  // The film's shot this scene stands for: the one clicked, else the first filmed from it.
  const entry = chosen ?? state.film?.entries.find((e) => e.kind === 'shot' && e.scene?.name === scene.read?.name) ?? null
  state.entry = entry
  state.place = placement(scene.raw, entry ?? { songAt: Number($('songAt').value) || 0 })
  showPlacement()
  $('about').textContent = `${scene.raw.about ?? ''}${scene.editable ? '' : '\n\nFrom a capture record: read only.'}`
  $('undo').disabled = !scene.undo
  layout()
  views[0].iframe.classList.add('top'); views[1].iframe.classList.remove('top')
  await loadInto(views[0], scene)
}

async function loadInto(view, scene) {
  const quality = Number($('quality').value)
  const info = await view.load(scene, { quality, onStatus: (t) => message(`${scene.read.name}: ${t}`, true) })
  message(`${scene.read.name}: ready${info.missing.length ? `; not in this build: ${info.missing.join(', ')}` : ''}${info.hooks.camera ? '' : '; this build has no camera.playPath (serve a capture build)'}`)
  return info
}

function showPlacement() {
  const p = state.place
  if (!p) return
  $('songAt').value = p.songAt.toFixed(2); $('clipIn').value = p.clipIn.toFixed(2); $('speed').value = String(p.speed); $('songOut').value = p.songOut.toFixed(2)
  const notes = []
  if (Math.abs(p.speed - 1) > 0.02 || p.keys.some((k) => k.scale !== 1)) notes.push('Slowed or sped: the simulation runs at the scene\'s time scale times the shot\'s speed; water, clouds and sky keep real time.')
  if (state.scene?.read?.channel === 'production' && location.hostname.startsWith('beta')) notes.push('Filmed on production defaults; this page serves beta.')
  $('placementNote').textContent = notes.join(' ')
  timeline.set({ raw: state.scene?.raw ?? null, placement: p, peaks: song.peaks, songSeconds: song.seconds, lines: state.lines })
}

for (const id of ['songAt', 'clipIn', 'speed', 'songOut']) $(id).addEventListener('change', () => {
  if (!state.scene) return
  state.place = placement(state.scene.raw, { songAt: Number($('songAt').value), clipIn: Number($('clipIn').value), speed: Number($('speed').value), songOut: Number($('songOut').value) })
  showPlacement()
})

async function playScene(from = 0) {
  if (state.mode !== 'scene' || !views[0].ready) return
  song.stop()
  await views[0].play(from)
  state.playing = true
}

/** A click on the timeline or scrub bar: jump there (approximate, see GameView.play). */
function seekScene(T) {
  if (state.mode === 'film') return
  if (!views[0].ready) return
  playScene(Math.max(0, T)).catch((e) => message(e.message))
}

async function moveSceneKey(id, t) {
  if (!state.scene) return
  if (!state.scene.editable) { message('This scene came from a capture record: there is no file to write'); return }
  try {
    const raw = moveKey(state.scene.raw, id, t)
    const q = new URLSearchParams(state.sceneRef.file ? { file: state.sceneRef.file } : { path: state.sceneRef.path })
    const next = await api(`scene?${q}`, { method: 'PUT', body: JSON.stringify(raw) })
    state.scene = gated(next)
    views[0].scene = { ...views[0].scene, raw: next.raw, read: state.scene.read }
    $('undo').disabled = false
    state.lastWrite = 'scene'
    showPlacement()
    message(`${id} moved to ${t.toFixed(2)} s and written; replaying`)
    await playScene(0)
  } catch (e) { message(e.message, true) }
}

$('undo').addEventListener('click', async () => {
  if (state.lastWrite === 'film') {
    try {
      state.film = await api(`undo-film?${new URLSearchParams({ file: state.filmFile, cut: state.film.cut })}`, { method: 'POST' })
      afterFilmWrite()
      $('undo').disabled = true
      message('Shot list put back')
    } catch (e) { message(e.message) }
    return
  }
  if (!state.sceneRef || state.sceneRef.embedded) return
  try {
    const q = new URLSearchParams(state.sceneRef.file ? { file: state.sceneRef.file } : { path: state.sceneRef.path })
    const next = await api(`undo?${q}`, { method: 'POST' })
    state.scene = gated(next)
    views[0].scene = { ...views[0].scene, raw: next.raw, read: state.scene.read }
    $('undo').disabled = true
    showPlacement()
    message('Put back; replaying')
    await playScene(0)
  } catch (e) { message(e.message) }
})

/**
 * A dragged in or out, written into the shots yaml (the shot's `in`, or the next entry's `at`)
 * when the scene stands for a shot of an open hand-cut film; else kept on this page only.
 */
async function writeInOut(which) {
  const p = state.place, e = state.entry
  if (!state.film || !e) { message(`${which} moved on this page only: no film shot for this scene`); return }
  if (!state.film.editable) { message(`${which} moved on this page only: cut ${state.film.cut} is planned by beats`); return }
  const q = { file: state.filmFile, cut: state.film.cut, index: String(e.index) }
  if (which === 'in') q.in = p.clipIn.toFixed(2); else q.out = p.songOut.toFixed(2)
  state.film = await api(`film-entry?${new URLSearchParams(q)}`, { method: 'PUT' })
  afterFilmWrite()
  state.lastWrite = 'film'
  $('undo').disabled = false
  message(`${which} written to ${state.filmFile}: ${which === 'in' ? `in ${q.in}` : `next cut at ${q.out}`}`)
}

/** The film re-read after a write: the list, and this scene's placement from its entry. */
function afterFilmWrite() {
  renderEntries()
  const e = state.entry && state.film.entries.find((x) => x.index === state.entry.index && x.kind === 'shot')
  if (e && state.scene) { state.entry = e; state.place = placement(state.scene.raw, e) }
  showPlacement()
}

// ---------------------------------------------------------------- the film view

function filmShots() { return (state.film?.entries ?? []).filter((e) => e.kind === 'shot') }
/** Timeline time of the shot's in point: how long its action runs before it is on screen. */
const placeOf = (e) => (e.sceneData ? (e.place ??= placement(e.sceneData.raw, e)) : null)
/** The song time at which a shot's timeline starts (its run-up begins), so its in point lands on its cut. */
const startOf = (e) => { const p = placeOf(e); return p ? timelineToSong(p, 0) : e.songAt }

async function sceneDataFor(entry) {
  if (entry.sceneData) return entry.sceneData
  if (!entry.scene) throw new Error(entry.problem ?? 'no scene')
  entry.sceneData = entry.scene.embedded
    ? await api('embedded', { method: 'POST', body: JSON.stringify(entry.scene.embedded) })
    : await api(`scene?${new URLSearchParams(entry.scene.file ? { file: entry.scene.file } : { path: entry.scene.path })}`)
  gated(entry.sceneData)
  return entry.sceneData
}

function renderEntries() {
  const ol = $('entries'); ol.textContent = ''
  for (const [i, e] of (state.film?.entries ?? []).entries()) {
    const li = document.createElement('li')
    li.textContent = `${fmt(e.songAt)} ${e.kind === 'card' ? `[${e.id}]` : e.id}`
    if (e.problem) { const p = document.createElement('span'); p.className = 'problem'; p.textContent = e.problem; li.append(p) }
    li.title = e.kind === 'shot' ? `in ${e.clipIn} s at ${e.speed}x; ${e.scene?.file ?? e.scene?.path ?? (e.scene?.embedded ? 'scene from the capture record' : 'no scene')}` : e.text
    li.addEventListener('click', () => {
      if (state.mode === 'film') playFilm(i).catch((err) => message(err.message, true))
      else if (e.scene) openScene(e.scene.file ? { file: e.scene.file } : e.scene.path ? { path: e.scene.path } : { embedded: e.scene.embedded }, e).catch((err) => message(err.message, true))
    })
    li.dataset.index = String(i)
    ol.append(li)
  }
}

/**
 * Play the film from entry `from`: the song is the clock. Each shot's game starts its timeline
 * early by its run-up (the action before the in point), hidden under the shot on screen; at its
 * song time it is brought to the top. Two games alternate, so the next shot's world loads while
 * this one plays. A shot whose world is not ready at its cut shows a card until it is, then joins
 * late (approximately).
 */
async function playFilm(from = 0) {
  stopAll()
  const entries = state.film?.entries ?? []
  if (!entries.length) throw new Error('Open a film first')
  if (!song.buffer) throw new Error('No song for this film')
  const run = state.filmRun = { from, slots: [null, null], shown: null, stopped: false }
  const order = entries.map((e, i) => ({ e, i })).filter(({ e, i }) => i >= from && e.kind === 'shot')
  order.forEach((o, n) => { o.slot = n % 2 })
  run.order = order
  // Load the first shot (and the second) before the song starts.
  const first = order[0]
  if (first) {
    message('Loading the first shot', true)
    await prepare(run, first)
    if (order[1]) prepare(run, order[1]).catch((err) => { order[1].e.problem = err.message })
  }
  if (run.stopped) return
  const start = first ? Math.min(entries[from].songAt, startOf(first.e)) : entries[from].songAt
  song.play(start)
  state.playing = true
  message('')
}

/** Load a shot's world into its game, unless the other shot still needs that game. */
async function prepare(run, o) {
  o.state = 'loading'
  try {
    const data = await sceneDataFor(o.e)
    if (run.stopped) return
    run.slots[o.slot] = o
    await views[o.slot].load(data, { quality: Number($('quality').value) })
    o.state = 'ready'
  } catch (err) { o.state = 'failed'; o.e.problem = err.message; throw err }
}

function filmTick(s) {
  const run = state.filmRun
  const entries = state.film.entries
  // Before the shot the film was started from, its run-up is on screen (dimmed in the scene view's way).
  const found = entries.findIndex((e) => s >= e.songAt && s < e.songOut)
  const current = found >= 0 && found < run.from ? run.from : found
  if (s >= state.film.until || (current < 0 && s > entries.at(-1).songOut)) { stopAll(); message('End of the film'); return }
  for (const li of $('entries').children) li.classList.toggle('current', Number(li.dataset.index) === current)
  for (const [n, o] of run.order.entries()) {
    const view = views[o.slot]
    // Wait for loads: hold the song at a shot's run-up until its world is in, so the film plays
    // back to back with pauses only for loading, never with a shot joining late.
    if ($('waitLoads').checked && o.state === 'loading' && !o.started && s >= startOf(o.e) - 0.25) {
      run.hold = o; run.holdAt = s; song.stop()
      message(`Waiting for ${o.e.id} to load`, true)
      return
    }
    if (o.state === 'ready' && run.slots[o.slot] === o && view.at === null && !o.done) {
      const p = placeOf(o.e), startAt = startOf(o.e)
      if (s >= startAt - 0.25 && s < o.e.songOut) {
        // On time: from timeline 0, after the song seconds still to go (exact). Late: joined where
        // the song is (approximate, see GameView.play).
        if (s < startAt) view.play(0, startAt - s).catch((err) => message(err.message))
        else view.play(songToTimeline(p, s), 0).catch((err) => message(err.message))
        o.started = true
      }
    }
    if (o.started && !o.done && view.time !== null) view.scaleNow = view.time >= 0 ? gameScale(placeOf(o.e), view.time) : 1
    if (o.started && !o.done && s >= o.e.songOut) {
      o.done = true
      view.stop()
      // This game is free: load the shot two ahead into it.
      const next = run.order[n + 2]
      if (next && !next.state) prepare(run, next).catch((err) => { next.e.problem = err.message; next.state = 'failed' })
    }
  }
  // What is on screen.
  const e = entries[current]
  const o = run.order.find((x) => x.e === e)
  const card = $('card')
  if (!e) { card.hidden = false; card.textContent = ''; return }
  if (e.kind === 'card') { card.hidden = false; card.textContent = `[${e.id}] ${e.text ?? ''}`; return }
  if (!o || o.state !== 'ready' || views[o.slot].at === null) {
    card.hidden = false; card.textContent = `${e.id}: ${o?.state === 'failed' || e.problem ? e.problem ?? 'failed' : 'loading the world'}`
    return
  }
  card.hidden = true
  if (run.shownEntry !== o) {
    run.shown = { scene: o.e.sceneData }
    run.shownEntry = o
    views[o.slot].iframe.classList.add('top'); views[1 - o.slot].iframe.classList.remove('top')
    layout()
  }
}

// ---------------------------------------------------------------- the loop

/** The song time on screen now (the clock line's), or null. */
let songNow = null
const currentSongTime = () => songNow

let lastDraw = 0
function frame(now) {
  requestAnimationFrame(frame)
  for (const v of views) { try { v.tick() } catch (e) { message(e.message) } }
  let s = null, T = null
  if (state.mode === 'scene' && state.playing) {
    const v = views[0], p = state.place
    T = v.time
    if (T !== null && p) {
      const [tin, tout] = shotInOut(p)
      // The song at its own speed; the simulation runs at gameScale, so the two keep time.
      v.scaleNow = T >= 0 ? gameScale(p, T) : 1
      s = timelineToSong(p, T)
      if (T >= 0 && s >= 0 && s < song.seconds) {
        if (!song.playing || Math.abs(song.time - s) > 0.12) song.play(s)
      } else if (song.playing && (s < 0 || s >= song.seconds)) song.stop()
      if (outsideNode) {
        const outside = T < tin ? `run-up: ${(tin - T).toFixed(1)} s to the in point` : T > tout ? 'after the out point' : ''
        outsideNode.hidden = !outside || !state.guides.has('shade'); outsideNode.textContent = outside
      }
      if (T > tout + 0.75) {
        if ($('loop').checked) playScene(0).catch((e) => message(e.message))
        else { stopAll(); message('Out point reached') }
      }
    }
  } else if (state.mode === 'film' && state.playing && state.filmRun) {
    const run = state.filmRun
    if (run.hold) {
      s = run.holdAt
      if (run.hold.state !== 'loading') { song.play(run.holdAt); run.hold = null; message('') }
    } else {
      s = song.time
      if (s !== null) filmTick(s)
    }
    if (outsideNode) outsideNode.hidden = true
  }
  songNow = s
  showCaption(s)
  $('clock').textContent = `song ${fmt(s)}${T !== null ? `  timeline ${T.toFixed(2)} s` : ''}`
  if (now - lastDraw > 50) {
    lastDraw = now
    timeline.playhead = state.mode === 'scene' ? T : null
    timeline.draw()
    drawScrub(s)
  }
}

// ---------------------------------------------------------------- the scrub bar

function drawScrub(s) {
  const c = $('scrub'), dpr = devicePixelRatio || 1, w = c.clientWidth, h = 34
  if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
  const g = c.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0)
  g.fillStyle = '#161616'; g.fillRect(0, 0, w, h)
  const total = song.seconds
  if (!total) { g.fillStyle = '#777'; g.font = '11px system-ui'; g.fillText('No song (give --song, or open a film)', 8, 20); return }
  const x = (t) => t / total * w
  if (song.peaks) {
    g.fillStyle = '#2d4257'
    for (let px = 0; px < w; px++) { const v = song.peaks[Math.floor(px / w * song.peaks.length)]; g.fillRect(px, 17 - v * 15, 1, Math.max(1, v * 30)) }
  }
  for (const e of state.film?.entries ?? []) { g.fillStyle = e.kind === 'card' ? '#666' : '#9aa'; g.fillRect(x(e.songAt), 0, 1, h) }
  if (state.mode === 'scene' && state.place) { g.fillStyle = 'rgba(255,255,255,0.15)'; g.fillRect(x(state.place.songAt), 0, x(state.place.songOut) - x(state.place.songAt), h) }
  g.fillStyle = '#ffd54a'
  for (const l of state.lines) g.fillRect(x(l.start), 0, 2, 6)
  if (s !== null) { g.fillStyle = '#ff4d4d'; g.fillRect(x(s), 0, 2, h) }
}

$('scrub').addEventListener('pointerdown', (e) => {
  const r = $('scrub').getBoundingClientRect(), s = (e.clientX - r.left) / r.width * song.seconds
  if (state.mode === 'scene' && state.place) seekScene(songToTimeline(state.place, s))
  else if (state.mode === 'film' && state.film) {
    let i = state.film.entries.findIndex((x) => s >= x.songAt && s < x.songOut)
    if (i < 0) i = 0
    playFilm(i).catch((err) => message(err.message, true))
  }
})

// ---------------------------------------------------------------- controls

function stopAll() {
  if (state.filmRun) state.filmRun.stopped = true
  state.filmRun = null
  for (const v of views) v.stop()
  song.stop()
  state.playing = false
  $('card').hidden = true
}

$('play').addEventListener('click', () => {
  if (state.mode === 'film') playFilm(0).catch((e) => message(e.message, true))
  else playScene(0).catch((e) => message(e.message, true))
})
$('playIn').addEventListener('click', () => { if (state.place) seekScene(shotInOut(state.place)[0]) })
$('stop').addEventListener('click', stopAll)
$('still').addEventListener('click', () => still().catch((e) => message(e.message, true)))
document.addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
  if (e.code === 'Space') { e.preventDefault(); if (state.playing) stopAll(); else $('play').click() }
  if (e.code === 'KeyS' && !e.metaKey && !e.ctrlKey) still().catch((err) => message(err.message, true))
})
for (const box of document.querySelectorAll('[data-guide]')) box.addEventListener('change', () => {
  if (box.checked) state.guides.add(box.dataset.guide); else state.guides.delete(box.dataset.guide)
  drawGuides()
})
$('openGate').addEventListener('change', () => {
  if (state.scene) { gated(state.scene); if (views[0].scene) views[0].scene = { ...views[0].scene, read: state.scene.read } }
  for (const e of state.film?.entries ?? []) if (e.sceneData) gated(e.sceneData)
  layout()
})
$('gameSound').addEventListener('change', () => { for (const v of views) v.setGameSound($('gameSound').checked) })
$('scene').addEventListener('change', () => openScene({ file: $('scene').value }).catch((e) => message(e.message, true)))
$('quality').addEventListener('change', () => { if (state.mode === 'scene' && state.scene) { views[0].address = null; openScene(state.sceneRef).catch((e) => message(e.message, true)) } })
for (const b of document.querySelectorAll('.mode')) b.addEventListener('click', () => setMode(b.dataset.mode))

function setMode(mode) {
  stopAll()
  state.mode = mode
  for (const b of document.querySelectorAll('.mode')) b.classList.toggle('on', b.dataset.mode === mode)
  $('placement').hidden = mode === 'film'
  $('timeline').hidden = mode === 'film'
  $('filmList').hidden = !state.film
  views[1].iframe.hidden = mode === 'scene'
  layout()
}

$('film').addEventListener('change', () => openFilm($('film').value).catch((e) => message(e.message, true)))
async function openFilm(file) {
  stopAll()
  if (!file) { state.film = null; $('filmList').hidden = true; return }
  state.film = await api(`film?${new URLSearchParams({ file })}`)
  state.filmFile = file
  $('filmList').hidden = false
  renderEntries()
  if (state.film.song) { message('Decoding the song', true); await song.load(); message('') }
  showPlacement()
}

// ---------------------------------------------------------------- start

async function start() {
  const params = new URLSearchParams(location.search)
  const [scenes, films, lines] = await Promise.all([api('scenes'), api('films'), api('lines')])
  state.scenes = scenes; state.lines = lines
  const sel = $('scene')
  for (const s of scenes) { const o = document.createElement('option'); o.value = s.file; o.textContent = s.file.replace(/\.json$/, ''); sel.append(o) }
  for (const f of films) { const o = document.createElement('option'); o.value = f.file; o.textContent = f.file; $('film').append(o) }
  addEventListener('resize', layout)
  views[1].iframe.hidden = true
  layout()
  requestAnimationFrame(frame)
  // ?film=shots.yaml&scene=w50/18b-cold-open-sunrise.json&mode=film&guides=16x9,9x16
  if (params.get('guides')) { state.guides = new Set(params.get('guides').split(',').filter(Boolean)); for (const b of document.querySelectorAll('[data-guide]')) b.checked = state.guides.has(b.dataset.guide) }
  if (params.get('quality')) $('quality').value = params.get('quality')
  if (params.get('film')) { $('film').value = params.get('film'); await openFilm(params.get('film')) }
  else { try { await song.load() } catch { /* no song until a film is opened */ } showPlacement() }
  if (params.get('mode') === 'film') setMode('film')
  const first = params.get('scene') ?? scenes[0]?.file
  if (first && state.mode === 'scene') { sel.value = first; await openScene({ file: first }) }
}
window.__previs = { state, views, song, timeline, playScene, playFilm, stopAll, openScene, still }
start().catch((e) => message(e.message, true))
