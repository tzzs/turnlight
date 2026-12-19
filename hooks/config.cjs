'use strict';
const path = require('node:path');
const { EVENTS } = require('./relay.cjs');

function validateAbsolute(value, platform) {
  if (typeof value !== 'string' || !value || value.length > 1024 ||
      /[\p{Cc}\p{Cf}"<>|?*%!]/u.test(value)) throw new Error('Use a safe absolute local path.');
  // Disallow network locations, extended/device paths, traversal, stream
  // syntax, and Windows aliases from names with trailing dots or spaces.
  if (platform === 'win32') {
    if (!/^[A-Za-z]:[\\/][^\\/]/.test(value) || value.slice(2).includes(':') ||
        value.slice(3).split(/[\\/]/).some(part => !part || /[ .]$/.test(part) || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part))) {
      throw new Error('Use an absolute local drive path with no trailing separators or dot/space names.');
    }
    return path.win32.normalize(value);
  }
  if (!value.startsWith('/') || value.startsWith('//') ||
      value.slice(1).split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Use an absolute local path with no trailing separators or dot segments.');
  }
  return value;
}

const posixQuote = value => "'" + value.replace(/'/g, "'\\''") + "'";
const powershellQuote = value => "'" + value.replace(/'/g, "''") + "'";

function buildConfig(source, {
  platform = process.platform,
  node = process.execPath,
  script = path.join(__dirname, 'relay.cjs'),
  dir,
} = {}) {
  if (!Object.hasOwn(EVENTS, source)) throw new Error('Choose codex or claude.');
  const executable = validateAbsolute(node, platform);
  const args = [validateAbsolute(script, platform), source];
  if (dir !== undefined) args.push('--dir', validateAbsolute(dir, platform));
  const command = source === 'claude'
    // Claude Code exec form: there is no intermediate shell.
    ? { type: 'command', command: executable, args, timeout: 1, onFailure: 'continue' }
    : codexHandler(executable, args, platform);
  return { hooks: Object.fromEntries(EVENTS[source].map(name => [
    name, [{ hooks: [{ ...command }] }],
  ])) };
}

function codexHandler(executable, args, platform) {
  if (platform !== 'win32') {
    return { type: 'command', timeout: 1, command: [executable, ...args].map(posixQuote).join(' ') };
  }
  // A non-interactive Windows-native launcher works under the Codex CMD and
  // PowerShell shells. UTF-16LE transports spaces, quotes and non-ASCII.
  const expression = '& ' + [executable, ...args].map(powershellQuote).join(' ') +
    '; exit $LASTEXITCODE';
  const encoded = Buffer.from(expression, 'utf16le').toString('base64');
  const command = 'powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ' + encoded;
  if (command.length > 7500) throw new Error('Windows hook command is too long; choose shorter paths.');
  return { type: 'command', timeout: 1, command, commandWindows: command };
}

function main(args) {
  const [source, ...rest] = args;
  const options = {};
  const flags = new Map([['--node', 'node'], ['--script', 'script'], ['--dir', 'dir']]);
  for (let i = 0; i < rest.length; i += 2) {
    const key = flags.get(rest[i]);
    if (!key || !rest[i + 1] || Object.hasOwn(options, key)) throw new Error('Invalid preview option.');
    options[key] = rest[i + 1];
  }
  const config = buildConfig(source, options);
  const destination = source === 'codex'
    ? 'the local Codex hooks.json ($CODEX_HOME/hooks.json, normally ~/.codex/hooks.json); review/trust via /hooks.'
    : 'your Claude Code settings.json (normally ~/.claude/settings.json); review workspace trust and use a version supporting args/onFailure.';
  process.stderr.write('Preview only; no settings changed. Review the commands. Merge entries into ' + destination +
    '\nKeep existing configuration, avoid duplicate entries, and restart the harness before testing.\n');
  const executable = validateAbsolute(options.node ?? process.execPath, process.platform);
  const launchArgs = [validateAbsolute(options.script ?? path.join(__dirname, 'relay.cjs'), process.platform), source];
  if (options.dir !== undefined) launchArgs.push('--dir', validateAbsolute(options.dir, process.platform));
  process.stderr.write('Reviewed command: ' + JSON.stringify({ executable, args: launchArgs }) + '\n');
  process.stdout.write(JSON.stringify(config, null, 2) + '\n');
}

if (require.main === module) {
  try { main(process.argv.slice(2)); }
  catch (error) {
    process.stderr.write(error.message + '\nUsage: node hooks/config.cjs <codex|claude> [--node ABSOLUTE_PATH] [--script ABSOLUTE_PATH] [--dir ABSOLUTE_PATH]\n');
    process.exitCode = 2;
  }
}

module.exports = { buildConfig, validateAbsolute };
