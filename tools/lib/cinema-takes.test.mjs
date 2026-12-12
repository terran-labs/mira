import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseTakes, takeArgs, worldKey } from './cinema-takes.mjs'

// Bugs caught: a warm take reusing a page that is in another world (another planet, seed, channel
// or query) and filming the wrong place; two takes of the same world never reusing the page because
// each run names a fresh room; a list file's comments filmed as scenes; and a take missing an
// option the session was asked for (a --realtime session filming stepped takes).

test('two takes are in the same world when only their room differs', () => {
  const a = 'http://beta.localhost:5349/?planet=alpine&seed=7&room=cinema-a1&capture=1&gfx=5'
  assert.equal(worldKey(a), worldKey('http://beta.localhost:5349/?planet=alpine&seed=7&room=cinema-b2&capture=1&gfx=5'))
  assert.notEqual(worldKey(a), worldKey('http://beta.localhost:5349/?planet=alpine&seed=8&room=cinema-a1&capture=1&gfx=5'))
  assert.notEqual(worldKey(a), worldKey('http://127.0.0.1:5349/?planet=alpine&seed=7&room=cinema-a1&capture=1&gfx=5'), 'another channel')
  assert.notEqual(worldKey(a), worldKey(a + '&weather=0.4'))
})

test('the scene list takes --takes and a list file, skipping blanks and comments', () => {
  assert.deepEqual(parseTakes('a.json, b.json'), ['a.json', 'b.json'])
  assert.deepEqual(parseTakes(undefined, '# tonight\na.json\n\n  c.json  \n'), ['a.json', 'c.json'])
  assert.throws(() => parseTakes(undefined, '# nothing\n'), /--takes/)
})

test('every take gets the session\'s Chrome, server and options', () => {
  const args = takeArgs({ scene: '/s/a.json', cdp: 'http://127.0.0.1:6349', dir: '/d', port: 5349, out: '/o', options: { realtime: true, channel: 'beta', frames: '90', 'no-take': true, takes: 'x' } })
  assert.deepEqual(args, ['--scene', '/s/a.json', '--browser', 'http://127.0.0.1:6349', '--dir', '/d', '--port', '5349', '--served', '--out', '/o', '--realtime', '--no-take', '--channel', 'beta', '--frames', '90'])
})
