import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApp } from '../src/app.js';

for (const state of ['unconfigured', 'up', 'down']) {
  test(`database health: ${state}; legacy health unchanged`, async t => {
    let closed = false;
    const database = state === 'unconfigured' ? null : {
      $transaction: async fn => {
        if (state === 'down') throw new Error('postgresql://secret:password@private-host');
        return fn({ $queryRaw: async () => [{ '?column?': 1 }] });
      },
      $disconnect: async () => { closed = true; },
    };
    const app = await buildApp({ logger: false, database });
    t.after(() => app.close());
    const response = await app.inject('/health/database');
    assert.equal(response.statusCode, state === 'up' ? 200 : 503);
    assert.equal(response.json().success, state === 'up');
    if (state !== 'up') assert.equal(response.json().error.code, state === 'down' ? 'DATABASE_UNAVAILABLE' : 'DATABASE_NOT_CONFIGURED');
    assert.doesNotMatch(response.body, /secret|password|private-host|stack/);
    assert.deepEqual((await app.inject('/health')).json(), { success: true });
    await app.close();
    assert.equal(closed, state !== 'unconfigured');
  });
}
