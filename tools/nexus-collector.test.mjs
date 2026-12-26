// The Nexus result collector (#1063). Each test names the fault it is for.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { run } from './lib/lost-work.mjs'
import { failedChecks, failedFiles, failedTests, mayBeMeant, meantToFail, merge, passedTests, resultLine, rowOf, stateOf, testsNamed, unreachable, whoQueued } from './nexus-collector.mjs'

const T = 1798139594 // 24 December 2026
const at = (s) => new Date((T + s) * 1000).toISOString()
const job = (id, more = {}) => ({ id, type: 'run', name: `${id}-tests`, branch: 'fix/1008-x', issues: ['1008'], commit: 'c'.repeat(40), folder: 'done', added: T, started: T + 5, finished: T + 60, rc: 0, lines: ['NEXUS CAPTURE DONE abc rc=0 wall=5s out=/private/place', 'rc=0'], ...more })

// Bug: `vitest ... | tail` ends 0 with failed tests, so a builder was told its broken change passed.
test('a job that ends 0 with failed tests is failed, and its line says why', () => {
  const lines = ['      Tests  2 failed | 59 passed (61)', 'NEXUS CAPTURE DONE abc rc=0 wall=39s']
  assert.equal(stateOf(job('a'), lines), 'failed')
  assert.match(resultLine(job('a'), lines), /^rc=0, but tests failed; Tests 2 failed \| 59 passed \(61\)/)
  assert.equal(stateOf(job('a'), ['ℹ fail 3']), 'failed')
  // Bug: the line quoted the last of several test runs, which had passed, beside the word failed.
  assert.match(resultLine(job('a'), ['  Tests  1 failed | 17 passed (18)', '  Tests  29 passed (29)']), /Tests 1 failed/)
  assert.equal(stateOf(job('a'), ['      Tests  61 passed (61)', 'ℹ fail 0']), 'passed')
})

// Bug: a frame cost measured on a loaded box, or a job cut off twice, read as a result.
test('a job with no usable result is lost, never passed', () => {
  assert.equal(stateOf(job('a', { unmeasured: true }), []), 'lost')
  assert.equal(stateOf(job('a', { rc: 'unmeasured' }), []), 'lost')
  assert.equal(stateOf(job('a', { rc: 'interrupted' }), []), 'lost')
  assert.equal(stateOf(job('a', { rc: 'time limit' }), []), 'failed')
  assert.equal(stateOf(job('a', { rc: 'replaced' }), []), 'replaced')
  // Bug: a job the queue had skipped, because its branch had moved on, read as a failed test.
  assert.equal(stateOf(job('a', { rc: 'stale' }), ['NEXUS SKIPPED stale a: fix/1008-x has moved on']), 'replaced')
  // Bug: a job its own thread had withdrawn was shown as lost, for that thread to look at.
  assert.equal(stateOf(job('a', { rc: 'dropped' }), ['NEXUS DROPPED a']), 'replaced')
  assert.equal(stateOf(job('a', { rc: 'a word nobody knows yet' }), ['x']), 'lost')
  // Bug: a job whose result file was gone read as passed.
  assert.equal(rowOf(job('a', { lines: [] })).state, 'lost')
})

// Bug: a typecheck error, a browser check that failed or an error outside any test ended 0, and nobody was told.
test('a failure that is not a test is a failure too', () => {
  for (const line of ['server/room.ts(13,74): error TS2300: Duplicate identifier', 'TSC=2', 'tsc exit 1', 'tsc exit code 2', 'typecheck rc: 2', ' Test Files  1 failed | 3 passed (4)', '      Errors  1 error', 'FAIL TimeoutError: locator.click', 'GL ERROR PROBE: FAILED', 'FAILED (failures=1)', '==== 1 failed, 3 passed in 0.2s ====']) assert.equal(stateOf(job('a', { evidence: [[line]] }), ['rc=0']), 'failed', line)
  for (const line of ['TSC=0', 'typecheck=0 errors', '      Tests  9 passed (9)', 'SUMMARY 12 PASSED, 0 FAILED', 'REQUEST FAILED http://127.0.0.1/a.js net::ERR_ABORTED', 'tsc exit code 0', `ok when a run would FAIL`, 'ℹ fail 0']) assert.equal(stateOf(job('a', { evidence: [[line]] }), ['rc=0']), 'passed', line)
  assert.match(resultLine(job('a', { evidence: [['a.ts(1,1): error TS2300: x']] }), ['rc=0']), /^rc=0, but the typecheck failed; a\.ts/)
  assert.deepEqual(rowOf(job('a', { evidence: [['GL ERROR PROBE: FAILED']] })).failedChecks, ['GL ERROR PROBE: FAILED'])
})

// Bug: a result that was read once vanished from the page before anybody acted on it, or a job that was withdrawn stayed waiting for ever.
test('finished jobs stay for 48 hours; waiting and running ones are only those there now', () => {
  const first = merge(null, { now: T + 100, jobs: [job('done1'), job('gone', { folder: 'waiting', rc: undefined, finished: undefined }), job('busy', { folder: 'running', rc: undefined, finished: undefined })] }, at(100))
  const second = merge(first, { now: T + 200, jobs: [job('busy', { finished: T + 150 })] }, at(200))
  assert.deepEqual(second.rows.map((r) => [r.job, r.state]).sort(), [['busy', 'passed'], ['done1', 'passed']])
  assert.deepEqual(merge(second, { now: T, jobs: [] }, at(49 * 3600)).rows, [])
})

// Bug: Nexus was out of reach and an empty list read as "nothing is waiting".
test('when Nexus cannot be read the old rows stay, with their real age', () => {
  const good = merge(null, { now: T, jobs: [job('a')] }, at(0))
  const bad = unreachable(good, 'Nexus could not be read: timed out', at(3600))
  assert.equal(bad.ok, false)
  assert.equal(bad.goodAt, at(0))
  assert.equal(bad.at, at(3600))
  assert.equal(bad.rows.length, 1)
  assert.equal(unreachable(null, 'x', at(0)).goodAt, null)
})

// Bug: a guess at who queued a job sends a result to the wrong thread.
// `accept` sat through the whole wait for a dead Nexus and then only said that a check could not be made (24 December 2026).
test('a Nexus that takes no connection is called unreachable, after the wait that was asked for', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-reach-'))
  try {
    writeFileSync(join(dir, 'ssh'), `#!/bin/sh\necho "$*" > '${join(dir, 'asked')}'\necho 'ssh: connect to host nexus port 22: Operation timed out' >&2\nexit 255\n`, { mode: 0o755 })
    const r = spawnSync(process.execPath, [fileURLToPath(new URL('./nexus-collector.mjs', import.meta.url)), '--wait', '5', '--out', join(dir, 'record.json')], { env: { ...process.env, PATH: dir + delimiter + process.env.PATH }, encoding: 'utf8' })
    assert.deepEqual([r.status, r.stderr.trim()], [1, 'Nexus unreachable: ssh: connect to host nexus port 22: Operation timed out'])
    assert.match(readFileSync(join(dir, 'asked'), 'utf8'), /^-o ConnectTimeout=5 /)
    assert.equal(JSON.parse(readFileSync(join(dir, 'record.json'), 'utf8')).ok, false)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the thread is named only when the queue recorded it', () => {
  assert.equal(rowOf(job('a')).thread, null)
  assert.match(whoQueued(rowOf(job('a'))), /not recorded/)
  assert.equal(whoQueued(rowOf(job('a', { by: '34a95840' }))), 'thread 34a95840')
})

const A = 'tests/world/a.test.ts', B = 'tests/world/b.test.ts'
const ran = (command, ...evidence) => job('a', { args: [command], evidence: [evidence] })
/** What vitest prints at the end of a run, as the reader hands it on. `at` tells one run from another. */
const ends = (at, files, tests = files) => [` Test Files  ${files} @ 12:00:0${at} 1.${at}s`, `      Tests  ${tests} @ 12:00:0${at} 1.${at}s`]

// Bug: a hidden failure was cleared by a later job that never ran the failed file.
test('the files a command names are read as written, and a script is unreadable', () => {
  assert.deepEqual(testsNamed('run', [`npx vitest run ${A} -t "a name; with | signs" --maxWorkers 2 2>&1 | tail -5; npx vitest run goats`]), [A, 'goats'])
  assert.deepEqual(testsNamed('run', ['node --test tools/x.test.mjs']), ['tools/x.test.mjs'])
  assert.deepEqual(testsNamed('run', ['npx vitest run > out.log']), ['*'])
  assert.deepEqual(testsNamed('suite', []), ['*'])
  assert.equal(testsNamed('run', ['bash tools/check.sh']), null)
  assert.deepEqual(testsNamed('run', [`npx tsc --noEmit > $NEXUS_OUT/tsc.txt 2>&1; echo "tsc exit $?"; npx vitest run ${A}`]), ['typecheck', A])
  assert.deepEqual(testsNamed('run', ['npm run typecheck']), ['typecheck'])
})

// Bug: `vitest | tail` had cut two of three failed files from the log, and a pass of the third cleared the job.
test('the failed files are all named, or none is', () => {
  const failed = (...evidence) => { const j = ran('', ...evidence); return [failedTests(j, 'failed'), failedFiles(j, 'failed')] }
  assert.deepEqual(failed(` FAIL  ${B} > x > y`, ` FAIL  ${B} > x > z`, ` FAIL  ${A} > x`, ...ends(1, '2 failed (2)', '3 failed (3)')), [[A, B], 2])
  assert.deepEqual(failed(` FAIL  ${B} > x`, ...ends(1, '3 failed (3)')), [[], 3])
  assert.deepEqual(failed(` FAIL  ${B} > x`, '      Tests  1 failed (1) @ 12:00:01 1s'), [[], null]) // no count of files
  assert.deepEqual(failed(` FAIL  ${B} > x`), [[], null])
  assert.deepEqual(failed(` FAIL  ${B} > x`, ...ends(1, '1 failed (1)'), '      Tests  4 failed (4)'), [[], null]) // a second count: a run of its own, for all we know
  assert.deepEqual(failed(` FAIL  ${B} > x`, ...ends(1, '1 failed (1)'), '      Errors  1 error'), [[], 1])
  assert.deepEqual(failed('ℹ fail 2 @ 9.1', 'test at tools/x.test.mjs:9:1', 'test at tools/x.test.mjs:20:1')[0], ['tools/x.test.mjs'])
  assert.deepEqual(failed('ℹ fail 2 @ 9.1', 'test at tools/x.test.mjs:9:1')[0], [])
  assert.deepEqual(failed(` FAIL  ${B} > x`, ...ends(1, '1 failed (1)'), 'a.ts(1,1): error TS2300: x')[0], [B, 'typecheck'])
  assert.deepEqual(failed(` FAIL  ${B} > x`, ...ends(1, '1 failed (1)'), 'FAIL TimeoutError: x')[0], [])
  // The log had been cut and the job's own file had not: they show one run.
  assert.deepEqual(failedTests(job('a', { evidence: [ends(1, '1 failed (1)').slice(1), [` FAIL  ${B} > x`, ...ends(1, '1 failed (1)')]] }), 'failed'), [B])
})

// Bug: a pass was taken as proof for tests it skipped, for a source it had edited, or for another commit's tests.
test('a job proves only the files that passed whole, on its own commit', () => {
  const ticks = [` \u2713 ${A} (3 tests) 5ms`, ` \u2713 ${B} (9 tests | 8 skipped) 5ms`, ...ends(1, '2 passed (2)')]
  const proves = (command, ...evidence) => passedTests(ran(command, ...evidence), 'passed')
  assert.deepEqual(proves(`npx vitest run ${A} ${B} -t x`, ...ticks), [A])
  assert.deepEqual(proves(`npx vitest run ${A} ${B} | tail -5`, ...ends(1, '2 passed (2)')), [A, B])
  assert.deepEqual(proves(`npx vitest run ${A} ${B} | tail -5`, ...ends(1, '1 passed (1)')), [])
  assert.deepEqual(proves(`npx vitest run ${A}; npx vitest run ${B}`, ...ends(1, '1 passed (1)')), []) // one of the two did not report
  assert.deepEqual(passedTests(job('a', { type: 'suite' }), 'passed'), ['*'])
  // Bug: a run of all tests cleared a typecheck failure, which only the suite repeats.
  assert.deepEqual(proves('npx vitest run', ` \u2713 ${A} (3 tests) 5ms`, ...ends(1, '900 passed (900)')), [A])
  for (const first of ["sed -i '' s/a/b/ src/x.ts", 'git checkout abc -- src/x.ts', 'git show abc:src/x.ts > src/x.ts', 'bash tools/prepare.sh']) assert.deepEqual(proves(`${first}; npx vitest run ${A}`, ...ticks), [], first)
  assert.deepEqual(proves('bash tools/check.sh', ...ticks), [])
  assert.deepEqual(passedTests(ran(`npx vitest run ${A}`, ...ticks), 'failed'), [])
})

// Bug: `tsc | tail` ends 0 whatever tsc found, so a typecheck that failed read as proof that it passed.
test('a typecheck is proved by its own exit code, or by a chain that needs it', () => {
  const proves = (command, ...evidence) => passedTests(ran(command, ...evidence), 'passed')
  assert.deepEqual(proves('npx tsc --noEmit > $NEXUS_OUT/tsc.txt 2>&1; echo TSC=$? >> $NEXUS_OUT/tsc.txt', 'TSC=0'), ['typecheck'])
  assert.deepEqual(proves('npm run typecheck && npx vitest run goats'), ['typecheck'])
  assert.deepEqual(proves('npx tsc --noEmit'), ['typecheck'])
  assert.deepEqual(proves('npx tsc --noEmit; echo done'), [])
  assert.deepEqual(proves('npx tsc --noEmit 2>&1 | tail -3; echo TSC=$?', 'TSC=0'), [])
})

// Bug: a real failure hid behind a proof in the same job, or behind words like "old code" in a name.
test('only the job\'s own mark excuses a failure, and only the run it stands behind', () => {
  const proof = `npx vitest run ${A}; echo WANT_FAIL=$?`, both = `npx vitest run ${B}; ${proof}`
  const meant = (command, ...evidence) => meantToFail(ran(command, ...evidence), 'failed')
  const one = (at) => [` FAIL  ${A} > x`, ...ends(at, '1 failed (1)')]
  assert.equal(meant(proof, ...one(1), 'WANT_FAIL=1'), 'WANT_FAIL=1')
  assert.equal(meant(`git checkout abc -- src; npx vitest run ${A} 2>&1; echo PROOF_VIEW_WANT_FAIL=$?`, ...one(1), 'PROOF_VIEW_WANT_FAIL=1'), 'PROOF_VIEW_WANT_FAIL=1')
  assert.equal(meant(both, ...ends(1, '1 passed (1)'), ...one(2), 'WANT_FAIL=1'), 'WANT_FAIL=1')
  assert.equal(meant(both, ...one(1), ...one(2), 'WANT_FAIL=1'), null) // a real failure and a proof that print the same count
  assert.equal(meant(both, ...one(1), 'WANT_FAIL=1'), null) // the proof ended before it could report, and the mark stands behind the other run
  assert.equal(meant(`npx vitest run ${B}; npx vitest run ${A} > /dev/null; echo WANT_FAIL=$?`, ...one(1), ...ends(2, '1 passed (1)'), ...one(3), 'WANT_FAIL=1'), null)
  assert.equal(meant(proof, ...one(1), 'WANT_FAIL=1', 'a.ts(1,1): error TS2300: x'), null)
  assert.equal(meant(proof, ...one(1), 'WANT_FAIL=1', 'FAIL TimeoutError: x'), null)
  assert.equal(meant(proof, ...one(1), 'WANT_FAIL=1', '      Tests  1 failed (1)'), null) // a count without its time may be another run
  assert.equal(meantToFail(job('a', { args: [proof], evidence: [[...one(1), 'WANT_FAIL=1'], one(2)] }), 'failed'), null) // and so may one in the job's own file
  for (const words of ['echo "== without the fix"', 'git checkout abc -- src', 'echo WANT_FAIL', '# WANT_FAIL=$?']) assert.equal(meant(`${words}; npx vitest run ${A}`, ...one(1)), null, words)
  assert.equal(meantToFail({ ...ran(`npx vitest run ${A}`, ...one(1)), name: 'old-code-unfixed' }, 'failed'), null)
  // Bug: a run that the command does not show failed, the proof found no test and printed no count, and its mark excused the other.
  for (const hidden of ['npm test', 'for f in a b; do npx vitest run $f; done', 'ls tests | xargs npx vitest run', 'bash tools/check.sh', 'A=$(npm test)', 'echo "$(npm test)"', 'echo `npm test`', 'nice npx vitest run x', 'npx vitest --run']) assert.equal(meant(`${hidden}; ${proof}`, ...one(1), 'WANT_FAIL=1'), null, hidden)
  assert.equal(meant(`sed -i.bak 's/a || b/(c)/' src/x.ts; echo EDITED=$(diff src/x.ts.bak src/x.ts | grep -c '^>') && ${proof}; A=$?; exit 0`, ...one(1), 'WANT_FAIL=1'), 'WANT_FAIL=1')
})

test('words that sound like a wanted failure are quoted for a person', () => {
  const sounds = (command, ...evidence) => mayBeMeant(ran(command, ...evidence), 'failed')
  assert.match(sounds(`npx vitest run ${A}; echo "== without the fix"`), /without the fix/)
  assert.match(sounds('git show HEAD~1:src/x.ts > src/x.ts'), /^git show/)
  assert.equal(sounds(`npx vitest run ${A}`), null)
  // Bug: a real failure beside a proof was quoted by the proof's heading, so it looked like a proof that only lacked its mark.
  const refused = ran(`echo "== without the fix"; npx vitest run ${A}; echo WANT_FAIL=$?; npx vitest run ${B}`, '== without the fix', ...ends(1, '1 failed (1)'), 'WANT_FAIL=1', ...ends(2, '1 failed (1)'))
  assert.equal(meantToFail(refused, 'failed'), null)
  assert.match(mayBeMeant(refused, 'failed'), /WANT_FAIL/)
  assert.match(sounds('bash tools/check.sh # old code', '== without the fix', 'WANT_FAIL=1'), /WANT_FAIL/)
})

// Bug: seven dry runs of capture scripts stood in the list as failures that no later job could ever clear.
test('a dry run against the discard port is a rehearsal; any other failure in it still counts', () => {
  const refused = 'FAIL Error: page.goto: net::ERR_UNSAFE_PORT at http://127.0.0.1:9/?planet=alpine'
  const row = (port, ...evidence) => rowOf(job('a', { args: ['c542-dry', '--', `node tools/shots-paths.mjs http://127.0.0.1:${port} $NEXUS_OUT/dry`], evidence: [evidence] }))
  const dry = row('9', refused)
  assert.deepEqual([dry.state, dry.meantToFail, dry.failedChecks, dry.passedTests], ['failed', 'rehearsal, aimed at 127.0.0.1:9', [], []])
  for (const port of ['90', '9000']) { // a real server that was down
    const real = row(port, refused.replace(':9/', `:${port}/`))
    assert.deepEqual([real.state, real.meantToFail, real.failedChecks.length], ['failed', null, 1], port)
  }
  const other = 'FAIL Error: the plaza has no floor'
  assert.deepEqual([row('9', refused, other).meantToFail, row('9', refused, other).failedChecks], [null, [other]])
  assert.equal(row('9', refused, ' FAIL  tests/x.test.ts > x', '      Tests  1 failed (1)').meantToFail, null)
  assert.equal(row('9', refused, 'src/a.ts(1,1): error TS2304: no').meantToFail, null)
  assert.equal(rowOf(job('b', { evidence: [[refused]] })).meantToFail, null) // the job itself never said that it aims there
})

// Bug: a record written before a field existed was read as if the field were empty.
test('every row carries the fields the ledger clears a failure by, and the record says which it has', () => {
  const record = merge(null, { now: T, jobs: [job('a'), job('w', { folder: 'waiting', rc: undefined, finished: undefined })] }, at(0))
  for (const row of record.rows) for (const field of ['tests', 'failedTests', 'failedFiles', 'failedChecks', 'passedTests', 'meantToFail', 'mayBeMeant']) assert.ok(field in row, `${row.job} ${field}`)
  assert.ok(record.fields >= 3) // the ledger refuses less
})

// Bug: a first read too long for its time limit was never written down, so every later run began it again.
test('a read in parts keeps what it has, and is good only at the end', () => {
  const now = merge(null, { now: T, jobs: [job('a')] }, at(0)), old = { ...now, fields: 2 }
  const half = merge(old, { now: T + 50, more: true, jobs: [job('b')] }, at(100))
  assert.deepEqual([half.ok, half.goodAt, half.fields, half.readTo, half.reading, half.rows.length], [false, at(0), 2, T + 50, now.fields, 2])
  const cut = unreachable(half, 'Nexus could not be read: timed out', at(110))
  assert.deepEqual([cut.fields, cut.readTo, cut.reading], [2, T + 50, now.fields])
  const whole = merge(cut, { now: T + 90, more: false, jobs: [job('c')] }, at(120))
  assert.deepEqual([whole.ok, whole.goodAt, whole.fields, whole.rows.length], [true, at(120), now.fields, 3])
})

// Bug: a program stopped at its time limit gave 1, which is how grep says that it found nothing.
test('a stopped program never gives an answer of its own', async () => {
  const r = await run('sleep', ['20'], { limitMs: 50 })
  assert.ok(r.code > 128, String(r.code))
  assert.match(r.err, /stopped after/)
})

test('the reader reports every state, writes nothing, and fails when there is no queue', () => {
  const home = mkdtempSync(join(tmpdir(), 'collector-'))
  const read = (since, ...more) => spawnSync('python3', ['-I', '-', String(since), ...more.map(String)], { input: readFileSync(new URL('./lib/nexus-read-queue.py', import.meta.url)), env: { ...process.env, HOME: home }, encoding: 'utf8' })
  try {
    // Bug: a wrong home folder or an unmounted disk read as an empty queue.
    assert.notEqual(read(0).status, 0)
    for (const d of ['waiting', 'running', 'done', 'results']) mkdirSync(join(home, 'mira-queue', d), { recursive: true })
    const put = (folder, id, more) => writeFileSync(join(home, 'mira-queue', folder, `${id}.json`), JSON.stringify({ id, type: 'run', args: ['f'.repeat(40), id], added: T, ...more }))
    put('waiting', 'w'); put('running', 'r', { started: T }); put('done', 'd', { rc: 0, finished: T }); put('done', 'nofile', { rc: 1, finished: T })
    writeFileSync(join(home, 'mira-queue', 'done', '.half.json.1'), '{"id":') // a record being written
    writeFileSync(join(home, 'mira-queue', 'results', 'd.txt'), 'Tests  5 passed (5)\nrc=0\n')
    const before = readdirSync(home, { recursive: true }).sort()
    const { jobs } = JSON.parse(read(0).stdout)
    assert.deepEqual(jobs.map((j) => [j.id, j.folder]).sort(), [['d', 'done'], ['nofile', 'done'], ['r', 'running'], ['w', 'waiting']])
    assert.equal(rowOf(jobs.find((j) => j.id === 'd')).text, 'Tests 5 passed (5)')
    assert.match(rowOf(jobs.find((j) => j.id === 'nofile')).text, /result file is missing/)
    // Bug: a failure written only to the job's own file was missed, or an earlier job's file, left in the same output folder, was read as this one's.
    // Bug: a long run lost its failures, because the lines of the files that passed came first and filled the room.
    mkdirSync(join(home, 'out'))
    const passed = Array.from({ length: 5000 }, (_, i) => ` \u2713 tests/a${i}.test.ts (3 tests) 5ms\n`).join('')
    const end = (time) => ` Test Files  1 failed (1)\n      Tests  1 failed (1)\n   Start at  ${time}\n   Duration  1.2s\n`
    writeFileSync(join(home, 'out', 'mine.log'), `${passed} FAIL  ${A} > x\n${end('12:00:01')} FAIL  ${A} > x\n${end('12:00:09')}`)
    writeFileSync(join(home, 'out', 'earlier.log'), ` FAIL  ${B} > y\n`)
    utimesSync(join(home, 'out', 'mine.log'), T + 5, T + 5)
    utimesSync(join(home, 'out', 'earlier.log'), T - 500, T - 500)
    assert.equal(spawnSync('tar', ['-czf', join(home, 'mira-queue', 'results', 'kept.tgz'), '-C', home, 'out']).status, 0)
    rmSync(join(home, 'out'), { recursive: true })
    put('done', 'kept', { rc: 0, started: T, finished: T + 9 })
    writeFileSync(join(home, 'mira-queue', 'results', 'kept.txt'), 'rc=0\n')
    const kept = JSON.parse(read(0).stdout).jobs.find((j) => j.id === 'kept'), row = rowOf(kept)
    assert.deepEqual([row.state, row.failedTests], ['failed', [A]])
    // Bug: two runs that both say "1 failed (1)" were one line, so a real failure hid behind a proof.
    assert.equal(new Set(kept.evidence.flat().filter((l) => /^ +Tests/.test(l))).size, 2)
    // Bug: one long read was cut off by its time limit and began again from nothing.
    const parts = []
    for (let since = 0, more = true; more && parts.length < 9;) { const part = JSON.parse(read(since, 0).stdout); parts.push(...part.jobs.filter((j) => j.folder === 'done').map((j) => j.id)); since = part.now; more = part.more }
    assert.deepEqual(parts.sort(), ['d', 'kept', 'nofile'])
    for (const f of ['done/kept.json', 'results/kept.tgz', 'results/kept.txt']) rmSync(join(home, 'mira-queue', f))
    // Bug: a job that ended during one read came back twice, as running and as done.
    put('running', 'd', { started: T })
    assert.deepEqual(JSON.parse(read(0).stdout).jobs.filter((j) => j.id === 'd').map((j) => j.folder), ['done'])
    rmSync(join(home, 'mira-queue', 'running', 'd.json'))
    // Bug: every read every minute carried two days of results again.
    assert.deepEqual(JSON.parse(read(Date.now() / 1000 + 60).stdout).jobs.map((j) => j.id).sort(), ['r', 'w'])
    assert.deepEqual(readdirSync(home, { recursive: true }).sort(), before)
  } finally { rmSync(home, { recursive: true, force: true }) }
})
