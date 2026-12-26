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
    if (!guarded.test(file) || !/\.[cm]?[jt]s$/.test(file)) continue
    const source = read(file)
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
  else console.log('Repository map, guide sizes, tracked assets and guarded catches passed.')
}
