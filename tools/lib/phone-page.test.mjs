import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkProfile, PHONE } from './phone-page.mjs'

/** A page whose game runs this profile; undefined is a game that no longer says. */
const page = (mobile) => ({
  evaluate: async (read) => {
    globalThis.window = { mira: { game: { quality: { governor: { mobile } } } } }
    try { return read() } finally { delete globalThis.window }
  },
})

// The fault: 58 tools called a narrow desktop page "phone", and nothing said so.
test('a take stops when the game does not run the profile its page is labelled with', async () => {
  await checkProfile(page(true), true, 'test')
  await checkProfile(page(false), false, 'test')
  await assert.rejects(checkProfile(page(false), true, 'test'), /its desktop profile on a phone page/)
  await assert.rejects(checkProfile(page(true), false, 'test'), /its mobile profile on a desktop page/)
  await assert.rejects(checkProfile(page(undefined), true, 'test'), /cannot read the profile/)
  await assert.rejects(checkProfile({ evaluate: async () => undefined }, false, 'test'), /cannot read the profile/)
})

test('the phone page carries a phone name, which is what the game goes by', () => {
  assert.match(PHONE.userAgent, /Android.+Mobile/)
  assert.ok(PHONE.isMobile && PHONE.hasTouch)
})
