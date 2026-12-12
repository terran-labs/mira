import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { joinParts, openParts, partName, partWriter, resumePoint, shotHash } from './cinema-parts.mjs'
import { encoderArgs } from './cinema-scene.mjs'

// Bugs caught: a changed scene, build or tool skipped as unchanged (a stale clip shipped); a
// resumed take that starts on the wrong frame or leaves a gap; a joined film whose frames differ
// from an uninterrupted encode (a visible seam).

test('the hash changes with the scene, the build and the tool, and nothing else', () => {
  const base = { scene: { name: 'a', frames: 10, file: '/x/a.json' }, encoder: 'prores_ks', channel: 'beta', gameTree: 't1', tool: 'v1' }
  const h = shotHash(base)
  assert.equal(shotHash({ ...base, scene: { ...base.scene, file: '/elsewhere/a.json' } }), h)
  for (const change of [{ scene: { ...base.scene, frames: 11 } }, { gameTree: 't2' }, { tool: 'v2' }, { encoder: 'hevc_videotoolbox' }, { channel: 'production' }]) {
    assert.notEqual(shotHash({ ...base, ...change }), h)
  }
})

test('a resume starts after the last part every stream holds without a gap', () => {
  const f = (s, a, b) => partName(s, a, b, 'mov')
  assert.equal(resumePoint([], ['film']).start, 0)
  assert.equal(resumePoint([f('film', 0, 59), f('film', 60, 119)], ['film']).start, 120)
  assert.equal(resumePoint([f('film', 0, 59), f('film', 120, 179)], ['film']).start, 60)
  const both = resumePoint([f('film', 0, 59), f('film', 60, 119), f('matte', 0, 59), 'film-000120-000179.mov.partial.mov'], ['film', 'matte'])
  assert.equal(both.start, 60)
  assert.deepEqual(both.keep.film.map((p) => p.first), [0])
})

const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
test('an interrupted take resumed and joined holds exactly the frames of one uninterrupted encode', { skip: !existsSync(FFMPEG) && 'no ffmpeg' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cinema-parts-'))
  try {
    const width = 64, height = 48, fps = 30, frames = 10
    const frame = (i) => { const b = Buffer.alloc(width * height * 3); for (let p = 0; p < b.length; p++) b[p] = (p * 7 + i * 31) & 255; return b }
    const args = (output) => encoderArgs({ width, height, fps, output, encoder: 'prores_ks', input: 'rgb24' })
    // The reference: one encode of all ten frames.
    const whole = join(dir, 'whole.mov')
    await new Promise((ok, fail) => { const p = spawn(FFMPEG, args(whole), { stdio: ['pipe', 'ignore', 'pipe'] }); for (let i = 0; i < frames; i++) p.stdin.write(frame(i)); p.stdin.end(); p.on('close', (c) => c === 0 ? ok() : fail(new Error(`ffmpeg ${c}`))) })
    // A take that stops after seven frames, parts of three: two parts finish, the third is lost.
    let parts = await openParts(dir, 'shot', 'h1', ['film'])
    const first = partWriter({ ffmpeg: FFMPEG, dir: parts.dir, stream: 'film', ext: 'mov', start: parts.start, segment: 3, args })
    for (let i = 0; i < 7; i++) first.stdin.write(frame(i))
    await new Promise((ok) => setTimeout(ok, 1500))
    first.kill()
    await new Promise((ok) => setTimeout(ok, 500))
    parts = await openParts(dir, 'shot', 'h1', ['film'])
    assert.equal(parts.start, 6)
    const second = partWriter({ ffmpeg: FFMPEG, dir: parts.dir, stream: 'film', ext: 'mov', start: parts.start, segment: 3, args })
    for (let i = parts.start; i < frames; i++) second.stdin.write(frame(i))
    second.stdin.end()
    await second.done
    const joined = join(dir, 'joined.mov')
    await joinParts({ ffmpeg: FFMPEG, dir: parts.dir, stream: 'film', output: joined, frames })
    const decode = (f) => execFileSync(FFMPEG, ['-v', 'error', '-i', f, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1 << 26 })
    assert.ok(decode(joined).equals(decode(whole)), 'the joined film decodes to the same frames')
    assert.ok(execFileSync(FFMPEG.replace(/ffmpeg$/, 'ffprobe'), ['-v', 'error', '-show_entries', 'stream=color_primaries', '-of', 'csv=p=0', joined], { encoding: 'utf8' }).includes('bt709'))
    // A different hash for the same name clears the stale folder.
    const other = await openParts(dir, 'shot', 'h2', ['film'])
    assert.deepEqual(other.removed, ['.parts-shot-h1'])
    assert.ok(!(await readdir(dir)).includes('.parts-shot-h1'))
  } finally { await rm(dir, { recursive: true, force: true }) }
})
