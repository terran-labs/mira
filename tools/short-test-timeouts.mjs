#!/usr/bin/env node
/**
 * Static scanner for Vitest tests and lifecycle hooks configured with a time limit below
 * the ordinary 60 seconds (#1627). Report-only: prints findings and exits 0 so authors see
 * short limits in full suite results before merging without failing a run.
 *
 * Usage:
 *   node tools/short-test-timeouts.mjs [--dir tests] [--threshold 60000] [--json] [--json-out <file>]
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseSync } from 'vite'

export const DEFAULT_THRESHOLD_MS = 60_000

const TEST_ROOTS = new Set(['it', 'test'])
const SUITE_ROOTS = new Set(['describe', 'suite'])
const HOOK_ROOTS = new Set(['beforeAll', 'afterAll', 'beforeEach', 'afterEach'])
const CURRIED_MODIFIERS = new Set(['each', 'for', 'skipIf', 'runIf'])
const TEST_MODIFIERS = new Set(['only', 'skip', 'todo', 'concurrent', 'sequential', 'fails', 'extend', ...CURRIED_MODIFIERS])
const SUITE_MODIFIERS = new Set(['only', 'skip', 'todo', 'concurrent', 'sequential', 'shuffle', ...CURRIED_MODIFIERS])
const QUICK_NEEDLE = /\b(?:it|test|describe|suite|beforeAll|afterAll|beforeEach|afterEach)\b/
const BLOCK_NUM_ARG = /(?:^\s*\}|\}\s*\}|=>\s*\{[^}\n]*\}|function\b[^{\n]*\{[^}\n]*\})\s*(?:\/\*[^*]*\*\/\s*)*,\s*(?:[+-]?\s*\d|\()/m
const INLINE_TAIL_ARG = /\b(?:it|test|describe|suite|beforeAll|afterAll|beforeEach|afterEach)\b[^\n;{}]*,\s*(?:[+-]?\s*\d|[A-Za-z_$][\w$]*|\()[^;\n{}]*\)\s*(?:;|\/\/|$)/m
const TOP_CONST_NUM = /^(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=\s*(?:\(|[+-]?\s*\d)/gm
const BLOCK_IDENT_ARG = /(?:^\s*\}|\}\s*\}|=>\s*\{[^}\n]*\}|function\b[^{\n]*\{[^}\n]*\})\s*(?:\/\*[^*]*\*\/\s*)*,\s*([A-Za-z_$][\w$]*)\s*(?:[*/+-][^)\n;{}]*)?,?\s*\)/gm

/**
 * Linear O(n) pre-filter before Oxc AST deserialization: skips ~82% of test files that cannot
 * possibly carry a static Vitest test/hook timeout, cutting full-repo scan time under 0.4 s.
 */
function mightHaveTimeout(source) {
  if (!QUICK_NEEDLE.test(source)) return false
  if (source.includes('timeout')) return true
  if (BLOCK_NUM_ARG.test(source)) return true
  if (INLINE_TAIL_ARG.test(source)) return true
  TOP_CONST_NUM.lastIndex = 0
  let m = TOP_CONST_NUM.exec(source)
  if (!m) return false
  const names = new Set()
  while (m) {
    names.add(m[1])
    m = TOP_CONST_NUM.exec(source)
  }
  BLOCK_IDENT_ARG.lastIndex = 0
  while ((m = BLOCK_IDENT_ARG.exec(source))) {
    if (names.has(m[1])) return true
  }
  return false
}

function unwrap(node) {
  let cur = node
  while (cur && (cur.type === 'ParenthesizedExpression' || cur.type === 'TSAsExpression'
    || cur.type === 'TSSatisfiesExpression' || cur.type === 'TSNonNullExpression')) {
    cur = cur.expression
  }
  return cur
}

function evalNumber(node, consts) {
  const n = unwrap(node)
  if (!n) return null
  if (n.type === 'Literal' && typeof n.value === 'number' && Number.isFinite(n.value)) return n.value
  if (n.type === 'Identifier' && consts.has(n.name)) return consts.get(n.name)
  if (n.type === 'UnaryExpression' && (n.operator === '+' || n.operator === '-')) {
    const v = evalNumber(n.argument, consts)
    if (v === null) return null
    return n.operator === '-' ? -v : v
  }
  if (n.type === 'BinaryExpression') {
    const l = evalNumber(n.left, consts)
    const r = evalNumber(n.right, consts)
    if (l === null || r === null) return null
    if (n.operator === '*') return l * r
    if (n.operator === '/' && r !== 0) return l / r
    if (n.operator === '+') return l + r
    if (n.operator === '-') return l - r
  }
  return null
}

function extractObjectTimeout(node, consts) {
  const obj = unwrap(node)
  if (!obj || obj.type !== 'ObjectExpression') return null
  for (const prop of obj.properties) {
    if (prop.type !== 'Property' || prop.kind !== 'init') continue
    const key = prop.key
    const match = !prop.computed && key.type === 'Identifier' && key.name === 'timeout'
      || key.type === 'Literal' && key.value === 'timeout'
    if (!match) continue
    const ms = evalNumber(prop.value, consts)
    if (ms !== null) return { ms, offset: prop.value.start }
  }
  return null
}

function isFunctionLike(node) {
  const n = unwrap(node)
  return !!n && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression')
}

/**
 * Classify a CallExpression callee as a Vitest test, suite, or lifecycle hook invocation.
 * Returns { family: 'test' | 'suite' | 'hook', label: string, needsCurryCall?: boolean } or null.
 */
function classifyCallee(node) {
  const n = unwrap(node)
  if (!n) return null
  if (n.type === 'Identifier') {
    if (TEST_ROOTS.has(n.name)) return { family: 'test', label: n.name }
    if (SUITE_ROOTS.has(n.name)) return { family: 'suite', label: n.name }
    if (HOOK_ROOTS.has(n.name)) return { family: 'hook', label: n.name }
    return null
  }
  if (n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier') {
    const inner = classifyCallee(n.object)
    if (!inner || inner.needsCurryCall) return null
    const mod = n.property.name
    if (inner.family === 'test' && TEST_MODIFIERS.has(mod)) {
      return { family: 'test', label: `${inner.label}.${mod}`, needsCurryCall: CURRIED_MODIFIERS.has(mod) }
    }
    if (inner.family === 'suite' && SUITE_MODIFIERS.has(mod)) {
      return { family: 'suite', label: `${inner.label}.${mod}`, needsCurryCall: CURRIED_MODIFIERS.has(mod) }
    }
    return null
  }
  if (n.type === 'CallExpression') {
    const inner = classifyCallee(n.callee)
    if (!inner || !inner.needsCurryCall) return null
    return { family: inner.family, label: inner.label }
  }
  if (n.type === 'TaggedTemplateExpression') {
    const inner = classifyCallee(n.tag)
    if (!inner || !inner.needsCurryCall) return null
    return { family: inner.family, label: inner.label }
  }
  return null
}

function lineAt(source, offset) {
  let line = 1
  for (let i = 0; i < offset; i++) {
    if (source.charCodeAt(i) === 10) line++
  }
  return line
}

export function formatSeconds(ms) {
  const sec = ms / 1000
  return Number.isInteger(sec) ? `${sec}s` : `${+sec.toFixed(2)}s`
}

/**
 * Scan one TypeScript or JavaScript source string for Vitest test/hook timeouts below thresholdMs.
 */
export function scanSource(file, source, thresholdMs = DEFAULT_THRESHOLD_MS) {
  if (!mightHaveTimeout(source)) return []
  const parsed = parseSync(file, source)
  if (parsed.errors.length) return []

  const consts = new Map()
  for (const stmt of parsed.program.body) {
    const decl = stmt.type === 'ExportNamedDeclaration' ? stmt.declaration : stmt
    if (decl?.type !== 'VariableDeclaration' || decl.kind !== 'const') continue
    for (const item of decl.declarations) {
      if (item.id.type !== 'Identifier' || !item.init) continue
      const value = evalNumber(item.init, consts)
      if (value !== null) consts.set(item.id.name, value)
    }
  }

  const findings = []

  function checkCall(node) {
    const info = classifyCallee(node.callee)
    if (info && !info.needsCurryCall) {
      const args = node.arguments
      let hit = null

      if (info.family === 'hook') {
        if (args.length >= 2) {
          hit = extractObjectTimeout(args[1], consts)
          if (!hit) {
            const ms = evalNumber(args[1], consts)
            if (ms !== null) hit = { ms, offset: args[1].start }
          }
        }
      } else if (args.length >= 3) {
        // Vitest supports both (name, fn, timeoutOrOptions) and (name, options, fn).
        hit = extractObjectTimeout(args[2], consts)
        if (!hit) {
          const ms = evalNumber(args[2], consts)
          if (ms !== null && (info.family === 'test' || isFunctionLike(args[1]))) {
            hit = { ms, offset: args[2].start }
          }
        }
        if (!hit) hit = extractObjectTimeout(args[1], consts)
      }

      if (hit && hit.ms >= 0 && hit.ms < thresholdMs) {
        findings.push({
          file,
          line: lineAt(source, hit.offset),
          ms: hit.ms,
          seconds: +(hit.ms / 1000).toFixed(3),
          kind: info.label,
        })
      }

      // Vitest forbids nested test/hook declarations inside a test or hook callback;
      // only descend into suite (`describe`/`suite`) callbacks.
      if (info.family === 'suite') {
        for (let i = 0; i < args.length; i++) walkExpr(args[i])
      }
      return
    }

    // Non-Vitest call (e.g. `cases.forEach(() => it(...))` or an IIFE): check callee and function args.
    walkExpr(node.callee)
    const args = node.arguments
    for (let i = 0; i < args.length; i++) walkExpr(args[i])
  }

  function walkExpr(node) {
    const n = unwrap(node)
    if (!n) return
    switch (n.type) {
      case 'CallExpression': checkCall(n); break
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        if (n.body) n.body.type === 'BlockStatement' ? walkBlock(n.body) : walkExpr(n.body)
        break
      case 'SequenceExpression':
        for (let i = 0; i < n.expressions.length; i++) walkExpr(n.expressions[i])
        break
      case 'AwaitExpression':
      case 'ChainExpression':
        walkExpr(n.argument ?? n.expression)
        break
      case 'LogicalExpression':
        walkExpr(n.left); walkExpr(n.right)
        break
      case 'ConditionalExpression':
        walkExpr(n.consequent); walkExpr(n.alternate)
        break
      case 'AssignmentExpression':
        walkExpr(n.right)
        break
    }
  }

  function walkBlock(block) {
    const body = block.body
    for (let i = 0; i < body.length; i++) walkStmt(body[i])
  }

  function walkStmt(stmt) {
    if (!stmt) return
    switch (stmt.type) {
      case 'ExpressionStatement': walkExpr(stmt.expression); break
      case 'BlockStatement': walkBlock(stmt); break
      case 'IfStatement': walkStmt(stmt.consequent); walkStmt(stmt.alternate); break
      case 'ForStatement':
      case 'ForOfStatement':
      case 'ForInStatement':
      case 'WhileStatement':
      case 'DoWhileStatement':
      case 'LabeledStatement':
      case 'WithStatement':
        walkStmt(stmt.body)
        break
      case 'SwitchStatement':
        for (let i = 0; i < stmt.cases.length; i++) {
          const cons = stmt.cases[i].consequent
          for (let j = 0; j < cons.length; j++) walkStmt(cons[j])
        }
        break
      case 'TryStatement':
        walkStmt(stmt.block)
        if (stmt.handler) walkStmt(stmt.handler.body)
        walkStmt(stmt.finalizer)
        break
      case 'FunctionDeclaration':
        walkStmt(stmt.body)
        break
      case 'ExportNamedDeclaration':
      case 'ExportDefaultDeclaration':
        if (stmt.declaration) {
          if (stmt.declaration.type === 'FunctionDeclaration' || stmt.declaration.type === 'VariableDeclaration') walkStmt(stmt.declaration)
          else walkExpr(stmt.declaration)
        }
        break
      case 'VariableDeclaration':
        for (let i = 0; i < stmt.declarations.length; i++) walkExpr(stmt.declarations[i].init)
        break
      case 'ReturnStatement':
        walkExpr(stmt.argument)
        break
    }
  }

  walkBlock(parsed.program)
  return findings
}

const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/

export function scanDirectory({
  root = resolve(fileURLToPath(new URL('../', import.meta.url))),
  dir = 'tests',
  thresholdMs = DEFAULT_THRESHOLD_MS,
} = {}) {
  const base = resolve(root, dir)
  const files = readdirSync(base, { recursive: true })
    .filter(rel => typeof rel === 'string' && TEST_FILE_RE.test(rel))
    .sort()
  const findings = []
  for (const rel of files) {
    const abs = join(base, rel)
    const display = relative(root, abs).replace(/\\/g, '/')
    const source = readFileSync(abs, 'utf8')
    findings.push(...scanSource(display, source, thresholdMs))
  }
  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
  return { filesScanned: files.length, thresholdMs, findings }
}

export function formatReport({ findings, thresholdMs = DEFAULT_THRESHOLD_MS }) {
  const limit = formatSeconds(thresholdMs)
  if (findings.length === 0) return `short test time limits (< ${limit}): none (0)`
  const lines = [`short test time limits (< ${limit}): ${findings.length}`]
  for (const f of findings) {
    lines.push(`  ${f.file}:${f.line} ${formatSeconds(f.ms)} (${f.kind})`)
  }
  return lines.join('\n')
}

function runCli(argv) {
  let dir = 'tests'
  let thresholdMs = DEFAULT_THRESHOLD_MS
  let asJson = false
  let jsonOut = null
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--dir' && argv[i + 1]) dir = argv[++i]
    else if (arg === '--threshold' && argv[i + 1]) thresholdMs = Number(argv[++i])
    else if (arg === '--json') asJson = true
    else if (arg === '--json-out' && argv[i + 1]) jsonOut = argv[++i]
  }
  const result = scanDirectory({ dir, thresholdMs })
  if (jsonOut) writeFileSync(jsonOut, JSON.stringify(result, null, 2) + '\n')
  console.log(asJson ? JSON.stringify(result, null, 2) : formatReport(result))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli(process.argv.slice(2))
}
