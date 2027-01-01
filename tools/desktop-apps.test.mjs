import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const channels = JSON.parse(readFileSync(new URL('../native/channels.json', import.meta.url), 'utf8'));

test('stable and beta use separate installations and the matching game origin', () => {
  assert.equal(channels.prod.url, 'https://mira.cc/');
  assert.equal(channels.beta.url, 'https://beta.mira.cc/');
  for (const key of ['id', 'slug', 'name']) assert.notEqual(channels.prod[key], channels.beta[key]);
});

test('desktop workflow parses, builds Windows and Linux installers for both channels, and attaches to GitHub Releases', () => {
  const workflow = JSON.parse(execFileSync('ruby', ['-ryaml', '-rjson', '-e',
    'puts JSON.generate(YAML.safe_load(STDIN.read))'], {
    input: readFileSync(new URL('../.github/workflows/desktop-apps.yml', import.meta.url)),
    encoding: 'utf8',
  }));
  const triggers = workflow.on ?? workflow.true;
  assert.deepEqual(triggers.release.types, ['published']);
  assert.ok(triggers.workflow_dispatch);
  assert.deepEqual(workflow.jobs.build.strategy.matrix.os.slice().sort(), ['ubuntu-latest', 'windows-latest']);
  assert.equal(workflow.jobs.build.strategy['fail-fast'], false);

  const steps = workflow.jobs.build.steps;
  assert.ok(steps.some(s => typeof s.run === 'string' && s.run.includes('prepare.py windows') && s.run.includes('tauri build')));
  assert.ok(steps.some(s => typeof s.run === 'string' && s.run.includes('prepare.py linux') && s.run.includes('electron-builder --linux --x64')));
  const upload = steps.find(s => typeof s.uses === 'string' && s.uses.startsWith('actions/upload-artifact@'));
  assert.ok(upload);
  assert.equal(upload.with['if-no-files-found'], 'error');

  assert.equal(workflow.jobs.attach.needs, 'build');
  assert.equal(workflow.jobs.attach.if, "github.event_name == 'release'");
  assert.equal(workflow.jobs.attach.permissions.contents, 'write');
  assert.ok(workflow.jobs.attach.steps.some(s => typeof s.run === 'string' && s.run.includes('gh release upload') && s.run.includes('--clobber')));
});

test('Windows Tauri and Linux Electron manifests and wrappers uphold WebGPU, sandbox, and strict Cloudflare Access guards', () => {
  const cargo = readFileSync(new URL('../native/windows/Cargo.toml', import.meta.url), 'utf8');
  const winMain = readFileSync(new URL('../native/windows/src/main.rs', import.meta.url), 'utf8');
  const linuxPkg = JSON.parse(readFileSync(new URL('../native/linux/package.json', import.meta.url), 'utf8'));
  const linuxMain = readFileSync(new URL('../native/linux/main.cjs', import.meta.url), 'utf8');

  assert.match(cargo, /tauri\s*=\s*"2"/);
  assert.match(cargo, /tauri-build\s*=\s*"2"/);
  assert.equal(linuxPkg.main, 'main.cjs');
  assert.ok(linuxPkg.devDependencies.electron);
  assert.ok(linuxPkg.devDependencies['electron-builder']);

  assert.ok(linuxMain.includes("appendSwitch('enable-unsafe-webgpu')"));
  assert.ok(linuxMain.includes("appendSwitch('enable-features', 'Vulkan')"));
  assert.ok(linuxMain.includes('sandbox: true'));
  assert.ok(linuxMain.includes('contextIsolation: true'));
  assert.ok(linuxMain.includes('nodeIntegration: false'));

  assert.ok(winMain.includes('host.len() > ".cloudflareaccess.com".len()'));
  assert.ok(linuxMain.includes("host.length > '.cloudflareaccess.com'.length"));
});

test('the Android and Apple apps may ask for the microphone, or nobody can talk in them', () => {
  const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const android = read('tools/android-webview/app/src/main/AndroidManifest.xml');
  assert.match(android, /uses-permission android:name="android\.permission\.RECORD_AUDIO"/);
  // Without this line Google Play hides the app from devices that have no microphone.
  assert.match(android, /android\.hardware\.microphone" android:required="false"/);
  assert.match(read('tools/android-webview/app/src/main/java/cc/mira/app/MainActivity.kt'), /override fun onPermissionRequest\(/);
  assert.match(read('native/apple/Info.plist'), /<key>NSMicrophoneUsageDescription<\/key><string>[^<]{20,}<\/string>/);
  assert.match(read('native/apple/Mira.entitlements'), /<key>com\.apple\.security\.device\.audio-input<\/key><true\/>/);
});

test('native/prepare.py compiles cleanly and syncs CalVer versions and channel configs for Windows and Linux', () => {
  execFileSync('python3', ['-m', 'py_compile', 'native/prepare.py', 'native/test_prepare.py'], { cwd: ROOT });

  const pyCheck = `
import json, shutil, sys, tempfile, types
from pathlib import Path
from unittest.mock import patch

# Stub PIL so prepare.py config generation can be tested without system Pillow installed.
class FakeImage:
    def convert(self, mode): return self
    def save(self, path, **kw): Path(path).write_bytes(b'PNG')
class FakeDraw:
    def ellipse(self, *a, **kw): pass
pil = types.ModuleType('PIL')
pil.Image = types.SimpleNamespace(open=lambda p: FakeImage())
pil.ImageDraw = types.SimpleNamespace(Draw=lambda img: FakeDraw())
sys.modules['PIL'] = pil

sys.path.insert(0, 'native')
import prepare

with tempfile.TemporaryDirectory() as td:
    root = Path(td) / 'native'
    (root / 'windows').mkdir(parents=True)
    (root / 'linux').mkdir()
    brand = root.parent / 'tools/brand/originals'
    brand.mkdir(parents=True)
    shutil.copy('native/channels.json', root)
    (brand / 'mira3-icon-512.png').write_bytes(b'PNG')
    with patch.object(prepare, 'ROOT', root):
        for tag, expected in [('v26.12.2210', '26.12.2210'), ('v27.1.100', '27.1.100')]:
            for ch, cfg in json.loads((root / 'channels.json').read_text()).items():
                prepare.prepare('windows', ch, tag)
                prepare.prepare('linux', ch, tag)
                win = json.loads((root / 'windows/tauri.conf.json').read_text())
                lin = json.loads((root / 'linux/electron-builder.json').read_text())
                ch_out = json.loads((root / 'linux/channel.json').read_text())
                assert win['version'] == expected
                assert lin['extraMetadata']['version'] == expected
                assert win['identifier'] == lin['appId'] == cfg['id']
                assert win['productName'] == lin['productName'] == cfg['name']
                assert win['plugins']['mira']['url'] == cfg['url']
                assert ch_out == cfg
                assert lin['linux']['target'] == ['AppImage', 'deb']
                assert win['bundle']['targets'] == ['nsis', 'msi']
        for bad in ['v26.01.100', 'bad-tag', '26.12']:
            try:
                prepare.prepare('windows', 'prod', bad)
                raise AssertionError(f'should reject {bad}')
            except ValueError:
                pass
print('PREPARE_OK')
`;
  const out = execFileSync('python3', ['-c', pyCheck], { cwd: ROOT, encoding: 'utf8' });
  assert.match(out, /PREPARE_OK/);
});
