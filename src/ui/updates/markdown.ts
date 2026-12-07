/**
 * A small, safe Markdown renderer for release notes: headings, paragraphs, lists, tables,
 * links, bold, italics and inline code. It parses to a plain tree, then builds DOM nodes with
 * textContent, so nothing in the feed is ever parsed as HTML: a <script> tag is shown as text.
 * Links keep only http, https and mailto addresses and site paths; anything else (javascript:,
 * data:) becomes plain text. Links open in a new tab with rel="noopener noreferrer".
 */
export type Inline =
  | { t: 'text'; v: string }
  | { t: 'code'; v: string }
  | { t: 'strong' | 'em'; c: Inline[] }
  | { t: 'link'; href: string | null; c: Inline[] }
export type Block =
  | { t: 'h'; level: number; c: Inline[] }
  | { t: 'p'; c: Inline[] }
  | { t: 'ul' | 'ol'; items: Inline[][] }
  | { t: 'table'; head: Inline[][]; rows: Inline[][][] }

const SAFE_HTTP = /^(https?:\/\/|mailto:)/i
const SAFE_REL = /^[/?#]/

/** The address if it is safe to follow, else null. */
export function safeHref(raw: string): string | null {
  const href = raw.trim()
  if (SAFE_HTTP.test(href)) return href
  if (SAFE_REL.test(href) && !href.startsWith('//')) return href
  return null
}

const INLINE = /(`+)([\s\S]*?)\1|\*\*(?=\S)([\s\S]+?)\*\*|\[([^\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])|(?<![\w*])\*(?=\S)([^*]+?)\*(?!\w)|(?<![\w_])_(?=\S)([^_]+?)_(?!\w)/g
const HAS_INLINE_MARKER = /[`*[_:]/

export function parseInline(text: string): Inline[] {
  if (!text) return []
  if (!HAS_INLINE_MARKER.test(text)) return [{ t: 'text', v: text }]
  const out: Inline[] = []
  let last = 0
  const push = (node: Inline) => {
    const prev = out[out.length - 1]
    if (node.t === 'text' && prev?.t === 'text') prev.v += node.v; else if (node.t !== 'text' || node.v) out.push(node)
  }
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) push({ t: 'text', v: text.slice(last, m.index) })
    last = m.index! + m[0].length
    if (m[1] !== undefined) push({ t: 'code', v: m[2].trim() })
    else if (m[3] !== undefined) push({ t: 'strong', c: parseInline(m[3]) })
    else if (m[4] !== undefined) push({ t: 'link', href: safeHref(m[5]), c: parseInline(m[4]) })
    else if (m[6] !== undefined) push({ t: 'link', href: safeHref(m[6]), c: [{ t: 'text', v: m[6] }] })
    else push({ t: 'em', c: parseInline(m[7] ?? m[8]) })
  }
  if (last < text.length) push({ t: 'text', v: text.slice(last) })
  return out
}

const cells = (row: string) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => parseInline(cell.trim()))
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const BULLET = /^\s*[-*+]\s+(.*)$/, NUMBER = /^\s*\d+[.)]\s+(.*)$/
const HEADING = /^(#{1,6})\s+(.*?)\s*#*\s*$/, HEADING_START = /^#{1,6}\s/

export function parseMarkdown(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n')
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i], trimmed = line.trim()
    if (!trimmed) { i++; continue }
    const heading = HEADING.exec(line)
    if (heading) { blocks.push({ t: 'h', level: heading[1].length, c: parseInline(heading[2]) }); i++; continue }
    if (trimmed.startsWith('|') && TABLE_RULE.test(lines[i + 1] ?? '')) {
      const head = cells(trimmed), rows: Inline[][][] = []
      i += 2
      while (i < lines.length) {
        const rowTrimmed = lines[i].trim()
        if (!rowTrimmed.startsWith('|')) break
        rows.push(cells(rowTrimmed))
        i++
      }
      blocks.push({ t: 'table', head, rows })
      continue
    }
    const kind = BULLET.test(line) ? 'ul' : NUMBER.test(line) ? 'ol' : null
    if (kind) {
      // One level: nested items join the list, and an indented line continues its item.
      const items: string[] = []
      while (i < lines.length) {
        const cur = lines[i], curTrimmed = cur.trim()
        if (!curTrimmed) break
        const item = BULLET.exec(cur) ?? NUMBER.exec(cur)
        if (item) items.push(item[1]); else items[items.length - 1] += ` ${curTrimmed}`
        i++
      }
      blocks.push({ t: kind, items: items.map(parseInline) })
      continue
    }
    const text: string[] = []
    while (i < lines.length) {
      const cur = lines[i], curTrimmed = cur.trim()
      if (!curTrimmed || HEADING_START.test(cur) || BULLET.test(cur) || NUMBER.test(cur)) break
      text.push(curTrimmed)
      i++
    }
    blocks.push({ t: 'p', c: parseInline(text.join(' ')) })
  }
  return blocks
}

function appendInline(parent: Node, nodes: readonly Inline[], doc: Document): void {
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]
    if (node.t === 'text') { parent.appendChild(doc.createTextNode(node.v)); continue }
    if (node.t === 'code') { const el = doc.createElement('code'); el.textContent = node.v; parent.appendChild(el); continue }
    if (node.t === 'link') {
      if (!node.href) { const span = doc.createElement('span'); appendInline(span, node.c, doc); parent.appendChild(span); continue }
      const a = doc.createElement('a'); a.href = node.href; a.target = '_blank'; a.rel = 'noopener noreferrer'
      appendInline(a, node.c, doc); parent.appendChild(a); continue
    }
    const el = doc.createElement(node.t === 'strong' ? 'strong' : 'em')
    appendInline(el, node.c, doc); parent.appendChild(el)
  }
}

/**
 * Build the notes as DOM. Headings start at `top` (h4 under About's own h2 and h3), so a
 * release's "### Features" never outranks the page it sits in.
 */
export function renderMarkdown(source: string, doc: Document = document, top = 4): DocumentFragment {
  const fragment = doc.createDocumentFragment()
  const blocks = parseMarkdown(source)
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (block.t === 'h') {
      const el = doc.createElement(`h${Math.min(6, top + Math.max(0, block.level - 3))}`); appendInline(el, block.c, doc); fragment.appendChild(el)
    } else if (block.t === 'p') {
      const el = doc.createElement('p'); appendInline(el, block.c, doc); fragment.appendChild(el)
    } else if (block.t === 'table') {
      const table = doc.createElement('table'), thead = doc.createElement('thead'), tbody = doc.createElement('tbody'), head = doc.createElement('tr')
      for (const cell of block.head) { const th = doc.createElement('th'); appendInline(th, cell, doc); head.appendChild(th) }
      thead.appendChild(head)
      for (const row of block.rows) { const tr = doc.createElement('tr'); for (const cell of row) { const td = doc.createElement('td'); appendInline(td, cell, doc); tr.appendChild(td) } tbody.appendChild(tr) }
      table.append(thead, tbody)
      const wrap = doc.createElement('div'); wrap.className = 'update-table'; wrap.appendChild(table); fragment.appendChild(wrap)
    } else {
      const list = doc.createElement(block.t)
      for (const item of block.items) { const li = doc.createElement('li'); appendInline(li, item, doc); list.appendChild(li) }
      fragment.appendChild(list)
    }
  }
  return fragment
}
