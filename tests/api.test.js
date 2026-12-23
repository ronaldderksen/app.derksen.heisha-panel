'use strict';

const translate = require('./translate');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('../api');

function fixture() {
  const settings = new Map([['mqtt', { url: 'mqtt://broker.local', username: '', password: '' }]]);
  const homey = {
    __: translate('en'),
    settings: { get: key => settings.get(key), set: (key, value) => settings.set(key, value) },
    app: {},
  };
  return { homey, settings };
}

test('broker settings keep passwords private and never reuse them for another broker', async () => {
  const { homey, settings } = fixture();
  const changes = [];
  homey.app.mqtt = { configure: options => changes.push(options), status: 'broker.connected' };
  const mqtt = { url: 'mqtts://broker.local:8883', username: 'panel', password: 'secret' };
  const body = { mqtt };
  await api.setConfiguration({ homey, body });
  assert.deepEqual(changes, [{ ...mqtt, prefix: 'panasonic_heat_pump' }]);
  const result = await api.getConfiguration({ homey });
  assert.equal(result.mqtt.hasPassword, true);
  assert.equal('password' in result.mqtt, false);
  body.mqtt = { url: mqtt.url, username: mqtt.username };
  await api.setConfiguration({ homey, body });
  assert.equal(changes.length, 1);
  body.mqtt.url = 'mqtt://other.local';
  await api.setConfiguration({ homey, body });
  assert.equal(settings.get('mqtt').password, '');
  body.mqtt.url = 'http://example.org';
  await assert.rejects(api.setConfiguration({ homey, body }), /mqtt/i);
  assert.equal(changes.length, 2);
});

test('a broker is required before saving and cannot be cleared', async () => {
  const { homey, settings } = fixture();
  const mqtt = { url: '  ', username: '' };
  await assert.rejects(api.setConfiguration({ homey, body: { mqtt } }), /required/);
  assert.equal(settings.get('mqtt').url, 'mqtt://broker.local');
  settings.delete('mqtt');
  await assert.rejects(api.setConfiguration({ homey, body: null }), /required/);
});

test('changing the HeishaMon prefix keeps broker credentials and rejects wildcards', async () => {
  const { homey, settings } = fixture();
  const mqtt = { url: 'mqtt://broker.local', username: 'panel', prefix: 'home/pump' };
  settings.set('mqtt', { ...mqtt, prefix: 'old', password: 'secret' });
  let active;
  homey.app.mqtt = { configure: options => { active = options; } };
  const result = await api.setConfiguration({ homey, body: { mqtt } });
  assert.equal(result.mqtt.prefix, 'home/pump');
  assert.equal(active.password, 'secret');
  mqtt.prefix = 'home/#';
  await assert.rejects(api.setConfiguration({ homey, body: { mqtt } }), /prefix/);
  assert.equal(settings.get('mqtt').prefix, 'home/pump');
});

test('broker errors are translated for Dutch users', async () => {
  const { homey } = fixture();
  homey.__ = translate('nl');
  homey.app.mqtt = { status: 'broker.connected' };
  assert.equal((await api.getConfiguration({ homey })).mqtt.status, 'Verbonden');
  const mqtt = { url: 'mqtt://broker.local', username: '', password: 'secret' };
  await assert.rejects(api.setConfiguration({ homey, body: { mqtt } }), /gebruikersnaam/);
  await assert.rejects(api.setConfiguration({ homey, body: {} }), /verplicht/);
});
