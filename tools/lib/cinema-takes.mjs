/**
 * Warm multi-take sessions (tools/cinema-takes.mjs, issue 619): one Chrome and one server for a
 * list of scenes, each filmed by tools/cinema.mjs attached to that Chrome (--browser). A take in the
 * same world as the one before reuses the loaded page, so it skips loading the game, entering the
 * world and streaming its terrain (25 to 77 s a take on 11 December 2026); a take in another world
 * navigates the same page there.
 */

/** A scene address without its room: two takes with the same key are in the same world. */
export function worldKey(address) {
  const u = new URL(address)
  u.searchParams.delete('room')
  return u.toString()
}

/** Options the runner hands on to every take unchanged (flags without a value, and with one). */
export const PASS_FLAGS = ['realtime', 'draft', 'no-take', 'no-stills', 'allow-start-fault', 'film', 'no-blur', 'no-lens', 'force']
export const PASS_VALUES = ['channel', 'frames', 'subframes', 'open-gate', 'segment']

/** The scenes to film: a comma-separated --takes and/or the lines of a --list file (blank and # lines skipped). */
export function parseTakes(takes, listText) {
  const out = []
  if (typeof takes === 'string') out.push(...takes.split(',').map((t) => t.trim()).filter(Boolean))
  if (typeof listText === 'string') out.push(...listText.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#')))
  if (!out.length) throw new Error('give --takes a.json,b.json or --list scenes.txt')
  return out
}

/** One take's cinema.mjs arguments: the scene, the session's Chrome and server, and the handed-on options. */
export function takeArgs({ scene, cdp, dir, port, out, options }) {
  const args = ['--scene', scene, '--browser', cdp, '--dir', dir, '--port', String(port), '--served']
  if (out) args.push('--out', out)
  for (const f of PASS_FLAGS) if (options[f] === true) args.push(`--${f}`)
  for (const f of PASS_VALUES) if (options[f] !== undefined && options[f] !== true) args.push(`--${f}`, String(options[f]))
  return args
}
