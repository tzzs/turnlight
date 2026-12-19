'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const project = fs.realpathSync(path.resolve(__dirname, '..'));
const pkg = require('../package.json');
// Changes to the shipped surface are intentional and reviewable. Treat everything
// else in the checkout and all other app data as excluded, not as globs to copy.
const payload = [
  'app/main.cjs',
  'app/preload.cjs',
  'app/index.html',
  'app/renderer.js',
  'app/styles.css',
  'app/toasts.cjs',
  'core/events.cjs',
  'core/status.cjs',
  'hooks/config.cjs',
  'hooks/relay.cjs',
  'LICENSE',
  'README.md',
  'README.zh-CN.md',
];
const expected = [...payload, 'package.json'].sort();

function copyProjectFile(stage, relative) {
  const source = path.resolve(project, relative);
  const actual = fs.realpathSync(source);
  const fromProject = path.relative(project, actual);
  assert.equal(actual.toLowerCase(), source.toLowerCase(), 'refusing linked payload file: ' + relative);
  assert(!path.isAbsolute(fromProject) && !fromProject.startsWith('..' + path.sep), 'payload escaped project');
  assert(fs.lstatSync(source).isFile(), 'payload must be a regular file: ' + relative);
  const dest = path.join(stage, relative);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(source, dest, fs.constants.COPYFILE_EXCL);
}

function listFiles(dir, here = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const relative = [here, entry.name].filter(Boolean).join('/');
    if (entry.isDirectory()) return listFiles(path.join(dir, entry.name), relative);
    assert(entry.isFile(), 'non-regular entry in payload: ' + relative);
    return [relative];
  });
}

function assertPayload(dir, source) {
  assert.deepEqual(listFiles(dir).sort(), expected, 'unexpected runtime payload');
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  assert.equal(manifest.name, pkg.name);
  assert.equal(manifest.main, 'app/main.cjs');
  assert.equal(manifest.version, pkg.version);
  assert.equal(pkg.license, 'MIT');
  assert.equal(manifest.license, pkg.license);
  assert(!manifest.dependencies && !manifest.devDependencies && !manifest.scripts, 'unsafe packaged manifest');
  for (const f of payload) {
    assert(fs.readFileSync(path.join(dir, f)).equals(fs.readFileSync(path.join(source, f))), 'payload changed: ' + f);
  }
}

async function main() {
  assert.equal(process.platform, 'win32', 'this target builds on Windows only');
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && args[0] === '--check'), 'usage: package:win [--check]');
  const tempRoot = fs.realpathSync(os.tmpdir());
  const prefix = 'turnlight-package-';
  const stage = fs.mkdtempSync(path.join(tempRoot, prefix));
  try {
    for (const relative of payload) copyProjectFile(stage, relative);
    fs.writeFileSync(path.join(stage, 'package.json'), JSON.stringify({
      name: pkg.name, productName: pkg.productName, version: pkg.version, description: pkg.description,
      private: true, type: 'commonjs', main: 'app/main.cjs',
      author: pkg.author, license: pkg.license,
    }, null, 2) + '\n', { flag: 'wx' });
    assertPayload(stage, project);
    if (args[0] === '--check') {
      console.log('Verified ' + expected.length + ' allowlisted Turnlight payload files.');
      return;
    }
    const outRoot = path.join(project, 'dist');
    fs.mkdirSync(outRoot, { recursive: true });
    assert.equal(fs.realpathSync(outRoot).toLowerCase(), outRoot.toLowerCase(), 'linked output directory is not allowed');
    const out = path.join(outRoot, 'win-' + pkg.version + '-' + randomUUID().slice(0, 8));
    const { packager } = await import('@electron/packager');
    const outputs = await packager({
      dir: stage,
      name: 'Turnlight',
      executableName: 'Turnlight',
      platform: 'win32',
      arch: 'x64',
      electronVersion: pkg.devDependencies.electron,
      appVersion: pkg.version,
      asar: false, // A standalone Node relay needs real files on disk.
      prune: false, // The stage has no node_modules; never resolve runtime dependencies here.
      overwrite: false,
      download: { cacheRoot: path.join(outRoot, '.electron-cache') },
      out,
    });
    assert.equal(outputs.length, 1, 'expected one unpacked package');
    const artifact = fs.realpathSync(outputs[0]);
    assert.equal(path.dirname(artifact).toLowerCase(), fs.realpathSync(out).toLowerCase());
    const exe = path.join(artifact, 'Turnlight.exe');
    assert(fs.statSync(exe).isFile(), 'Windows executable missing');
    assertPayload(path.join(artifact, 'resources', 'app'), stage);
    console.log('Verified local, unsigned unpacked executable: ' + exe);
  } finally {
    const actual = fs.realpathSync(stage);
    assert.equal(path.dirname(actual).toLowerCase(), tempRoot.toLowerCase(), 'refusing unsafe stage cleanup');
    assert(path.basename(actual).startsWith(prefix), 'refusing cleanup of unexpected name');
    fs.rmSync(actual, { recursive: true });
  }
}

main().catch((error) => {
  console.error('Turnlight package failed: ' + error.message);
  process.exitCode = 1;
});
