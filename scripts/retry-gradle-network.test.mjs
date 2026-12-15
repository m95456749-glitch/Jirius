import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const retry = resolve('scripts/retry-gradle-network.sh');
function run(message, failures, code = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'nex-gradle-retry-'));
  try {
    writeFileSync(join(dir, 'sleep'), '#!/bin/sh\nprintf "%s\\n" "$1" >> "$DELAYS"\n', { mode: 0o755 });
    const command = join(dir, 'download.sh');
    writeFileSync(command, `#!/bin/bash
n=0
if [[ -f "$COUNTER" ]]; then n=$(cat "$COUNTER"); fi
n=$((n+1))
echo "$n" > "$COUNTER"
if (( n <= ${failures} )); then
  printf '%s\\n' "$MESSAGE"
  exit ${code}
fi
echo 'BUILD SUCCESSFUL'
`);
    const result = spawnSync('bash', [retry, join(dir, 'build.log'), 'bash', command], {
      encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, MESSAGE: message,
        COUNTER: join(dir, 'counter'), DELAYS: join(dir, 'delays') },
    });
    return { status: result.status, count: Number(readFileSync(join(dir, 'counter'), 'utf8')),
      log: readFileSync(join(dir, 'build.log'), 'utf8'),
      attempts: readdirSync(dir).filter(name => name.includes('-attempt-')).length,
      delays: readdirSync(dir).includes('delays') ? readFileSync(join(dir, 'delays'), 'utf8') : '' };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('successful build runs once without backoff', () => {
  const result = run('', 0);
  assert.equal(result.status, 0); assert.equal(result.count, 1); assert.equal(result.delays, '');
});
test('Maven 429 recovers with exponential backoff and preserves each attempt log', () => {
  const result = run('Could not resolve kotlin-stdlib:2.0.21: Received status code 429: Too Many Requests', 2);
  assert.equal(result.status, 0); assert.equal(result.count, 3); assert.equal(result.attempts, 3);
  assert.equal(result.delays, '30\n90\n'); assert.match(result.log, /429/); assert.match(result.log, /BUILD SUCCESSFUL/);
});
test('repository timeouts and HTTP 503 are retryable', () => {
  for (const message of ['Read timed out', 'Received status code 503 from server']) {
    assert.equal(run(message, 1).count, 2);
  }
});
test('persistent rate limiting stops after three attempts and propagates failure', () => {
  const result = run('Status code 429: Too Many Requests', 9, 7);
  assert.equal(result.status, 7); assert.equal(result.count, 3); assert.equal(result.delays, '30\n90\n');
});
test('compile errors and invalid dependency versions fail immediately', () => {
  for (const message of ['e: Example.kt:429: Unresolved reference: broken', 'Could not resolve org.example:missing:0.0.0']) {
    const result = run(message, 9);
    assert.equal(result.status, 1); assert.equal(result.count, 1); assert.equal(result.delays, '');
  }
});
test('cancellation is not retried even when log contains network errors', () => {
  for (const code of [130, 143]) {
    const result = run('Too Many Requests', 9, code);
    assert.equal(result.status, code); assert.equal(result.count, 1);
  }
});
