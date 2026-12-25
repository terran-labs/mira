/**
 * In This Build, drawn: a card for each entry of buildManifest.ts, with the owner's verdict and
 * note on it (sunFeedback.ts), and a bar that counts what has been reviewed and copies it all.
 * What has just landed comes first, each card under a picture drawn on the spot (vignetteRenderer.ts).
 */
import { type BuildAction, type BuildFeature, buildManifest, issueURL, playtestURL } from './buildManifest'
import { FEEDBACK_KEY, VERDICTS, allMarkdown, cardMarkdown, feedbackEvent, loadFeedback, reviewedCount, saveFeedback, setNote, toggleVerdict } from './sunFeedback'
import { specimenPrint } from './specimenPrint'
import { sectionLink } from './routes'
import type { VignetteFrame } from './vignetteRenderer'

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = ''): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

/** The clipboard, or the old way where a frame is not allowed it. Resolves false when neither works. */
async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch { /* fall through */ }
  const area = el('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0'
  document.body.append(area)
  area.select()
  let done = false
  try { done = document.execCommand('copy') } catch { /* no clipboard at all */ }
  area.remove()
  return done
}

/** Verdicts and notes to the game's own event endpoint: never awaited, never retried, silent offline. */
function post(body: unknown): void {
  try {
    const key = [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join('')
    const text = JSON.stringify(body)
    const blob = new Blob([text], { type: 'application/json' })
    if (navigator.sendBeacon?.(`/e?k=${key}`, blob)) return
    void fetch(`/e?k=${key}`, { method: 'POST', body: text, keepalive: true, headers: { 'content-type': 'application/json' } }).catch(() => {})
  } catch { /* never affects the page */ }
}

export function mountShowcase(query: URLSearchParams, portal: boolean, signal: AbortSignal) {
  const cards = document.querySelector<HTMLElement>('.build-cards')!
  const store = (() => { try { return window.localStorage } catch { return null } })()
  const feedback = loadFeedback(store)
  const build = query.get('v') ?? ''

  // The review bar: what has been judged, and everything copied in one press.
  const bar = el('div', 'review-bar')
  bar.setAttribute('role', 'group')
  bar.setAttribute('aria-label', 'Review summary')
  const count = el('strong', 'review-count')
  const said = el('span', 'review-said')
  said.setAttribute('role', 'status')
  const copyAll = el('button', 'review-copy', 'Copy All Feedback')
  copyAll.type = 'button'
  bar.append(count, said, copyAll)
  cards.before(bar)
  const tally = () => { count.textContent = `${reviewedCount(buildManifest, feedback)} / ${buildManifest.length} reviewed` }
  let quiet = 0
  const say = (text: string) => {
    said.textContent = text
    clearTimeout(quiet)
    quiet = window.setTimeout(() => { said.textContent = '' }, 2600)
  }
  const keep = () => { if (!saveFeedback(store, feedback)) say('Kept for this visit only') }
  copyAll.onclick = async () => {
    say(await copyText(allMarkdown(buildManifest, feedback, build)) ? 'Copied all feedback' : 'Could not copy')
    post(feedbackEvent(buildManifest, feedback, build))
  }

  const action = (feature: BuildFeature, a: BuildAction): HTMLElement => {
    if (a.kind === 'galaxy') {
      const button = el('button', 'feature-action', a.label)
      button.type = 'button'
      button.onclick = () => { if (portal) parent.postMessage({ type: 'mira-lab-close' }, location.origin); else location.assign('/') }
      return button
    }
    const link = el('a', 'feature-action')
    if (a.kind === 'inspect') {
      link.textContent = a.label ?? 'Inspect in SolarForge'
      link.href = sectionLink(a.section, query, a.query)
      // shell.ts turns a click on this into a move inside SolarForge, releasing this page first.
      link.dataset.specimen = feature.id
    } else {
      link.textContent = a.label ?? 'Playtest in World'
      link.dataset.playtest = a.planet
      const url = playtestURL(a, new URL(location.href))
      link.href = url.href
      if (portal) link.onclick = event => {
        event.preventDefault()
        parent.postMessage({ type: 'mira-lab-playtest', href: url.href }, location.origin)
      }
    }
    return link
  }

  const pictures: VignetteFrame[] = []
  for (const [index, feature] of buildManifest.entries()) {
    // The landed cards lead the page. The first one without a picture opens the older reviews.
    if (index === 0 || !feature.vignette && buildManifest[index - 1].vignette) {
      cards.append(el('h3', 'cards-title', feature.vignette ? 'Just landed' : 'Still in review'))
    }
    const card = el('article', 'feature-card')
    card.dataset.feature = feature.id
    card.dataset.print = feature.print
    const art = el('div', 'specimen-print')
    art.setAttribute('aria-hidden', 'true')
    art.innerHTML = specimenPrint(feature.print)
    if (feature.vignette) {
      art.classList.add('vignette')
      pictures.push({ id: feature.vignette, host: art })
    }
    const info = el('div', 'feature-info')
    const meta = el('div', 'feature-meta')
    const badge = el('span', 'status-badge', feature.status)
    badge.dataset.status = feature.status
    meta.append(el('small', '', `${feature.category} · #${feature.issues[0]}`), badge)
    const title = el('h3', '', feature.title)
    title.id = `feature-${feature.id}`
    card.setAttribute('aria-labelledby', title.id)
    const look = el('ul', 'look-for')
    for (const cue of feature.lookFor) look.append(el('li', '', cue))
    const actions = el('div', 'feature-actions')
    for (const a of feature.actions) actions.append(action(feature, a))

    // The owner's own: a verdict, a note, and ways to carry them out of here.
    const own = el('div', 'feedback')
    own.setAttribute('role', 'group')
    own.setAttribute('aria-label', `Your feedback on ${feature.title}`)
    const pills = el('div', 'verdicts')
    const buttons = VERDICTS.map(verdict => {
      const pill = el('button', 'verdict', verdict)
      pill.type = 'button'
      pill.dataset.verdict = verdict
      pill.onclick = () => { toggleVerdict(feedback, feature.id, verdict); keep(); paint(); tally() }
      pills.append(pill)
      return pill
    })
    const note = el('textarea', 'follow-up')
    note.rows = 2
    note.placeholder = 'Notes, tweaks, or follow-up...'
    note.setAttribute('aria-label', `Notes on ${feature.title}`)
    note.value = feedback[feature.id]?.note ?? ''
    note.oninput = () => { setNote(feedback, feature.id, note.value); keep() }
    const links = el('div', 'feedback-links')
    const issue = el('a', '', `Open Issue #${feature.issues[0]}`)
    issue.href = issueURL(feature.issues[0])
    issue.target = '_blank'
    issue.rel = 'noopener noreferrer'
    const copy = el('button', '', 'Copy Note')
    copy.type = 'button'
    copy.onclick = async () => { say(await copyText(cardMarkdown(feature, feedback[feature.id])) ? `Copied the note on ${feature.title}` : 'Could not copy') }
    links.append(issue, copy)
    own.append(pills, note, links)
    const previous = el('details', 'previous-feedback')
    previous.append(el('summary', '', 'Earlier feedback'))
    for (const item of feature.previousCards ?? []) {
      const anchor = el('span')
      anchor.id = `feature-${item.id}`
      title.append(anchor)
      const earlier = feedback[item.id]
      if (!earlier) continue
      previous.append(el('h4', '', item.title))
      if (earlier.verdict) previous.append(el('p', '', earlier.verdict))
      if (earlier.note) previous.append(el('p', '', earlier.note))
    }
    if (previous.childElementCount > 1) own.append(previous)
    if (feature.issues.length > 1) {
      const related = el('details', 'related-issues')
      const list = el('div', 'feedback-links')
      for (const number of feature.issues.slice(1)) {
        const link = el('a', '', `#${number}`)
        link.href = issueURL(number)
        link.target = '_blank'
        link.rel = 'noopener noreferrer'
        list.append(link)
      }
      related.append(el('summary', '', 'Related issues'), list)
      own.append(related)
    }
    const paint = () => {
      const verdict = feedback[feature.id]?.verdict
      for (const pill of buttons) pill.setAttribute('aria-pressed', String(pill.dataset.verdict === verdict))
      if (verdict) card.dataset.verdict = verdict
      else delete card.dataset.verdict
    }
    paint()

    if (feature.vignette) {
      const review = el('details', 'review')
      review.append(el('summary', '', 'What to look for, and your notes'), look, own)
      info.append(meta, title, el('p', '', feature.working), actions, review)
    } else info.append(meta, title, el('h4', '', 'What we’re working on'), el('p', '', feature.working), el('h4', '', 'What to look for'), look, actions, own)
    card.append(art, info)
    cards.append(card)
  }
  tally()
  // The page is ready to read and use before the first picture is.
  void import('./vignetteRenderer').then(({ drawVignettes }) => drawVignettes(pictures, signal)).catch(error => {
    if (!signal.aborted) console.error('The card pictures could not be drawn.', error)
  })
  // Another tab of the Sun may have changed it: nothing here reads the key again, so say which key it is for tools.
  cards.dataset.feedbackKey = FEEDBACK_KEY
}
