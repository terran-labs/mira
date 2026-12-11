/**
 * Enough YAML to read an edit description (tools/cinema-edit, weeks/<week>/shots*.yaml) without a
 * dependency: block mappings and sequences by indentation, `# comments`, plain, single- and
 * double-quoted scalars, and flow `[ ]` and `{ }` on one line. Not anchors, tags or block
 * scalars (`|`, `>`); a file that uses them should be given as JSON instead. Read only.
 */

function stripComment(line) {
  let quote = null
  for (let i = 0; i < line.length; i++) {
    const c = line[i]
    if (quote) { if (c === quote) quote = null; else if (c === '\\' && quote === '"') i++; continue }
    if (c === '"' || c === "'") quote = c
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i)
  }
  return line
}

export function scalar(text) {
  const t = text.trim()
  if (t === '' || t === '~' || t === 'null') return null
  if (t === 'true') return true
  if (t === 'false') return false
  if (/^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/.test(t)) return Number(t)
  if (t.startsWith('"')) return JSON.parse(t)
  if (t.startsWith("'")) return t.slice(1, -1).replace(/''/g, "'")
  if (t.startsWith('[') || t.startsWith('{')) return flow(t)
  return t
}

/** One flow collection, `[a, b]` or `{ k: v }`, nesting allowed. */
function flow(text) {
  let i = 0
  const ws = () => { while (i < text.length && /\s/.test(text[i])) i++ }
  const value = () => {
    ws()
    if (text[i] === '[') {
      i++; const out = []
      for (;;) { ws(); if (text[i] === ']') { i++; return out } out.push(value()); ws(); if (text[i] === ',') i++ }
    }
    if (text[i] === '{') {
      i++; const out = {}
      for (;;) {
        ws(); if (text[i] === '}') { i++; return out }
        const key = atom(true); ws(); if (text[i] === ':') i++
        out[key] = value(); ws(); if (text[i] === ',') i++
      }
    }
    return scalar(atom(false))
  }
  const atom = (isKey) => {
    ws()
    const q = text[i]
    if (q === '"' || q === "'") {
      const start = i++
      while (i < text.length && text[i] !== q) { if (text[i] === '\\' && q === '"') i++; i++ }
      i++
      const raw = text.slice(start, i)
      return isKey ? scalar(raw) : raw
    }
    const start = i
    while (i < text.length && !(isKey ? /[:,}\]]/ : /[,}\]]/).test(text[i])) i++
    return text.slice(start, i).trim()
  }
  const out = value()
  return out
}

/** A `key: value` split at the first colon followed by a space or the line's end, outside quotes. */
function splitKey(content) {
  let quote = null
  for (let i = 0; i < content.length; i++) {
    const c = content[i]
    if (quote) { if (c === quote) quote = null; continue }
    if (c === '"' || c === "'") quote = c
    else if (c === '{' || c === '[') return null
    else if (c === ':' && (i + 1 === content.length || content[i + 1] === ' ')) return [String(scalar(content.slice(0, i))), content.slice(i + 1).trim()]
  }
  return null
}

export function parseYaml(text) {
  const lines = []
  for (const raw of String(text).split(/\r?\n/)) {
    const body = stripComment(raw).replace(/\s+$/, '')
    if (!body.trim() || body.trim() === '---') continue
    lines.push({ indent: body.length - body.trimStart().length, content: body.trim() })
  }
  let at = 0
  const block = (indent) => {
    const first = lines[at]
    if (!first || first.indent < indent) return null
    return first.content.startsWith('- ') || first.content === '-' ? sequence(first.indent) : mapping(first.indent)
  }
  const sequence = (indent) => {
    const out = []
    while (at < lines.length && lines[at].indent === indent && (lines[at].content.startsWith('- ') || lines[at].content === '-')) {
      const rest = lines[at].content.slice(1).trim()
      if (!rest) { at++; out.push(block(indent + 1)); continue }
      if (splitKey(rest)) { lines[at] = { indent: indent + 2, content: rest }; out.push(mapping(indent + 2)); continue }
      at++; out.push(scalar(rest))
    }
    return out
  }
  const mapping = (indent) => {
    const out = {}
    while (at < lines.length && lines[at].indent === indent && !lines[at].content.startsWith('- ')) {
      const kv = splitKey(lines[at].content)
      if (!kv) throw new Error(`yaml-lite: cannot read line ${JSON.stringify(lines[at].content)}`)
      const [key, value] = kv
      at++
      if (value === '|' || value === '>' || value.startsWith('&') || value.startsWith('!')) throw new Error(`yaml-lite: ${key} uses ${value}, which this reader does not support; give the file as JSON`)
      if (value) out[key] = scalar(value)
      else {
        const next = lines[at]
        out[key] = next && (next.indent > indent || (next.indent === indent && next.content.startsWith('- '))) ? block(next.indent) : null
      }
    }
    return out
  }
  return block(0) ?? {}
}

/**
 * Set `key: value` in entry `index` of `cuts.<cut>.timeline` in an edit description's text, in
 * place: the rest of the file (comments, order, layout) is left as it was. Block entries
 * (`- shot: x` then `  in: 1` lines) and flow entries (`- { shot: x, in: 1 }`) are both handled;
 * a key the entry lacks is added. The result is read back and must hold the value, or this throws.
 */
export function setTimelineValue(text, cut, index, key, value) {
  const lines = String(text).split('\n')
  const indentOf = (l) => l.length - l.trimStart().length
  const meaningful = (l) => stripComment(l).trim() !== ''
  const find = (from, to, re, minIndent) => {
    for (let i = from; i < to; i++) {
      if (!meaningful(lines[i])) continue
      if (indentOf(lines[i]) < minIndent) return -1
      if (re.test(lines[i])) return i
    }
    return -1
  }
  const blockEnd = (start) => {
    const ind = indentOf(lines[start])
    for (let i = start + 1; i < lines.length; i++) if (meaningful(lines[i]) && indentOf(lines[i]) <= ind) return i
    return lines.length
  }
  const cutsAt = find(0, lines.length, /^cuts:\s*(#.*)?$/, 0)
  if (cutsAt < 0) throw new Error('setTimelineValue: no cuts')
  const esc = cut.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const cutAt = find(cutsAt + 1, blockEnd(cutsAt), new RegExp(`^\\s+${esc}:\\s*(#.*)?$`), 1)
  if (cutAt < 0) throw new Error(`setTimelineValue: no cut ${cut} written in block style`)
  const tlAt = find(cutAt + 1, blockEnd(cutAt), /^\s+timeline:\s*(#.*)?$/, indentOf(lines[cutAt]) + 1)
  if (tlAt < 0) throw new Error(`setTimelineValue: cut ${cut} has no block timeline`)
  // Items: lines starting "- " at the first item's indent, up to the end of the timeline's block.
  let items = [], itemIndent = null
  for (let i = tlAt + 1; i < lines.length; i++) {
    if (!meaningful(lines[i])) continue
    const ind = indentOf(lines[i])
    if (ind < indentOf(lines[tlAt]) || (ind === indentOf(lines[tlAt]) && !lines[i].trimStart().startsWith('- '))) break
    if (lines[i].trimStart().startsWith('- ') && (itemIndent === null || ind === itemIndent)) { itemIndent = ind; items.push(i) }
    else if (itemIndent !== null && ind < itemIndent) break
  }
  const start = items[index]
  if (start === undefined) throw new Error(`setTimelineValue: no timeline entry ${index}`)
  const end = items[index + 1] ?? (() => { for (let i = start + 1; i < lines.length; i++) if (meaningful(lines[i]) && indentOf(lines[i]) <= itemIndent) return i; return lines.length })()
  const v = String(value)
  const keyRe = new RegExp(`(^|[\\s{,])(${key}:\\s*)([^,}\\s#]+)`)
  let done = false
  for (let i = start; i < end && !done; i++) {
    const body = stripComment(lines[i]), rest = lines[i].slice(body.length)
    if (keyRe.test(body)) { lines[i] = body.replace(keyRe, (_, a, b) => `${a}${b}${v}`) + rest; done = true }
  }
  if (!done) {
    const first = stripComment(lines[start])
    if (/\{.*\}\s*$/.test(first)) lines[start] = first.replace(/\s*\}\s*$/, `, ${key}: ${v} }`) + lines[start].slice(first.length)
    else lines.splice(start + 1, 0, `${' '.repeat(itemIndent + 2)}${key}: ${v}`)
  }
  const out = lines.join('\n')
  const check = parseYaml(out)?.cuts?.[cut]?.timeline?.[index]?.[key]
  if (String(check) !== String(scalar(v))) throw new Error(`setTimelineValue: ${key} did not read back as ${v}`)
  return out
}
