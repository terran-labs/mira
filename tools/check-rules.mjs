import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseSync, Visitor } from 'vite'

// The five authored Omega models approved in #1025. No wildcard for other meshes.
const omega = new Set(['base', 'standard', 'behemoth', 'leviathan', 'tracks']
  .map(name => `src/vehicles/omega/meshes/omega-${name}.glb`))
const guarded = /^(?:src\/core\/|tools\/lib\/|tests\/helpers\/|tools\/(?:bench-abba|check-rules)\.mjs$)/
const binary = /^(?:src|public)\/.*\.(?:glb|fbx|blend|mp4|mov|webm|avi|gif)$/i
// Match tests/core/agents-docs-hygiene.test.ts so both CI checks protect against truncation.
const GUIDE_BYTES = { root: 12 * 1024, scoped: 8 * 1024, map: 8 * 1024 }

// Match bare paths, Markdown links, inline code and path#export references.
// Installed runner commands and external URLs aren't checkout paths.
function references(text) {
  const local = text.replace(/(?:https?:\/\/|~\/)\S+/g, '')
  const path = /(?:^|[\s`("'\[])([\w.-]+\/[\w./-]*|[\w.-]+\.[a-zA-Z]\w*)(?:#([\w$]+))?/gm
  return Array.from(local.matchAll(path), ([, file, name]) => [file.replace(/\.$/, '').replace(/^\.\//, ''), name])
}

function hasExport(program, name) {
  return program.body.some(node => {
    if (node.type !== 'ExportNamedDeclaration') return false
    const decl = node.declaration
    return decl?.id?.name === name || decl?.declarations?.some(d => d.id.name === name)
      || node.specifiers.some(s => s.exported.name === name)
  })
}

// A selector audit alone misses buttons built before the shell exists. Only
// allow cssText on identifiable non-action elements, even for short variable names.
export function checkActionStyles(file, source) {
  if (!file.startsWith('src/') || file.startsWith('src/dev/')
    || file === 'src/ui/flashCounter.ts' || file === 'src/ui/brand/mira/logoTuner.ts') return []
  const errors = []
  const report = (offset, why) => errors.push(file + ':' + source.slice(0, offset).split('\n').length + ': ' + why)
  for (const match of source.matchAll(/<(?:button|a)\b[^>]*?\sstyle\s*=/gi)) {
    report(match.index, 'Use a class instead of an inline action style')
  }
  if (source.includes('cssText')) {
    const tags = new Map()
    const prop = node => node.computed ? node.property.value : node.property.name
    function remember(target, value) {
      const tag = value && source.slice(value.start, value.end).match(/\bcreateElement(?:NS\([^,]+,\s*|\(\s*)['"]([\w-]+)['"]\s*\)$/)
      tags.set(source.slice(target.start, target.end), tag?.[1]?.toLowerCase())
    }
    new Visitor({
      VariableDeclarator({ id, init }) { remember(id, init) },
      AssignmentExpression({ left, right }) {
        if (left.type !== 'MemberExpression' || prop(left) !== 'cssText') {
          remember(left, right)
          return
        }
        const style = left.object
        const target = style.type === 'MemberExpression' && prop(style) === 'style'
          ? source.slice(style.object.start, style.object.end) : ''
        const tag = tags.get(target)
        if (tag && tag !== 'a' && tag !== 'button') return
        if (file === 'src/core/diagnostics.ts' && target === 'box' && source.slice(right.start, right.end) === 'NOTICE_STYLE') return
        report(left.start, 'Use a CSS class for action states. Cannot verify a non-action target for cssText')
      },
    }).visit(parseSync(file, source).program)
  }
  if (file === 'src/core/noticeAction.ts') {
    const css = source.replace(/\/\*[\s\S]*?\*\//g, '')
    const base = css.match(/\.mira-notice-action\s*\{([^{}]+)\}/)?.[1] ?? ''
    const hover = css.match(/\.mira-notice-action:hover[^{]*\{([^{}]+)\}/)?.[1] ?? ''
    if (!/display:\s*inline-flex\b/.test(base) || !/align-items:\s*center\b/.test(base)) {
      errors.push(file + ': Center the notice icon and label with inline flex')
    }
    if (!/(?:background(?:-color)?|box-shadow):\s*(?!none\b)\S+/.test(hover)) {
      errors.push(file + ': Notice actions need visible hover feedback')
    }
    if (!/<svg\b[^>]*aria-hidden="true"/.test(source) || !/\.innerHTML\s*=\s*noticeIcon\(/.test(source)) {
      errors.push(file + ': Include the notice action icon')
    }
  }
  if (file.endsWith('.css') || source.includes('.mira-notice-action')) {
    const css = source.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const [, selector, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (selector.includes(':hover') && /translateY\(\s*(?!0(?:px)?\s*\))|translate(?:3d)?\([^,]+,\s*-?[1-9]|\btranslate:\s*\S+\s+-?[1-9]/i.test(body)) {
        errors.push(file + ': Hover must keep controls in place (' + selector.trim() + ')')
      }
    }
  }
  return errors
}

export function checkRules(root = fileURLToPath(new URL('../', import.meta.url))) {
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean)
  const tracked = new Set(files)
  const errors = []
  const read = file => readFileSync(join(root, file), 'utf8')
  function parse(file, source) {
    const result = parseSync(file, source)
    for (const error of result.errors) errors.push(`${file}: ${error.message}`)
    return result.program
  }

  const map = read('llms.txt')
  if (Buffer.byteLength(map) > GUIDE_BYTES.map) errors.push(`llms.txt: exceeds ${GUIDE_BYTES.map} bytes`)
  const refs = references(map)
  if (!refs.length) errors.push('llms.txt: missing repository map')
  for (const [file, name] of refs) {
    const dir = file.endsWith('/') ? file : file + '/'
    const exists = statSync(join(root, file), { throwIfNoEntry: false })
    if (!exists || !(exists.isDirectory() ? files.some(f => f.startsWith(dir)) : tracked.has(file))) {
      errors.push(`llms.txt: missing or untracked ${file}`)
    } else if (name && (!exists.isFile() || !hasExport(parse(file, read(file)), name))) {
      errors.push(`llms.txt: missing export ${file}#${name}`)
    }
  }

  if (!tracked.has('AGENTS.md')) errors.push('Missing AGENTS.md')
  for (const file of files) {
    if (binary.test(file) && !omega.has(file)) errors.push(`${file}: forbidden tracked asset`)
    if (/(^|\/)AGENTS\.md$/.test(file)) {
      const cap = file === 'AGENTS.md' ? GUIDE_BYTES.root : GUIDE_BYTES.scoped
      if (statSync(join(root, file)).size > cap) errors.push(`${file}: exceeds ${cap} bytes`)
    }
    if (!/\.(?:[cm]?[jt]sx?|css|html)$/.test(file)) continue
    if (!guarded.test(file) && !file.startsWith('src/')) continue
    const source = read(file)
    errors.push(...checkActionStyles(file, source))
    if (!guarded.test(file) || !/\.[cm]?[jt]s$/.test(file)) continue
    if (!source.includes('catch')) continue
    new Visitor({
      CatchClause({ body }) {
        if (body.body.length || source.slice(body.start + 1, body.end - 1).trim()) return
        const line = source.slice(0, body.start).split('\n').length
        errors.push(`${file}:${line}: empty catch needs an explanation`)
      },
    }).visit(parse(file, source))
  }
  return errors
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const errors = checkRules()
  for (const message of errors) console.error(message)
  if (errors.length) process.exitCode = 1
  else console.log('Repository map, guide sizes, tracked assets, button styles and guarded catches passed.')
}
