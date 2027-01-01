// What the owner asked for, and what became of it (tools/lost-work-ledger.mjs, #1063). Vorteo numbers
// and stores every message he sends before any agent sees it, so the list needs no agent's memory. An
// ask is answered when its words are on an issue that is moving or shipped, when a card he answered is
// on an issue, or when somebody recorded an answer. Everything else is red after an hour. Pure.
import { age } from './ledger-judge.mjs'

const HOUR = 3_600_000
const WINDOW = 8 // words in a row that make a quotation
export const words = (text) => String(text ?? '').toLowerCase().replace(/['\u2018\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
const RELAYED = /^\s*(?:<|(?:from|message from) (?:the\b|vorteo\b)|an installation\b|the installation\b|this session\b|coordinator\b)/i
const HOUSEKEEPING = /^\s*(?:i )?just switched you\b|^\s*account reconnected\b/i
const CARD = /^\s*the owner answered your open question/i

/** One entry per thing he said: relays from other threads, account housekeeping, wordless and very short messages are only counted. */
export function asksFrom(messages) {
  const asks = new Map(), skipped = { relayed: 0, housekeeping: 0, short: 0 }
  for (const m of [...messages].sort((a, b) => a.at - b.at)) {
    if (RELAYED.test(m.text)) { skipped.relayed++; continue }
    if (HOUSEKEEPING.test(m.text)) { skipped.housekeeping++; continue }
    const own = words(m.text)
    if (own.length < 6) { skipped.short++; continue }
    const same = own.join(' ')
    if (asks.has(same)) { asks.get(same).also.push(m.key); continue } // the same words sent to two threads are one ask
    asks.set(same, { ...m, words: own, also: [], kind: CARD.test(m.text) ? 'card' : (m.text.match(/[.?!](?=\s|$)/g) ?? []).every((c) => c === '?') && /\?/.test(m.text) ? 'question' : 'request' })
  }
  return { asks: [...asks.values()], skipped }
}

/** For each ask, the issues that quote it, best first: { key: [number] }. `issues` is [{ number, text }]. */
export function quotedOn(asks, issues) {
  const wanted = new Map()
  for (const ask of asks) for (let i = 0; i <= Math.max(0, ask.words.length - WINDOW); i++) {
    const run = ask.words.slice(i, i + WINDOW).join(' ')
    wanted.has(run) ? wanted.get(run).add(ask.key) : wanted.set(run, new Set([ask.key]))
  }
  const hits = new Map()
  for (const { number, text } of issues) {
    const all = words(text)
    for (let size = 6; size <= WINDOW; size++) for (let i = 0; i + size <= all.length; i++) {
      for (const key of wanted.get(all.slice(i, i + size).join(' ')) ?? []) {
        if (!hits.has(key)) hits.set(key, new Map())
        hits.get(key).set(number, (hits.get(key).get(number) ?? 0) + 1)
      }
    }
  }
  return Object.fromEntries([...hits].map(([key, counts]) => [key, [...counts].sort((a, b) => b[1] - a[1]).map(([n]) => n)]))
}

/** The five answers somebody may record: an issue, a card, a reply, not work, or nothing yet. */
export function parseAnswer(text) {
  const issue = /^#(\d{1,4})\b/.exec(text ?? '')
  if (issue) return { issue: Number(issue[1]), text }
  return /^(?:card|answered|not work)\b/i.test(text ?? '') ? { issue: null, text } : null
}

/**
 * @param asks from asksFrom; `quoted` from quotedOn; `answers` { key: text } recorded by hand
 * @param standing (issue number) => { level, text } or null when the issue is not known
 */
export function judgeAsks({ asks, quoted, answers, standing, threads, now }) {
  const rows = asks.map((ask) => {
    const row = { key: ask.key, at: ask.at, thread: ask.thread, kind: ask.kind, text: ask.text, also: ask.also.length }
    const said = [ask.key, ...ask.also].map((k) => answers[k]).find(Boolean), answer = said ? parseAnswer(said) : null
    const issue = answer?.issue ?? quoted[ask.key]?.[0] ?? null
    if (answer && issue === null) return { ...row, level: 'done', answer: answer.text }
    if (issue !== null) {
      const now_ = standing(issue)
      return now_ ? { ...row, issue, level: now_.level, answer: `#${issue}: ${now_.text}` } : { ...row, issue, level: 'watch', answer: `#${issue}: this run did not see that issue.` }
    }
    if (now - ask.at < HOUR) return { ...row, level: 'watch', answer: `No answer on record yet, ${age(now - ask.at)} after he sent it.` }
    if (ask.kind === 'card') return { ...row, level: 'red', answer: 'He answered a card, and no issue quotes his answer.' }
    const last = threads?.find((t) => t.id === ask.threadId)?.last ?? 0
    if (ask.kind === 'question' && last > ask.at) return { ...row, level: 'watch', answer: 'A question. The thread has worked since, and nothing records the reply.' }
    return { ...row, level: 'red', answer: 'No issue quotes it, and nobody recorded an answer.' }
  })
  const order = { red: 0, watch: 1, owner: 2, ok: 3, parked: 4, done: 5 }
  return rows.sort((a, b) => order[a.level] - order[b.level] || b.at - a.at)
}

/** Where an issue stands, from the ledger's own rows: what makes "it is on an issue" a real answer. */
export function standingOf(issues, rows, attention) {
  return (number) => {
    const issue = issues.get(number)
    if (!issue) return null
    if (issue.state !== 'OPEN') return { level: 'done', text: 'closed.' }
    const mine = rows.filter((r) => r.issue === number && r.branch), best = (level) => mine.find((r) => r.level === level)
    if (issue.labels.includes('needs-owner')) return { level: 'owner', text: 'waits on him.' }
    if (issue.labels.includes('later')) return { level: 'parked', text: 'parked for later.' }
    if (best('ok')) return { level: 'ok', text: best('ok').reasons[0].text }
    if (issue.labels.includes('ready-to-merge') || (mine.length && mine.every((r) => r.level === 'done'))) return { level: 'ok', text: 'accepted or on a beta, and still open.' }
    if (best('red')) return { level: 'red', text: best('red').reasons.at(-1).text }
    const on = attention(number)
    return { level: on.level, text: on.level === 'red' ? `open with no branch. ${on.why}` : on.why }
  }
}
