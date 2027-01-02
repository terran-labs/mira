import { test } from 'node:test'
import assert from 'node:assert/strict'
import { audit, checkMerge, exempt, manifest } from './pr-pipeline-audit.mjs'
import { git, links } from './lib/pr-pipeline.mjs'
import { suiteIndex } from './lib/nexus-receipts.mjs'

const sha = 'a'.repeat(40), other = 'b'.repeat(40)
const pr = { number: 3, headRefOid: sha, headRefName: 'feat/1-a', baseRefName: 'beta', body: 'Closes #1', labels: [] }
const input = { prs: [pr], issues: [], ahead: [] }
const result = (verdict, id = 'job') => ({ id, text: 'NEXUS SUITE ' + verdict + ' ' + sha })
const pass = suiteIndex({ results: [result('PASS')] })
const leaks = changes => audit({ ...input, ...changes }).leaks.map(l => l.code)

test('only actionable built issues ahead of beta without a PR leak', () => {
  const issues = ['stage:built', 'built-unshipped', 'parked', 'later', 'stage:needs-owner', 'needs-owner', 'built-unshipped']
    .map((name, i) => ({ number: i + 1, labels: ['built-unshipped', name] }))
  const ahead = issues.slice(0, 6).map(i => ({ name: 'feat/' + i.number + '-a', sha: other }))
  const out = audit({ ...input, issues, ahead, suites: pass })
  assert.deepEqual(out.leaks.filter(l => l.issue).map(l => l.issue), [2])
  assert.equal(out.issues[4].stage, 'stage:needs-owner')
})

test('a stacked PR needs an explicit open parent whose branch matches its base', () => {
  const child = { ...pr, number: 4, baseRefName: pr.headRefName, body: 'Depends-On: #3', isDraft: true }
  assert.deepEqual(leaks({ prs: [child] }), ['PR_STALE_BASE'])
  assert.deepEqual(leaks({ prs: [child, { ...pr, isDraft: true }] }), [])
  assert.deepEqual(leaks({ prs: [{ ...child, baseRefName: 'release/beta-999' }, pr] }), ['PR_NO_SUITE', 'PR_STALE_BASE'])
})

test('suite evidence requires the full current SHA, including queued jobs', () => {
  assert.deepEqual(leaks({ suites: suiteIndex({ waiting: ['suite-' + other] }) }), ['PR_NO_SUITE'])
  for (const state of ['waiting', 'running']) {
    const suites = suiteIndex({ [state]: [{ id: 'suite-aaaaaaaaa', args: [sha] }] })
    assert.deepEqual(leaks({ suites }), [])
    assert.equal(audit({ ...input, suites }).prs[0].stage, 'stage:suite-running')
  }
  assert.deepEqual(leaks({ suites: pass }), ['SUITE_PASSED_UNPROMOTED'])
  assert.deepEqual(leaks({ suites: pass, issues: [{ number: 1, labels: ['stage:suite-passed'] }] }), [])
  const suites = suiteIndex({ results: [result('PASS'), result('FAIL')] })
  assert.deepEqual(leaks({ suites }), ['SUITE_FAILED_UNOWNED'])
  assert.deepEqual(leaks({ shipped: new Map([[sha, other]]) }), ['ALREADY_SHIPPED_PR'])
})

test('docs and tests can qualify, mixed or unknown files cannot', () => {
  assert.ok(exempt({ files: ['docs/x', 'x.md', 'tests/x.ts', 'tools/x.test.mjs'] }))
  assert.ok(exempt({ labels: ['docs-only'] }))
  assert.ok(!exempt({ files: ['docs/x', 'src/app.ts'] }))
  assert.ok(!exempt({ files: [] }))
})

test('manifest uses exact heads, unique issues and parent order with real Git trees', () => {
  const ready = { ...pr, labels: ['ready-to-merge'], body: 'Closes #1, Closes #2, Closes #1' }
  const child = { ...ready, number: 2, headRefOid: other, body: 'Depends-On: #3', files: ['x.md'] }
  const rows = manifest([child, ready], pass, new Map(), () => ({ tree: 'clean' }))
  assert.deepEqual(rows.map(r => [r.number, r.receipt, r.issues]), [[3, 'job', [1, 2]], [2, 'docs/tests-only', []]])
  assert.deepEqual(links('> Closes #6\n<!-- Closes #4 -->\nCloses #8').issues, [8])
  assert.throws(() => manifest([child], pass, new Map()), /dependency/)
  assert.throws(() => manifest([child, { ...ready, body: 'Depends-On: #2' }], pass, new Map()), /cycle/)
  assert.throws(() => manifest([ready], new Map(), new Map()), /Cannot assemble/)
  assert.equal(checkMerge('HEAD', 'HEAD').tree, git(['rev-parse', 'HEAD^{tree}']))
})
