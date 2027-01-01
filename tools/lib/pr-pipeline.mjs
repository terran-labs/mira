import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
import { resolveLiveBeta } from '../unshipped-report.mjs'

const run = promisify(execFile)
const options = { encoding: 'utf8', maxBuffer: 128 << 20 }
export const git = (args, input) => execFileSync('git', args, { ...options, input }).trim()
export const shaOf = ref => git(['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'])
export const byNumber = (a, b) => a.number - b.number
export const labels = item => (item?.labels ?? []).map(l => l.name ?? l)

export function links(body = '') {
  const plain = (body ?? '').replace(/<!--[\s\S]*?-->|^\s{0,3}(?:~~~|`{3})[\s\S]*?^\s{0,3}(?:~~~|`{3}).*$|^>.*$|`[^`\n]*`/gm, '')
  const numbers = re => [...new Set([...plain.matchAll(re)].map(m => Number(m[1])))].sort((a, b) => a - b)
  return {
    issues: numbers(/\bcloses\s+#([1-9]\d*)\b/gi),
    dependsOn: numbers(/^\s*Depends-On:\s*#([1-9]\d*)\b/gim),
  }
}

export async function gh(...args) {
  const { stdout } = await run('gh', args, options)
  return stdout ? JSON.parse(stdout) : null
}

export const repo = 'repos/{owner}/{repo}'
export const readIssue = number => gh('api', repo + '/issues/' + number)
export async function assertCurrent(pr) {
  const current = await gh('api', repo + '/pulls/' + pr.number)
  if (current.state !== 'open' || current.head.sha !== pr.headRefOid || current.base.ref !== pr.baseRefName ||
      current.base.sha !== pr.baseRefOid || (current.body ?? '') !== (pr.body ?? '')) {
    throw Error('PR changed during review: #' + pr.number)
  }
}

export function write(method, path, data) {
  const args = ['api', '--silent', '--method', method, repo + path]
  if (data) args.push('--input', '-')
  execFileSync('gh', args, { input: JSON.stringify(data) })
}

export function labelChange(item, remove, add) {
  const existing = labels(item)
  return { number: item.number, remove: remove.filter(l => existing.includes(l)), add: add.filter(l => !existing.includes(l)) }
}

export function applyLabels({ number, remove, add }) {
  const path = '/issues/' + number + '/labels'
  for (const name of remove) write('DELETE', path + '/' + encodeURIComponent(name))
  if (add.length) write('POST', path, { labels: add })
}

export async function openPRs() {
  const fields = 'number,title,headRefName,headRefOid,baseRefName,baseRefOid,mergeable,labels,body,isDraft,updatedAt,isCrossRepository'
  const prs = await gh('pr', 'list', '--state', 'open', '--limit', '10000', '--json', fields)
  if (prs.length === 10000) throw Error('Incomplete PR list')
  return prs.sort(byNumber)
}

export function liveBeta() {
  const ref = 'origin/beta'
  if (git(['for-each-ref', '--format=%(objectname)', 'refs/remotes/' + ref])) return { ref, sha: shaOf(ref) }
  const live = resolveLiveBeta((cmd, args) => {
    if (args.at(-1) === 'refs/heads/release' || args.at(-1).startsWith('HEAD:')) return ''
    return execFileSync(cmd, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'] })
  })
  if (!live) throw Error('Fetch origin with the beta ledger first')
  return { ref: live.ref, sha: shaOf(live.commit), version: live.version }
}

export function branches() {
  return git(['for-each-ref', '--format=%(refname:strip=3) %(objectname)', 'refs/remotes/origin'])
    .split('\n').filter(Boolean).map(line => {
      const [name, sha] = line.split(' ')
      return { name, sha }
    })
}

// Batch history walks and diff only commits that could be copies of a branch patch.
// Stable patch IDs ignore whitespace and file order, so the path filter does too.
async function patchIndex(own, targets, paths, keys) {
  const idsToRead = [...new Set([...own, ...targets])].filter(id => !paths.has(id))
  const log = ['log', '--no-walk=unsorted', '--stdin', '--no-merges', '--no-renames', '--no-ext-diff',
    '--no-textconv', '--format=commit %H']
  const chunk = Math.max(1, Math.ceil(idsToRead.length / 8)) // Bound parallel reads of loose Git objects.
  const requests = []
  for (let i = 0; i < idsToRead.length; i += chunk) {
    const ids = idsToRead.slice(i, i + chunk)
    requests.push(new Promise((resolve, reject) => {
      const child = execFile('git', [...log, '--name-only'], options,
        (error, stdout) => error ? reject(error) : resolve(stdout))
      child.stdin.end(ids.join('\n'))
    }))
  }
  const names = (await Promise.all(requests)).join('\n')
  for (const block of names.split(/^commit (?=[0-9a-f]{40}$)/m).slice(1)) {
    const [id, ...files] = block.split('\n')
    paths.set(id, files.filter(Boolean).map(s => s.replace(/\s/g, '')).sort().join('\n'))
  }
  const wanted = new Set([...own].map(id => paths.get(id)).filter(Boolean))
  const matches = [...targets].filter(id => wanted.has(paths.get(id)))
  if (matches.length) {
    const possible = new Set(matches.map(id => paths.get(id)))
    const ids = [...matches, ...[...own].filter(id => possible.has(paths.get(id)))].filter(id => !keys.has(id))
    if (!ids.length) return
    const diff = execFileSync('git', [...log, '--binary', '-p'], { input: ids.join('\n'), maxBuffer: options.maxBuffer })
    for (const line of execFileSync('git', ['patch-id', '--stable'], { ...options, input: diff }).split('\n')) {
      const [key, sha] = line.split(' ')
      if (sha) keys.set(sha, key)
    }
  }
}

export async function history(tips = ['--remotes=origin']) {
  const { stdout } = await run('git', ['rev-list', '--parents', '--topo-order', ...tips], options)
  return new Map(stdout.trim().split('\n').map(line => {
    const [id, ...from] = line.split(' ')
    return [id, from]
  }))
}

export function ancestors(parents, tip, stop = new Set()) {
  const seen = new Set(), stack = [tip]
  while (stack.length) {
    const id = stack.pop()
    if (stop.has(id) || seen.has(id)) continue
    seen.add(id)
    stack.push(...parents.get(id))
  }
  return seen
}

// Never mix partial coverage across destinations. A patch in shared history cannot
// prove that a later reapplication of the same change shipped.
export async function coverage(heads, destinations, parents) {
  parents ??= await history([...new Set([...heads, ...destinations])])
  // Beta and main often share most commits. Reuse immutable Git data within this run.
  const paths = new Map(), keys = new Map(), result = new Map()
  if (!heads.length) return result
  for (const target of new Set(destinations)) {
    const held = ancestors(parents, target), missing = new Map(), own = new Set()
    for (const head of new Set(heads)) {
      if (result.has(head)) continue
      if (held.has(head)) result.set(head, target)
      else {
        const commits = [...ancestors(parents, head, held)].filter(id => parents.get(id).length < 2)
        missing.set(head, commits)
        for (const id of commits) own.add(id)
      }
    }
    if (!own.size) continue
    // Propagate one bit per unshipped head in child-first order. Skip the entire
    // shared trunk when looking for equivalent patches on the target.
    const mask = new Map([...missing.keys()].map((id, i) => [id, 1n << BigInt(i)]))
    const headBits = new Map(mask)
    const all = (1n << BigInt(missing.size)) - 1n
    const candidates = []
    for (const [id, from] of parents) {
      const bits = mask.get(id) ?? 0n
      if (bits !== all && held.has(id) && from.length < 2) candidates.push(id)
      for (const parent of from) mask.set(parent, (mask.get(parent) ?? 0n) | bits)
    }
    await patchIndex(own, candidates, paths, keys)
    const copies = new Map()
    for (const id of held) {
      const key = keys.get(id)
      if (key) copies.set(key, [...(copies.get(key) ?? []), id])
    }
    for (const [head, commits] of missing) {
      if (!commits.length || !commits.every(id => copies.has(keys.get(id)))) continue
      if (commits.every(id => copies.get(keys.get(id)).some(copy => !((mask.get(copy) ?? 0n) & headBits.get(head))))) result.set(head, target)
    }
  }
  return result
}
