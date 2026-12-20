import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expandShots, readArgs } from './cinema-batch.mjs'

// Bugs caught: a cinema.mjs option swallowed as a scene (or a scene as an option's value), and a
// film file whose shots resolve from the wrong folder, filming the wrong scenes.

test('options pass through and scenes are kept apart', () => {
  const a = readArgs(['--jobs', '2', '--draft', 'a.json', '--subframes', '16', '--out', '/tmp/x', 'b.json', '--matte'])
  assert.equal(a.jobs, 2)
  assert.deepEqual(a.shots, ['a.json', 'b.json'])
  assert.deepEqual(a.pass, ['--draft', '--subframes', '16', '--out', '/tmp/x', '--matte'])
  assert.throws(() => readArgs(['--jobs', '0']), /jobs/)
})

test('a film file lists shots relative to itself, and a folder gives its scenes in order', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cinema-batch-'))
  try {
    await mkdir(join(dir, 'w'))
    await writeFile(join(dir, 'w', 'b.json'), '{}'); await writeFile(join(dir, 'w', 'a.json'), '{}')
    await writeFile(join(dir, 'film.json'), JSON.stringify({ shots: ['w/b.json', 'w/a.json'] }))
    assert.deepEqual(await expandShots([join(dir, 'film.json')]), [join(dir, 'w', 'b.json'), join(dir, 'w', 'a.json')])
    assert.deepEqual(await expandShots([join(dir, 'w')]), [join(dir, 'w', 'a.json'), join(dir, 'w', 'b.json')])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('a take flag that takes no value does not swallow the scene after it', () => {
  const a = readArgs(['--no-take', 'a.json', '--replay', 't.take.json.gz', 'b.json'])
  assert.deepEqual(a.shots, ['a.json', 'b.json'])
  assert.deepEqual(a.pass, ['--no-take', '--replay', 't.take.json.gz'])
})
