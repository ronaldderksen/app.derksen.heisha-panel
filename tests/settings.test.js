'use strict';

const translate = require('./translate');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function settingsPage(options = {}) {
  class Element {
    constructor() { this.handlers = {}; this.value = ''; }
    addEventListener(event, handler) { this.handlers[event] = handler; }
    async emit(event) { await this.handlers[event]({ preventDefault() {} }); }
  }
  const elements = Object.fromEntries(['mqtt-prefix', 'mqtt-protocol', 'mqtt-url', 'mqtt-user', 'mqtt-password', 'mqtt-clear', 'mqtt-clear-label', 'mqtt-fields', 'mqtt-status', 'save', 'reload', 'status', 'configuration'].map(id => [id, new Element()]));
  const writes = [];
  const configuration = {
    mqtt: options.mqtt || { url: 'mqtt://broker.local' },
  };
  const context = { document: { getElementById: id => elements[id] } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../settings/settings.js'), 'utf8'), context);
  context.onHomeyReady({ __: translate(options.language || 'en'), ready() {}, api(method, path, body, callback) {
    if (method === 'GET') callback(null, configuration);
    else { writes.push(body); callback(null, { success: true }); }
  } });
  await new Promise(resolve => setImmediate(resolve));
  return { elements, writes };
}

test('MQTT settings save only the broker configuration', async () => {
  const { elements, writes } = await settingsPage();
  assert.equal(elements['mqtt-fields'].disabled, false);
  elements['mqtt-url'].value = 'broker.local:1883';
  elements['mqtt-user'].value = 'panel';
  elements['mqtt-password'].value = 'secret';
  await elements.configuration.emit('submit');
  assert.deepEqual(Object.keys(writes[0]), ['mqtt']);
  assert.deepEqual({ ...writes[0].mqtt }, { prefix: 'panasonic_heat_pump', url: 'mqtt://broker.local:1883', username: 'panel', password: 'secret' });
  assert.equal(elements['mqtt-password'].value, '');
});

test('the broker dropdown restores TLS, switches protocol and rejects an empty address', async () => {
  const mqtt = { url: 'mqtts://broker.local:8883' };
  const { elements, writes } = await settingsPage({ mqtt });
  assert.equal(elements['mqtt-protocol'].value, 'mqtts://');
  assert.equal(elements['mqtt-url'].value, 'broker.local:8883');
  await elements.configuration.emit('submit');
  assert.equal(writes[0].mqtt.url, mqtt.url);
  await elements.reload.emit('click');
  elements['mqtt-protocol'].value = 'mqtt://';
  elements['mqtt-url'].value = 'broker.local';
  await elements.configuration.emit('submit');
  assert.equal(writes[1].mqtt.url, 'mqtt://broker.local');
  elements['mqtt-protocol'].value = 'mqtts://';
  elements['mqtt-url'].value = '';
  await elements.configuration.emit('submit');
  assert.equal(writes.length, 2);
  assert.match(elements.status.textContent, /MQTT broker address/);
});

test('Dutch broker status and validation messages', async () => {
  const { elements } = await settingsPage({ language: 'nl' });
  assert.match(elements['mqtt-status'].textContent, /Niet ingesteld/);
  elements['mqtt-url'].value = '';
  await elements.configuration.emit('submit');
  assert.match(elements.status.textContent, /Voer het adres/);
});

test('both locales cover the static settings labels and have matching keys', () => {
  const en = require('../locales/en.json');
  const nl = require('../locales/nl.json');
  for (const section of Object.keys(en)) {
    assert.deepEqual(Object.keys(en[section]).sort(), Object.keys(nl[section]).sort());
  }
  const html = fs.readFileSync(require.resolve('../settings/index.html'), 'utf8');
  for (const [, key] of html.matchAll(/data-i18n="([^"]+)"/g)) {
    assert.ok(translate('nl')(key));
    assert.ok(translate('en')(key));
  }
});
