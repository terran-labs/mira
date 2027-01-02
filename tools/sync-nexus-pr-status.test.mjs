import assert from 'node:assert/strict'
import { test } from 'node:test'
import { planSync } from './sync-nexus-pr-status.mjs'
import { receipt, suiteIndex } from './lib/nexus-receipts.mjs'

const sha = 'a'.repeat(40), id = '0101-123456-suite-aaaaaaaaa'
const pr = { number: 8, headRefOid: sha, labels: ['stage:suite-running'] }
const issue = { number: 7, labels: ['stage:suite-failed'] }
const line = 'NEXUS SUITE PASS ' + sha
const pass = receipt(' Tests  35 passed | 3 skipped\nℹ pass 8\nℹ fail 0\n' + line + ' logs=/private/path secret=foo', id, sha)
const fail = receipt('NEXUS SUITE FAIL ' + sha + ' passed=12 failed=2', id)

test('PASS records only safe fields and does not grant acceptance', () => {
  const plan = planSync(pr, pass, [issue])
  assert.equal(plan.status.state, 'success')
  assert.equal(plan.status.context, 'nexus/full-suite')
  assert.equal(plan.status.description, id + ' PASS 43 passed, 0 failed')
  assert.ok(plan.comment.body.startsWith('(AI Generated)\n\n<!-- nexus-suite-receipt -->\n' + line))
  assert.doesNotMatch(JSON.stringify(plan), /secret|private|logs/)
  assert.deepEqual(plan.changes, [
    { number: 8, remove: ['stage:suite-running'], add: ['stage:suite-passed'] },
    { number: 7, remove: ['stage:suite-failed'], add: ['stage:suite-passed'] },
  ])
})

test('FAIL revokes readiness and replaces the receipt in place', () => {
  const previous = { comment: { id: 55, body: 'old' } }
  const plan = planSync({ ...pr, labels: ['stage:suite-passed', 'ready-to-merge', 'coordinator:accepted'] }, fail, [issue], previous)
  assert.equal(plan.status.state, 'failure')
  assert.equal(plan.comment.id, 55)
  assert.match(plan.comment.body, /12 passed, 2 failed/)
  assert.deepEqual(plan.changes, [{ number: 8, remove: ['stage:suite-passed', 'ready-to-merge'], add: ['stage:suite-failed'] }])
})

test('acceptance on PR or linked issue promotes both after a pass', () => {
  for (const pair of [[{ ...pr, labels: ['coordinator:accepted'] }, issue], [pr, { ...issue, labels: ['coordinator:accepted'] }]]) {
    const plan = planSync(pair[0], pass, [pair[1]])
    assert.deepEqual(plan.changes.map(c => c.add.includes('ready-to-merge')), [true, true])
  }
})

test('repeat sync plans no writes', () => {
  const previous = planSync(pr, pass, [issue])
  const labels = ['stage:suite-passed']
  assert.deepEqual(planSync({ ...pr, labels }, pass, [{ ...issue, labels }], previous), { pr: 8, sha, changes: [] })
})

test('rejects ambiguous, forged, abbreviated and mismatching results', () => {
  assert.throws(() => receipt(line, id, 'c'.repeat(40)), /mismatch/)
  assert.throws(() => receipt(line.slice(0, -1), id))
  assert.throws(() => receipt(line + '\n' + line, id))
  assert.throws(() => receipt(line + ' tools=1', id))
  assert.throws(() => receipt(line, '/private/file'))
  assert.throws(() => planSync({ ...pr, headRefOid: 'b'.repeat(40) }, pass))
})

test('latest finished job wins independent of directory order', () => {
  const rows = suiteIndex({ results: [{ id, text: line, at: 2 }, { id: 'older', text: line.replace('PASS', 'FAIL'), at: 1 }] })
  assert.equal(rows.get(sha).verdict, 'PASS')
  assert.equal(suiteIndex({ results: [{ id: '0101-123456-suite-bbbbbbbbb', text: line }] }).size, 0)
})
