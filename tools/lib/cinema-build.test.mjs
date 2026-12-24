import { test } from 'node:test'
import assert from 'node:assert/strict'
import { latestBetaLedgerRef, shippedVersion, stampFrame, stampText } from './cinema-build.mjs'

test('latestBetaLedgerRef selects the highest numeric origin/release/beta-* ledger ref (#619)', () => {
  assert.equal(
    latestBetaLedgerRef([
      'origin/release/beta-3499',
      'origin/release/beta-3513',
      'origin/release/beta-3500',
      'origin/release/beta-3513-ledger',
      'origin/release/beta-ten-20261213',
    ]),
    'origin/release/beta-3513',
  )
  assert.equal(latestBetaLedgerRef(['origin/main', 'HEAD']), null)
})

// Bugs caught: a film credited to the wrong version (an older or unrelated release, or a release
// the filmed code does not contain), and a draft whose corner stamp is unreadable or spills off the frame.

test('a film is credited to the newest shipped version its commit contains', () => {
  const betas = { name: 'betas.tsv', text: '# header\nv26.12.932\tm\taaaaaaa\tx\nv26.12.1009\tm\tbbbbbbb\tx\nv26.12.1011\tm\tccccccc\tx\n' }
  const history = { name: 'history.tsv', text: '# h\nv26.12.923\tm\tddddddd\tx\tproduction\n' }
  const contains = new Set(['aaaaaaa', 'bbbbbbb', 'ddddddd'])
  assert.deepEqual(shippedVersion([betas, history], (c) => contains.has(c)), { version: 'v26.12.1009', commit: 'bbbbbbb', ledger: 'betas.tsv' })
  contains.add('ccccccc')
  assert.equal(shippedVersion([history, betas], (c) => contains.has(c)).version, 'v26.12.1011')
  assert.equal(shippedVersion([betas], () => false), null)
})

test('a draft wears its build legibly inside the frame', () => {
  const text = stampText({ version: 'v26.12.1011', overlay: true, commit: '1234567890abcdef', channel: 'beta' })
  assert.equal(text, 'V26.12.1011+ 123456789 BETA')
  for (const [w, h] of [[1920, 1080], [1080, 1920], [128, 128]]) {
    const frame = Buffer.alloc(w * h * 3, 128)
    stampFrame(frame, w, h, text)
    let white = 0, dark = 0
    for (let i = 0; i < frame.length; i += 3) { if (frame[i] === 235) white++; else if (frame[i] === 32) dark++ }
    assert.ok(white > 0 && dark > white, `${w}x${h}: glyphs on a darkened plate`)
    assert.equal(frame.length, w * h * 3)
  }
})
