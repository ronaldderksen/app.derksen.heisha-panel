'use strict';

const translate = require('./translate');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('../api');

function fixture() {
  const writes = [];
  const panels = ['Living room', 'Bedroom'].map((name, index) => ({
    getData: () => ({ id: 'panel-' + index }),
    getName: () => name,
    getStoreValue: key => key === 'temperature_sensor_id' && index === 0 ? 'sensor-a' : null,
    selectTemperatureSensor: async id => { writes.push({ name, id }); },
    configure: async sensorId => { writes.push({ name, sensorId }); },
  }));
  const settings = new Map([['mqtt', { url: 'mqtt://broker.local', username: '', password: '' }]]);
  const homey = {
    __: translate('en'),
    settings: { get: key => settings.get(key), set: (key, value) => settings.set(key, value) },
    drivers: { getDriver: id => { assert.equal(id, 'heisha-panel'); return { getDevices: () => panels }; } },
    app: { getZones: async () => ({ room: { id: 'room', name: 'Living room' }, upstairs: { id: 'upstairs', name: 'Upstairs' } }), getDevicesApi: async () => ({ getDevices: async () => ({
      a: { id: 'sensor-a', name: 'Room sensor', zone: 'room', capabilities: ['measure_temperature'] },
      b: { id: 'socket', name: 'Socket', capabilities: ['onoff'] },
      light: { id: 'light', class: 'light', capabilities: ['onoff'] },
      virtualLight: { id: 'virtual-light', class: 'socket', virtualClass: 'light', capabilities: ['onoff'] },
      c: { id: 'virtual', name: 'Virtual', driverId: 'homey:app:app.derksen.heisha-panel:heisha-panel', capabilities: ['measure_temperature'] },
    }) }) },
  };
  return { homey, writes, settings };
}

test('settings list panels with their saved selection and only external temperature sensors', async () => {
  const { homey } = fixture();
  const configuration = await api.getConfiguration({ homey });
  assert.equal(configuration.panels.length, 2);
  assert.equal(configuration.sensors[0].zoneId, 'room');
  assert.deepEqual(configuration.zones, [{ id: 'room', name: 'Living room' }, { id: 'upstairs', name: 'Upstairs' }]);
  assert.equal(configuration.panels[0].sensorId, 'sensor-a');
  assert.deepEqual(configuration.sensors.map(sensor => sensor.id), ['sensor-a']);
  assert.equal('switches' in configuration, false);
  assert.equal('heating' in configuration.panels[0], false);
});

test('settings update only the selected panel and allow disconnecting its sensor', async () => {
  const { homey, writes } = fixture();
  await api.setTemperatureSensor({ homey, body: { panelId: 'panel-1', sensorId: 'sensor-a' } });
  await api.setTemperatureSensor({ homey, body: { panelId: 'panel-1', sensorId: '' } });
  assert.deepEqual(writes, [{ name: 'Bedroom', id: 'sensor-a' }, { name: 'Bedroom', id: '' }]);
});

test('settings reject malformed requests and deleted panels without changing a selection', async () => {
  const { homey, writes } = fixture();
  for (const body of [null, {}, { panelId: 'panel-0', sensorId: 7 }, { panelId: 'deleted', sensorId: 'sensor-a' }]) {
    await assert.rejects(api.setTemperatureSensor({ homey, body }));
  }
  assert.deepEqual(writes, []);
});

test('configuration saves the room sensor for only the selected panel', async () => {
  const { homey, writes } = fixture();
  await api.setConfiguration({ homey, body: { panelId: 'panel-1', sensorId: 'sensor-a' } });
  assert.deepEqual(writes, [{ name: 'Bedroom', sensorId: 'sensor-a' }]);
  await assert.rejects(api.setConfiguration({ homey, body: null }));
  await assert.rejects(api.setConfiguration({ homey, body: { panelId: 'gone', sensorId: '' } }));
});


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
  const { homey, settings, writes } = fixture();
  const panel = { panelId: 'panel-0', sensorId: 'sensor-a' };
  const mqtt = { url: '  ', username: '' };
  await assert.rejects(api.setConfiguration({ homey, body: { ...panel, mqtt } }), /required/);
  assert.equal(settings.get('mqtt').url, 'mqtt://broker.local');
  settings.delete('mqtt');
  await assert.rejects(api.setConfiguration({ homey, body: panel }), /required/);
  await assert.rejects(api.setTemperatureSensor({ homey, body: panel }), /required/);
  assert.deepEqual(writes, []);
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

test('broker and panel errors are translated for Dutch users', async () => {
  const { homey } = fixture();
  homey.__ = translate('nl');
  homey.app.mqtt = { status: 'broker.connected' };
  assert.equal((await api.getConfiguration({ homey })).mqtt.status, 'Verbonden');
  const mqtt = { url: 'mqtt://broker.local', username: '', password: 'secret' };
  await assert.rejects(api.setConfiguration({ homey, body: { mqtt } }), /gebruikersnaam/);
  await assert.rejects(api.setConfiguration({ homey, body: {} }), /Ongeldige keuze/);
});
