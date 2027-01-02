#!/usr/bin/env node
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { applyLabels, assertCurrent, gh, labelChange, labels, links, openPRs, readIssue, repo, write } from './lib/pr-pipeline.mjs'
import { nexusSnapshot, suiteIndex } from './lib/nexus-receipts.mjs'

const context = 'nexus/full-suite'
const marker = '<!-- nexus-suite-receipt -->'
const accepted = item => labels(item).includes('coordinator:accepted')

export function planSync(pr, row, issues = [], previous = {}) {
  const { sha, verdict, id, passed, failed } = row
  if (pr.headRefOid !== sha || !['PASS', 'FAIL'].includes(verdict)) throw Error('No matching finished suite')
  const pass = verdict === 'PASS'
  const counts = (passed ?? '?') + ' passed, ' + (failed ?? '?') + ' failed'
  const status = { context, state: pass ? 'success' : 'failure', description: id + ' ' + verdict + ' ' + counts }
  const body = ['(AI Generated)', '', marker, 'NEXUS SUITE ' + verdict + ' ' + sha, 'Job ' + id + ', ' + counts].join('\n')
  const changes = [pr, ...issues].map(item => {
    const promote = pass && (accepted(pr) || (item === pr ? issues.some(accepted) : accepted(item)))
    const remove = ['stage:built', 'stage:suite-running', pass ? 'stage:suite-failed' : 'stage:suite-passed']
    if (!pass) remove.push('ready-to-merge')
    const add = [pass ? 'stage:suite-passed' : 'stage:suite-failed']
    if (promote) add.push('ready-to-merge')
    return labelChange(item, remove, add)
  }).filter(c => c.remove.length || c.add.length)
  const actions = { pr: pr.number, sha, changes }
  if (!Object.entries(status).every(([k, v]) => previous.status?.[k] === v)) actions.status = status
  if (previous.comment?.body !== body) actions.comment = { id: previous.comment?.id ?? null, body }
  return actions
}

const pages = async path => (await gh('api', '--paginate', '--slurp', repo + path + '?per_page=100')).flat()

async function sync(pr, row, login, apply) {
  const [statuses, comments, issues] = await Promise.all([
    pages('/commits/' + row.sha + '/statuses'), pages('/issues/' + pr.number + '/comments'),
    Promise.all(links(pr.body).issues.map(readIssue)),
  ])
  if (issues.some(i => i.pull_request)) throw Error('Closes must refer to issues')
  const previous = {
    status: statuses.find(s => s.context === context),
    comment: comments.find(c => c.user.login === login && c.body.includes(marker)),
  }
  const actions = planSync(pr, row, issues, previous)
  console.log(JSON.stringify(actions))
  if (!apply) return
  await assertCurrent(pr)
  const { status, comment, changes } = actions
  if (status) write('POST', '/statuses/' + row.sha, status)
  if (comment) {
    if (comment.id) write('PATCH', '/issues/comments/' + comment.id, { body: comment.body })
    else write('POST', '/issues/' + pr.number + '/comments', { body: comment.body })
  }
  for (const change of changes) applyLabels(change)
}

async function main() {
  const { values: args } = parseArgs({ options: {
    sha: { short: 's', type: 'string' }, result: { short: 'r', type: 'string' }, 'from-nexus': { short: 'n', type: 'boolean' },
    hours: { type: 'string' }, apply: { short: 'a', type: 'boolean' }, 'dry-run': { type: 'boolean' },
  } })
  if (args.apply && args['dry-run']) throw Error('Conflicting modes')
  const sweep = args['from-nexus']
  if (sweep ? args.sha || args.result : !args.sha || !args.result || args.hours) {
    throw Error('Provide a SHA and result file or select a Nexus sweep')
  }
  let rows
  if (sweep) rows = suiteIndex(nexusSnapshot(Number(args.hours ?? 48)))
  else {
    const id = basename(args.result, '.txt')
    const job = /^\d{4}-\d{6}-suite-[0-9a-f]{9}(?:~\d+)?$/.test(id) ? id : 'suite-' + args.sha
    rows = suiteIndex({ results: [{ id: job, text: readFileSync(args.result, 'utf8'), sha: args.sha }] })
    if (!rows.size) throw Error('Job ID disagrees with the suite SHA')
  }
  const matches = (await openPRs()).filter(pr => ['PASS', 'FAIL'].includes(rows.get(pr.headRefOid)?.verdict))
  if (!matches.length && !sweep) throw Error('No open PR matches the receipt SHA')
  console.error(args.apply ? 'Applying' : 'Dry run', matches.length, 'matching PRs')
  if (!matches.length) return
  const { login } = await gh('api', 'user')
  for (const pr of matches) await sync(pr, rows.get(pr.headRefOid), login, args.apply)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
