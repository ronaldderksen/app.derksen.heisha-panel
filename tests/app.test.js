'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');

test('sharing uses device Flow actions without Homey Web API access', () => {
  const manifest = require('../app.json');
  assert.deepEqual(manifest.permissions, []);
  assert.equal(manifest.apiScopes, undefined);
  assert.equal(manifest.api.setTemperatureSensor, undefined);
  assert.equal(require('../package.json').dependencies['homey-api'], undefined);
  const share = manifest.flow.actions.find(card => card.id === 'share_temperature');
  assert.equal(share.args[0].filter, 'driver_id=heisha-panel');
  assert.equal(share.args[1].type, 'number');
  assert.ok(manifest.flow.actions.some(card => card.id === 'stop_sharing_temperature'));
});
