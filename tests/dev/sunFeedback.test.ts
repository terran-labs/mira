import { describe, expect, it } from 'vitest'
import { buildManifest } from '../../src/dev/theLab/buildManifest'
import {
  FEEDBACK_KEY, VERDICTS, type Feedback, allMarkdown, cardMarkdown, feedbackEvent, loadFeedback, reviewedCount, saveFeedback, setNote, toggleVerdict,
} from '../../src/dev/theLab/sunFeedback'

/** A stand-in for localStorage. */
const memory = (initial: Record<string, string> = {}) => {
  const data = { ...initial }
  return { data, getItem: (k: string) => data[k] ?? null, setItem: (k: string, v: string) => { data[k] = v } }
}
const [first, second, third] = buildManifest

describe('Sun feedback', () => {
  it('is kept under one key and survives leaving and coming back', () => {
    expect(FEEDBACK_KEY).toBe('mira.sunFeedback.v1')
    expect([...VERDICTS]).toEqual(['Approve', 'Needs Work', 'Turn Off'])
    const store = memory(), feedback: Feedback = {}
    toggleVerdict(feedback, first.id, 'Approve')
    setNote(feedback, second.id, 'Fins are too pale.\nTry more glow.')
    expect(saveFeedback(store, feedback)).toBe(true)
    // A new visit reads what the last one wrote.
    expect(loadFeedback(memory(store.data))).toEqual({ [first.id]: { verdict: 'Approve' }, [second.id]: { note: 'Fins are too pale.\nTry more glow.' } })
  })

  it('reads anything malformed as no feedback, and says when it cannot be kept', () => {
    for (const raw of ['', 'not json', '[]', '"x"', 'null', '{"a":5}', '{"a":{"verdict":"Maybe","note":7}}', '{"a":{"note":"   "}}']) {
      expect(loadFeedback(memory({ [FEEDBACK_KEY]: raw })), raw).toEqual({})
    }
    expect(loadFeedback(null)).toEqual({})
    expect(loadFeedback({ getItem() { throw new Error('blocked') }, setItem() {} })).toEqual({})
    expect(saveFeedback(null, {})).toBe(false)
    expect(saveFeedback({ getItem: () => null, setItem() { throw new Error('full') } }, {})).toBe(false)
  })

  it('toggles a verdict, replaces it with another, and forgets an emptied card', () => {
    const feedback: Feedback = {}
    expect(toggleVerdict(feedback, first.id, 'Needs Work')).toEqual({ verdict: 'Needs Work' })
    expect(toggleVerdict(feedback, first.id, 'Turn Off')).toEqual({ verdict: 'Turn Off' })
    expect(toggleVerdict(feedback, first.id, 'Turn Off')).toEqual({})
    expect(feedback).toEqual({})
    setNote(feedback, first.id, 'keep')
    toggleVerdict(feedback, first.id, 'Approve')
    setNote(feedback, first.id, '  ')
    expect(feedback).toEqual({ [first.id]: { verdict: 'Approve' } })
  })

  it('counts a card as reviewed once it has a verdict', () => {
    const feedback: Feedback = {}
    setNote(feedback, first.id, 'thinking')
    expect(reviewedCount(buildManifest, feedback)).toBe(0)
    toggleVerdict(feedback, first.id, 'Approve')
    toggleVerdict(feedback, second.id, 'Turn Off')
    toggleVerdict(feedback, 'not-a-card', 'Approve')
    expect(reviewedCount(buildManifest, feedback)).toBe(2)
  })

  it('writes one card as a line of Markdown', () => {
    expect(cardMarkdown(first, { verdict: 'Approve', note: 'Lovely.\nShip it.' })).toBe(`- **Approve**: ${first.title} (${first.issues.map(n => `#${n}`).join(' ')}): Lovely. / Ship it.`)
    expect(cardMarkdown(first, undefined)).toBe(`- **No verdict**: ${first.title} (${first.issues.map(n => `#${n}`).join(' ')})`)
  })

  it('writes everything as Markdown grouped by verdict, with what is left', () => {
    const feedback: Feedback = {}
    toggleVerdict(feedback, second.id, 'Approve')
    toggleVerdict(feedback, first.id, 'Needs Work'); setNote(feedback, first.id, 'Too bright at noon')
    setNote(feedback, third.id, 'Come back to this')
    const text = allMarkdown(buildManifest, feedback, '26.12.700')
    const lines = text.split('\n')
    expect(lines[0]).toBe('## Forge feedback on 26.12.700')
    expect(lines[1]).toBe(`2 / ${buildManifest.length} reviewed`)
    const at = (heading: string) => lines.indexOf(heading)
    expect(at('### Approve')).toBeGreaterThan(0)
    expect(at('### Needs Work')).toBeGreaterThan(at('### Approve'))
    expect(at('### Turn Off')).toBe(-1)
    expect(at('### Notes without a verdict')).toBeGreaterThan(at('### Needs Work'))
    expect(at('### Not reviewed')).toBeGreaterThan(at('### Notes without a verdict'))
    expect(lines).toContain(`- ${first.title} (${first.issues.map(n => `#${n}`).join(' ')}): Too bright at noon`)
    expect(lines).toContain(`- ${third.title} (${third.issues.map(n => `#${n}`).join(' ')}): Come back to this`)
    // Every card appears exactly once.
    for (const f of buildManifest) expect(lines.filter(l => l.startsWith(`- ${f.title} (`)).length, f.id).toBe(1)
    expect(allMarkdown(buildManifest, {}).split('\n')[0]).toBe('## Forge feedback')
  })

  it('sends only the cards with feedback, by id and issue', () => {
    const feedback: Feedback = {}
    toggleVerdict(feedback, first.id, 'Approve')
    const event = feedbackEvent(buildManifest, feedback, 'b')
    expect(event).toEqual({ event: 'sun_feedback', build: 'b', reviewed: 1, of: buildManifest.length, cards: [{ id: first.id, issue: first.issues[0], verdict: 'Approve' }] })
  })
})
