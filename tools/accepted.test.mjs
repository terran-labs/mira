// Accepted work and the train that must carry it (#1063): #943, #933 and #920 missed three or four betas
// because nothing compared a train with the list. Runs the real tools/ship.sh with its release stubbed.
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseLeftBehind } from './accepted.mjs'

const HERE = fileURLToPath(new URL('.', import.meta.url))

test('a branch is left behind only by name and with a reason', () => {
  assert.deepEqual([...parseLeftBehind('fix/933-audit (waits for #1050)\nfix/920-gate\n\n(why)')], [['fix/933-audit', 'waits for #1050']])
})

/** Run a program without holding up the other test. */
const runs = (cmd, args, options) => new Promise((done) => execFile(cmd, args, options, (error, stdout, stderr) => done({ status: error ? error.code : 0, stdout, stderr })))

/** A train on beta v26.12.2403, two work branches on its origin, the real accepted.mjs and ship.sh, a release that only writes that it ran. */
function fakeTrain(dir) {
  const repo = join(dir, 'repo'), origin = join(dir, 'origin.git'), bin = join(dir, 'bin'), out = join(dir, 'out')
  for (const d of [join(repo, 'tools/lib'), join(repo, 'release-notes'), bin, out]) mkdirSync(d, { recursive: true })
  for (const f of ['ship.sh', 'accepted.mjs', 'unshipped-report.mjs', 'ship-dry.mjs', 'release.sh', 'cloudflare-token.sh', 'smoke-run.sh', 'lib/legacy-env.sh', 'lib/hidden-failures.mjs', 'lib/lost-work.mjs']) copyFileSync(join(HERE, f), join(repo, 'tools', f))
  writeFileSync(join(repo, 'tools/release-notes.mjs'), "console.log(process.argv[2] === 'next' ? 'v26.12.2404' : 'notes ok')\n")
  writeFileSync(join(repo, 'tools/heavy.py'), '')
  writeFileSync(join(repo, 'tools/release-tiers.mjs'), '') // says that the unit suite passed on Nexus for this commit (#1050)
  // Stands in for the read of the Nexus queue: it writes the jobs it is given, or fails as when Nexus is away.
  writeFileSync(join(repo, 'tools/nexus-collector.mjs'), `import { readFileSync, writeFileSync } from 'node:fs'
const at = new Date().toISOString(), jobs = JSON.parse(readFileSync(${JSON.stringify(join(dir, 'jobs.json'))}, 'utf8'))
if (!jobs) { console.error('Nexus unreachable: no answer'); process.exit(1) }
writeFileSync(process.argv[process.argv.indexOf('--out') + 1], JSON.stringify({ version: 1, fields: 3, at, goodAt: at, ok: true, rows: jobs }))
`)
  const nexus = (jobs) => writeFileSync(join(dir, 'jobs.json'), JSON.stringify(jobs))
  nexus([])
  writeFileSync(join(repo, 'tools/fake-release.sh'), '#!/bin/sh\necho "$*" >> "$MIRA_SHIP_OUT/released"\n', { mode: 0o755 })
  writeFileSync(join(bin, 'sysctl'), '#!/bin/sh\necho "{ 1.0 1.0 1.0 }"\n', { mode: 0o755 })
  const env = { ...process.env, PATH: bin + delimiter + process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test',
    MIRA_SHIP_GAP_S: '0', MIRA_GATE_HOLD_S: '0', MIRA_GATE_POLL_S: '1', MIRA_GATE_TIMEOUT_S: '20', MIRA_SHIP_DRY: '0', MIRA_SHIP_RELEASE: 'tools/fake-release.sh', MIRA_SHIP_OUT: out, MIRA_SHIP_STABLE: join(dir, 'stable'), MIRA_HEAVY_ROOT: join(dir, 'heavy') }
  mkdirSync(join(repo, '.runtime')); writeFileSync(join(repo, '.runtime/.gitignore'), '*\n')
  const git = (...args) => execFileSync('git', args, { cwd: repo, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const commit = (file, ...more) => { writeFileSync(join(repo, file), file); git('add', '-A'); git('commit', '-qm', file, ...more); return git('rev-parse', 'HEAD') }
  git('init', '-q', '-b', 'train'); git('init', '-q', '--bare', origin); git('remote', 'add', 'origin', origin)
  const beta = commit('game'); git('push', '-q', 'origin', 'HEAD:refs/heads/main')
  writeFileSync(join(repo, 'release-notes/betas.tsv'), `v26.12.2403\ttag\t${beta}\t2026-12-24 11:00 PST\n`); git('add', '-A'); git('commit', '-qm', 'record')
  for (const name of ['fix/943-mist', 'fix/933-audit']) { git('checkout', '-q', '-b', name, beta); commit(name.replace('/', '-')); git('push', '-q', 'origin', name) }
  git('checkout', '-q', 'train')
  const accepted = (...args) => runs(process.execPath, ['tools/accepted.mjs', ...args], { cwd: repo, env, encoding: 'utf8' })
  const ship = async (mode = '--beta') => { const r = await runs('sh', ['tools/ship.sh', '9', 'note', ...(mode ? [mode] : [])], { cwd: repo, env, encoding: 'utf8' }); return { text: r.stdout + r.stderr, done: readFileSync(join(out, 'mira-ship-9.done'), 'utf8').trim(), released: existsSync(join(out, 'released')) } }
  return { dir, repo, env, beta, git, commit, accepted, ship, nexus }
}
const inFolder = (work) => async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'mira-train-')))
  try { await work(fakeTrain(dir)) } finally { rmSync(dir, { recursive: true, force: true }) }
}

describe('the real tools on a small train', { concurrency: true }, () => {
  test('a beta train stops when it leaves accepted work behind, and goes when it carries it or says so', inFolder(async ({ dir, repo, env, beta, git, commit, accepted, ship }) => {
    // An empty list is not a train that carries everything.
    assert.match((await accepted('check')).stdout, /NOTHING COMPARED/)
    const said = await accepted('accept', 'fix/943-mist')
    assert.equal(said.status, 0, said.stderr)
    assert.match(said.stdout, /For issue #943, one line:\nAccepted: `[0-9a-f]{9}` on `fix\/943-mist`/)
    assert.equal((await accepted('accept', 'fix/933-audit')).status, 0)
    assert.equal((await accepted('accept', 'fix/404-nothing')).status, 1)

    const stopped = await ship()
    assert.match(stopped.text, /MISSING fix\/943-mist .*#943/)
    assert.match(stopped.text, /TRAIN CHECK: STOP, 0 accepted in the train, 0 left behind by name, 2 missing/)
    assert.equal(stopped.done, 'the train leaves accepted work behind; nothing released (see TRAIN CHECK above)')
    assert.equal(stopped.released, false)
    // Nor does a beta started without ship.sh. (No wrangler and no token here: it could deploy nothing.)
    git('tag', 'm-9')
    const byHand = await runs('sh', ['tools/release.sh', '9', 'note', '--beta'], { cwd: repo, env: { ...env, MIRA_RELEASE_SLOT: '1', MIRA_CLOUDFLARE_TOKEN_FILE: join(dir, 'none'), CLOUDFLARE_API_TOKEN: '' }, encoding: 'utf8' })
    assert.equal(byHand.status, 1)
    assert.match(byHand.stderr, /RELEASE FAILED: the train leaves accepted work behind/, byHand.stdout + byHand.stderr)

    // A parked work branch says what is left with the same trailer. Merged in, it must not excuse itself.
    git('checkout', '-q', '-b', 'fix/12-parked', beta); commit('parked', '-m', 'Left-behind: fix/933-audit (frames)')
    git('checkout', '-q', 'train'); git('merge', '-q', '--no-ff', '-m', 'Merge parked', 'fix/12-parked')
    // Nor when it is picked onto the train: only an empty commit made there speaks for the train.
    git('checkout', '-q', '-b', 'fix/14-picked', beta); commit('picked', '-m', 'Left-behind: fix/933-audit (frames)'); git('checkout', '-q', 'train'); git('cherry-pick', 'fix/14-picked')
    git('merge', '-q', '--no-ff', '-m', 'Merge 943', 'fix/943-mist')
    assert.match((await ship()).text, /STOP, 1 accepted in the train, 0 left behind by name, 1 missing/)

    // Merged and then taken back is not carried, until the revert is itself reverted.
    git('revert', '--no-edit', '-m', '1', 'HEAD')
    const back = (await accepted('check')).stdout
    assert.match(back, /MISSING fix\/943-mist .*taken back by the revert/)
    git('revert', '--no-edit', 'HEAD')
    assert.match((await accepted('check')).stdout, /STOP, 1 accepted in the train, 0 left behind by name, 1 missing/)

    git('commit', '-q', '--allow-empty', '-m', 'Leave the audit', '-m', 'Left-behind: fix/933-audit (waits for #1050)')
    const gone = await ship()
    assert.match(gone.text, /left behind by name: fix\/933-audit .*waits for #1050/)
    assert.equal(gone.done, 'release rc=0', gone.text)
    assert.equal(gone.released, true)

    // The next train starts at the next beta, and is asked again.
    writeFileSync(join(repo, 'release-notes/betas.tsv'), `v26.12.2404\ttag\t${git('rev-parse', 'HEAD')}\t2026-12-24 12:00 PST\n`); commit('record-2')
    assert.match((await ship()).text, /STOP, 1 accepted in the train, 0 left behind by name, 1 missing/)
    // Withdrawn work asks nothing of a train.
    const withdrawn = await accepted('withdraw', 'fix/933-audit', 'superseded by #1050')
    assert.match(withdrawn.stdout, /For issue #933, one line:\nWithdrawn: `[0-9a-f]{9}` on `fix\/933-audit` \(superseded by #1050\)\./)
    assert.match((await accepted('check')).stdout, /OK, 1 accepted in the train, 0 left behind by name, 0 missing/)
    assert.equal((await accepted('withdraw', 'fix/933-audit', 'again')).status, 1)
    // Where the last beta ended must be known, or old trailers would excuse branches.
    git('update-index', '-q', '--refresh'); writeFileSync(join(repo, 'release-notes/betas.tsv'), '')
    assert.equal((await accepted('check')).status, 2)
    git('checkout', '-q', '--', 'release-notes/betas.tsv')
    // A list that cannot be read is not an empty list.
    git('remote', 'set-url', 'origin', join(dir, 'gone.git'))
    assert.equal((await ship()).done, 'the accepted list could not be read; nothing released (see TRAIN CHECK above)')
  }))

  // Bug: a branch that had reverted a commit of its own counted as taken back, and stopped a train that carried all of it.
  test('a revert counts when the train made it, and not when it is part of the accepted work', inFolder(async ({ git, repo, beta, commit, accepted }) => {
    const start = (name) => git('checkout', '-q', '-b', name, beta), undo = (what) => { git('revert', '--no-edit', what); return git('rev-parse', 'HEAD') }
    start('fix/21-changed-its-mind'); commit('first-try'); undo('HEAD'); commit('second-try')
    start('fix/22-back-again'); commit('there'); undo('HEAD'); undo('HEAD'); commit('and-more')
    start('fix/23-picked'); const one = commit('one'), back = undo('HEAD'), two = commit('two')
    git('push', '-q', 'origin', 'fix/21-changed-its-mind', 'fix/22-back-again', 'fix/23-picked')
    for (const name of ['fix/21-changed-its-mind', 'fix/22-back-again', 'fix/23-picked']) assert.equal((await accepted('accept', name)).status, 0)
    git('checkout', '-q', 'train'); git('merge', '-q', '--no-ff', '-m', 'Merge 21 and 22', 'fix/21-changed-its-mind', 'fix/22-back-again'); git('cherry-pick', one, back, two)
    assert.match((await accepted('check')).stdout, /OK, 3 accepted in the train, 0 left behind by name, 0 missing/)
    // Bug: the copy that was picked onto the train is another commit than the accepted one, and its revert went unseen.
    undo('HEAD')
    const { status, stdout } = await accepted('check')
    assert.match(stdout, /MISSING fix\/23-picked .*taken back by the revert/)
    assert.match(stdout, /STOP, 2 accepted in the train, 0 left behind by name, 1 missing/); assert.equal(status, 1)
    // Bug: a branch merged, taken back, and merged again with one commit more brought only that commit, and passed.
    start('fix/24-merged-twice'); commit('most-of-it'); git('checkout', '-q', 'train'); git('merge', '-q', '--no-ff', '-m', 'Merge 24', 'fix/24-merged-twice')
    git('revert', '--no-edit', '-m', '1', 'HEAD'); const taken = git('rev-parse', 'HEAD')
    git('checkout', '-q', 'fix/24-merged-twice'); commit('the-rest'); git('push', '-q', 'origin', 'fix/24-merged-twice')
    assert.equal((await accepted('accept', 'fix/24-merged-twice')).status, 0)
    git('checkout', '-q', 'train'); git('merge', '-q', '--no-ff', '-m', 'Merge 24 again', 'fix/24-merged-twice')
    assert.match((await accepted('check')).stdout, /MISSING fix\/24-merged-twice .*taken back by the revert/)
    undo(taken); assert.doesNotMatch((await accepted('check')).stdout, /MISSING fix\/24/)
    // Bug: the same over three betas, merged in one, taken back in the next and merged again in the third, was not seen at all.
    const ships = (n) => { writeFileSync(join(repo, 'release-notes/betas.tsv'), `v26.12.${n}\ttag\t${git('rev-parse', 'HEAD')}\t2026-12-24 12:00 PST\n`); commit(`record-${n}`) }
    start('fix/25-over-betas'); commit('half'); git('checkout', '-q', 'train'); git('merge', '-q', '--no-ff', '-m', 'Merge 25', 'fix/25-over-betas'); const first = git('rev-parse', 'HEAD'); ships(2404)
    git('checkout', '-q', 'fix/25-over-betas'); commit('other-half'); git('push', '-q', 'origin', 'fix/25-over-betas'); assert.equal((await accepted('accept', 'fix/25-over-betas')).status, 0)
    git('checkout', '-q', 'train'); git('checkout', '-q', '-b', 'fix/26-on-top'); commit('on-top'); git('push', '-q', 'origin', 'fix/26-on-top'); assert.equal((await accepted('accept', 'fix/26-on-top')).status, 0)
    git('checkout', '-q', 'train'); git('revert', '--no-edit', '-m', '1', first); const later = git('rev-parse', 'HEAD')
    const again = () => git('merge', '-q', '--no-ff', '-m', 'Merge 25 and 26', 'fix/25-over-betas', 'fix/26-on-top'), missing = async () => (await accepted('check')).stdout.match(/MISSING fix\/2[56]\S*/g)
    git('checkout', '-q', '-b', 'same-train'); again(); assert.deepEqual(await missing(), ['MISSING fix/25-over-betas'])
    // Work built on the beta that had it lost nothing of its own.
    git('checkout', '-q', 'train'); ships(2405); again(); assert.deepEqual(await missing(), ['MISSING fix/25-over-betas'])
    undo(later); assert.equal(await missing(), null)
    // The same with one commit of the branch taken back, and not the merge.
    undo(git('rev-parse', `${first}^2`)); assert.deepEqual(await missing(), ['MISSING fix/25-over-betas']); ships(2406)
    assert.deepEqual(await missing(), ['MISSING fix/25-over-betas'])
  }))

  // Bug: a "before" run on the beta a branch was built on was filed under the branch, by the issue number in its name.
  test("a run on the beta's own commit speaks neither for nor against a branch built on it", inFolder(async ({ git, beta, commit, accepted, nexus }) => {
    const FILE = 'tests/world/far-look.test.ts', minutes = (n) => new Date(Date.now() - n * 60_000).toISOString()
    git('push', '-q', 'origin', 'train:refs/heads/release/beta-3540'); const newer = git('rev-parse', 'train')
    git('checkout', '-q', '-b', 'fix/1013-far-look', beta); const failed = commit('far-look'); git('push', '-q', 'origin', 'fix/1013-far-look')
    git('reset', '-q', '--hard', newer); const again = commit('far-look-again'); git('push', '-q', '--force', 'origin', 'fix/1013-far-look')
    const job = { job: '1224-101010-run-3c2d797ad', issue: 1013, branch: 'fix/1013-far-look', tip: failed, state: 'failed', rc: 0, endedAt: minutes(60), text: 'rc=0, but tests failed', tests: [FILE], failedTests: [FILE], passedTests: [], meantToFail: null }
    const pass = (tip, branch = null) => ({ ...job, job: 'later', tip, branch, state: 'passed', endedAt: minutes(5), failedTests: [], passedTests: [FILE] })
    for (const branch of [null, 'fix/1013-far-look']) { nexus([job, pass(newer, branch)]); assert.equal((await accepted('accept', 'fix/1013-far-look')).status, 1) }
    nexus([job, pass(again)]); assert.equal((await accepted('accept', 'fix/1013-far-look')).status, 0)
    // The other way round: a failure of the beta itself, or of its record commit, does not hold the branch back. One of the next train does.
    for (const [tip, branch] of [[beta, null], [newer, null], [newer, 'fix/1013-far-look']]) {
      nexus([{ ...job, tip, branch }])
      const r = await accepted('accept', 'fix/1013-far-look'); assert.deepEqual([r.status, /on the beta already/.test(r.stdout)], [0, true], r.stderr)
    }
    git('checkout', '-q', 'train'); const next = commit('next-train'); git('push', '-q', 'origin', 'train:refs/heads/release/beta-3541')
    git('checkout', '-q', 'fix/1013-far-look'); git('reset', '-q', '--hard', next); commit('on-the-next'); git('push', '-q', '--force', 'origin', 'fix/1013-far-look')
    nexus([{ ...job, tip: next, branch: null }]); assert.equal((await accepted('accept', 'fix/1013-far-look')).status, 1)
  }))

  // Bug: #1004's job said passed while a test in it failed. Neither its branch nor one that contains it is accepted by accident.
  test('a branch with a hidden test failure is not accepted, nor one Nexus cannot speak for, nor a commit origin does not have', inFolder(async ({ repo, beta, git, commit, accepted, nexus }) => {
    git('checkout', '-q', '-b', 'feat/1004-daylight', beta); const failed = commit('daylight'), fixed = commit('fixed'); git('checkout', '-q', '-b', 'feat/1002-sliders', failed); const sliders = commit('sliders')
    git('checkout', '-q', '-b', 'fix/7-other', beta); const other = commit('other')
    git('push', '-q', 'origin', 'feat/1004-daylight', 'feat/1002-sliders', 'fix/7-other')
    const FILE = 'tests/sky/daylight.test.ts', minutes = (n) => new Date(Date.now() - n * 60_000).toISOString()
    const job = { job: '1224-093409-run-3c2d797ad', issue: 1004, branch: null, tip: failed, state: 'failed', rc: 0, endedAt: minutes(60), text: 'rc=0, but tests failed', tests: [FILE], failedTests: [FILE], passedTests: [], meantToFail: null }
    const pass = (tip, more) => ({ ...job, job: 'later', tip, state: 'passed', endedAt: minutes(5), failedTests: [], passedTests: [FILE], ...more })
    const refused = async (...args) => { const r = await accepted('accept', ...args); assert.equal(r.status, 1, r.stdout); return r.stderr }
    nexus([{ ...job, mayBeMeant: 'without the fix' }]); await refused('feat/1004-daylight') // words that may excuse it do not
    nexus([job])
    for (const name of ['feat/1004-daylight', 'feat/1002-sliders']) assert.match(await refused(name), /reported a pass, a test failed[\s\S]*--answer 1224-093409-run-3c2d797ad[\s\S]*Nothing was accepted/)
    // Bug: a cure somebody wrote down for one branch let another one with the same fault through, whose file passed without the test.
    const says = (answers) => writeFileSync(join(repo, '.runtime/ledger/answers.json'), JSON.stringify(answers))
    says({ [job.job]: `passed at ${fixed.slice(0, 9)}: the light is right\nreal: it is dark` }); nexus([job, pass(sliders)])
    assert.match(await refused('feat/1002-sliders'), /somebody saw it pass at .*, which \w{9} does not hold or which is older than the failure/)
    assert.equal((await accepted('accept', 'feat/1004-daylight')).status, 0)
    says({})
    // The pass must be inside what is accepted: the fixed tip has it, the older commit and the branch cut before the fix do not.
    nexus([job, pass(fixed)])
    await refused('feat/1002-sliders'); await refused('feat/1004-daylight', failed)
    assert.equal((await accepted('accept', 'feat/1004-daylight')).status, 0)
    // The branch was rebased and nobody recorded its name: the issue number still ties the failure to it.
    git('checkout', '-q', 'feat/1004-daylight'); git('reset', '-q', '--hard', beta); const again = commit('daylight-again'); git('push', '-q', '--force', 'origin', 'feat/1004-daylight', `${beta}:refs/heads/feat/1002-sliders`)
    nexus([job]); await refused('feat/1004-daylight')
    nexus([job, pass(again, { branch: 'feat/1004-daylight' })]); await refused('feat/1004-daylight')
    nexus([{ ...job, branch: 'feat/1004-daylight' }, pass(again)])
    assert.match((await accepted('accept', 'feat/1004-daylight')).stdout, /It replaces [0-9a-f]{9}, accepted before/)
    // A failure on the beta itself is where every branch starts.
    git('push', '-q', 'origin', 'train:refs/heads/release/beta-3540')
    nexus([{ ...job, tip: beta, issue: null }])
    const clean = await accepted('accept', 'fix/7-other')
    assert.deepEqual([clean.status, /on the beta already/.test(clean.stdout)], [0, true], clean.stderr)
    // So is one on main, also when the beta does not have that commit.
    git('checkout', '-q', '-b', 'fix/8-next', beta); const onMain = commit('on-main'); git('push', '-q', '--force', 'origin', `${onMain}:refs/heads/main`); commit('next'); git('push', '-q', 'origin', 'fix/8-next')
    nexus([{ ...job, tip: onMain, issue: null }])
    const next = await accepted('accept', 'fix/8-next')
    assert.deepEqual([next.status, /on main already/.test(next.stdout)], [0, true], next.stderr)
    // What the branch adds itself still holds it back, also when the same test fails on main, and only its own commit is named for it.
    const own = commit('own-fault'); commit('more'); git('push', '-q', 'origin', 'fix/8-next')
    nexus([{ ...job, tip: onMain, issue: null }, { ...job, job: '1224-111111-run-bbbbbbbbb', tip: own, issue: null }])
    const held = await refused('fix/8-next')
    assert.deepEqual([held.includes(`1224-111111-run-bbbbbbbbb on ${own.slice(0, 9)}`), held.includes(onMain.slice(0, 9)), held.includes(job.job)], [true, false, false], held)
    // Nexus is away: no answer is not a clean one, and going without it is said out loud.
    nexus(null)
    assert.match(await refused('fix/7-other'), /accepted: Nexus unreachable: no answer\. Try again/)
    assert.match((await accepted('accept', 'fix/7-other', '--unchecked', 'Nexus is down')).stdout, /for the next beta\. Not checked for hidden test failures: Nexus is down\./)
    nexus([])
    // Bug: a local commit nobody reviewed could be named, and the push would have published it.
    git('checkout', '-q', 'fix/7-other'); const local = commit('not-pushed')
    assert.match(await refused('fix/7-other', local), /is not on fix\/7-other on origin/)
    assert.equal((await accepted('accept', 'fix/7-other', other)).status, 0)
  }))
})
