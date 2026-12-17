import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

/** Runs the server's deploy script with settings on stdin; it stops at the commit check, after settings are applied. */
function deploy(stdin: string, before?: string) {
  const root = mkdtempSync(join(tmpdir(), 'notes-deploy-'));
  const dir = join(root, 'deploy/server');
  mkdirSync(dir, { recursive: true });
  copyFileSync(new URL('../deploy/server/remote-deploy.sh', import.meta.url), join(dir, 'remote-deploy.sh'));
  writeFileSync(join(dir, '.env'), '');
  const file = join(dir, 'summary.env');
  if (before !== undefined) writeFileSync(file, before);
  const run = spawnSync('bash', [join(dir, 'remote-deploy.sh'), '0'.repeat(40)], { input: stdin, encoding: 'utf8' });
  return { file, text: existsSync(file) ? readFileSync(file, 'utf8') : undefined, output: run.stdout + run.stderr };
}
const KEY = `sk-ant-${'a1_-'.repeat(10)}`;

test('a deployment stores the Claude key privately and never prints it', () => {
  const { file, text, output } = deploy(`ANTHROPIC_API_KEY=${KEY}\n`);
  assert.equal(text, `ANTHROPIC_API_KEY=${KEY}\n`);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!output.includes(KEY));
});

test('a new key replaces the old one and other summary settings stay', () => {
  assert.equal(deploy(`ANTHROPIC_API_KEY=${KEY}\n`, 'SUMMARY_MONTHLY_USD=3\nANTHROPIC_API_KEY=old\n').text, `SUMMARY_MONTHLY_USD=3\nANTHROPIC_API_KEY=${KEY}\n`);
});

test('no key on GitHub keeps what the server has; anything else is refused', () => {
  for (const input of ['', 'ANTHROPIC_API_KEY=\n', 'ANTHROPIC_API_KEY=$(reboot)\n', 'NOTES_DEV_AUTH=1\n', `POSTGRES_PASSWORD=${KEY}\n`]) {
    assert.equal(deploy(input, 'ANTHROPIC_API_KEY=old\n').text, 'ANTHROPIC_API_KEY=old\n', input);
  }
});
