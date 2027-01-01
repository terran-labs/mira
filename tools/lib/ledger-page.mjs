// The lost work ledger as one page (tools/lost-work-ledger.mjs, #1063): no requests, readable on a
// phone, red first. The page works out its own age when it is opened, so a stale one says so.
import { age, backlogText, DEFAULTS, olderText, shutText, waitsText, when } from './ledger-judge.mjs'

const esc = (text) => String(text ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c])

const SECTIONS = [
  ['older', 'Untouched for over a week, undecided', 'They count toward nothing. Each one still needs somebody to say: push it, park it or drop it.'],
  ['watch', 'Watch', 'Not lost yet.'],
  ['owner', 'Waiting on the owner', ''],
  ['ok', 'In hand', 'Somebody is working, or something is due to wake them.'],
  ['parked', 'Parked on purpose', 'Labelled later, or somebody wrote down what is left or why it is kept.'],
  ['done', 'Shipped, copied, dropped or on the next train', 'Only tidying is left.'],
]

const command = (text) => (/^(git|gh|node) /.test(text) ? `<code>${esc(text)}</code>` : esc(text))
const thread = (w) => `<li>${esc(w.title)} <span class="dim">${esc(w.id.slice(0, 8))}, ${esc(w.status)}, last turn ${esc(when(w.last))}${w.spent ? `, out of ${esc(w.spent)}` : ''}</span></li>`

/** One card for an issue: everything this section says about it, the threads that have it once. */
function card(rows, now) {
  const [first] = rows, who = [...new Map(rows.flatMap((r) => r.who).map((w) => [w.id, w])).values()].slice(0, 4)
  return `<article class="${first.level}">
<h3>${first.issue ? `#${first.issue} ` : ''}${esc(rows.find((r) => r.title)?.title || first.branch || first.path || '')}</h3>
${rows.map((r) => `<div class="row">${r.reasons.map((x) => `<p class="why">${esc(x.text)}</p>`).join('')}
${r.branch || r.path ? `<p class="dim">${esc([r.branch && `${r.branch}${r.tip ? ` at ${r.tip}` : ''}`, r.path, r.at && `${age(now - r.at)} old`, r.ahead && `${r.ahead} commit${r.ahead > 1 ? 's' : ''}`].filter(Boolean).join(', '))}</p>` : ''}
${r.notes?.length ? `<p>${r.notes.map(esc).join(' ')}</p>` : ''}${r.next ? `<p class="next">${command(r.next)}</p>` : ''}</div>`).join('\n')}
${who.length ? `<ul>${who.map(thread).join('')}</ul>` : ''}
</article>`
}

const ask = (a) => `<article class="${a.level}"><p class="why">${esc(a.answer)}</p>
<p class="ask">${esc(a.text.length > 420 ? `${a.text.slice(0, 420)}...` : a.text)}</p>
<p class="dim">${esc(when(a.at))}, ${esc(a.thread)}, ${esc(a.key)}${a.also ? `, sent to ${a.also + 1} threads` : ''}</p></article>`

/** Rows gathered by issue, in the order the first of each appears. */
function byIssue(rows) {
  const groups = new Map()
  for (const row of rows) { const key = row.issue ?? row.key; groups.has(key) ? groups.get(key).push(row) : groups.set(key, [row]) }
  return [...groups.values()]
}

export function page(data) {
  const now = Date.parse(data.at), stops = new Set(data.stoppers)
  const of = (level) => data.rows.filter((r) => r.level === level && !r.closed) // closed work has one line, without a name
  const fold = (title, note, rows, open = false) => (rows.length ? `<details${open ? ' open' : ''}><summary>${esc(title)} <span class="n">${rows.length}</span></summary>${note ? `<p class="dim">${esc(note)}</p>` : ''}${byIssue(rows).map((group) => card(group, now)).join('\n')}</details>` : '')
  const red = of('red')
  const asks = data.asks ?? [], unanswered = asks.filter((a) => a.level === 'red')
  const askFold = (title, rows, open) => (rows.length ? `<details${open ? ' open' : ''}><summary>${title} <span class="n">${rows.length}</span></summary>${rows.map(ask).join('\n')}</details>` : '')
  const trees = data.treesAt ? `Worktrees last checked ${when(data.treesAt)}, ${age(now - data.treesAt)} before this page was built.${data.oldestReadAt && data.treesAt - data.oldestReadAt > 3_600_000 ? ` Files that are all saved and have not changed for a week are read less often: the oldest of those readings is from ${when(data.oldestReadAt)}.` : ''}` : 'Worktrees have never been checked: work on this disk only is not on this page.'
  const jobs = data.nexusAt ? `Nexus jobs last read ${when(data.nexusAt)}.` : 'The Nexus jobs have not been read in a form this page can use: a pass that hid a failure is not on it.'
  const hidden = data.hidden && Object.values(data.hidden).reduce((a, b) => a + b, 0)
  const spent = Object.entries(data.accounts ?? {}).flatMap(([account, scopes]) => scopes.filter((s) => s.percent >= 85 && now - s.at < 7_200_000).map((s) => `${account.replace(/-account-(\w{8})[\w-]*/, ' $1')} ${s.scope.replaceAll('_', ' ')} ${Math.round(s.percent)}%`))
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Lost work ledger</title>
<style>
:root{color-scheme:light dark;--bg:#f6f5f2;--card:#fff;--ink:#1c1b19;--dim:#6b6760;--line:#dedad2;--red:#b3261e;--amber:#8a5a00;--ok:#2d6a3e}
@media(prefers-color-scheme:dark){:root{--bg:#151412;--card:#201e1b;--ink:#eeeae2;--dim:#a29c91;--line:#37342f;--red:#ff8a80;--amber:#f0b95a;--ok:#86cf9a}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.45 system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:16px 16px 64px}h1{font-size:1.5rem;line-height:1.2;margin:.2em 0}h1.no{color:var(--red)}h1.yes{color:var(--ok)}
h2{font-size:1.15rem;margin:1.6em 0 .4em}h3{font-size:1rem;line-height:1.3;margin:0 0 .3em}p{margin:.25em 0}ul{margin:.3em 0;padding-left:1.1em}
article{background:var(--card);border:1px solid var(--line);border-left:5px solid var(--line);border-radius:8px;padding:12px 14px;margin:10px 0;overflow-wrap:anywhere}
article.red{border-left-color:var(--red)}article.watch,article.owner{border-left-color:var(--amber)}article.ok,article.done{border-left-color:var(--ok)}
.dim{color:var(--dim);font-size:.88rem}.why{font-weight:600}.ask{white-space:pre-line}.row+.row{border-top:1px solid var(--line);margin-top:10px;padding-top:10px}
.next code{display:block;background:var(--bg);border:1px solid var(--line);border-radius:6px;padding:8px;font-size:.82rem;white-space:pre-wrap;user-select:all}
summary{cursor:pointer;font-weight:600;padding:12px 0;font-size:1.05rem}.n{color:var(--dim);font-weight:400}.problem{border:1px solid var(--red);border-radius:8px;padding:10px 12px;margin:10px 0}
#old{display:none}
</style></head><body><main>
<p class="problem" id="old"></p>
<h1 class="${data.stopped || data.scratched || data.lost ? 'no' : 'yes'}">${data.waiting ? `<span id="wait">${esc(waitsText(data))}</span>` : ''}${esc(data.headline)}</h1>
<p class="dim">Built ${esc(when(now))} Pacific in ${data.seconds} seconds.${data.beta ? ` Newest beta: ${esc(data.beta.version)}.` : ''}</p>
${data.backlog ? `<p class="problem" id="backlog">${esc(backlogText(data.backlog))}</p>` : ''}
${data.older ? `<p class="problem" id="older">${esc(olderText(data.older))}</p>` : ''}
${data.shut ? `<p class="dim" id="shut">${esc(shutText(data.shut))}</p>` : ''}
<p id="trees" class="${data.treesAt && now - data.treesAt <= DEFAULTS.treesMs ? 'dim' : 'problem'}">${esc(trees)}</p>
${data.nexusAt === undefined ? '' : `<p class="${data.nexusAt && now - data.nexusAt <= DEFAULTS.nexusMs ? 'dim' : 'problem'}">${esc(jobs)}</p>`}
${unanswered.length ? `<p>${unanswered.length} of his requests have no answer or nobody on them: see the end of this page.</p>` : ''}
${data.problems.map((p) => `<p class="problem">${esc(p.text)}</p>`).join('\n')}
${data.actions.length ? `<h2>Done by this run</h2><ul>${data.actions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : ''}
${fold('Red, and older than two hours', 'These stop new work. Give each one a builder, ship it, park it (label its issue later, or write on the issue: Parked: `<tip>` on `<branch>` (what is left)), or drop it.', red.filter((r) => stops.has(r.key)), true)}
${fold('Red, not counted yet', `Work less than two hours old${data.start ? `, or older work less than two hours after the rule started, ${when(data.start)}` : ''}.`, red.filter((r) => !stops.has(r.key) && !r.backlog), true)}
${fold('From before the start: commits that wait for a push, or a decision to drop them', '', red.filter((r) => r.backlog === 'push'))}
${fold('From before the start: files that wait for the backup', '', red.filter((r) => r.backlog === 'backup'))}
${fold('Known faults, parked', 'Somebody called each one real and wrote on its issue what is left. They stop no new work, and their branches cannot be accepted.', data.rows.filter((r) => r.known))}
${SECTIONS.map(([level, title, note]) => fold(title, note, of(level).filter((r) => !r.known))).join('\n')}
${data.meant?.length ? `<details><summary>Nexus failures taken as deliberate <span class="n">${data.meant.length}</span></summary><p class="dim">Each job said so in the words quoted here. If one was a real failure: node tools/lost-work-ledger.mjs --answer 1224-093409-run-3c2d797ad "real ..."</p><ul>${data.meant.map((j) => `<li>${j.issue ? `#${j.issue} ` : ''}${esc(j.job)} <span class="dim">${esc(j.words)}</span></li>`).join('')}</ul></details>` : ''}
${data.asks ? `<h2 id="asks">What the owner asked for, last seven days</h2>
<p>${asks.length - unanswered.length} of ${asks.length} are on an issue that is moving, shipped or answered. ${unanswered.length} are not.</p>
${unanswered.length ? `<p class="dim">Record an answer with: node tools/lost-work-ledger.mjs --answer 1a2b3c4d:12 "#1012" (or "card ...", "answered ...", "not work ...").</p>` : ''}
${askFold('Red', unanswered, true)}${askFold('Not settled', asks.filter((a) => a.level === 'watch' || a.level === 'owner'))}${askFold('In hand', asks.filter((a) => a.level === 'ok' || a.level === 'parked'))}${askFold('Done', asks.filter((a) => a.level === 'done'))}
<p class="dim">Not listed: ${data.skipped.relayed} messages from other agents, ${data.skipped.housekeeping} about accounts, ${data.skipped.short} under six words or with no words. "On an issue" means eight of his words in a row are quoted there.</p>` : ''}
<h2>What this run looked at</h2>
<p class="dim">${data.treesAt ? 'Worktrees: as the local rescue found them. A commit whose change is on GitHub under another commit id is not counted.' : 'Worktrees: not read.'}
${hidden ? ` Nexus called ${hidden} jobs passed although a test or a check in them failed: ${esc([['open', 'still red'], ['passed', 'passed later'], ['meant', 'meant to fail'], ['settled', 'settled by hand']].filter(([k]) => data.hidden[k]).map(([k, words]) => `${data.hidden[k]} ${words}`).join(', '))}.` : ''}
${spent.length ? ` Accounts at 85 percent or more: ${esc(spent.join('; '))}.` : ''} A pause written only as a sentence cannot be read: it shows as nothing due to wake the thread.</p>
</main><script>
var w=Date.now()-${data.waiting ?? 0}<${DEFAULTS.waitMs},l=document.getElementById('wait');if(l&&!w)l.remove()
var m=Math.round((Date.now()-${now})/60000);if(m>120){var o=document.getElementById('old');o.style.display='block';o.textContent='This page is '+(m<2880?Math.round(m/60)+' hours':Math.round(m/1440)+' days')+' old. '+(w?'It is built again when the release has ended.':'The run that rebuilds it has stopped.')}
var t=${data.treesAt ?? 0};if(t&&Date.now()-t>${DEFAULTS.treesMs})document.getElementById('trees').className='problem'
</script></body></html>
`
}
