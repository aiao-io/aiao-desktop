import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';

export async function sidecar(t, script, env, executable = process.execPath) {
  const child = spawn(executable, [script], { env, stdio: 'pipe' });
  t.after(() => child.kill());
  const exit = once(child, 'exit');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let errors = '';
  child.stderr.on('data', data => (errors += data));
  return {
    async send(request) {
      child.stdin.write(JSON.stringify(request) + '\n');
      const { value } = await lines.next();
      assert.ok(value, `No sidecar response: ${errors}`);
      assert.ok(!value.includes('fixture-secret'));
      return JSON.parse(value);
    },
    async close() {
      child.stdin.end();
      assert.deepEqual(await exit, [0, null]);
      assert.ok(!errors.includes('fixture-secret'));
    }
  };
}
