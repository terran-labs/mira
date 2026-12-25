import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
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

test('a failed app build adds one line to the release page and never touches its notes', () => {
  const workflow = JSON.parse(execFileSync('ruby', ['-ryaml', '-rjson', '-e', 'puts JSON.generate(YAML.safe_load(STDIN.read))'], {
    input: readFileSync(new URL('../../.github/workflows/android-apk.yml', import.meta.url)), encoding: 'utf8',
  }))
  const { report } = workflow.jobs
  assert.equal(report.needs, 'build')
  assert.equal(report.if, "always() && github.event_name == 'release'")
  const dir = mkdtempSync(join(tmpdir(), 'mira-android-report-'))
  try {
    // Stands in for GitHub: a read prints page.md, a PATCH replaces it and leaves a mark.
    writeFileSync(join(dir, 'gh'), '#!/bin/sh\ncase "$*" in *PATCH*) cp after.md page.md; touch edited ;; *) cat page.md ;; esac\n', { mode: 0o755 })
    const page = join(dir, 'page.md'), notes = '## Mira\n\nNotes with $signs, `ticks` and a \\ slash.\n'
    writeFileSync(page, notes)
    const run = (RESULT) => {
      rmSync(join(dir, 'edited'), { force: true })
      execFileSync('bash', ['-e', '-c', report.steps[0].run], {
        env: { PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir, RELEASE: 'release', RUN: 'https://example.test/run', RESULT },
      })
      return readFileSync(page, 'utf8')
    }
    assert.equal(run('success'), notes)
    assert.ok(!existsSync(join(dir, 'edited')), 'a good build leaves the page alone')
    for (const result of ['failure', 'cancelled']) {
      const text = run(result)
      assert.ok(text.startsWith(notes))
      assert.equal(text.split('https://example.test/run').length, 2, 'one line, however often it fails')
    }
    assert.equal(run('success').trimEnd(), notes.trimEnd())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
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
    'copyImage',
    'ClipData.newUri',
    'MediaStore.VOLUME_EXTERNAL_PRIMARY',
    'MediaStore.Images.Media.getContentUri(volume)',
    'MediaStore.Downloads.getContentUri(volume)',
    'selector = Intent(Intent.ACTION_VIEW',
  ]) {
    assert.ok(mainActivity.includes(required), `MainActivity.kt missing ${required}`)
  }
  assert.doesNotMatch(mainActivity, /\bimport androidx\./)
  assert.doesNotMatch(mainActivity, /@JavascriptInterface\s+fun\s+(?:openExternal|saveImage|copyImage)\b/)
  const manifest = readFileSync(new URL('./app/src/main/AndroidManifest.xml', import.meta.url), 'utf8')
  assert.match(manifest, /ShotClipboardProvider[^>]+android:exported="false"[^>]+android:grantUriPermissions="true"/)
})

test('MainActivity uses singleTask launch mode, caches finite thermalHeadroom, and exposes setFrameRate', () => {
  const manifest = readFileSync(new URL('./app/src/main/AndroidManifest.xml', import.meta.url), 'utf8')
  assert.match(manifest, /<activity[^>]+android:name="cc\.mira\.app\.MainActivity"[^>]+android:launchMode="singleTask"/)
  const mainActivity = readFileSync(new URL('./app/src/main/java/cc/mira/app/MainActivity.kt', import.meta.url), 'utf8')
  for (const required of [
    'override fun onNewIntent(intent: Intent)',
    'setIntent(intent)',
    'THERMAL_HEADROOM_CACHE_MS = 11_000L',
    'cachedThermalHeadroom',
    'value.isFinite()',
    '@JavascriptInterface fun setFrameRate(hz: Float)',
    'applyRequestedFrameRate',
    'preferredRefreshRate',
    'setRequestedFrameRate',
    'setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)',
    '@JavascriptInterface fun setGameState(isLoading: Boolean, mode: Int)',
    'GameState(isLoading, clamped)',
    'uiFrameHints',
    'gameStateHints',
    'removeCallbacks(displayLog)',
  ]) {
    assert.ok(mainActivity.includes(required), `MainActivity.kt missing ${required}`)
  }
})

test('the top-level report bridge uses the transferred port and resolves each native result once', async () => {
  const script = readFileSync(new URL('./app/src/main/res/raw/report_bridge.js', import.meta.url), 'utf8')
  const listeners = new Map()
  const window = {
    MiraNative: { thermalStatus: () => 1 },
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: name => listeners.delete(name),
    dispatchEvent: event => listeners.get(event.type)?.(event),
  }
  const origin = 'https://beta.mira.cc'
  const connect = runInNewContext(script, { window, location: { origin }, Event })
  assert.equal(connect(origin, 'document'), false)
  window.top = window
  assert.equal(connect('https://mira.cc', 'document'), false)
  assert.equal(connect(origin, 'document'), true)
  const sent = [], port = { postMessage: message => sent.push(message), close() {} }
  listeners.get('message')({ data: 'other document', ports: [port], source: null })
  assert.equal(window.MiraNative.saveImage, undefined)
  assert.equal(window.MiraNative.copyImage, undefined)
  assert.equal(window.MiraNativeCapture, undefined)
  let ready = false
  listeners.set('mira-native-images-ready', () => { ready = true })
  listeners.get('message')({ data: 'document', ports: [port], source: null })
  assert.equal(ready, true)
  const save = window.MiraNative.saveImage('png', 'picture.png')
  const open = window.MiraNative.openExternal('https://github.com')
  const copy = window.MiraNativeCapture.copyImage('png')
  assert.deepEqual(sent, ['saveImage\n[1,"png","picture.png"]', 'openExternal\n[2,"https://github.com"]', 'copyImage\n[3,"png"]'])
  port.onmessage({ data: '[2,false]' })
  port.onmessage({ data: '[1,true]' })
  port.onmessage({ data: '[3,true]' })
  assert.deepEqual(await Promise.all([save, open, copy]), [true, false, true])
  assert.equal(window.MiraNative.thermalStatus(), 1)
  const pending = window.MiraNative.openExternal('https://github.com')
  listeners.get('pagehide')()
  assert.equal(await pending, false)
})

test('release player apps stay HTTPS-only and fixed-host while debug builds allow loopback cleartext only', () => {
  const mainManifest = readFileSync(new URL('./app/src/main/AndroidManifest.xml', import.meta.url), 'utf8')
  assert.match(mainManifest, /android:usesCleartextTraffic="false"/)
  assert.doesNotMatch(mainManifest, /android:networkSecurityConfig=/)
  const mainActivity = readFileSync(new URL('./app/src/main/java/cc/mira/app/MainActivity.kt', import.meta.url), 'utf8')
  assert.ok(mainActivity.includes('WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)'))
  assert.ok(mainActivity.includes('web.loadUrl("https://${BuildConfig.HOST}/")'))
  const debugManifest = readFileSync(new URL('./app/src/debug/AndroidManifest.xml', import.meta.url), 'utf8')
  assert.match(debugManifest, /android:networkSecurityConfig="@xml\/network_security_config"/)
  const netConfig = readFileSync(new URL('./app/src/debug/res/xml/network_security_config.xml', import.meta.url), 'utf8')
  assert.match(netConfig, /<base-config\s+cleartextTrafficPermitted="false"\s*\/>/)
  assert.match(netConfig, /<domain-config\s+cleartextTrafficPermitted="true">/)
  assert.match(netConfig, /<domain\s+includeSubdomains="false">localhost<\/domain>/)
  assert.match(netConfig, /<domain\s+includeSubdomains="false">127\.0\.0\.1<\/domain>/)
})

test('optional bundled beta benchmark build packages assets only when miraBundled is enabled (#634)', () => {
  const gradle = readFileSync(new URL('./app/build.gradle.kts', import.meta.url), 'utf8')
  assert.ok(gradle.includes('val miraBundled = providers.gradleProperty("miraBundled").orNull == "true"'))
  assert.ok(gradle.includes('buildConfigField("boolean", "BUNDLED", miraBundled.toString())'))
  assert.ok(gradle.includes('if (miraBundled) listOf("src/main/assets") else emptyList()'))

  const mainActivity = readFileSync(new URL('./app/src/main/java/cc/mira/app/MainActivity.kt', import.meta.url), 'utf8')
  assert.doesNotMatch(mainActivity, /\bimport androidx\./)
  for (const required of [
    'override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse?',
    'BuildConfig.BUNDLED',
    'openBundledAsset(request.url)',
    '"wasm" to "application/wasm"',
    'it == ".."',
    'assets.open(assetPath)',
  ]) {
    assert.ok(mainActivity.includes(required), `MainActivity.kt missing ${required}`)
  }

  const buildSh = readFileSync(new URL('./build.sh', import.meta.url), 'utf8')
  assert.ok(buildSh.includes('--bundled'))
  assert.ok(buildSh.includes('-PmiraBundled=true'))
  assert.ok(buildSh.includes("find \"$assets_dir\" -name '*.map' -delete"))
  // That the web build leaves the app again, also after a failure or Ctrl-C: tools/script-exit.test.mjs.
})
