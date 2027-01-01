#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { staleClosedLabels } from '../.github/scripts/issue-hygiene.mjs'
import { ancestors, applyLabels, assertCurrent, byNumber, coverage, gh, git, history, labelChange,
  links, openPRs, readIssue, shaOf, write } from './lib/pr-pipeline.mjs'

const stale = ['stage:built', 'stage:suite-running', 'stage:suite-failed', 'stage:suite-passed',
  'ready-to-merge', 'built-unshipped', 'factory:ready', 'factory:running']

export function shippedLabels(issue) {
  if (issue.pull_request) throw Error('Expected a linked issue')
  if (issue.state === 'closed') return labelChange(issue, staleClosedLabels(issue.labels ?? []), [])
  return labelChange(issue, stale, ['stage:on-beta'])
}

export function reconcile(prs, shipped, beta, version) {
  const close = [], retarget = []
  for (const pr of [...prs].sort(byNumber)) {
    const target = shipped.get(pr.headRefOid)
    if (target) {
      const evidence = target === beta ? 'Shipped on beta ' + version + ' at ' + beta + '.'
        : 'Already in main at ' + target + '. Checked against beta ' + version + ' at ' + beta + '.'
      close.push({ pr, body: '(AI Generated)\n\n' + evidence, issues: links(pr.body).issues })
    } else if (!['main', 'beta'].includes(pr.baseRefName) && shipped.get(pr.baseRefOid) === beta) {
      retarget.push(pr)
    }
  }
  return { close, retarget }
}

// Require actual ancestry for deletion. A patch match may omit merge resolutions.
// Only a leading issue number on a known feature lane is safe to use here.
export function pruneCandidates(refs, prs, merged) {
  const active = new Set(prs.flatMap(pr => [pr.headRefName, pr.baseRefName]))
  return refs.flatMap(({ name, sha }) => {
    const match = /^(?:feat|feature|fix|perf|chore|refactor)\/([1-9]\d*)-[a-zA-Z0-9._-]+$/.exec(name)
    if (!match || active.has(name) || !merged.has(sha)) return []
    return [{ name, sha, issue: Number(match[1]) }]
  })
}

export function prunePlan(candidates, closed) {
  return candidates.filter(branch => closed.has(branch.issue))
}

export function backup(file, refs) {
  writeFileSync(file, refs.map(b => 'refs/heads/' + b.name + '\t' + b.sha + '\n').join(''),
    { flag: 'wx', mode: 0o600, flush: true })
}

function remoteRefs() {
  return git(['ls-remote', '--heads', 'origin']).split('\n').filter(Boolean).map(line => {
    const [sha, ref] = line.split('\t')
    return { name: ref.slice('refs/heads/'.length), sha }
  })
}

async function prune(file, beta, main, parents, apply) {
  const refs = remoteRefs()
  const merged = new Set([...ancestors(parents, beta), ...ancestors(parents, main)])
  const candidates = pruneCandidates(refs, await openPRs(), merged)
  const closed = new Set(), numbers = [...new Set(candidates.map(b => b.issue))]
  for (let i = 0; i < numbers.length; i += 40) {
    const fields = numbers.slice(i, i + 40).map(n => 'i' + n + ':issueOrPullRequest(number:' + n + '){... on Issue{number state}}').join(' ')
    const query = 'query($owner:String!,$name:String!){repository(owner:$owner,name:$name){' + fields + '}}'
    const response = await gh('api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', 'query=' + query)
    for (const issue of Object.values(response.data.repository)) if (issue?.state === 'CLOSED') closed.add(issue.number)
  }
  const deletions = prunePlan(candidates, closed)
  console.log(JSON.stringify({ backupRefs: refs.length, deletions }))
  if (!apply || !deletions.length) return
  backup(file, refs)
  const final = pruneCandidates(deletions, await openPRs(), merged)
  if (final.length !== deletions.length) throw Error('New PR protects a branch. Review again.')
  const leases = final.map(b => '--force-with-lease=refs/heads/' + b.name + ':' + b.sha)
  git(['push', '--atomic', ...leases, 'origin', ...final.map(b => ':refs/heads/' + b.name)])
}

async function main() {
  const { values: args } = parseArgs({ options: {
    'beta-ref': { type: 'string', default: 'origin/beta' }, version: { short: 'v', type: 'string' },
    apply: { short: 'a', type: 'boolean' }, 'dry-run': { type: 'boolean' },
    'prune-branches': { short: 'p', type: 'boolean' }, 'backup-file': { short: 'b', type: 'string' },
  } })
  if (!/^v\d+\.\d+\.\d+$/.test(args.version)) throw Error('Supply the verified beta version')
  if (args.apply && args['dry-run']) throw Error('Conflicting modes')
  if (Boolean(args['prune-branches']) !== Boolean(args['backup-file'])) throw Error('Pruning requires a new backup file')
  const beta = shaOf(args['beta-ref']), main = shaOf('origin/main')
  const prs = await openPRs()
  const tips = [...new Set(prs.flatMap(pr => [pr.headRefOid, pr.baseRefOid]).filter(Boolean))]
  const parents = await history([beta, main, ...tips])
  const shipped = await coverage(tips, [beta, main], parents)
  const { close, retarget } = reconcile(prs, shipped, beta, args.version)
  console.error(args.apply ? 'Applying' : 'Dry run', close.length, 'closures,', retarget.length, 'base changes')
  if (args.apply) {
    const refs = new Map(remoteRefs().map(b => [b.name, b.sha]))
    if (refs.get('beta') !== beta || refs.get('main') !== main) throw Error('Refresh origin and verify the rolling beta first')
  }
  const updated = new Set()
  for (const { pr, body, issues } of close) {
    console.log(JSON.stringify({ close: pr.number, head: pr.headRefOid, body, issues }))
    if (args.apply) {
      await assertCurrent(pr)
      write('POST', '/issues/' + pr.number + '/comments', { body })
      write('PATCH', '/pulls/' + pr.number, { state: 'closed' })
    }
    for (const number of issues) {
      if (updated.has(number)) continue
      const change = shippedLabels(await readIssue(number))
      console.log(JSON.stringify(change))
      if (args.apply) applyLabels(change)
      updated.add(number)
    }
  }
  // GitHub rejects a base change when no commits remain to merge.
  for (const pr of retarget) {
    console.log(JSON.stringify({ retarget: pr.number, from: pr.baseRefName, to: 'beta' }))
    if (args.apply) {
      await assertCurrent(pr)
      execFileSync('gh', ['pr', 'edit', String(pr.number), '--base', 'beta'])
    }
  }
  if (args['prune-branches']) await prune(args['backup-file'], beta, main, parents, args.apply)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
