#!/usr/bin/env node
// Builds tools/cinema-edit/.venv from requirements.txt with the first Python that numba supports.
// Everything stays inside this folder: no system-wide installs.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { TOOL } from '../lib/paths.mjs'

const venv = join(TOOL, '.venv')
const candidates = [process.env.MIRA_CINEMA_PYTHON, '/opt/homebrew/bin/python3.13', '/opt/homebrew/bin/python3.12', 'python3.13', 'python3.12'].filter(Boolean)
const python = candidates.find(p => { try { execFileSync(p, ['--version'], { stdio: 'ignore' }); return true } catch { return false } })
if (!python) { console.error('No Python 3.12 or 3.13 found. Set MIRA_CINEMA_PYTHON to one.'); process.exit(1) }
if (!existsSync(join(venv, 'bin/python'))) execFileSync(python, ['-m', 'venv', venv], { stdio: 'inherit' })
execFileSync(join(venv, 'bin/pip'), ['install', '--disable-pip-version-check', '-q', '-r', join(TOOL, 'requirements.txt')], { stdio: 'inherit' })
console.log(`Python environment ready: ${venv}`)
