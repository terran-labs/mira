import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { coverage, git, shaOf } from './lib/pr-pipeline.mjs'
import { backup, pruneCandidates, prunePlan, reconcile, shippedLabels } from './reconcile-beta-shipped.mjs'

const beta = 'a'.repeat(40), main = 'b'.repeat(40)
const child = { number: 1, headRefOid: 'new', baseRefName: 'feat/4-parent', baseRefOid: 'parent' }
const parent = { number: 2, headRefOid: 'parent', baseRefName: 'beta', baseRefOid: beta, body: 'Closes #4' }

test('close shipped heads first and retarget only unshipped children of beta parents', () => {
  const prs = [child, parent, { ...child, number: 3, headRefOid: 'old' },
    { ...child, number: 4, baseRefOid: 'unmerged' }, { ...child, number: 5, baseRefName: 'main' }]
  const result = reconcile(prs, new Map([['parent', beta], ['old', main]]), beta, 'v1.2.3')
  assert.deepEqual(result.close.map(c => c.pr.number), [2, 3])
  assert.deepEqual(result.close[0].issues, [4])
  assert.equal(result.close[0].body, '(AI Generated)\n\nShipped on beta v1.2.3 at ' + beta + '.')
  assert.match(result.close[1].body, /Already in main/)
  assert.deepEqual(result.retarget, [child])
})

test('linked issues stay open for operator review, preserving unrelated labels', () => {
  const issue = { number: 4, labels: ['bug', 'factory:running', 'ready-to-merge', 'stage:suite-passed'] }
  assert.deepEqual(shippedLabels({ ...issue, state: 'open' }), {
    number: 4, remove: ['stage:suite-passed', 'ready-to-merge', 'factory:running'], add: ['stage:on-beta'],
  })
  assert.deepEqual(shippedLabels({ ...issue, state: 'closed' }).add, [])
  assert.throws(() => shippedLabels({ ...issue, pull_request: {} }))
})

test('closed issues lose all pipeline stages and acceptance but keep unrelated labels', () => {
  const stale = ['stage:built', 'stage:suite-passed', 'stage:on-beta', 'stage:future', 'coordinator:accepted', 'factory:ready']
  const labels = [...stale.map(name => ({ name })), 'bug', 'coordinator:other', 'backstage:built']
  assert.deepEqual(shippedLabels({ number: 4, state: 'closed', labels }), { number: 4, remove: stale, add: [] })
})

test('protected lanes, active heads and bases, unknown issues and unmerged branches survive', () => {
  const names = ['main', 'beta', 'issue-media', 'feat/no-issue', 'feat/4-parent', 'feat/1-head',
    ...['release', 'cinema', 'film', 'study', 'exp', 'probe', 'playtest'].map(lane => lane + '/3-name'),
    'feat/3-safe', 'fix/5-open', 'feat/6-unknown']
  const refs = [...names.map(name => ({ name, sha: beta })), { name: 'feat/7-new', sha: 'new' }]
  const candidates = pruneCandidates(refs, [{ ...child, headRefName: 'feat/1-head' }], new Set([beta]))
  assert.deepEqual(prunePlan(candidates, new Set([1, 3, 4, 7])), [{ name: 'feat/3-safe', sha: beta, issue: 3 }])
})

test('backup includes every full ref and refuses to overwrite an existing backup', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-backup-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const file = join(dir, 'backup.tsv')
  backup(file, [{ name: 'main', sha: main }, { name: 'feat/3-safe', sha: beta }])
  assert.equal(readFileSync(file, 'utf8'), 'refs/heads/main\t' + main + '\nrefs/heads/feat/3-safe\t' + beta + '\n')
  assert.throws(() => backup(file, []), /EEXIST/)
})

test('real Git checks ancestry and all stable patches within a single target', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'pr-history-')), cwd = process.cwd()
  t.after(() => {
    process.chdir(cwd)
    rmSync(dir, { recursive: true })
  })
  process.chdir(dir)
  git(['init', '-q', '-b', 'base'])
  git(['config', 'user.name', 'test'])
  git(['config', 'user.email', 'test@example.invalid'])
  git(['config', 'commit.gpgSign', 'false'])
  function commit(file, message) {
    writeFileSync(file, file + '\n')
    git(['add', file])
    git(['commit', '-qm', message])
    return shaOf('HEAD')
  }
  const base = commit('base', 'start')
  git(['switch', '-qc', 'branch'])
  const first = commit('first', 'one'), second = commit('second', 'two')
  git(['switch', '-qc', 'beta', base])
  const copy = commit('first', 'different subject')
  git(['switch', '-qc', 'main', base])
  const rest = commit('second', 'only second')
  const result = await coverage([base, first, second], [copy, rest])
  assert.equal(result.get(base), copy)
  assert.equal(result.get(first), copy)
  assert.equal(result.has(second), false)
  const both = commit('first', 'both now')
  assert.equal((await coverage([second], [copy, both])).get(second), both)
})
