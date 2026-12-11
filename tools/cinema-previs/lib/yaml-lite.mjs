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
