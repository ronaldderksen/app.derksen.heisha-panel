'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const helpers = require('../lib/temperature');
const readingsHelpers = require('../lib/sensor-readings');

function fixture() {
  let now = Date.now();
  const sensors = new Map();
  const timers = new Map();
  const writes = [];
  const logs = [];
  const errors = [];
  class Device {
    constructor() {
      this.values = { target_temperature: 22.5 };
      this.capabilities = new Set(['target_temperature']);
      this.store = {};
      this.homey = {
        settings: { get: () => null },
        app: { getDevicesApi: async () => (this.devicesApi ||= { getDevice: async ({ id }) => {
          if (!sensors.has(id)) throw new Error('Missing sensor');
          return sensors.get(id);
        }, setCapabilityValue: async ({ deviceId, capabilityId = 'onoff', value }) => {
          const output = sensors.get(deviceId);
          if (output.failWrites) throw new Error('Output write failed');
          writes.push({ deviceId, value, ...(capabilityId === 'onoff' ? {} : { capabilityId }) });
          output.capabilitiesObj[capabilityId].value = value;
        } }) },
        setTimeout: fn => { const id = {}; timers.set(id, fn); return id; },
        clearTimeout: id => timers.delete(id),
      };
    }
    registerCapabilityListener(id, listener) { this.listeners ||= {}; this.listeners[id] = listener; }
    getCapabilityValue(id) { return this.values[id]; }
    async setCapabilityValue(id, value) { this.values[id] = value; }
    getCapabilities() { return [...this.capabilities]; }
    getCapabilityOptions(id) { return this.options?.[id] || {}; }
    async setCapabilityOptions(id, options) { this.options ||= {}; this.options[id] = options; }
    async removeCapability(id) { this.capabilities.delete(id); delete this.values[id]; }
    hasCapability(id) { return this.capabilities.has(id); }
    async addCapability(id) {
      this.capabilities.add(id);
    }
    getStoreValue(id) { return this.store[id]; }
    async unsetStoreValue(id) { delete this.store[id]; }
    async setStoreValue(id, value) { this.store[id] = value; }
    async setWarning(message) { this.warning = message; }
    async unsetWarning() { this.warning = null; }
    getName() { return 'Living room thermostat'; }
    log(message) { logs.push(message); }
    error(message) { errors.push(message); }
  }
  const context = {
    Date: class extends Date { static now() { return now; } },
    process: {
      stdout: { write: line => logs.push(line.replace(/\n$/, '')) },
      stderr: { write: line => errors.push(line.replace(/\n$/, '')) },
    },
    module: { exports: {} },
    require: id => id === 'homey' ? { Device } : id.endsWith('/sensor-readings') ? readingsHelpers : helpers,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../drivers/virtual-thermostat/device'), 'utf8'), context);
  function sensor(id, value, units = '°C') {
    const result = {
      id, name: id, available: true, capabilities: ['measure_temperature'],
      capabilitiesObj: { measure_temperature: { value, units } },
      subscriptions: [],
      makeCapabilityInstance(capability, listener) {
        const subscription = {
          listener, destroyed: false,
          once(event, callback) { if (event === 'destroy') this.onDestroy = callback; },
          destroy() {
            if (this.destroyed) return;
            this.destroyed = true;
            this.onDestroy?.();
          },
        };
        this.subscriptions.push(subscription);
        return subscription;
      },
    };
    sensors.set(id, result);
    return result;
  }
  function heater(id, onoff = false) {
    const output = { id, name: id, class: 'heater', capabilities: ['onoff'], capabilitiesObj: { onoff: { value: onoff, type: 'boolean', setable: true } } };
    sensors.set(id, output);
    return output;
  }
  return { device: new context.module.exports(), sensor, sensors, timers, heater, writes, logs, errors, setTime: value => { now = value; } };
}

async function selectAndRefresh(device, sensorId) {
  await device.selectTemperatureSensor(sensorId);
  await device.refreshTemperature();
}

test('validates readings without converting missing values to zero', () => {
  for (const value of [null, undefined, '20', NaN, Infinity]) {
    assert.equal(helpers.temperatureInCelsius(value), null);
  }
  assert.equal(helpers.temperatureInCelsius(0), 0);
  assert.equal(helpers.temperatureInCelsius(68, '°F'), 20);
  assert.equal(helpers.isTemperatureSensor({ driverId: 'homey:app:app.derksen.virtualthermostat:virtual-thermostat', capabilities: ['measure_temperature'] }), false);
});

test('migrates existing thermostats and preserves target temperature', async () => {
  const { device } = fixture();
  await device.onInit();
  assert.equal(device.values.target_temperature, 22.5);
  assert.equal(device.hasCapability('measure_temperature'), true);
  assert.equal(device.hasCapability('temperature_sensor_name'), true);
  assert.equal(device.values.measure_temperature, null);
  assert.equal(device.values.temperature_sensor_name, 'Not selected');
  await device.onUninit();
});

test('mirrors snapshots and live updates, and ignores previous sensor events', async () => {
  const { device, sensor, timers } = fixture();
  const first = sensor('Living room', 18);
  sensor('Bedroom', 68, '°F');
  await device.onInit();
  await selectAndRefresh(device, 'Living room');
  assert.equal(device.values.measure_temperature, 18);
  const old = first.subscriptions[0];
  old.listener(0);
  await device.work;
  assert.equal(device.values.measure_temperature, 0);
  await selectAndRefresh(device, 'Bedroom');
  old.listener(99);
  await device.work;
  assert.equal(device.values.measure_temperature, 20);
  assert.equal(device.values.temperature_sensor_name, 'Bedroom');
  assert.equal(old.destroyed, true);
  await device.onUninit();
  assert.equal(timers.size, 0);
});

test('reselecting the same sensor retains working live updates', async () => {
  const { device, sensor } = fixture();
  const source = sensor('Room', 18);
  await device.onInit();
  await selectAndRefresh(device, 'Room');
  await selectAndRefresh(device, 'Room');
  source.subscriptions.at(-1).listener(21);
  await device.work;
  assert.equal(device.values.measure_temperature, 21);
  await device.onUninit();
});

test('clears invalid, unavailable and deleted sensor readings, then recovers', async () => {
  const { device, sensor, sensors } = fixture();
  const source = sensor('Room', 18);
  await device.onInit();
  await selectAndRefresh(device, 'Room');
  source.subscriptions.at(-1).listener(null);
  await device.work;
  assert.equal(device.values.measure_temperature, null);
  assert.ok(device.warning);
  source.available = false;
  await device.refreshTemperature();
  assert.equal(device.values.measure_temperature, null);
  source.available = true;
  source.capabilitiesObj.measure_temperature.value = 19;
  await device.refreshTemperature();
  assert.equal(device.values.measure_temperature, 19);
  assert.equal(device.warning, null);
  sensors.delete('Room');
  await device.refreshTemperature();
  assert.equal(device.values.measure_temperature, null);
  assert.ok(device.warning);
  await selectAndRefresh(device, '');
  assert.equal(device.store.thermostat_configuration.sensorId, '');
  assert.equal(device.values.temperature_sensor_name, 'Not selected');
  await device.onUninit();
});


test('restores a stored sensor on restart and initializes a new setpoint', async () => {
  const { device, sensor } = fixture();
  sensor('Room', 19.5);
  device.store.temperature_sensor_id = 'Room';
  device.values.target_temperature = null;
  await device.onInit();
  assert.equal(device.values.target_temperature, 20);
  assert.equal(device.values.measure_temperature, 19.5);
  assert.equal(device.values.temperature_sensor_name, 'Room');
  await device.onUninit();
});

test('activity log uses only a timestamp, thermostat name and message without Homey logger prefixes', async () => {
  const { device, logs, errors } = fixture();
  device.log = device.error = () => { throw new Error('SDK logger should not be used'); };
  device.logAction('Started; thermostat on, target 20 °C');
  device.logFailure('Output failed:', new Error('Device unavailable'));
  assert.match(logs[0], /^\d{4}-\d{2}-\d{2}T[\d:.]+Z \[Living room thermostat\] Started; thermostat on, target 20 °C$/);
  assert.match(errors[0], /^\d{4}-\d{2}-\d{2}T[\d:.]+Z \[Living room thermostat\] ERROR: Output failed: Device unavailable$/);
  assert.ok([...logs, ...errors].every(line => !/\[(log|ManagerDrivers|Driver:|Device:)/.test(line)));
});

test('periodic fresh snapshots keep the same live sensor subscription without stop/start logs', async () => {
  const { device, sensor, logs } = fixture();
  const source = sensor('Room', 18);
  const api = await device.homey.app.getDevicesApi();
  const fetchDevice = api.getDevice;
  api.getDevice = async options => {
    const resource = await fetchDevice(options);
    // Like homey-api getOne, a cache-bypassing request returns a fresh object.
    return options.$cache === false ? { ...resource } : resource;
  };
  await device.onInit();
  await selectAndRefresh(device, 'Room');
  const active = source.subscriptions.at(-1);
  source.capabilitiesObj.measure_temperature.value = 19;
  await device.refreshTemperature();
  await device.refreshTemperature();
  assert.equal(device.values.measure_temperature, 19);
  assert.equal(source.subscriptions.length, 1);
  assert.equal(active.destroyed, false);
  assert.equal(logs.filter(line => line.includes('Listening to room sensor:')).length, 1);
  assert.equal(logs.filter(line => line.includes('Stopped listening')).length, 0);
  active.listener(20);
  await device.work;
  assert.equal(device.values.measure_temperature, 20);
  await device.onUninit();
  assert.equal(active.destroyed, true);
});

test('a destroyed subscription is restored on the next refresh without accepting old callbacks', async () => {
  const { device, sensor } = fixture();
  const source = sensor('Room', 18);
  await device.onInit();
  await selectAndRefresh(device, 'Room');
  const old = source.subscriptions.at(-1);
  old.destroy();
  await device.refreshTemperature();
  assert.equal(source.subscriptions.length, 2);
  old.listener(99);
  await device.work;
  assert.equal(device.values.measure_temperature, 18);
  source.subscriptions.at(-1).listener(20);
  await device.work;
  assert.equal(device.values.measure_temperature, 20);
  await device.onUninit();
});

test('replacing the API connection rebuilds the subscription once and ignores the old resource', async () => {
  const { device, sensor } = fixture();
  const original = sensor('Room', 18);
  await device.onInit();
  await selectAndRefresh(device, 'Room');
  const previous = original.subscriptions.at(-1);
  const replacement = sensor('Room', 21);
  const api = await device.homey.app.getDevicesApi();
  const newApi = { ...api };
  device.homey.app.getDevicesApi = async () => newApi;
  await device.refreshTemperature();
  assert.equal(previous.destroyed, true);
  assert.equal(device.values.measure_temperature, 21);
  previous.listener(99);
  await device.work;
  assert.equal(device.values.measure_temperature, 21);
  await device.refreshTemperature();
  assert.equal(replacement.subscriptions.length, 1);
  await device.onUninit();
});

test('shows only outdoor temperature alongside the existing room temperature', async () => {
  const { device, sensor, sensors } = fixture();
  const room = sensor('room', 20);
  room.capabilities.push('measure_humidity');
  room.capabilitiesObj.measure_humidity = { type: 'number', value: 45 };
  sensor('outside', 41, '°F');
  device.homey.settings.get = () => ({ deviceId: 'outside', capabilityId: 'measure_temperature' });
  await device.onInit();
  await device.configure('room');
  await device.refreshTemperature();
  assert.equal(device.getCapabilityValue('measure_temperature'), 20);
  assert.equal(device.getCapabilityValue('measure_temperature.room'), 20);
  assert.equal(device.getCapabilityOptions('measure_temperature.room').title.en, 'Room temperature');
  assert.equal(device.getCapabilityValue('measure_temperature.outdoor'), 5);
  assert.equal(device.hasCapability('measure_humidity'), false);
  assert.equal(device.getCapabilityOptions('measure_temperature.outdoor').title.en, 'Outdoor temperature');
  sensors.delete('outside');
  await device.refreshTemperature();
  assert.equal(device.getCapabilityValue('measure_temperature.outdoor'), null);
  device.homey.settings.get = () => null;
  await device.refreshTemperature();
  assert.equal(device.hasCapability('measure_temperature.outdoor'), false);
  await device.onUninit();
});

test('removes measurement fields from the earlier implementation', async () => {
  const { device } = fixture();
  device.capabilities.add('measure_source.vt_old');
  device.capabilities.add('measure_source_1');
  await device.onInit();
  assert.equal(device.getCapabilities().some(id => id.startsWith('measure_source')), false);
  await device.onUninit();
});


test('removes legacy heating controls and keeps only the target writable without output commands', async () => {
  const { device, sensor, writes } = fixture();
  sensor('Room', 18);
  const removed = ['onoff', 'quick_heat_status', 'slow_heat_status', 'measure_slow_heat_control'];
  for (const id of removed) device.capabilities.add(id);
  device.store.thermostat_configuration = { sensorId: 'Room', heating: { quick: { deviceId: 'heater' } } };
  device.store.slow_heat_corrections = { 20: 2 };
  await device.onInit();
  for (const id of removed) assert.equal(device.hasCapability(id), false);
  assert.equal(device.store.thermostat_configuration.sensorId, 'Room');
  assert.equal('heating' in device.store.thermostat_configuration, false);
  assert.equal(device.store.slow_heat_corrections, undefined);
  assert.equal(device.values.target_temperature, 22.5);
  assert.deepEqual(Object.keys(device.listeners), ['target_temperature']);
  await device.listeners.target_temperature(21);
  await device.refreshTemperature();
  assert.deepEqual(writes, []);
  await device.onUninit();
});
