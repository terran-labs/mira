import { afterEach, describe, expect, it, vi } from 'vitest'
import { ToastStack } from '../../src/ui/ToastStack'

interface FakeElement {
  tagName: string
  className: string
  hidden: boolean
  dataset: Record<string, string>
  children: FakeElement[]
  classList: {
    add: (...names: string[]) => void
    remove: (...names: string[]) => void
    toggle: (name: string, force?: boolean) => boolean
    contains: (name: string) => boolean
  }
  append: (...nodes: FakeElement[]) => void
  replaceChildren: (...nodes: FakeElement[]) => void
  remove: () => void
  textContent: string
  parent: FakeElement | null
}

function makeFakeElement(tag: string): FakeElement {
  const classes = new Set<string>()
  let text = ''
  const el: FakeElement = {
    tagName: tag.toUpperCase(),
    get className() { return [...classes].join(' ') },
    set className(v: string) { classes.clear(); for (const c of v.split(/\s+/).filter(Boolean)) classes.add(c) },
    hidden: false,
    dataset: {},
    children: [],
    parent: null,
    classList: {
      add(...names: string[]) { for (const n of names) classes.add(n) },
      remove(...names: string[]) { for (const n of names) classes.delete(n) },
      toggle(name: string, force?: boolean) {
        const on = force === undefined ? !classes.has(name) : force
        if (on) classes.add(name)
        else classes.delete(name)
        return on
      },
      contains(name: string) { return classes.has(name) },
    },
    append(...nodes: FakeElement[]) {
      for (const n of nodes) { n.parent = el; el.children.push(n) }
    },
    replaceChildren(...nodes: FakeElement[]) {
      el.children.length = 0
      for (const n of nodes) { n.parent = el; el.children.push(n) }
    },
    remove() {
      if (!el.parent) return
      const idx = el.parent.children.indexOf(el)
      if (idx >= 0) el.parent.children.splice(idx, 1)
      el.parent = null
    },
    get textContent() { return el.children.length ? el.children.map(c => c.textContent).join('') : text },
    set textContent(v: string) { text = v; el.children.length = 0 },
  }
  return el
}

afterEach(() => vi.useRealTimers())

describe('World reset and identical toast deduplication', () => {
  it('updates keyed world-reset toast in place so repeated resets never stack duplicates', () => {
    vi.useFakeTimers()
    const prevDoc = globalThis.document
    globalThis.document = { createElement: (tag: string) => makeFakeElement(tag) } as unknown as Document
    try {
      const container = makeFakeElement('div')
      const stack = new ToastStack(container as unknown as HTMLElement)
      const id1 = stack.show('World reset to defaults.', { key: 'world-reset' })
      const id2 = stack.show('World reset to defaults.', { key: 'world-reset' })
      const id3 = stack.show('Sliders locked by host.', { key: 'world-reset' })

      expect(id2).toBe(id1)
      expect(id3).toBe(id1)
      expect(stack.count).toBe(1)
      expect(container.children).toHaveLength(1)
      expect(container.children[0].dataset.toastKey).toBe('world-reset')
      expect(stack.activeTexts()).toEqual(['Sliders locked by host.'])
      stack.dispose()
    } finally {
      globalThis.document = prevDoc
    }
  })

  it('deduplicates identical active unkeyed toasts in place while preserving distinct unkeyed messages', () => {
    vi.useFakeTimers()
    const prevDoc = globalThis.document
    globalThis.document = { createElement: (tag: string) => makeFakeElement(tag) } as unknown as Document
    try {
      const container = makeFakeElement('div')
      const stack = new ToastStack(container as unknown as HTMLElement)
      const first = stack.show('World reset to defaults.')
      const dup1 = stack.show('World reset to defaults.')
      const dup2 = stack.show('World reset to defaults.')
      const other = stack.show('Invite link copied.')

      expect(dup1).toBe(first)
      expect(dup2).toBe(first)
      expect(other).not.toBe(first)
      expect(stack.count).toBe(2)
      expect(container.children).toHaveLength(2)
      expect(stack.activeTexts()).toEqual(['World reset to defaults.', 'Invite link copied.'])
      stack.dispose()
    } finally {
      globalThis.document = prevDoc
    }
  })
})
