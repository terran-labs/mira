import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { androidVersion } from './version.mjs'

test('calendar versions preserve Android upgrade order through rollovers', () => {
  const versions = ['v26.12.426', '26.12.499', '26.12.500', '26.12.3199', '27.1.100', '99.12.3199']
  const codes = versions.map(v => androidVersion(v).code)
  assert.deepEqual(androidVersion(versions[0]), { name: '26.12.426', code: 26120426 })
  assert.ok(codes.every((n, i) => n <= 2100000000 && (!i || n > codes[i - 1])))
  assert.throws(() => androidVersion('26.2.3000'))
})

test('distribution flavors have separate package ids and hosts', () => {
  const gradle = readFileSync(new URL('./app/build.gradle.kts', import.meta.url), 'utf8')
  for (const [flavor, id, host] of [['prod','cc.mira.app','mira.cc'], ['beta','cc.mira.beta','beta.mira.cc']]) {
    const block = gradle.split('create("' + flavor + '") {')[1].split('}')[0]
    assert.ok(block.includes('applicationId = "' + id + '"'))
    assert.ok(block.includes(JSON.stringify('"' + host + '"')))
  }
})

test('release publication and manual runs verify artifacts before upload', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/android-apk.yml', import.meta.url), 'utf8')
  assert.match(workflow, /types: \[published\]/)
  assert.match(workflow, /workflow_dispatch:/)
  assert.match(workflow, /apksigner" verify[\s\S]+actions\/upload-artifact[\s\S]+github.event_name == 'release'[\s\S]+gh release upload/)
})

test('MainActivity supports file pickers, external browser tabs, and MediaStore screenshot saves', () => {
  const mainActivity = readFileSync(new URL('./app/src/main/java/cc/mira/app/MainActivity.kt', import.meta.url), 'utf8')
  for (const required of [
    'setSupportMultipleWindows(true)',
    'onCreateWindow',
    'onShowFileChooser',
    'onActivityResult',
    'openExternal',
    'saveImage',
    'MediaStore.Images.Media.EXTERNAL_CONTENT_URI',
    'selector = Intent(Intent.ACTION_VIEW',
  ]) {
    assert.ok(mainActivity.includes(required), `MainActivity.kt missing ${required}`)
  }
  assert.doesNotMatch(mainActivity, /\bimport androidx\./)
})
