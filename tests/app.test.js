'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture(createAppAPI) {
  const context = {
    module: { exports: {} },
    require: id => id === 'homey'
      ? { App: class { error() {} } }
      : id === './lib/mqtt' ? require('../lib/mqtt') : { HomeyAPI: { createAppAPI } },
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../app'), 'utf8'), context);
  return new context.module.exports();
}

function apiFixture(connect = async () => {}) {
  const calls = [];
  return {
    calls,
    devices: { connect, disconnect: async () => calls.push('disconnect') },
    destroy() { calls.push('destroy'); },
  };
}

test('concurrent API callers share one connection and shutdown releases it', async () => {
  const api = apiFixture();
  let creates = 0;
  const app = fixture(async () => { creates++; return api; });
  const [first, second] = await Promise.all([app.getDevicesApi(), app.getDevicesApi()]);
  assert.equal(first, second);
  assert.equal(creates, 1);
  await app.onUninit();
  assert.deepEqual(api.calls, ['disconnect', 'destroy']);
});

test('API requests after app shutdown are rejected without creating a connection', async () => {
  let creates = 0;
  const app = fixture(async () => { creates++; return apiFixture(); });
  await app.onUninit();
  await assert.rejects(app.getDevicesApi(), /stopping/i);
  assert.equal(creates, 0);
});

test('failed connections are disconnected and destroyed before retrying', async () => {
  const failed = apiFixture(async () => { throw new Error('Connect failed'); });
  const healthy = apiFixture();
  let creates = 0;
  const app = fixture(async () => ++creates === 1 ? failed : healthy);
  await assert.rejects(app.getDevicesApi(), /Connect failed/);
  assert.deepEqual(failed.calls, ['disconnect', 'destroy']);
  assert.equal(await app.getDevicesApi(), healthy.devices);
  await app.onUninit();
});

test('shutdown during API creation cleans up the new resource and rejects the pending request', async () => {
  let release;
  const api = apiFixture();
  const app = fixture(() => new Promise(resolve => { release = resolve; }));
  const pending = app.getDevicesApi();
  const rejected = assert.rejects(pending, /stopping/i);
  const shutdown = app.onUninit();
  release(api);
  await Promise.all([rejected, shutdown]);
  assert.deepEqual(api.calls, ['disconnect', 'destroy']);
});

test('shutdown during manager connection releases the resource and rejects new work', async () => {
  let release;
  let started;
  const connecting = new Promise(resolve => { started = resolve; });
  const api = apiFixture(() => { started(); return new Promise(resolve => { release = resolve; }); });
  const app = fixture(async () => api);
  const pending = app.getDevicesApi();
  const rejected = assert.rejects(pending, /stopping/i);
  await connecting;
  const shutdown = app.onUninit();
  release();
  await Promise.all([shutdown, rejected]);
  assert.deepEqual(api.calls, ['disconnect', 'destroy']);
  await assert.rejects(app.getDevicesApi(), /stopping/i);
});

test('a pending zones request cannot issue API work once shutdown has started', async () => {
  const api = apiFixture();
  let zoneCalls = 0;
  api.zones = { getZones: async () => { zoneCalls++; return {}; } };
  const app = fixture(async () => api);
  await app.getDevicesApi();
  const zones = app.getZones();
  const rejected = assert.rejects(zones, /stopping/i);
  await Promise.all([app.onUninit(), rejected]);
  assert.equal(zoneCalls, 0);
});

test('startup removes the obsolete outdoor selection and keeps broker settings', async () => {
  const app = fixture();
  const settings = new Map([
    ['outdoor_temperature_sensor', { deviceId: 'old' }],
    ['mqtt', { url: '' }],
  ]);
  app.homey = { settings: { get: key => settings.get(key), unset: key => settings.delete(key) } };
  await app.onInit();
  assert.deepEqual([...settings], [['mqtt', { url: '' }]]);
  await app.onUninit();
});
