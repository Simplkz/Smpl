// W1 (TAP-058): the switches of the new modules. Off means the addresses do not exist; a wrong setting stops the start.
import assert from 'node:assert/strict';
import { app, check, client, count, owner, startApi } from './ws-fixture.mjs';

const port = Number(process.env.SMPL_MODULES_TEST_PORT ?? 3031);
await owner.connect();
await app.connect();
let api;
try {
  await check('the API refuses to start with a module that is not built', async () => {
    for (const name of ['INTEGRATIONS_ENABLED', 'ADVANCED_ORDERING_ENABLED']) {
      const { code, output } = await startApi(port, { [name]: 'on' }, true);
      assert.equal(code, 1);
      assert.match(output, new RegExp(`must stay off: ${name}`));
    }
  });
  await check('Wholesale is refused in production and with an unclear value', async () => {
    const production = await startApi(port, { WHOLESALE_ENABLED: 'on', NODE_ENV: 'production', APP_ORIGIN: 'https://example.test' }, true);
    assert.equal(production.code, 1);
    assert.match(production.output, /WHOLESALE_ENABLED must not be on in production/);
    assert.match((await startApi(port, { WHOLESALE_ENABLED: 'maybe' }, true)).output, /must be on or off/);
  });

  api = await startApi(port, { WHOLESALE_ENABLED: '' });
  let { user, call, ok, refuse } = client(api.origin);
  const both = await user('switch');
  both.company = (await ok(both, 'POST', '/v1/companies', { legalName: 'Пример выключателя', businessType: 'TOO', isBuyer: true, isSupplier: true })).id;
  both.at = (path) => `/v1/companies/${both.company}/wholesale/${path}`;
  const paths = [['GET', 'catalog'], ['GET', 'listings'], ['POST', 'listings'], ['POST', 'requests'], ['GET', 'locations'], ['PUT', 'terms'], ['GET', 'price-lists'], ['POST', 'reports']];
  await check('without the switch every Wholesale address answers like an address that does not exist', async () => {
    for (const [method, path] of paths) await refuse(404, /Cannot/, both, method, both.at(path));
    // The same for a visitor who is not signed in: no 401 gives the module away.
    await refuse(404, /Cannot/, null, 'GET', both.at('catalog'));
    await refuse(404, /Cannot/, both, 'GET', '/v1/moderation/wholesale/reports');
    await refuse(404, /Cannot/, both, 'GET', '/v1/wholesale/notifications');
    // Nor can it be connected or seen among the services.
    await refuse(404, /Service not found/, both, 'PUT', `/v1/companies/${both.company}/services/wholesale`, { authority: true, rules: true, isBuyer: true });
    assert.deepEqual(Object.keys((await ok(both, 'GET', `/v1/companies/${both.company}/services`)).services), ['rfq']);
    assert.equal((await call(both, 'GET', `/v1/companies/${both.company}/requests`)).status, 200);
  });
  api.child.kill();
  await new Promise((done) => api.child.on('exit', done));

  api = await startApi(port, { WHOLESALE_ENABLED: 'on' });
  ({ call, ok, refuse } = client(api.origin));
  await ok(both, 'PUT', `/v1/companies/${both.company}/services/wholesale`, { authority: true, rules: true, isBuyer: true, isSupplier: true });
  await check('with the switch the addresses work and ask for a session', async () => {
    await refuse(401, null, null, 'GET', both.at('catalog'));
    const catalog = await call(both, 'GET', both.at('catalog'));
    assert.equal(catalog.status, 200);
    assert.equal(catalog.headers.get('cache-control'), 'no-store');
    assert.equal((await call(both, 'GET', `/v1/companies/${both.company}/requests`)).status, 200);
  });
  await check('the application role cannot touch the Wholesale tables or inner functions', async () => {
    const { rows } = await owner.query("SELECT relname, relrowsecurity AND relforcerowsecurity AS closed FROM pg_class WHERE relname LIKE 'ws\\_%' AND relkind = 'r'");
    assert.equal(rows.length, 16);
    for (const { relname, closed } of rows) {
      assert.ok(closed, relname);
      await assert.rejects(app.query(`SELECT 1 FROM ${relname}`), /permission denied/);
    }
    await assert.rejects(app.query('SELECT * FROM ws_price(gen_random_uuid(), gen_random_uuid(), 1)'), /permission denied/);
    await assert.rejects(app.query('SELECT ws_party(gen_random_uuid())'), /permission denied/);
  });
  console.log(`${count()} PASS`);
} finally {
  api?.child.kill();
  await owner.end();
  await app.end();
}
