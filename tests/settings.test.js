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
  const elements = Object.fromEntries(['thermostat', 'zone', 'sensor', 'save', 'reload', 'status', 'configuration', 'outdoor-zone', 'outdoor-sensor', 'outdoor-status'].map(id => [id, new Element()]));
  const writes = [];
  const configuration = {
    outdoorSensor: options.outdoorSensor || { deviceId: '', capabilityId: '', zoneId: '' },
    outdoorSensors: [
      { id: 'outside/measure_temperature', deviceId: 'outside', capabilityId: 'measure_temperature', name: 'Outside sensor', zoneId: 'room' },
      { id: 'heatpump/measure_temperature.outdoor', deviceId: 'heatpump', capabilityId: 'measure_temperature.outdoor', name: 'Heat pump — Outdoor temperature', zoneId: 'child' },
    ],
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
  assert.match(elements.status.textContent, /Add a virtual thermostat/);
  assert.equal(elements.save.disabled, false);
  assert.equal(elements.thermostat.disabled, true);
  assert.equal(elements.reload.disabled, false);
});

test('the outdoor sensor can be filtered and saved globally without a paired thermostat', async () => {
  const { elements, writes } = await settingsPage(undefined, { empty: true });
  assert.equal(elements.save.disabled, false);
  elements['outdoor-zone'].value = 'child';
  await elements['outdoor-zone'].emit('change');
  assert.ok(elements['outdoor-sensor'].options.some(option => option.value === 'heatpump/measure_temperature.outdoor'));
  assert.ok(!elements['outdoor-sensor'].options.some(option => option.value === 'outside/measure_temperature'));
  elements['outdoor-sensor'].value = 'heatpump/measure_temperature.outdoor';
  await elements['outdoor-sensor'].emit('change');
  await elements.configuration.emit('submit');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].deviceId, 'heatpump');
  assert.equal(writes[0].capabilityId, 'measure_temperature.outdoor');
  assert.equal(writes[0].zoneId, 'child');
  assert.equal(writes[0].thermostatId, undefined);
  assert.equal(elements.status.textContent, 'Settings saved.');
});

test('the saved outdoor selection is restored separately and can be cleared', async () => {
  const { elements, writes } = await settingsPage(undefined, {
    outdoorSensor: { deviceId: 'outside', capabilityId: 'measure_temperature', zoneId: 'room' },
  });
  assert.equal(elements['outdoor-sensor'].value, 'outside/measure_temperature');
  assert.equal(elements['outdoor-zone'].value, 'room');
  elements['outdoor-sensor'].value = '';
  await elements['outdoor-sensor'].emit('change');
  await elements.configuration.emit('submit');
  assert.equal(writes[0].outdoorSensor.deviceId, '');
  assert.equal(writes[0].outdoorSensor.capabilityId, '');
  assert.equal(elements.sensor.value, 'living');
});

test('one Save submits both the global sensor and selected thermostat in a single request', async () => {
  const { elements, writes } = await settingsPage();
  elements['outdoor-sensor'].value = 'outside/measure_temperature';
  await elements['outdoor-sensor'].emit('change');
  await elements.configuration.emit('submit');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].thermostatId, 'thermostat');
  assert.equal(writes[0].outdoorSensor.deviceId, 'outside');
  assert.equal(writes[0].outdoorSensor.capabilityId, 'measure_temperature');
  assert.equal('heating' in writes[0], false);
  assert.equal(elements.status.textContent, 'Settings saved.');
});
