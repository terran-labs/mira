/**
 * The capture lens and subject mattes in scene files (issue 619, items 7 and 5), for tools/cinema.mjs.
 * Pure functions, tested on their own (tools/lib/cinema-lens.test.mjs). The game's side is
 * src/core/captureLens.ts and src/core/captureMatte.ts.
 *
 * Depth of field, a scene's `lens` (off when absent; old scenes are unchanged):
 *
 *   "lens": {
 *     "fStop": 1.4,                     // f-number
 *     "focus": 12,                      // metres along the view, or { "subject": 0 } (a bot index,
 *              // or "player"), or a world point [x, y, z]
 *     "sensor": "super35",              // "super35" (24.89 mm, default), "fullFrame" (36), "mft"
 *              // (17.3), or the long side in millimetres: with the shot's field of view it sets
 *              // the focal length, so the blur is the size a real lens would make it
 *     "bokeh": { "blades": 7, "rotation": 10, "squeeze": 1.5 },   // or "disc" (default): a
 *              // polygonal iris of `blades` sides, turned `rotation` degrees, and an anamorphic
 *              // squeeze (taller than wide by that factor)
 *     "keys": [ { "t": 0, "focus": 1.8, "fStop": 1.4 },          // optional pulls, timeline seconds
 *               { "t": 1.5, "focus": { "subject": 0 }, "ease": "inOut" } ]
 *   }
 *
 * A key sets `focus`, `fStop` or both; each runs between the keys that name it, shaped by the
 * earlier key's `ease` (linear, in, out, inOut; default inOut). Focus is eased in dioptres (one
 * over the distance), as a focus ring turns, so a pull from 2 m to 40 m spends its time where the
 * picture changes. The f-number is eased in stops. The sub-frame count that looks clean is set by
 * the blur's size (tools/cinema.mjs prints it): at least 16; a wide f/1.4 shot needed about 48 to 64.
 *
 * Mattes, a scene's `matte` (or --matte): true, or { "creatures": false } to leave creatures out.
 * Each take then writes `<name>-matte.<ext>` (vehicles white, creatures mid grey, on black) and
 * `<name>-boxes.json` (subjectBoxes below).
 */

export const SENSORS_MM = { super35: 24.89, fullFrame: 36, mft: 17.3 }
export const LENS_EASES = ['linear', 'in', 'out', 'inOut']
/** Sub-frames below which a lens is called out as rough. */
export const LENS_MIN_SUBFRAMES = 16

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const focusOk = (f) => (Number.isFinite(f) && f > 0) ||
  (isObject(f) && (f.subject === 'player' || (Number.isInteger(f.subject) && f.subject >= 0))) ||
  (Array.isArray(f) && f.length === 3 && f.every(Number.isFinite))

/** A scene's `lens`, checked and filled in, or null. Problems go to `need(ok, text)`. */
export function readLens(raw, need) {
  if (raw === undefined || raw === null || raw === false) return null
  if (!isObject(raw)) { need(false, 'lens: { fStop, focus, sensor?, bokeh?, keys? }'); return null }
  const sensorMm = typeof raw.sensor === 'number' ? raw.sensor : SENSORS_MM[raw.sensor ?? 'super35']
  need(Number.isFinite(sensorMm) && sensorMm >= 4 && sensorMm <= 80, `lens.sensor: ${Object.keys(SENSORS_MM).join(', ')}, or millimetres 4 to 80`)
  const keys = [{ t: 0, ease: 'inOut', ...(raw.fStop !== undefined ? { fStop: raw.fStop } : {}), ...(raw.focus !== undefined ? { focus: raw.focus } : {}) },
    ...(Array.isArray(raw.keys) ? raw.keys : [])]
  need(raw.keys === undefined || Array.isArray(raw.keys), 'lens.keys: [{ t, focus?, fStop?, ease? }]')
  for (const k of keys) {
    need(isObject(k) && Number.isFinite(k.t) && k.t >= 0, 'lens.keys: each key needs t, seconds on the timeline')
    if (!isObject(k)) continue
    need(k.fStop === undefined || (Number.isFinite(k.fStop) && k.fStop >= 0.7 && k.fStop <= 64), 'lens fStop: 0.7 to 64')
    need(k.focus === undefined || focusOk(k.focus), 'lens focus: metres, { "subject": n or "player" }, or [x, y, z]')
    need(k.ease === undefined || LENS_EASES.includes(k.ease), `lens ease: one of ${LENS_EASES.join(', ')}`)
  }
  need(keys.some((k) => k?.fStop !== undefined), 'lens: an fStop, at the top or in a key')
  need(keys.some((k) => k?.focus !== undefined), 'lens: a focus, at the top or in a key')
  const b = raw.bokeh ?? 'disc'
  const bokeh = b === 'disc' ? { blades: 0, rotation: 0, squeeze: 1 } : isObject(b) ? { blades: b.blades ?? 0, rotation: b.rotation ?? 0, squeeze: b.squeeze ?? 1 } : null
  need(bokeh !== null && (bokeh.blades === 0 || (Number.isInteger(bokeh.blades) && bokeh.blades >= 3 && bokeh.blades <= 16)) &&
    Number.isFinite(bokeh.rotation) && Number.isFinite(bokeh.squeeze) && bokeh.squeeze >= 1 && bokeh.squeeze <= 2.5,
  'lens.bokeh: "disc", or { blades: 3 to 16, rotation: degrees, squeeze: 1 to 2.5 }')
  return {
    sensorMm, bokeh,
    keys: keys.filter(isObject).map((k) => ({ t: k.t, ease: k.ease ?? 'inOut', ...(k.fStop !== undefined ? { fStop: k.fStop } : {}), ...(k.focus !== undefined ? { focus: k.focus } : {}) })).sort((a, b) => a.t - b.t),
  }
}

/** A scene's `matte`: null (off), or { creatures }. */
export function readMatte(raw, need) {
  if (raw === undefined || raw === null || raw === false) return null
  if (raw === true) return { creatures: true }
  need(isObject(raw) && (raw.creatures === undefined || typeof raw.creatures === 'boolean'), 'matte: true, or { creatures: true or false }')
  return { creatures: raw?.creatures !== false }
}

/** A 32-bit hash of a string, for the seeded sample order. */
function hash(text) {
  let h = 2166136261
  for (const c of String(text)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619) >>> 0 }
  return h
}

/**
 * `count` points on the unit aperture, one a sub-frame: a Vogel (golden angle) spiral, which
 * covers a disc evenly at any count, mapped to the iris polygon and squeezed for anamorphic, then
 * put in a seeded order so the lens and the sub-pixel jitter (a Halton sequence in sub-frame
 * order) do not move together.
 */
export function apertureSamples(count, bokeh = { blades: 0, rotation: 0, squeeze: 1 }, seed = 'mira') {
  const golden = Math.PI * (3 - Math.sqrt(5)), rot = (bokeh.rotation ?? 0) * Math.PI / 180
  const n = bokeh.blades ?? 0, squeeze = bokeh.squeeze ?? 1
  const points = []
  for (let i = 0; i < count; i++) {
    let r = Math.sqrt((i + 0.5) / count)
    const a = i * golden
    if (n >= 3) {
      // The polygon's edge at this angle, as a share of its corner radius: the disc pressed into it.
      const sector = 2 * Math.PI / n
      const local = ((a - rot) % sector + sector) % sector - sector / 2
      r *= Math.cos(Math.PI / n) / Math.cos(local)
    }
    points.push([r * Math.cos(a) / Math.sqrt(squeeze), r * Math.sin(a) * Math.sqrt(squeeze)])
  }
  // A seeded shuffle (xorshift): the same order in every run of a scene.
  let s = hash(seed) || 1
  for (let i = points.length - 1; i > 0; i--) {
    s ^= s << 13; s ^= s >>> 17; s ^= s << 5; s >>>= 0
    const j = s % (i + 1); [points[i], points[j]] = [points[j], points[i]]
  }
  return points
}

/**
 * The lens at timeline second `t`: the f-number, and the focus as the two keys it runs between and
 * how far (eased) between them; the page turns each focus into metres for its camera and blends
 * them with blendFocus. Self-contained (no outside names): tools/cinema.mjs installs it in the
 * page by its source.
 */
export function lensAt(keys, t) {
  const span = (field) => {
    let a = null, b = null
    for (const k of keys) {
      if (k[field] === undefined) continue
      if (k.t <= t) a = k
      else { b = k; break }
    }
    if (!a) a = b
    if (!b || b.t <= a.t) return { a: a[field], b: a[field], u: 0 }
    const u = Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)))
    const e = a.ease === 'linear' ? u : a.ease === 'in' ? u * u : a.ease === 'out' ? u * (2 - u) : u * u * (3 - 2 * u)
    return { a: a[field], b: b[field], u: e }
  }
  const f = span('fStop')
  return { fStop: f.a * Math.pow(f.b / f.a, f.u), focus: span('focus') }
}

/** Two focus distances blended in dioptres, `u` of the way from `a` to `b` metres. Self-contained. */
export function blendFocus(a, b, u) {
  if (u <= 0) return a
  if (u >= 1) return b
  return 1 / ((1 - u) / a + u / b)
}

/** Copies of a blurred point this close, in pixels, read as one blur (measured below). */
export const LENS_CLEAN_GAP_PX = 3

/**
 * Blur across a point at infinity, and the gap between its copies, in pixels, for `subframes`
 * aperture samples: the copies sit about diameter * sqrt(pi / 4n) apart. Measured 11 December
 * 2026 on alpine 7 at f/1.4 (a 23.5 px blur at 1080p): copies 5.2 px apart (16 sub-frames) showed
 * as fine repeated lines on a striped cliff, 2.6 px apart (64) read as a smooth blur. Returns the
 * sub-frames that bring the gap to LENS_CLEAN_GAP_PX.
 */
export function lensCleanliness(blurPx, subframes) {
  const gap = blurPx * Math.sqrt(Math.PI / (4 * Math.max(1, subframes)))
  const clean = Math.ceil(Math.PI * blurPx * blurPx / (4 * LENS_CLEAN_GAP_PX * LENS_CLEAN_GAP_PX))
  return { blurPx, gapPx: gap, cleanSubframes: Math.max(LENS_MIN_SUBFRAMES, clean) }
}

/**
 * A subject's box, [x, y, width, height] in master pixels, in each delivery's own pixels: the part
 * inside the crop, moved to its corner, or null when none of it is in the crop. `crops` are the
 * scene's (cinema-scene.mjs crops), [x, y, width, height] in master pixels.
 */
export function boxInCrops(box, crops) {
  const out = { master: box }
  for (const [name, c] of Object.entries(crops ?? {})) {
    const x0 = Math.max(box[0], c[0]), y0 = Math.max(box[1], c[1])
    const x1 = Math.min(box[0] + box[2], c[0] + c[2]), y1 = Math.min(box[1] + box[3], c[1] + c[3])
    out[name] = x1 > x0 && y1 > y0 ? [x0 - c[0], y0 - c[1], x1 - x0, y1 - y0] : null
  }
  return out
}

/**
 * One frame's line in `<name>-boxes.json`: the frame, its time in the film (seconds), and each
 * subject seen with its kind, pixel count and box in the master and every crop.
 */
export function subjectBoxes(frame, fps, boxes, crops) {
  return { frame, t: Math.round(frame / fps * 1e6) / 1e6, subjects: boxes.map((b) => ({ id: b.id, kind: b.kind, pixels: b.pixels, box: boxInCrops(b.box, crops) })) }
}
