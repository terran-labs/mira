// The fault (#1187): on an unset variable the shell on macOS stops a `set -eu` script but hands its exit
// trap 0, so a build or an upload that died halfway reported success. The two Apple scripts did so on
// every run without a version. The real scripts run here in a scratch folder with stand-ins for the
// tools they start: nothing is built, signed or uploaded.
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const REPO = new URL('../', import.meta.url).pathname
const dmg = 'native/apple/scripts/build-macos-dmg.sh'
const upload = 'native/apple/scripts/upload-appstore.sh'
const android = 'tools/android-webview/build.sh'
const key = 'tools/android-webview/make-signing-key.sh'
const nexus = 'tools/nexus/nexus-build.sh'
const assets = 'tools/android-webview/app/src/main/assets'

/** Runs a script from a scratch copy of its place in the repository. `stop` adds an unset variable after its trap. */
function run(script, args, { stop = false, env = {}, tools = {}, files = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-script-exit-'))
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
    chmodSync(join(dir, path), 0o755)
  }
  try {
    let source = readFileSync(join(REPO, script), 'utf8')
    if (stop) {
      const at = [...source.matchAll(/^ *trap .*\bEXIT\b.*\n/gm)]
      assert.equal(at.length, 1, `${script} sets its exit trap once: update this test if that changed`)
      const after = at[0].index + at[0][0].length
      source = `${source.slice(0, after)}: "$NEVER_SET"\n${source.slice(after)}`
    }
    put(script, source)
    mkdirSync(join(dir, 'tmp'))
    for (const [name, text] of Object.entries(tools)) put(`bin/${name}`, `#!/bin/sh\necho "${name} $*" >> "$SCRATCH/called"\n${text}\n`)
    for (const [path, text] of Object.entries(files)) put(path, text)
    if (script === android) {
      mkdirSync(join(dir, 'tools/lib'), { recursive: true })
      copyFileSync(join(REPO, 'tools/android-webview/version.mjs'), join(dir, 'tools/android-webview/version.mjs'))
      copyFileSync(join(REPO, 'tools/lib/release-version.mjs'), join(dir, 'tools/lib/release-version.mjs'))
    }
    const shell = readFileSync(join(REPO, script), 'utf8').startsWith('#!/bin/bash') ? '/bin/bash' : '/bin/sh'
    const result = spawnSync(shell, [join(dir, script), ...args.map(a => a.replace('SCRATCH', dir))], {
      cwd: dir, encoding: 'utf8', timeout: 120_000,
      env: { PATH: `${join(dir, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`, HOME: dir, SCRATCH: dir, TMPDIR: join(dir, 'tmp'), ...env },
    })
    const called = existsSync(join(dir, 'called')) ? readFileSync(join(dir, 'called'), 'utf8') : ''
    return { ...result, called, left: readdirSync(dir, { recursive: true }) }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

const appleTools = {
  // The one on macOS ignores TMPDIR, and this test has to see whether the folder is removed.
  mktemp: 'mkdir "$SCRATCH/work" && echo "$SCRATCH/work"',
  xcodebuild: '', codesign: '', ditto: '', plutil: '',
  hdiutil: 'for last; do :; done; : > "$last"',
}
const cases = {
  [dmg]: { args: ['Mira'], tools: appleTools },
  [upload]: { args: ['Mira Beta', 'iOS'], tools: appleTools, env: { APPLE_TEAM_ID: 't', ASC_KEY_PATH: 'k', ASC_KEY_ID: 'i', ASC_ISSUER_ID: 'u' } },
  [android]: {
    args: ['--bundled', 'v26.12.1301'],
    tools: { npx: '' },
    files: { [`${assets}/index.html`]: '', 'tools/android-webview/gradlew': '#!/bin/sh\nmkdir -p app/build/outputs/apk/beta/debug\n: > app/build/outputs/apk/beta/debug/app-beta-debug.apk\n' },
  },
  [key]: { args: ['SCRATCH/tmp/key'] },
  [nexus]: {
    args: ['abc'],
    env: { NEXUS_INNER: '1' },
    tools: { git: 'echo 0123456789abcdef', npm: 'mkdir dist' },
    files: {
      'mira-runner/nexus-lib.sh': 'NEXUS_LOGS="$TMPDIR/mira-logs"\ndrop_tree() { : > "$HOME/dropped"; echo could not remove; }\nmake_tree() { cd "$HOME/tree"; }\nlimit() { shift; "$@"; }\n',
      'tmp/mira-logs/x': '', 'mira-builds/x': '', 'tree/node_modules/x': '', 'tree/server/x': '', 'tree/shared/x': '', 'tree/src/x': '',
      'tree/wrangler.toml': '', 'tree/wrangler.staging.toml': '', 'tree/package.json': '', 'tree/tsconfig.json': '',
    },
  },
}

for (const [script, setup] of Object.entries(cases)) {
  test(`${script} never ends 0 when it stops halfway, and still tidies up`, () => {
    const out = run(script, setup.args, { ...setup, stop: true })
    assert.match(out.stderr, /NEVER_SET/, 'it stopped where this test stops it')
    assert.notEqual(out.status, 0, out.stderr)
    assert.doesNotMatch(out.called, /^(npm|npx|xcodebuild) /m, 'it did not go on')
    if (script === dmg || script === upload) {
      assert.match(out.called, /^mktemp /m)
      assert.ok(!out.left.includes('work'), 'its working folder is gone')
    }
    if (script === android) assert.ok(!out.left.includes(assets), 'the web build is out of the app')
    if (script === nexus) assert.ok(out.left.includes('dropped'), 'its checkout is given back')
    if (script === key) {
      assert.match(out.stderr, /No key was kept/)
      assert.deepEqual(out.left.filter(path => path.startsWith('tmp/key/')), [], 'nothing is left in the key folder')
    }
  })
}

// The other side: a script whose last line is not marked would report every good run as a failure.
// make-signing-key.sh is not run to its end here: that would make a key.
test('the Apple scripts work without a version, and end 0', () => {
  const image = run(dmg, cases[dmg].args, cases[dmg])
  assert.equal(image.status, 0, image.stderr)
  assert.match(image.called, /^xcodebuild .*ENABLE_HARDENED_RUNTIME=YES build$/m)
  assert.match(image.stdout, /Mira\.dmg\n$/)
  const sent = run(upload, cases[upload].args, cases[upload])
  assert.equal(sent.status, 0, sent.stderr)
  assert.match(sent.called, /^xcodebuild .*CODE_SIGN_STYLE=Automatic -allowProvisioningUpdates .* archive$/m)
  assert.match(sent.called, /^xcodebuild -exportArchive /m)
})

test('a version still reaches both Apple builds', () => {
  const image = run(dmg, ['Mira', 'v26.12.1301'], cases[dmg])
  assert.equal(image.status, 0, image.stderr)
  assert.match(image.called, /^xcodebuild .* MARKETING_VERSION=26\.12\.1301 build$/m)
  const sent = run(upload, ['Mira', 'macOS', 'v26.12.1301'], cases[upload])
  assert.equal(sent.status, 0, sent.stderr)
  assert.match(sent.called, /^xcodebuild .* MARKETING_VERSION=26\.12\.1301 .* archive$/m)
})

test('a signed Mac download without its notarization key is a failure', () => {
  const out = run(dmg, ['Mira', 'v26.12.1301'], { ...cases[dmg], env: { DEVELOPER_ID_APPLICATION: 'someone' } })
  assert.notEqual(out.status, 0)
  assert.match(out.stderr, /Set the notarization API key path/)
  assert.doesNotMatch(out.called, /^xcodebuild /m, 'nothing was built')
})

test('a bundled Android build that is interrupted stops, and takes the web build out of the app', () => {
  // The fault: its trap cleared the files on Ctrl-C and then went on, to an APK without its game and exit 0.
  const gradlew = 'tools/android-webview/gradlew'
  const { files } = cases[android]
  const out = run(android, cases[android].args, { ...cases[android], files: { ...files, [gradlew]: `${files[gradlew]}kill -TERM $PPID\n` } })
  assert.equal(out.status, 143, out.stderr)
  assert.ok(!out.left.includes(assets))
  assert.doesNotMatch(out.stdout, /^APK: /m)
})

test('the bundled Android build and the Nexus build end 0 when they finish', () => {
  for (const script of [android, nexus]) {
    const out = run(script, cases[script].args, cases[script])
    assert.equal(out.status, 0, `${script}: ${out.stderr}`)
    if (script === nexus) {
      assert.ok(out.left.includes('tmp/mira-logs/build-012345678.log'))
      assert.match(out.stdout, /mira-builds\/012345678\n$/, 'the folder is the last line, as its callers read it')
      assert.ok(out.left.includes('mira-builds/012345678/dist/.assetsignore'), 'source maps stay out of the upload, as in a release')
    }
  }
})
