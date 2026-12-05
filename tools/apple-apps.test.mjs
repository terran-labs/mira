import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const project = readFileSync(new URL('../native/apple/Mira.xcodeproj/project.pbxproj', import.meta.url), 'utf8')

test('both configurations of each Apple channel launch its own site', () => {
  const configurations = [...project.matchAll(/buildSettings = \{([^}]+)\}/g)]
    .map(([, body]) => Object.fromEntries([...body.matchAll(/"([^"]+)" = "([^"]+)";/g)]
      .map(([, key, value]) => [key, value])))
  for (const [channel, id, name, url] of [
    ['prod', 'cc.mira.app', 'Mira', 'https://mira.cc/'],
    ['beta', 'cc.mira.beta', 'Mira Beta', 'https://beta.mira.cc/'],
  ]) {
    const settings = configurations.filter(config => config.MIRA_CHANNEL === channel)
    assert.equal(settings.length, 2)
    for (const config of settings) {
      assert.equal(config.PRODUCT_BUNDLE_IDENTIFIER, id)
      assert.equal(config.INFOPLIST_KEY_CFBundleDisplayName, name)
      assert.equal(config.MIRA_START_URL, url)
    }
  }
})

test('Apple workflow parses and packages both channels and all store platforms', () => {
  const workflow = JSON.parse(execFileSync('ruby', ['-ryaml', '-rjson', '-e',
    'puts JSON.generate(YAML.safe_load(STDIN.read).fetch("jobs"))'], {
    input: readFileSync(new URL('../.github/workflows/apple-apps.yml', import.meta.url)),
    encoding: 'utf8',
  }))
  assert.deepEqual(workflow.dmg.strategy.matrix.scheme.sort(), ['Mira', 'Mira Beta'])
  assert.deepEqual(workflow.upload.strategy.matrix.platform.sort(), ['iOS', 'macOS', 'visionOS'])
})
