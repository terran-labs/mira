#!/usr/bin/env node
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { parseArgs, promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { issueOf } from './unshipped-report.mjs'
import { ancestors, history, branches, byNumber, coverage, gh, git, labels, links, liveBeta, openPRs, shaOf } from './lib/pr-pipeline.mjs'
import { nexusSnapshot, suiteIndex } from './lib/nexus-receipts.mjs'

const stages = ['stage:on-beta', 'stage:needs-owner', 'stage:suite-failed', 'stage:suite-running',
  'ready-to-merge', 'stage:suite-passed', 'stage:built']
const tracked = [...stages, 'built-unshipped', 'needs-owner', 'coordinator:accepted']
const canonical = name => ['beta', 'main'].includes(name)
const has = (names, ...options) => options.some(label => names.includes(label))
function stage(names) {
  if (names.includes('needs-owner')) names = [...names, 'stage:needs-owner']
  return stages.find(s => names.includes(s)) ?? (names.includes('built-unshipped') ? 'stage:built' : 'unclassified')
}

export function exempt(pr) {
  return labels(pr).includes('docs-only') || Boolean(pr.files?.length && pr.files.every(file =>
    /^(?:docs\/|tests\/)|\.md$|\.test\.[cm]?[jt]sx?$/.test(file.path ?? file)))
}

export function audit({ prs, issues, ahead, suites = new Map(), shipped = new Map() }) {
  const leaks = [], linked = new Set(), byIssue = new Map(issues.map(issue => [issue.number, issue]))
  const rows = [...prs].sort(byNumber).map(pr => {
    const { number, headRefOid, baseRefName, headRefName, isDraft } = pr
    const refs = links(pr.body)
    for (const n of [...refs.issues, issueOf(headRefName)]) linked.add(n)
    const names = [...labels(pr), ...refs.issues.flatMap(n => labels(byIssue.get(n)))]
    const suite = suites.get(headRefOid)
    const leak = code => leaks.push({ code, pr: number, headRefOid, baseRefName })
    let current = stage(names)
    if (shipped.has(headRefOid)) {
      current = 'stage:on-beta'
      leak('ALREADY_SHIPPED_PR')
    } else {
      if (!canonical(baseRefName) && (/^release\/beta-\d+$/.test(baseRefName) || !prs.some(parent => parent.number !== number &&
        refs.dependsOn.includes(parent.number) && parent.headRefName === baseRefName && !parent.isCrossRepository))) leak('PR_STALE_BASE')
      if (suite?.verdict === 'FAIL') {
        current = 'stage:suite-failed'
        leak('SUITE_FAILED_UNOWNED')
      } else if (suite?.verdict === 'PASS') {
        current = has(names, 'ready-to-merge') ? 'ready-to-merge' : 'stage:suite-passed'
        if (!has(names, 'ready-to-merge', 'stage:suite-passed')) leak('SUITE_PASSED_UNPROMOTED')
      } else if (suite) current = 'stage:suite-running'
      else if (!isDraft && !exempt(pr)) leak('PR_NO_SUITE')
    }
    return { number, title: pr.title, headRefName, headRefOid, baseRefName, isDraft, mergeable: pr.mergeable, ...refs, stage: current, suite: suite ?? null }
  })
  const issueRows = [...issues].sort(byNumber).map(issue => {
    const names = labels(issue), number = issue.number
    const branches = ahead.filter(b => issueOf(b.name) === number && !shipped.has(b.sha))
    if (has(names, 'stage:built', 'built-unshipped') && !has(names, 'parked', 'later', 'needs-owner', 'stage:needs-owner')
        && branches.length && !linked.has(number)) leaks.push({ code: 'PHASE1_NO_PR', issue: number, branches })
    return { number, stage: stage(names) }
  })
  return { prs: rows, issues: issueRows, leaks }
}

export function manifest(prs, suites, shipped, check) {
  const ready = prs.filter(pr => canonical(pr.baseRefName) && has(labels(pr), 'ready-to-merge')).sort(byNumber)
  const ordered = [], done = new Set(), visiting = new Set()
  function visit(pr) {
    const { number, headRefOid, baseRefName } = pr
    if (done.has(number)) return
    if (visiting.has(number)) throw Error('Dependency cycle at #' + number)
    visiting.add(number)
    const refs = links(pr.body)
    for (const n of refs.dependsOn) {
      const parent = ready.find(p => p.number === n)
      if (!parent) throw Error('Unverified dependency #' + n + ' for #' + number)
      visit(parent)
    }
    const suite = suites.get(headRefOid)
    if (pr.isDraft || shipped.has(headRefOid) || (suite ? suite.verdict !== 'PASS' : !exempt(pr))) {
      throw Error('Cannot assemble #' + number + ' at ' + headRefOid)
    }
    ordered.push({ number, baseRefName, headRefOid, ...refs, receipt: suite?.id ?? 'docs/tests-only',
      ...check(baseRefName, headRefOid) })
    visiting.delete(number)
    done.add(number)
  }
  ready.forEach(visit)
  return ordered
}

export function checkMerge(base, head) {
  return { base, tree: git(['merge-tree', '--write-tree', base, head]) }
}

async function main() {
  const { values } = parseArgs({ options: {
    json: { short: 'j', type: 'boolean' }, strict: { short: 's', type: 'boolean' }, 'train-manifest': { short: 't', type: 'boolean' },
    nexus: { short: 'n', type: 'boolean' }, 'nexus-json': { short: 'f', type: 'string' },
  } })
  if (values.nexus && values['nexus-json']) throw Error('Choose one Nexus source')
  const train = values['train-manifest']
  const prList = openPRs()
  const issueList = train ? [] : gh('issue', 'list', '--state', 'open', '--limit', '10000', '--json', 'number,labels')
  const graph = history()
  const beta = liveBeta(), main = shaOf('origin/main')
  const remote = train ? [] : branches()
  const snapshot = values['nexus-json'] ? JSON.parse(readFileSync(values['nexus-json'], 'utf8'))
    : values.nexus || train ? nexusSnapshot(24 * 30) : null
  const suites = suiteIndex(snapshot ?? {})
  const prs = await prList
  const heads = prs.map(pr => pr.headRefOid)
  let parents = await graph
  if (heads.some(id => !parents.has(id))) parents = await history(['--remotes=origin', ...heads])
  const live = ancestors(parents, beta.sha)
  const coverageResult = coverage(heads, [beta.sha, main], parents)
  const need = prs.filter(p => !suites.has(p.headRefOid) && !p.isDraft && !exempt(p))
  async function checkFiles() {
    while (need.length) {
      const pr = need.pop()
      if (!pr.baseRefOid) continue
      const { stdout, stderr } = await promisify(execFile)('git',
        ['diff', '--name-only', '-z', '--no-renames', pr.baseRefOid + '...' + pr.headRefOid])
      if (!stderr) pr.files = stdout.split('\0').filter(Boolean)
    }
  }
  const [data, shipped] = await Promise.all([issueList, coverageResult, checkFiles(), checkFiles()])
  if (data.length === 10000) throw Error('Incomplete issue list')
  const issues = data.filter(i => has(labels(i), ...tracked))
  const built = new Set(issues.filter(i => has(labels(i), 'stage:built', 'built-unshipped')).map(i => i.number))
  const ahead = train || !built.size ? [] : remote.filter(b => !live.has(b.sha) && built.has(issueOf(b.name)) &&
    !/^(?:release|playtest|cinema|film|study|exp|probe)\//.test(b.name))
  if (train) {
    const entries = manifest(prs, suites, shipped, (name, head) => checkMerge(name === 'beta' ? beta.sha : main, head))
    console.log(values.json ? JSON.stringify(entries, null, 2) : entries.map(e =>
      '#' + e.number + ' ' + e.headRefOid + ' ' + e.baseRefName + ' ' + e.receipt + ' tree ' + e.tree +
      ' issues ' + e.issues.join(',') + ' depends ' + e.dependsOn.join(',')).join('\n'))
    return
  }
  const result = audit({ prs, issues, suites, shipped, ahead })
  if (values.json) console.log(JSON.stringify({ beta, main, nexus: Boolean(snapshot), ...result }, null, 2))
  else {
    console.log('Beta', beta.sha, 'main', main, snapshot ? 'Nexus checked' : 'Nexus omitted. Suite evidence unavailable.')
    for (const pr of result.prs) console.log('#' + pr.number, pr.stage, pr.headRefOid)
    console.log('LEAKS', result.leaks.length)
    for (const leak of result.leaks) console.log(leak.code, '#' + (leak.pr ?? leak.issue), leak.headRefOid ?? leak.branches.map(b => b.name).join(', '))
  }
  if (values.strict && result.leaks.length) process.exitCode = 1
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main()
