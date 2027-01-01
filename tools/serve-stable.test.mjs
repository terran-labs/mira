import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { request as httpRequest } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { serveStable } from './serve-stable.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function postJsonWithHeaders({ port, path, headers, body }) {
  return new Promise((resolveReq, rejectReq) => {
    const payload = JSON.stringify(body);
    const req = httpRequest({
      hostname: '127.0.0.1',
      port,
      path,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        ...headers,
      },
    }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolveReq({ status: res.statusCode, headers: res.headers, text, json: text ? JSON.parse(text) : null });
      });
    });
    req.on('error', rejectReq);
    req.end(payload);
  });
}

async function waitFor(check, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise(r => setTimeout(r, 40));
  }
  throw new Error(`Condition timed out after ${timeoutMs}ms (last=${JSON.stringify(last)})`);
}

test('serveStable serves public-rooms, public-worlds, presence, status, and WS claims end-to-end (#1330)', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'mira-serve-stable-e2e-'));
  let app;
  const openSockets = new Set();
  try {
    // Build a snapshot directory backed by the real checkout server/shared/src modules plus a synthetic dist/.
    await mkdir(join(fixture, 'dist/assets'), { recursive: true });
    await writeFile(join(fixture, 'dist/index.html'), '<!doctype html><title>Mira</title>');
    await writeFile(join(fixture, 'dist/build.json'), JSON.stringify({ version: 'test' }));
    await writeFile(join(fixture, 'dist/assets/index-12345678.js'), 'export default 1;\n');
    for (const entry of ['server', 'shared', 'src', 'package.json', 'tsconfig.json', 'node_modules']) {
      await symlink(join(REPO, entry), join(fixture, entry));
    }

    const protocolSource = await readFile(join(REPO, 'shared/protocol.ts'), 'utf8');
    const protocolVersion = Number(protocolSource.match(/export const PROTOCOL_VERSION = (\d+)/)?.[1]);
    assert.ok(Number.isInteger(protocolVersion) && protocolVersion > 0, 'PROTOCOL_VERSION must parse');

    app = await serveStable({ dir: fixture, port: 0, channel: 'beta' });
    const port = app.server.address().port;
    const base = `http://127.0.0.1:${port}`;

    // Static assets + /__served + /e
    const home = await fetch(base + '/');
    assert.equal(home.status, 200);
    assert.equal(home.headers.get('cache-control'), 'no-store');
    assert.equal((await fetch(base + '/__served')).status, 200);
    assert.equal((await fetch(base + '/e', { method: 'POST', body: '{}' })).status, 204);
    assert.equal((await fetch(base + '/e', { method: 'GET' })).status, 405);
    assert.equal((await fetch(base + '/ws')).status, 426);

    // GET /status (empty)
    const status0 = await fetch(base + '/status');
    assert.equal(status0.status, 200);
    assert.equal(status0.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await status0.json(), { rooms: 0, players: 0 });
    assert.equal((await fetch(base + '/status', { method: 'POST' })).status, 405);

    // GET /presence (live shape including population)
    const presence0 = await fetch(base + '/presence');
    assert.equal(presence0.status, 200);
    assert.equal(presence0.headers.get('cache-control'), 'no-store');
    const presenceBody0 = await presence0.json();
    assert.equal(presenceBody0.version, 1);
    assert.deepEqual(presenceBody0.byRecipe, []);
    assert.deepEqual(presenceBody0.population, { online: 0, today: 0 });
    assert.equal((await fetch(base + '/presence', { method: 'POST' })).status, 405);

    // GET /public-rooms?recipe=alpine (directory page) and recommended order
    const dirRes = await fetch(base + '/public-rooms?recipe=alpine');
    assert.equal(dirRes.status, 200);
    assert.equal(dirRes.headers.get('cache-control'), 'no-store');
    const dirBody = await dirRes.json();
    assert.equal(dirBody.version, 1);
    assert.ok(Array.isArray(dirBody.rows));
    assert.equal(dirBody.total, 0);

    const recRes = await fetch(base + '/public-rooms?recipe=alpine&order=recommended');
    assert.equal(recRes.status, 200);
    const recBody = await recRes.json();
    assert.equal(recBody.version, 1);
    assert.deepEqual(recBody.rows, []);
    assert.equal(recBody.next, null);
    assert.equal(recBody.nextCursor, null);

    // POST /public-rooms (public search)
    const searchKey = randomUUID().replaceAll('-', '');
    const searchRes = await fetch(base + '/public-rooms', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-mira-search-key': searchKey,
      },
      body: JSON.stringify({ query: 'alpine' }),
    });
    assert.equal(searchRes.status, 200);
    assert.equal(searchRes.headers.get('cache-control'), 'no-store');
    const searchBody = await searchRes.json();
    assert.ok(Array.isArray(searchBody.hits));
    assert.ok(searchBody.hits.some(hit => hit.kind === 'world' && hit.room?.recipeId === 'alpine'));

    // Cross-origin POST /public-worlds must be rejected (403)
    const evilRes = await fetch(base + '/public-worlds', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://evil.example',
      },
      body: JSON.stringify({ recipeId: 'alpine', seed: 12345, nameSeed: 67890, attempt: randomUUID() }),
    });
    assert.equal(evilRes.status, 403);

    // POST /public-worlds with valid proposal -> HTTP 200 (never 405/404) with real reservation
    const attempt = randomUUID();
    const proposal = { recipeId: 'alpine', seed: 42318, nameSeed: 88432, attempt };
    const createRes = await fetch(base + '/public-worlds', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(proposal),
    });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.headers.get('cache-control'), 'no-store');
    const reservation = await createRes.json();
    assert.equal(reservation.recipeId, 'alpine');
    assert.equal(reservation.seed, proposal.seed);
    assert.equal(reservation.nameSeed, proposal.nameSeed);
    assert.match(reservation.room, /^public-alpine#1025~/);
    assert.ok(Number.isFinite(reservation.expiresAt) && reservation.ttlMs > 0);

    // Same-origin Tailscale preview Origin matching Host header is allowed (sent via node:http so Host is preserved)
    const previewRes = await postJsonWithHeaders({
      port,
      path: '/public-worlds',
      headers: {
        origin: `https://vorton-previews.tail285f88.ts.net:${port}`,
        host: `vorton-previews.tail285f88.ts.net:${port}`,
      },
      body: proposal,
    });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.json.room, reservation.room);

    // PASEO_PREVIEW_ORIGIN also permits proxied preview requests even when Host is rewritten to 127.0.0.1
    const prevEnvOrigin = process.env.PASEO_PREVIEW_ORIGIN;
    process.env.PASEO_PREVIEW_ORIGIN = 'https://vorton-previews.tail285f88.ts.net:32820';
    try {
      const envPreviewRes = await postJsonWithHeaders({
        port,
        path: '/public-worlds',
        headers: {
          origin: 'https://vorton-previews.tail285f88.ts.net:32820',
          host: `127.0.0.1:${port}`,
        },
        body: proposal,
      });
      assert.equal(envPreviewRes.status, 200);
      assert.equal(envPreviewRes.json.room, reservation.room);
    } finally {
      if (prevEnvOrigin === undefined) delete process.env.PASEO_PREVIEW_ORIGIN;
      else process.env.PASEO_PREVIEW_ORIGIN = prevEnvOrigin;
    }

    // Guest lookup before creator joins -> 404
    const guestBefore = await fetch(`${base}/public-worlds?room=${encodeURIComponent(reservation.room)}`);
    assert.equal(guestBefore.status, 404);

    // Connect WebSocket to reserved room with claim proof -> welcome + live presence + directory + status
    const wsUrl = `${base.replace('http:', 'ws:')}/ws?room=${encodeURIComponent(reservation.room)}`;
    const ws = new WebSocket(wsUrl);
    openSockets.add(ws);
    await once(ws, 'open');

    const welcomePromise = new Promise((resolveWelcome, rejectWelcome) => {
      const timer = setTimeout(() => rejectWelcome(new Error('welcome timeout')), 5000);
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        const msg = JSON.parse(String(data));
        if (msg.type === 'welcome') { clearTimeout(timer); resolveWelcome(msg); }
        if (msg.type === 'error') { clearTimeout(timer); rejectWelcome(new Error(JSON.stringify(msg))); }
      });
      ws.once('close', (code, reason) => {
        clearTimeout(timer);
        rejectWelcome(new Error(`closed before welcome: ${code} ${reason.toString()}`));
      });
    });

    ws.send(JSON.stringify({
      type: 'hello',
      v: protocolVersion,
      name: 'Playtester',
      claim: attempt,
      sparseWorld: true,
      modes: 2,
      alpineRelief4: true,
      params: { 'world.seed': proposal.seed, 'world.nameSeed': proposal.nameSeed, 'terrain.look': 2 },
    }));
    const welcome = await welcomePromise;
    assert.equal(welcome.type, 'welcome');

    // Wait for PresenceReporter to flush to RoomRegistry + LobbyPopulation
    const livePresence = await waitFor(async () => {
      const body = await (await fetch(base + '/presence')).json();
      const alpine = body.byRecipe?.find(row => row.recipeId === 'alpine');
      return alpine && alpine.players === 1 && alpine.rooms === 1 ? body : null;
    });
    assert.equal(livePresence.population.online, 1);
    assert.equal(livePresence.population.today, 1);

    const status1 = await (await fetch(base + '/status')).json();
    assert.deepEqual(status1, { rooms: 1, players: 1 });

    // Created room appears in GET /public-rooms?recipe=alpine and GET /public-worlds?room=...
    const liveDir = await (await fetch(base + '/public-rooms?recipe=alpine')).json();
    assert.ok(liveDir.rows.some(row => row.room === reservation.room && row.players === 1));

    const guestAfter = await fetch(`${base}/public-worlds?room=${encodeURIComponent(reservation.room)}`);
    assert.equal(guestAfter.status, 200);
    const guestWorld = await guestAfter.json();
    assert.equal(guestWorld.room, reservation.room);
    assert.equal(guestWorld.seed, proposal.seed);

    // Clean disconnect clears status back to 0
    const closed = once(ws, 'close');
    ws.close();
    await closed;
    openSockets.delete(ws);

    await waitFor(async () => {
      const s = await (await fetch(base + '/status')).json();
      return s.rooms === 0 && s.players === 0 ? s : null;
    });
  } finally {
    for (const ws of openSockets) ws.terminate();
    if (app) await app.close();
    await rm(fixture, { recursive: true, force: true });
  }
});

test('serveStable remains backward-compatible with older snapshots lacking registry/public-world modules', async () => {
  const root = await mkdtemp(join(tmpdir(), 'mira-serve-stable-legacy-'));
  let app;
  try {
    await mkdir(join(root, 'dist/assets'), { recursive: true });
    await mkdir(join(root, 'server'));
    await mkdir(join(root, 'shared'));
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    await writeFile(join(root, 'tsconfig.json'), '{}');
    await writeFile(join(root, 'dist/index.html'), 'legacy');
    await writeFile(join(root, 'server/room.ts'), `export class Room {
      constructor(name, options) { this.name = name; this.channel = options.channel }
      connect(peer, channel) { peer.send(JSON.stringify([this.channel, channel])) }
      disconnect() {}
    }`);
    await writeFile(join(root, 'server/util.ts'), 'export const roomName = (name: string) => name || "lobby"');
    await writeFile(join(root, 'shared/protocol.ts'), 'export const maxClientFrameBytes = () => 16384');
    await symlink(join(REPO, 'node_modules'), join(root, 'node_modules'));

    app = await serveStable({ dir: root, port: 0 });
    const port = app.server.address().port;
    const base = `http://127.0.0.1:${port}`;

    assert.equal(await (await fetch(base)).text(), 'legacy');
    const presence = await fetch(base + '/presence');
    assert.equal(presence.status, 200);
    assert.deepEqual((await presence.json()).byRecipe, []);
    const status = await fetch(base + '/status');
    assert.equal(status.status, 200);
    assert.deepEqual(await status.json(), { rooms: 0, players: 0 });
    assert.equal((await fetch(base + '/e', { method: 'POST' })).status, 204);
    assert.equal((await fetch(base + '/ws')).status, 426);

    const ws = new WebSocket(`${base.replace('http:', 'ws:')}/ws?room=beta`, {
      headers: { Host: `beta.localhost:${port}` },
    });
    try {
      const [message] = await once(ws, 'message', { signal: AbortSignal.timeout(5000) });
      assert.deepEqual(JSON.parse(message.toString()), ['beta', 'beta']);
    } finally {
      ws.close();
    }
  } finally {
    if (app) await app.close();
    await rm(root, { recursive: true, force: true });
  }
});
