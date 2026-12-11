'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

async function settingsPage(heating, options = {}) {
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
  const elements = Object.fromEntries(['thermostat', 'zone', 'sensor', 'save', 'reload', 'status', 'configuration', 'quick-zone', 'quick-device', 'slow-zone', 'slow-device', 'quick-on', 'quick-off', 'slow-onoff', 'slow-temperature', 'slow-lower', 'slow-upper', 'outdoor-zone', 'outdoor-sensor', 'outdoor-status', 'slow-corrections', 'slow-correction-minus', 'slow-correction-plus'].map(id => [id, new Element()]));
  const writes = [];
  const configuration = {
    outdoorSensor: options.outdoorSensor || { deviceId: '', capabilityId: '', zoneId: '' },
    outdoorSensors: [
      { id: 'outside/measure_temperature', deviceId: 'outside', capabilityId: 'measure_temperature', name: 'Outside sensor', zoneId: 'room' },
      { id: 'heatpump/measure_temperature.outdoor', deviceId: 'heatpump', capabilityId: 'measure_temperature.outdoor', name: 'Heat pump — Outdoor temperature', zoneId: 'child' },
    ],
    thermostats: [{ id: 'thermostat', name: 'Thermostat', sensorId: 'living', heating, slowCorrections: options.slowCorrections || {} }],
    zones: [{ id: 'room', name: 'Room' }, { id: 'child', name: 'Child zone' }, { id: 'empty', name: 'Empty zone' }],
    slowDevices: [{ id: 'slow-output', name: 'Slow heater', zoneId: 'child', controls: {
      onoff: [{ id: 'onoff', title: 'Power' }, { id: 'onoff.zone', title: 'Heating zone' }, { id: 'onoff.tank', title: 'Tank' }],
      temperature: [
        { id: 'target_temperature', title: 'Zone curve offset', units: 'K', min: -5, max: 5 },
        { id: 'target_temperature.tank', title: 'Tank curve offset', units: 'K', min: -3, max: 3 },
      ],
    } }],
    switches: [
      { id: 'quick-output', name: 'Quick heater', zoneId: 'room' },
      { id: 'slow-output', name: 'Slow heater', zoneId: 'child' },
    ],
    sensors: [
      { id: 'living', name: 'Living room', zoneId: 'room' },
      { id: 'bedroom', name: 'Bedroom', zoneId: 'child' },
      { id: 'unassigned', name: 'No zone sensor', zoneId: null },
    ],
  };
  if (options.empty) {
    configuration.thermostats = [];
    configuration.sensors = [];
    configuration.switches = [];
    configuration.slowDevices = [];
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

test('Quick heat and Slow heat have independent zone filters and are saved with both offsets', async () => {
  const { elements, writes } = await settingsPage();
  elements['quick-zone'].value = 'room';
  await elements['quick-zone'].emit('change');
  assert.ok(elements['quick-device'].options.some(option => option.value === 'quick-output'));
  assert.ok(!elements['quick-device'].options.some(option => option.value === 'slow-output'));
  elements['quick-device'].value = 'quick-output';
  await elements['quick-device'].emit('change');
  elements['slow-zone'].value = 'child';
  await elements['slow-zone'].emit('change');
  elements['slow-device'].value = 'slow-output';
  await elements['slow-device'].emit('change');
  elements['quick-on'].value = '-1.5';
  elements['quick-off'].value = '-0.3';
  await elements['quick-on'].emit('input');
  assert.equal(elements.save.disabled, false);
  await elements.configuration.emit('submit');
  assert.equal(writes[0].heating.quick.deviceId, 'quick-output');
  assert.equal(writes[0].heating.quick.zoneId, 'room');
  assert.equal(writes[0].heating.quick.onOffset, -1.5);
  assert.equal(writes[0].heating.quick.offOffset, -0.3);
  assert.equal(writes[0].heating.slow.deviceId, 'slow-output');
  assert.equal(writes[0].heating.slow.zoneId, 'child');
  assert.equal(writes[0].sensorId, 'living');
});

test('invalid offset ordering disables Save without sending a configuration', async () => {
  const { elements, writes } = await settingsPage();
  elements['quick-on'].value = '0.5';
  elements['quick-off'].value = '-0.5';
  await elements['quick-on'].emit('input');
  assert.equal(elements.save.disabled, true);
  await elements.configuration.emit('submit');
  assert.equal(writes.length, 0);
  assert.match(elements.status.textContent, /lower\/on offset must be lower/);
});

test('changing heating selections makes no diagnostic request or configuration update before Save', async () => {
  const { elements, writes } = await settingsPage();
  elements['quick-device'].value = 'quick-output';
  await elements['quick-device'].emit('change');
  elements['slow-device'].value = 'slow-output';
  await elements['slow-device'].emit('change');
  assert.equal(writes.length, 0);
});

test('Slow heat lists every device control with disabled choices first and saves both capability IDs', async () => {
  const { elements, writes } = await settingsPage();
  elements['slow-device'].value = 'slow-output';
  await elements['slow-device'].emit('change');
  assert.equal(elements['slow-onoff'].options[0].text, 'Disable on/off');
  assert.equal(elements['slow-temperature'].options[0].text, 'Do not control temperature');
  assert.deepEqual(elements['slow-onoff'].options.map(option => option.value), ['', 'onoff', 'onoff.zone', 'onoff.tank']);
  assert.match(elements['slow-temperature'].options[1].text, /Zone curve offset.*-5 to 5 K/);
  assert.match(elements['slow-temperature'].options[2].text, /Tank curve offset.*-3 to 3 K/);
  elements['slow-onoff'].value = 'onoff.zone';
  elements['slow-temperature'].value = 'target_temperature';
  await elements['slow-onoff'].emit('change');
  await elements['slow-temperature'].emit('change');
  await elements.configuration.emit('submit');
  assert.equal(writes[0].heating.slow.onoffCapability, 'onoff.zone');
  assert.equal(writes[0].heating.slow.temperatureCapability, 'target_temperature');
});

test('saved Slow heat controls are restored and removing its device resets both choices', async () => {
  const { elements, writes } = await settingsPage({
    quick: { deviceId: '', zoneId: '', onOffset: -1, offOffset: -0.2 },
    slow: { deviceId: 'slow-output', zoneId: 'child', onoffCapability: 'onoff.zone', temperatureCapability: 'target_temperature' },
  });
  assert.equal(elements['slow-onoff'].value, 'onoff.zone');
  assert.equal(elements['slow-temperature'].value, 'target_temperature');
  elements['slow-device'].value = '';
  await elements['slow-device'].emit('change');
  assert.equal(elements['slow-onoff'].value, '');
  assert.equal(elements['slow-temperature'].value, '');
  assert.equal(elements['slow-onoff'].disabled, true);
  await elements.configuration.emit('submit');
  assert.equal(writes[0].heating.slow.onoffCapability, '');
  assert.equal(writes[0].heating.slow.temperatureCapability, '');
});

test('Slow heat range defaults to ±0.2 °C, saves custom limits and rejects inverted limits', async () => {
  const { elements, writes } = await settingsPage();
  assert.equal(elements['slow-lower'].value, '-0.2');
  assert.equal(elements['slow-upper'].value, '0.2');
  elements['slow-lower'].value = '-0.3';
  elements['slow-upper'].value = '0.4';
  await elements['slow-lower'].emit('input');
  await elements.configuration.emit('submit');
  assert.equal(writes[0].heating.slow.onOffset, -0.3);
  assert.equal(writes[0].heating.slow.offOffset, 0.4);
  elements['slow-lower'].value = '0.5';
  await elements['slow-lower'].emit('input');
  assert.equal(elements.save.disabled, true);
  await elements.configuration.emit('submit');
  assert.equal(writes.length, 1);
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
  elements['quick-device'].value = 'quick-output';
  await elements['quick-device'].emit('change');
  await elements.configuration.emit('submit');
  assert.equal(writes.length, 1);
  assert.equal(writes[0].thermostatId, 'thermostat');
  assert.equal(writes[0].outdoorSensor.deviceId, 'outside');
  assert.equal(writes[0].outdoorSensor.capabilityId, 'measure_temperature');
  assert.equal(writes[0].heating.quick.deviceId, 'quick-output');
  assert.equal(elements.status.textContent, 'Settings saved.');
});


test('correction preview clips without losing values when clicks are reversed before Save', async () => {
  const { elements, writes } = await settingsPage(undefined, { slowCorrections: { 18: -5, 19: 4, 20: 5, 21: 0, 5: -5, 35: 5 } });
  const original = elements['slow-corrections'].textContent;
  assert.equal(elements['slow-corrections'].options.length, 12);
  assert.match(original, /17.0 °C/);
  assert.match(original, /22.0 °C/);
  assert.match(original, /18.0 °C\n-5 K/);
  assert.match(original, /21.0 °C\n 0 K/);
  assert.match(original, /22.5 °C/);
  assert.doesNotMatch(original, /35.0|16.5|23.0/);
  await elements['slow-correction-plus'].emit('click');
  await elements['slow-correction-plus'].emit('click');
  assert.match(elements['slow-corrections'].textContent, /19.0 °C\n 5 K/);
  assert.equal(writes.length, 0);
  await elements['slow-correction-minus'].emit('click');
  await elements['slow-correction-minus'].emit('click');
  assert.equal(elements['slow-corrections'].textContent, original);
  await elements.configuration.emit('submit');
  assert.equal(writes[0].slowCorrectionOffset, 0);
  await elements['slow-correction-minus'].emit('click');
  await elements.configuration.emit('submit');
  assert.equal(writes[1].slowCorrectionOffset, -1);
  assert.match(elements['slow-corrections'].textContent, /19.0 °C\n 3 K/);
});
