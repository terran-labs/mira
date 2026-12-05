import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const channels = JSON.parse(readFileSync(new URL('../native/channels.json', import.meta.url)));
test('stable and beta use separate installations and the matching game origin', () => {
  assert.equal(channels.prod.url, 'https://mira.cc/');
  assert.equal(channels.beta.url, 'https://beta.mira.cc/');
  for (const key of ['id', 'slug', 'name']) assert.notEqual(channels.prod[key], channels.beta[key]);
});
