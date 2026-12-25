import './lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, readlinkSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

// Ends a hang; it judges nothing. One of these takes 0.1 s, and 16 s when the machine stalled (#913).
const timeout = 120_000
const release = readFileSync(new URL('./release.sh', import.meta.url), 'utf8')
const hook = release.slice(release.indexOf('# These artifacts describe'))
for (const failure of ['draft', 'tag']) {
  test(`a failed ${failure} preserves successful deployment status`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'mira-release-hook-'))
    try {
      mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'release-notes'))
      writeFileSync(join(dir, 'bin/node'), '#!/bin/sh\necho "$*" >> "$CALLS"\ncase "$*" in *" draft "*) [ "$FAILURE" != draft ];; *showcase*) [ "$FAILURE" != capture ];; esac\n', { mode: 0o755 })
      writeFileSync(join(dir, 'bin/git'), '#!/bin/sh\n[ "$FAILURE" != tag ]\n', { mode: 0o755 })
      const calls = join(dir, 'calls')
      const result = spawnSync('/bin/sh', ['-eu', '-c', hook], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH, FAILURE: failure, CALLS: calls, CALVER: 'v26.11.1500', MILESTONE: 'test', COMMIT: '1234567', WHEN: 'test time', N: '3', PREV: 'release-2', DEST: dir, LOG: join(dir, 'log'),
        // Never start the real GitHub check from a test (release.sh no longer does; belt and braces).
        MIRA_SKIP_VANTAGE: '1' } })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /Warning: release is live/)
      // The showcase is its own step after the release: printed, never run or published here.
      assert.match(result.stdout, /Next, when no release is running: .*showcase\.mjs --version v26\.11\.1500 --publish/)
      const ran = existsSync(calls) ? readFileSync(calls, 'utf8') : ''
      assert.doesNotMatch(ran, /showcase\.mjs/)
      assert.doesNotMatch(ran, /publish/)
      // The hosted check runs after main and the tags are pushed (tools/vantage.sh), never here.
      assert.doesNotMatch(result.stdout, /VANTAGE/)
      assert.match(result.stdout, /After pushing main and the tags: tools\/vantage\.sh v26\.11\.1500/)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
}

// The release is accepted and recorded before these steps; an archive that failed earlier
// (ARCHIVE_FAILED, set in the Record step) still lets every one of them run, then ends the
// release in failure so it cannot pass unnoticed.
test('a failed archive runs every later step, then ends the release with exit 1', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-release-hook-'))
  try {
    mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'release-notes'))
    writeFileSync(join(dir, 'bin/node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    writeFileSync(join(dir, 'bin/git'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const result = spawnSync('/bin/sh', ['-eu', '-c', hook], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH, ARCHIVE_FAILED: '1', CALVER: 'v26.11.1500', MILESTONE: 'test', COMMIT: '1234567', WHEN: 'test time', N: '3', PREV: 'release-2', DEST: dir, LOG: join(dir, 'log'), MIRA_SKIP_VANTAGE: '1' } })
    assert.equal(result.status, 1)
    assert.match(result.stdout, /After pushing main and the tags: tools\/vantage\.sh/, 'the steps after the archive still ran')
    assert.match(result.stderr, /release-3 is live but v26\.11\.1500 is NOT stored in R2/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

const rollback = readFileSync(new URL('./rollback.sh', import.meta.url), 'utf8')
// Preserve the original rollback success/failure cases using the bounded fixture below.
for (const status of [0, 1]) {
  test(`rollback verification preserves smoke exit ${status}`, () => callerFixture(invoke => {
    const result = invoke('rollback', status ? 'fail' : 'success')
    assert.equal(result.status, status, result.stderr)
    if (status) assert.match(result.stderr, /verification failed/)
  }))
}

// The section calls settle(), defined earlier in release.sh: run the real function with it.
const settleFn = release.slice(release.indexOf('settle() {'), release.indexOf('\n', release.indexOf('settle() {')) + 1)
const primaryCheck = settleFn + release.slice(release.indexOf('# --- Primary public acceptance'), release.indexOf('# --- Record'))
for (const failure of ['none', 'assets', 'gameplay']) {
  test(`primary acceptance ${failure} failure cannot record a release`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'mira-primary-check-'))
    try {
      mkdirSync(join(dir, 'bin')); mkdirSync(join(dir, 'tools'))
      writeFileSync(join(dir, 'bin/node'), '#!/bin/sh\n[ "$FAILURE" != assets ]\n', { mode: 0o755 })
      writeFileSync(join(dir, 'bin/sleep'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      // A clock that jumps 10 s a call, so a build that never matches gives up at once.
      writeFileSync(join(dir, 'bin/date'), '#!/bin/sh\nn=$(cat "$CLOCK" 2>/dev/null || echo 0); echo $((n + 10)) > "$CLOCK"; echo $n\n', { mode: 0o755 })
      writeFileSync(join(dir, 'tools/domain.sh'), '#!/bin/sh\n[ "$FAILURE" != gameplay ]\n', { mode: 0o755 })
      const result = spawnSync('/bin/sh', ['-eu', '-c', 'fail() { echo "$*" >&2; exit 1; };\n' + primaryCheck + '\necho RECORDED'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH, FAILURE: failure, DEST: dir, LOG: join(dir, 'log'), CLOCK: join(dir, 'clock'), STUB: '' } })
      assert.equal(result.status, failure === 'none' ? 0 : 1, result.stderr)
      assert.equal(result.stdout.includes('RECORDED'), failure === 'none')
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })

}

test('notes compare with accepted history, not a later failed attempt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-notes-baseline-'))
  try {
    mkdirSync(join(dir, 'release-notes'))
    writeFileSync(join(dir, 'release-notes/history.tsv'), 'v1\taccepted-release\tgood\ttime\tproduction\nv2\tunshipped-milestone\tnew\ttime\tmilestone\n')
    const assignment = release.split('\n').find(line => line.startsWith('PREV='))
    const result = spawnSync('/bin/sh', ['-eu', '-c', assignment + '\nprintf "%s" "$PREV"'], { cwd: dir, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, 'accepted-release')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

// Execute actual caller sections, not a second implementation of their verdict logic.
const domain = readFileSync(new URL('./domain.sh', import.meta.url), 'utf8')
function section(source, start, end) {
  const at = source.indexOf(start)
  assert.ok(at >= 0 && source.indexOf(start, at + 1) < 0, `unique start: ${start}`)
  const until = end === undefined ? source.length : source.indexOf(end, at)
  assert.ok(until > at, `end: ${end}`)
  return source.slice(at, until)
}
for (const mode of ['beta', 'staging']) {
  for (const failure of ['', 'smoke']) {
    test(`${mode} ${failure || 'success'} leaves staging and current on the accepted build`, () => {
      const dir = mkdtempSync(join(tmpdir(), 'mira-staging-rollback-'))
      try {
        const cwd = join(dir, 'repo'), stable = join(dir, 'Syn3h-stable'), dest = join(stable, 'candidate')
        mkdirSync(cwd)
        mkdirSync(join(dest, 'dist'), { recursive: true })
        writeFileSync(join(dest, 'dist/index.html'), '<title>Game</title>')
        mkdirSync(join(cwd, 'tools'))
        writeFileSync(join(cwd, 'tools/heavy.py'), 'import sys\nprint("HOLD", *sys.argv[1:])\n')
        symlinkSync('candidate', join(stable, 'current'))
        const script = [
          'fail() { echo "$*" >&2; exit 1; }; cleanup() { :; }; STUB="$MIRA_RELEASE_STUB"',
          section(release, 'staging_build_id() {', 'PREV_CURRENT='),
          section(release, 'machine() {', '\n\n'),
          section(release, 'DEPLOYED=""\nSTAGING_DEPLOYED=', '# Wait for an HTTP server'),
          section(release, '  # --- Staging ----', '  if [ -n "$PROMOTE" ] || [ -n "${MIRA_DIRECT_RELEASE:-}" ]; then'),
          'exit 99',
        ].join('\n')
        const result = spawnSync('/bin/sh', ['-eu', '-c', script], {
          cwd, encoding: 'utf8', timeout,
          env: { PATH: process.env.PATH, MIRA_RELEASE_SLOT: '1', MIRA_RELEASE_STUB: '1', MIRA_RELEASE_FORCE_FAIL: failure,
            BETA: mode === 'beta' ? '1' : '', STAGE_ONLY: mode === 'staging' ? '1' : '',
            PROMOTE: '', RESUME: '', DEST: dest, ID: 'candidate', PREV_CURRENT: 'previous',
            MILESTONE: 'test', COMMIT: 'test', COMMIT_FULL: 'test', CALVER: 'test', NOTE: 'test' },
        })
        const output = result.stdout + result.stderr
        assert.equal(result.status, failure ? 1 : 0, output)
        // The status alone hid a script that stopped halfway: on an unset variable the shell on macOS
        // ends 0 through the exit trap, and the one on Linux ends 2.
        if (!failure) assert.match(result.stdout, mode === 'beta' ? /^Promote only on the owner's approval/m : /^STAGING OK/m, output)
        // Quiet before the deploy: a builder's capture once shared the machine with the smoke (#832).
        assert.match(result.stdout, /HOLD phase quiet[\s\S]*STUB: .*wrangler deploy --config wrangler.staging.toml/)
        if (failure) assert.match(output, /STUB: rollback staging syn3h-staging to stub-staging-version/)
        else assert.doesNotMatch(output, /rollback staging/)
        assert.doesNotMatch(output, /tools\/rollback\.sh|wrangler deploy --tag|returning production/)
        assert.equal(readlinkSync(join(stable, 'current')), failure ? 'previous' : 'candidate')
      } finally { rmSync(dir, { recursive: true, force: true }) }
    })
  }
}

test('a release that stops halfway never ends 0, and one that reaches its end does', () => {
  // The fault (#1103): the shell on macOS ends 0 through an exit trap when a variable is unset, so
  // ship.sh reported rc=0 for a release that had died. Runs release.sh's own exit handler and ends.
  const handler = section(release, 'DEPLOYED=""\nSTAGING_DEPLOYED=', '# Wait for an HTTP server')
  const run = end => spawnSync('/bin/sh', ['-eu', '-c', `cleanup() { :; }\n${handler}\n${end}`], {
    encoding: 'utf8', timeout, env: { PATH: process.env.PATH, MILESTONE: 'm', COMMIT: 'c', ID: 'i', N: '7', CALVER: 'v1' },
  })
  const died = run('echo "$NEVER_SET"\necho WENT ON')
  assert.notEqual(died.status, 0, 'an unset variable')
  assert.match(died.stderr, /NEVER_SET/)
  assert.doesNotMatch(died.stdout, /WENT ON/)
  const early = run('exit 0')
  assert.equal(early.status, 1, 'an exit that is not one of its ends')
  assert.match(early.stderr, /RELEASE DID NOT FINISH/)
  // The beta and staging ends run in the cases above; these are the other two.
  const dry = run('if :; then\n' + section(release, '  echo "DRY RUN OK: ', '# --- Primary public acceptance'))
  assert.equal(dry.status, 0, dry.stderr)
  const last = run(section(release, '# Last, so every other step has run'))
  assert.equal(last.status, 0, last.stderr)
})

test('staging rollback targets the saved Worker version and verifies the public build', () => {
  const script = [
    section(release, 'roll_back_staging() {', 'roll_back() {'),
    'with_cf_token() { printf "%s\\n" "$*"; }',
    'exec 3>&2', // Count attempts even when the caller silences a transient curl error.
    'attempt=1',
    `staging_build_id() {
      echo "probe $1" >&3
      if [ "$attempt" = 3 ]; then echo "transient curl failure" >&2; return 1; fi
      echo previous
    }`,
    'sleep() { attempt=$((attempt + 1)); }',
    'roll_back_staging',
  ].join('\n')
  const result = spawnSync('/bin/sh', ['-eu', '-c', script], {
    encoding: 'utf8', timeout,
    env: { PATH: process.env.PATH, STUB: '', WRANGLER: 'wrangler', DEST: '/frozen', N: '42',
      STAGING_PREV_VERSION: 'saved-version', STAGING_LIVE_ID: 'previous', STAGING_RESTORE_URL: 'https://beta.mira.cc/' },
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.stdout.trim(), 'node wrangler rollback saved-version --config /frozen/wrangler.staging.toml --name syn3h-staging --message Failed staging release 42 --yes')
  // Two matches, one failed request, then five consecutive matches.
  assert.equal(result.stderr.split('\n').filter(line => line === 'probe https://beta.mira.cc/').length, 8)
  assert.doesNotMatch(result.stderr, /transient curl failure/)
  assert.match(result.stderr, /Staging restored/)
})

const smokeSections = {
  normal: section(release, 'SHOT_PARENT="$(mktemp -d /tmp/syn3h-shot-release-normal.', '\n\nif [ -n "$DRY" ]'),
  latency: section(release, '  SHOT_PARENT="$(mktemp -d /tmp/syn3h-shot-release-latency.', '\n  echo\n'),
  domain: section(domain, '  if [ -n "${MIRA_SHORT_CHECK:-}" ]; then', '\n  ;;'),
  rollback: section(rollback, '# Preserve the check'),
}
function callerFixture(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-smoke-callers-'))
  try {
    mkdirSync(join(dir, 'bin'))
    const calls = join(dir, 'calls')
    writeFileSync(calls, '')
    writeFileSync(join(dir, 'bin/mktemp'), `#!/bin/sh
set -eu
if [ "$1" = -d ]; then
  [ "$CASE" != allocation ] || exit 1
  shift
  exec /usr/bin/mktemp -d "$FIXTURE/\${1##*/}"
fi
exec /usr/bin/mktemp "$FIXTURE/\${1##*/}"
`, { mode: 0o755 })
    writeFileSync(join(dir, 'bin/node'), `#!/bin/sh
set -eu
printf '%s\n' "$MIRA_SHOT_EVIDENCE_DIR" >> "$CALLS"
case "$MIRA_SHOT_EVIDENCE_DIR" in "$FIXTURE"/*/evidence) ;; *) exit 91;; esac
[ -d "\${MIRA_SHOT_EVIDENCE_DIR%/*}" ] || exit 92
[ ! -e "$MIRA_SHOT_EVIDENCE_DIR" ] || exit 93
mkdir "$MIRA_SHOT_EVIDENCE_DIR"
case "$CASE" in
  success) echo 'NET SMOKE OK'; exit 0;;
  fail) echo 'FAIL original gameplay'; echo 'NET SMOKE FAILED'; exit 1;;
  incomplete) echo 'NET SMOKE FAILED (incomplete shot evidence)'; exit 1;;
  exit-with-marker) echo 'NET SMOKE OK'; exit 7;;
  zero-no-marker) echo 'FAIL fixture'; exit 0;;
esac
exit 94
`, { mode: 0o755 })
    const invoke = (kind, scenario = 'success', host = 'mira.cc') => {
      // Only relocate the fixed domain log into the fixture; preserve pipeline and checks.
      const body = smokeSections[kind].replaceAll('/tmp/syn3h-domain-check.log', join(dir, 'domain.log'))
      // The callers run the smoke through run_smoke (tools/smoke-run.sh), as the scripts source it.
      const result = spawnSync('/bin/sh', ['-eu', '-c', 'fail() { echo "$*" >&2; exit 1; }; die() { fail "$@"; };\n' + readFileSync(new URL('./smoke-run.sh', import.meta.url), 'utf8') + '\n' + body], {
        cwd: dir, encoding: 'utf8', timeout, maxBuffer: 1024 * 1024,
        env: { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH,
          FIXTURE: dir, CALLS: calls, CASE: scenario, H: host, URL: 'https://example.test/',
          LOG: join(dir, 'same-log'), PROXY_PORT: '12345', MIRA_SHOT_EVIDENCE_DIR: '/must-not-reuse/evidence',
          // The evidence-carrying smoke in the release section is the dry run's path now.
          DRY: '1' },
      })
      assert.equal(result.error, undefined, String(result.error))
      return result
    }
    fn(invoke, () => readFileSync(calls, 'utf8').trim().split('\n').filter(Boolean))
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
for (const kind of Object.keys(smokeSections)) {
  for (const scenario of ['success', 'fail', 'incomplete', 'allocation']) {
    test(`${kind} caller preserves ${scenario} behavior`, () => callerFixture((invoke, calls) => {
      const result = invoke(kind, scenario)
      assert.equal(result.status, scenario === 'success' ? 0 : 1, result.stdout + result.stderr)
      assert.equal(calls().length, scenario === 'allocation' ? 0 : 1)
      if (scenario !== 'success') assert.doesNotMatch(result.stdout, /^NET SMOKE OK/m)
      if (kind === 'rollback' && ['fail', 'incomplete'].includes(scenario))
        assert.match(result.stderr, /verification failed/)
    }))
  }
}
test('repeated same-log calls reserve distinct absent children and override inherited evidence', () => callerFixture((invoke, calls) => {
  for (const kind of Object.keys(smokeSections)) {
    for (let i = 0; i < 2; i++) assert.equal(invoke(kind).status, 0)
  }
  assert.equal(invoke('domain', 'success', 'www.mira.cc').status, 0)
  const paths = calls()
  assert.equal(paths.length, 9)
  assert.equal(new Set(paths).size, 9)
  for (const prefix of ['release-normal', 'release-latency', 'domain-mira.cc', 'rollback'])
    assert.equal(paths.filter(p => p.includes(`/syn3h-shot-${prefix}.`)).length, 2)
  assert.equal(paths.filter(p => p.includes('/syn3h-shot-domain-www.mira.cc.')).length, 1)
}))
test('rollback rejects a nonzero exit even when output contains a success marker', () => callerFixture(invoke => {
  assert.equal(invoke('rollback', 'exit-with-marker').status, 1)
}))
for (const kind of ['normal', 'latency', 'domain']) {
  test(`${kind} requires its marker even when Node exits zero`, () => callerFixture(invoke => {
    assert.equal(invoke(kind, 'zero-no-marker').status, 1)
  }))
}

// The short public check after a production deploy: a crash is a fresh rerun, at most twice.
for (const [name, codes, status] of [['passes', [0], 0], ['fails at once', [1, 0], 1], ['reruns after a crash', [3, 0], 0], ['gives up after three crashes', [3, 3, 3, 0], 1]]) {
  test(`run_public_check ${name}`, () => {
    const dir = mkdtempSync(join(tmpdir(), 'mira-public-check-'))
    try {
      mkdirSync(join(dir, 'bin'))
      writeFileSync(join(dir, 'codes'), codes.join('\n') + '\n')
      writeFileSync(join(dir, 'bin/node'), '#!/bin/sh\nc=$(head -1 "$CODES"); tail -n +2 "$CODES" > "$CODES.next"; mv "$CODES.next" "$CODES"\n[ "$c" = 0 ] && echo "PUBLIC CHECK OK" || echo "PUBLIC CHECK FAILED"\nexit "$c"\n', { mode: 0o755 })
      const result = spawnSync('/bin/sh', ['-eu', '-c', readFileSync(new URL('./smoke-run.sh', import.meta.url), 'utf8') + '\nrun_public_check https://example.test/ "$LOG"'], { cwd: dir, encoding: 'utf8', env: { ...process.env, PATH: join(dir, 'bin') + ':' + process.env.PATH, CODES: join(dir, 'codes'), LOG: join(dir, 'log') } })
      assert.equal(result.status, status, result.stdout + result.stderr)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
}


// The hosted check step, run as tools/vantage.sh defines it, against a stand-in gh whose successive
// answers to `run view` are listed in VIEWS (one "status conclusion" line each; the last repeats).
function vantageRun(views, wait = '1') {
  const source = readFileSync(join(process.cwd(), 'tools', 'vantage.sh'), 'utf8')
  const start = source.indexOf('vantage() {'), end = source.indexOf('\n}\n', start)
  assert.ok(start >= 0 && end > start, 'tools/vantage.sh defines vantage()')
  const dir = mkdtempSync(join(tmpdir(), 'mira-vantage-'))
  try {
    writeFileSync(join(dir, 'views'), views.join('\n') + '\n')
    writeFileSync(join(dir, 'gh'), `#!/bin/sh
case "$1 $2" in
  "workflow run") exit 0 ;;
  "run list") echo 4242 ;;
  "run view") v=$(head -1 "${dir}/views"); [ "$(wc -l < "${dir}/views")" -gt 1 ] && tail -n +2 "${dir}/views" > "${dir}/v2" && mv "${dir}/v2" "${dir}/views"; echo "$v" ;;
esac
`, { mode: 0o755 })
    // A clock that moves 5 s a call, and a sleep that does not, so a deadline passes at once.
    writeFileSync(join(dir, 'date'), `#!/bin/sh\ncase "$1" in -u) /bin/date "$@" ;; *) n=$(cat "${dir}/clock" 2>/dev/null || echo 1000); echo $((n + 5)) > "${dir}/clock"; echo $n ;; esac\n`, { mode: 0o755 })
    const script = `${source.slice(start, end + 2)}\nsleep() { :; }\nLOG="${dir}/log"; CALVER=v0.0.0; vantage`
    const started = Date.now()
    const result = spawnSync('/bin/sh', ['-c', script], { encoding: 'utf8', timeout, env: { PATH: `${dir}:${process.env.PATH}`, MIRA_VANTAGE_WAIT: wait } })
    assert.equal(result.status, 0, result.stderr)
    assert.ok(Date.now() - started < 15000, 'the step returned promptly')
    return result.stdout
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

test('the hosted check step cannot hold an accepted release open', () => {
  // 18 Nov 2026: a hosted run stuck "in progress" and `gh run watch` waited 36 minutes.
  assert.match(vantageRun(['in_progress ']), /VANTAGE: GitHub public check of v0\.0\.0 still running \(in_progress\) after 1 s, not waited for; no result yet: https:\/\/github\.com\/.*\/runs\/4242/)
})

test('the hosted check reports a result only once GitHub gives one, never a blank', () => {
  // release-91: GitHub said "completed" a moment before its conclusion, and the step printed
  // an empty result. Now it waits for the conclusion itself.
  assert.match(vantageRun(['in_progress ', 'completed ', 'completed success'], '60'), /from a hosted machine: success https:\/\/github\.com\/.*\/runs\/4242/)
  assert.match(vantageRun(['completed failure'], '60'), /from a hosted machine: failure /)
  // A conclusion that never comes is said plainly, not printed as an empty result.
  const never = vantageRun(['completed '])
  assert.match(never, /completed but GitHub reported no result within 1 s; no result yet:/)
  assert.doesNotMatch(never, /from a hosted machine:/)
})

test("the hosted check checks out the release's own checker, and never fails a release", () => {
  // Started from release.sh before main was pushed, GitHub ran the previous release's checker
  // against the new page (docs/NAMES.md). The version tag is passed as the workflow's ref.
  const dir = mkdtempSync(join(tmpdir(), 'mira-vantage-ref-'))
  try {
    writeFileSync(join(dir, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${dir}/calls"\ncase "$1 $2" in "workflow run") exit 0 ;; "run list") echo 7 ;; "run view") echo "completed success" ;; esac\n`, { mode: 0o755 })
    const run = (...args) => spawnSync('/bin/sh', [join(process.cwd(), 'tools', 'vantage.sh'), ...args], { encoding: 'utf8', timeout, env: { PATH: `${dir}:${process.env.PATH}`, HOME: dir, MIRA_VANTAGE_WAIT: '1' } })
    const ok = run('v26.11.2300')
    assert.equal(ok.status, 0, ok.stderr)
    assert.match(ok.stdout, /VANTAGE: GitHub public check of v26\.11\.2300 from a hosted machine: success/)
    assert.match(readFileSync(join(dir, 'calls'), 'utf8'), /^workflow run public-check\.yml -f version=v26\.11\.2300 -f url=https:\/\/mira\.cc\/ -f ref=v26\.11\.2300$/m)
    const bad = run('26.11.2300')
    assert.equal(bad.status, 2)
    assert.match(bad.stderr, /usage: tools\/vantage\.sh <version tag/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('release freeze surfaces promote-stable failure output instead of masking it through tail', () => {
  const freeze = section(release, 'echo "Freezing $MILESTONE ($COMMIT)..."', 'printf \'*.map\\n\'')
  const dir = mkdtempSync(join(tmpdir(), 'mira-release-freeze-'))
  try {
    mkdirSync(join(dir, 'tools'))
    writeFileSync(join(dir, 'tools/promote-stable.sh'), '#!/bin/sh\necho "build failed before freeze"\necho "}"\nexit 1\n', { mode: 0o755 })
    const result = spawnSync('/bin/sh', ['-eu', '-c', 'fail() { echo "$*" >&2; exit 1; };\n' + freeze + '\necho "DEST=$DEST"'], {
      cwd: dir, encoding: 'utf8', env: { ...process.env, MILESTONE: 'm-test', COMMIT: '12345678', N: '1', NOTE: 'test' },
    })
    assert.equal(result.status, 1)
    assert.match(result.stderr, /build failed before freeze/)
    assert.match(result.stderr, /freeze failed \(promote-stable\.sh exited non-zero\)/)
    assert.doesNotMatch(result.stdout, /DEST=/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('ops/browser-core.json check accepts the shipped core list and rejects missing checks', () => {
  const coreCheck = section(release, 'BROWSER_CORE="$(', '\nif [ -z "$DRY" ] && git rev-parse')
  const run = cwd => spawnSync('/bin/sh', ['-eu', '-c', 'fail() { echo "$*" >&2; exit 1; };\n' + coreCheck], { cwd, encoding: 'utf8' })
  const good = run(process.cwd())
  assert.equal(good.status, 0, good.stderr)
  assert.match(good.stdout, /Core browser checks: 10 \(ops\/browser-core\.json\)/)
  const dir = mkdtempSync(join(tmpdir(), 'mira-core-check-'))
  try {
    mkdirSync(join(dir, 'ops')); mkdirSync(join(dir, 'tests/ui'), { recursive: true })
    writeFileSync(join(dir, 'ops/browser-core.json'), '["missing-check"]\n')
    const bad = run(dir)
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, /ops\/browser-core\.json is missing, invalid, or names a missing browser check/)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
