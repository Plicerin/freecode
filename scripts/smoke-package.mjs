// Exercise the actual Node bundle with an isolated home/project and mock model.
// Optional argument: installed package directory (e.g. a clean tarball install).
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../', import.meta.url));
const cli = join(root, 'dist', 'cli.js');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const scratch = mkdtempSync(join(tmpdir(), 'freecode-package-smoke-'));
const home = join(scratch, 'home'), project = join(scratch, 'project');
mkdirSync(home); mkdirSync(project);
writeFileSync(join(project, 'sample.ts'), 'export const sample = 1;');
const env = { ...process.env, HOME: home, USERPROFILE: home, NODE_ENV: 'production' };
for (const name of Object.keys(env)) {
  if (name.startsWith('CLAUDE_CODE_') || name.endsWith('_API_KEY') || name.startsWith('FREECODE_') || name === 'HONCHO_URL') delete env[name];
}
const run = (args) => {
  const result = spawnSync(process.execPath, [cli, ...args], { cwd: project, env, encoding: 'utf8', timeout: 15000 });
  if (result.error) throw new Error(result.error.message + "\n" + result.stdout + "\n" + result.stderr);
  return result;
};
assert.equal(pkg.engines.node, '>=20');
const version = run(['--version']);
assert.equal(version.status, 0, version.stderr);
assert.ok(version.stdout.trim().startsWith(pkg.version), version.stdout);
const help = run(['--help']);
assert.equal(help.status, 0, help.stderr);
for (const flag of ['--max-cost-usd', '--max-duration-ms', '--max-tool-calls', '--max-provider-requests']) assert.ok(help.stdout.includes(flag), flag);
const args = ['--print', '--provider', 'mock', '--model', 'mock-1', '--verify-mode', 'off'];
const success = run([...args, '--prompt', 'hello', '--max-provider-requests', '1']);
assert.equal(success.status, 0, success.stderr);
assert.match(success.stdout, /mock/i);
assert.match(success.stderr, /1 provider requests/);
const exhausted = run([...args, '--prompt', 'list files', '--permission-mode', 'auto', '--max-provider-requests', '1']);
assert.equal(exhausted.status, 1, exhausted.stdout + exhausted.stderr);
assert.match(exhausted.stderr, /Execution budget exhausted: provider requests/);
console.log(`Package smoke passed: ${pkg.name}@${pkg.version} on Node ${process.versions.node}; startup, flags, mock run, and budget exit status.`);
