'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function settingsPage(unused, options = {}) {
  class Element {
    constructor() { this.options = []; this.handlers = {}; this.disabled = false; this.selected = ''; }
    replaceChildren(...options) { this.options = options; this.selected = options[0]?.value || ''; }
    get textContent() { return this.content ?? this.options.map(item => item.textContent || '').join('\n'); }
    set textContent(value) { this.content = value; }
    add(option) { this.options.push(option); if (this.options.length === 1) this.selected = option.value; }
    get value() { return this.selected; }
    set value(value) { this.selected = !this.options.length || this.options.some(option => option.value === value) ? value : ''; }
    addEventListener(event, handler) { this.handlers[event] = handler; }
    async emit(event) { await this.handlers[event]({ preventDefault() {} }); }
  }
  const elements = Object.fromEntries(['mqtt-prefix', 'mqtt-protocol', 'mqtt-url', 'mqtt-user', 'mqtt-password', 'mqtt-clear', 'mqtt-clear-label', 'mqtt-fields', 'mqtt-status', 'thermostat', 'zone', 'sensor', 'save', 'reload', 'status', 'configuration'].map(id => [id, new Element()]));
  const writes = [];
  const configuration = {
    mqtt: options.mqtt || { url: 'mqtt://broker.local' },
    thermostats: [{ id: 'thermostat', name: 'Thermostat', sensorId: 'living' }],
    zones: [{ id: 'room', name: 'Room' }, { id: 'child', name: 'Child zone' }, { id: 'empty', name: 'Empty zone' }],
    sensors: [
      { id: 'living', name: 'Living room', zoneId: 'room' },
      { id: 'bedroom', name: 'Bedroom', zoneId: 'child' },
      { id: 'unassigned', name: 'No zone sensor', zoneId: null },
    ],
  };
  if (options.empty) {
    configuration.thermostats = [];
    configuration.sensors = [];
  }
  const context = {
    document: { getElementById: id => elements[id], createElement: () => new Element() },
    Option: class { constructor(text, value) { this.text = text; this.value = value; } },
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../settings/settings.js'), 'utf8'), context);
  context.onHomeyReady({ ready() {}, api(method, path, body, callback) {
    if (method === 'GET') callback(null, configuration);
    else { writes.push(body); callback(null, { success: true }); }
  } });
  await new Promise(resolve => setImmediate(resolve));
  const sensorIds = () => elements.sensor.options.map(option => option.value).filter(value => value && value !== '__choose__');
  return { elements, writes, sensorIds };
}

test('zone filter defaults to the saved sensor zone and excludes other zones', async () => {
  const { elements, sensorIds } = await settingsPage();
  assert.equal(elements.zone.value, 'room');
  assert.equal(elements.sensor.value, 'living');
  assert.deepEqual(sensorIds(), ['living']);
});

test('changing zone requires an explicit sensor choice before saving', async () => {
  const { elements, writes, sensorIds } = await settingsPage();
  elements.zone.value = 'child';
  await elements.zone.emit('change');
  assert.deepEqual(sensorIds(), ['bedroom']);
  assert.equal(elements.save.disabled, true);
  await elements.configuration.emit('submit');
  assert.equal(writes.length, 0);
  elements.sensor.value = 'bedroom';
  await elements.sensor.emit('change');
  await elements.configuration.emit('submit');
  assert.equal(writes[0].sensorId, 'bedroom');
});

test('all zones, no zone and empty zones are handled without changing saved selections', async () => {
  const { elements, sensorIds, writes } = await settingsPage();
  elements.zone.value = '';
  await elements.zone.emit('change');
  assert.deepEqual(sensorIds(), ['living', 'bedroom', 'unassigned']);
  elements.zone.value = '__unassigned__';
  await elements.zone.emit('change');
  assert.deepEqual(sensorIds(), ['unassigned']);
  elements.zone.value = 'empty';
  await elements.zone.emit('change');
  assert.deepEqual(sensorIds(), []);
  assert.match(elements.status.textContent, /No matching devices in this zone/);
  assert.equal(writes.length, 0);
});







test('an empty installation prompts adding a thermostat instead of changing zones', async () => {
  const { elements } = await settingsPage(undefined, { empty: true });
  assert.match(elements.status.textContent, /Add a heat pump heating element/);
  assert.equal(elements.save.disabled, false);
  assert.equal(elements.thermostat.disabled, true);
  assert.equal(elements.reload.disabled, false);
});


test('MQTT settings can be saved with or without a paired panel', async () => {
  for (const empty of [true, false]) {
    const { elements, writes } = await settingsPage(undefined, { empty });
    assert.equal(elements['mqtt-fields'].disabled, false);
    assert.equal(elements['mqtt-protocol'].value, 'mqtt://');
    elements['mqtt-url'].value = 'broker.local:1883';
    elements['mqtt-user'].value = 'panel';
    elements['mqtt-password'].value = 'secret';
    await elements.configuration.emit('submit');
    assert.deepEqual({ ...writes[0].mqtt }, { prefix: 'panasonic_heat_pump', url: 'mqtt://broker.local:1883', username: 'panel', password: 'secret' });
    assert.equal(elements['mqtt-password'].value, '');
  }
});

test('the broker dropdown restores TLS, switches protocol and rejects an empty address', async () => {
  const mqtt = { url: 'mqtts://broker.local:8883' };
  const { elements, writes } = await settingsPage(undefined, { mqtt });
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
