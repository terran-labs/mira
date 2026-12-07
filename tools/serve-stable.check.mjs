import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import { mkdtemp, mkdir, writeFile, symlink, unlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serveStable } from './serve-stable.mjs';

test('pins snapshot, serves cache policy and rejects escaped files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mira-stable-test-'));
  let app;
  try {
    for (const id of ['a', 'b']) {
      const dir = join(root, id);
      await mkdir(join(dir, 'dist/assets'), { recursive: true });
      await mkdir(join(dir, 'server'));
      await mkdir(join(dir, 'shared'));
      await writeFile(join(dir, 'package.json'), '{"type":"module"}');
      await writeFile(join(dir, 'tsconfig.json'), '{}');
      await writeFile(join(dir, 'dist/index.html'), id);
      await writeFile(join(dir, 'dist/build.json'), JSON.stringify({ id }));
      await writeFile(join(dir, 'dist/assets/test-12345678.js'), 'export default 1');
      await writeFile(join(dir, 'server/room.ts'), `export class Room {
        constructor(name, options) { this.channel = options.channel }
        connect(peer, channel) { peer.send(JSON.stringify([this.channel, channel])) }
        disconnect() {}
      }`);
      await writeFile(join(dir, 'server/util.ts'), 'export const roomName = (name: string) => name');
      await writeFile(join(dir, 'shared/protocol.ts'), 'export const maxClientFrameBytes = () => 16384');
      await symlink(resolve('node_modules'), join(dir, 'node_modules'));
    }
    await writeFile(join(root, 'secret.txt'), 'not public');
    await symlink(join(root, 'secret.txt'), join(root, 'a/dist/escape.txt'));
    const current = join(root, 'current');
    await symlink('a', current);
    app = await serveStable({ dir: current, port: 0 });
    const base = `http://127.0.0.1:${app.server.address().port}`;
    let response = await fetch(base);
    assert.equal(await response.text(), 'a');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    await unlink(current); await symlink('b', current);
    assert.equal(await (await fetch(base)).text(), 'a');
    response = await fetch(base + '/build.json');
    assert.deepEqual(await response.json(), { id: 'a' });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    response = await fetch(base + '/assets/test-12345678.js', { method: 'HEAD' });
    assert.equal(response.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.match(response.headers.get('content-type'), /javascript/);
    assert.equal(await response.text(), '');
    assert.equal((await fetch(base + '/escape.txt')).status, 403);
    assert.equal((await fetch(base + '/%ZZ')).status, 400);
    assert.equal((await fetch(base + '/missing')).status, 404);
    assert.equal((await fetch(base, { method: 'POST' })).status, 405);
    assert.equal((await fetch(base + '/ws')).status, 426);
    // The lobby's presence poll gets an empty snapshot, not a 404 the smoke counts as an error.
    response = await fetch(base + '/presence');
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).byRecipe, []);
    // The frozen client and its room must use the same channel's world defaults.
    for (const [host, channel] of [['beta.localhost', 'beta'], ['localhost', 'production']]) {
      const ws = new WebSocket(base.replace('http:', 'ws:') + '/ws?room=' + channel, { headers: { Host: host + ':' + app.server.address().port } });
      try {
        const [message] = await once(ws, 'message');
        assert.deepEqual(JSON.parse(message.toString()), [channel, channel]);
      } finally { ws.close(); }
    }
    // A caller may also name the channel outright (tools/hitch-bench.mjs), whatever the host.
    async function roomChannel(server) {
      const ws = new WebSocket('ws://127.0.0.1:' + server.address().port + '/ws?room=channel');
      try {
        const [data] = await once(ws, 'message', { signal: AbortSignal.timeout(5000) });
        return JSON.parse(data.toString())[0];
      } finally { ws.close(); }
    }
    assert.equal(await roomChannel(app.server), 'production');
    await app.close();
    app = await serveStable({ dir: current, port: 0, channel: 'beta' });
    assert.equal(await roomChannel(app.server), 'beta');
  } finally { if (app) await app.close(); await rm(root, { recursive: true, force: true }); }
});
