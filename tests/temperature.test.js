'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const helpers = require('../lib/temperature');
const heatingHelpers = require('../lib/heating');
const readingsHelpers = require('../lib/sensor-readings');
const learningHelpers = require('../lib/slow-learning');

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
        app: { requestSlowHeat: async (thermostat, enabled) => {
          const output = sensors.get(thermostat.heating.slow.deviceId);
          if (!output || !output.capabilities.includes('onoff.zone')) return false;
          const capabilityId = output.capabilities.includes('onoff.zone') ? 'onoff.zone' : 'onoff';
          if (!output.capabilities.includes(capabilityId)) return false;
          if (output.failWrites) throw new Error('Output write failed');
          // Simulate the user's Flow, independently of thermostat output writes.
          writes.push({ deviceId: output.id, value: enabled, ...(capabilityId === 'onoff' ? {} : { capabilityId }) });
          output.capabilitiesObj[capabilityId].value = enabled;
          return true;
        }, getDevicesApi: async () => (this.devicesApi ||= { getDevice: async ({ id }) => {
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
    require: id => id === 'homey' ? { Device } : id.endsWith('/heating') ? heatingHelpers : id.endsWith('/sensor-readings') ? readingsHelpers : id.endsWith('/slow-learning') ? learningHelpers : helpers,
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

async function configureAndRefresh(device, sensorId, heating) {
  await device.configure(sensorId, heating);
  await device.refreshTemperature();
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

function heatingSettings(quickId = 'quick', slowId = 'slow') {
  return {
    quick: { deviceId: quickId, zoneId: '', onOffset: -1, offOffset: -0.2 },
    slow: { deviceId: slowId, zoneId: '' },
  };
}

test('Quick heat follows live readings, preserves state in the band, and never controls Slow heat', async () => {
  const { device, sensor, heater, writes } = fixture();
  const source = sensor('Room', 18);
  heater('quick');
  heater('slow');
  await device.onInit();
  device.values.target_temperature = 20;
  await configureAndRefresh(device, 'Room', heatingSettings());
  assert.deepEqual(writes, [{ deviceId: 'quick', value: true }]);
  for (const temperature of [19, 19.5, 19.8]) {
    source.subscriptions.at(-1).listener(temperature);
    await device.work;
  }
  assert.equal(writes.length, 1);
  source.subscriptions.at(-1).listener(19.9);
  await device.work;
  assert.deepEqual(writes.at(-1), { deviceId: 'quick', value: false });
  assert.ok(writes.every(write => write.deviceId !== 'slow'));
  await device.onUninit();
});

test('a changed setpoint immediately recalculates Quick heat and duplicate requests are skipped', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 19.5);
  heater('quick');
  await device.onInit();
  device.values.target_temperature = 20;
  await configureAndRefresh(device, 'Room', heatingSettings('quick', ''));
  assert.equal(writes.length, 0);
  await device.listeners.target_temperature(22);
  assert.equal(writes.at(-1).value, true);
  await device.listeners.target_temperature(22);
  assert.equal(writes.length, 1);
  await device.listeners.target_temperature(18);
  assert.equal(writes.at(-1).value, false);
  await device.onUninit();
});

test('invalid readings switch Quick heat off and failures are retried on refresh', async () => {
  const { device, sensor, heater, writes } = fixture();
  const source = sensor('Room', 18);
  const output = heater('quick');
  await device.onInit();
  await configureAndRefresh(device, 'Room', heatingSettings('quick', ''));
  assert.equal(writes.at(-1).value, true);
  output.failWrites = true;
  source.subscriptions.at(-1).listener(null);
  await device.work;
  assert.ok(device.warning);
  assert.equal(output.capabilitiesObj.onoff.value, true);
  output.failWrites = false;
  source.capabilitiesObj.measure_temperature.value = null;
  await device.refreshTemperature();
  assert.equal(writes.at(-1).value, false);
  await device.onUninit();
});

test('changing Quick heat stores the new output and the next refresh controls only that output', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 18);
  const old = heater('quick');
  heater('replacement');
  heater('slow');
  await device.onInit();
  await configureAndRefresh(device, 'Room', heatingSettings());
  await device.configure('Room', heatingSettings('replacement'));
  assert.deepEqual(writes, [{ deviceId: 'quick', value: true }]);
  await device.refreshTemperature();
  assert.deepEqual(writes.at(-1), { deviceId: 'replacement', value: true });
  assert.equal(old.capabilitiesObj.onoff.value, true);
  assert.equal(device.store.thermostat_configuration.heating.slow.deviceId, 'slow');
  const count = writes.length;
  await device.configure('Room', heatingSettings('', 'slow'));
  await device.refreshTemperature();
  assert.equal(writes.length, count);
  await device.onUninit();
});

test('invalid heater selections do not replace saved configuration or switch outputs', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 18);
  heater('quick');
  const light = heater('light');
  light.class = 'light';
  await device.onInit();
  await configureAndRefresh(device, 'Room', heatingSettings('quick', ''));
  const saved = device.store.thermostat_configuration;
  await assert.rejects(device.configure('Room', heatingSettings('light', '')));
  assert.equal(device.store.thermostat_configuration, saved);
  assert.equal(writes.length, 1);
  await device.onUninit();
});

test('stored heating settings and sensor selection are restored after restart', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 18);
  heater('quick');
  heater('slow');
  device.store.thermostat_configuration = { sensorId: 'Room', heating: heatingSettings() };
  await device.onInit();
  assert.deepEqual(writes, [{ deviceId: 'quick', value: true }]);
  assert.equal(device.heating.slow.deviceId, 'slow');
  await device.onUninit();
});

test('a write failure on the previous heater does not block saving a replacement', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 18);
  const old = heater('quick');
  heater('replacement');
  await device.onInit();
  await configureAndRefresh(device, 'Room', heatingSettings('quick', ''));
  old.failWrites = true;
  await device.configure('Room', heatingSettings('replacement', ''));
  assert.equal(device.heating.quick.deviceId, 'replacement');
  assert.equal(device.store.thermostat_configuration.heating.quick.deviceId, 'replacement');
  assert.equal(writes.length, 1);
  await device.refreshTemperature();
  assert.deepEqual(writes.at(-1), { deviceId: 'replacement', value: true });
  await device.onUninit();
});

test('Slow heat keeps temperature controls and ignores legacy on/off selections', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 18);
  const output = heater('slow');
  output.capabilities.push('onoff.zone', 'target_temperature');
  output.capabilitiesObj['onoff.zone'] = { type: 'boolean', setable: true, value: true };
  output.capabilitiesObj.target_temperature = { type: 'number', setable: true, units: 'K', min: -5, max: 5, value: 0 };
  await device.onInit();
  const settings = heatingSettings('', 'slow');
  settings.slow.onoffCapability = 'onoff.zone';
  settings.slow.temperatureCapability = 'target_temperature';
  await configureAndRefresh(device, 'Room', settings);
  assert.equal(device.store.thermostat_configuration.heating.slow.onoffCapability, undefined);
  assert.equal(device.store.thermostat_configuration.heating.slow.temperatureCapability, 'target_temperature');
  assert.deepEqual(writes, []);
  await device.configure('Room', { ...settings, slow: { ...settings.slow, onoffCapability: 'onoff.missing' } });
  output.capabilitiesObj.target_temperature.setable = false;
  await assert.rejects(device.configure('Room', settings));
  assert.deepEqual(writes, []);
  await device.onUninit();
});

test('Slow heat supports temperature-only devices with switching delegated to Flows', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 18);
  const output = heater('slow');
  output.capabilities = ['target_temperature'];
  output.capabilitiesObj = { target_temperature: { type: 'number', setable: true, units: 'K', min: -5, max: 5, value: 0 } };
  await device.onInit();
  const settings = heatingSettings('', 'slow');
  settings.slow.onoffCapability = '';
  settings.slow.temperatureCapability = 'target_temperature';
  await configureAndRefresh(device, 'Room', settings);
  assert.equal(device.heating.slow.temperatureCapability, 'target_temperature');
  assert.deepEqual(writes, []);
  await device.onUninit();
});

function slowZoneSettings() {
  const settings = heatingSettings('', 'slow');
  settings.slow.onoffCapability = 'onoff.zone';
  settings.slow.temperatureCapability = 'target_temperature';
  return settings;
}

function zoneHeater(heater) {
  const output = heater('slow', true);
  output.capabilities.push('onoff.zone', 'onoff.tank', 'target_temperature');
  output.capabilitiesObj['onoff.zone'] = { type: 'boolean', setable: true, value: false };
  output.capabilitiesObj['onoff.tank'] = { type: 'boolean', setable: true, value: true };
  output.capabilitiesObj.target_temperature = { type: 'number', setable: true, units: 'K', min: -5, max: 5, value: 0 };
  return output;
}

test('Slow heat Flows switch outside the range and preserve state at and between boundaries', async () => {
  const { device, sensor, heater, writes } = fixture();
  const source = sensor('Room', 19.7);
  const output = zoneHeater(heater);
  await device.onInit();
  device.values.target_temperature = 20;
  await configureAndRefresh(device, 'Room', slowZoneSettings());
  assert.deepEqual(writes, [{ deviceId: 'slow', capabilityId: 'onoff.zone', value: true }]);
  for (const value of [19.8, 20, 20.2]) {
    source.subscriptions.at(-1).listener(value);
    await device.work;
  }
  assert.equal(writes.length, 1);
  source.subscriptions.at(-1).listener(20.21);
  await device.work;
  assert.equal(writes.at(-1).value, false);
  source.subscriptions.at(-1).listener(20);
  await device.work;
  assert.equal(writes.length, 2);
  source.subscriptions.at(-1).listener(19.79);
  await device.work;
  assert.equal(writes.at(-1).value, true);
  assert.equal(output.capabilitiesObj.onoff.value, true);
  assert.equal(output.capabilitiesObj['onoff.tank'].value, true);
  assert.equal(output.capabilitiesObj.target_temperature.value, 0);
  assert.ok(writes.every(write => write.capabilityId === 'onoff.zone'));
  await device.onUninit();
});

test('Slow heat reacts to target changes, shuts off on missing readings, and retries rejected writes', async () => {
  const { device, sensor, heater, writes } = fixture();
  const source = sensor('Room', 20);
  const output = zoneHeater(heater);
  await device.onInit();
  device.values.target_temperature = 20;
  await configureAndRefresh(device, 'Room', slowZoneSettings());
  assert.equal(writes.length, 0);
  await device.listeners.target_temperature(21);
  assert.equal(writes.at(-1).value, true);
  output.failWrites = true;
  source.subscriptions.at(-1).listener(null);
  await device.work;
  assert.ok(device.warning);
  assert.equal(output.capabilitiesObj['onoff.zone'].value, true);
  output.failWrites = false;
  source.capabilitiesObj.measure_temperature.value = null;
  await device.refreshTemperature();
  assert.deepEqual(writes.at(-1), { deviceId: 'slow', capabilityId: 'onoff.zone', value: false });
  await device.onUninit();
});

test('legacy on/off settings are ignored and Slow heat continues through Flows', async () => {
  const { device, sensor, heater, writes } = fixture();
  const source = sensor('Room', 18);
  const output = zoneHeater(heater);
  await device.onInit();
  await configureAndRefresh(device, 'Room', slowZoneSettings());
  const settings = slowZoneSettings();
  settings.slow.onoffCapability = '';
  await device.configure('Room', settings);
  assert.equal(writes.length, 1);
  assert.equal(output.capabilitiesObj['onoff.zone'].value, true);
  source.subscriptions.at(-1).listener(30);
  await device.work;
  assert.equal(writes.length, 2);
  assert.equal(writes.at(-1).value, false);
  await device.onUninit();
});

test('adds an enabled thermostat switch for existing devices and preserves a saved off state', async () => {
  const first = fixture();
  await first.device.onInit();
  assert.equal(first.device.hasCapability('onoff'), true);
  assert.equal(first.device.values.onoff, true);
  await first.device.onUninit();
  const second = fixture();
  second.device.values.onoff = false;
  second.sensor('Room', 30);
  const quick = second.heater('quick', true);
  const slow = zoneHeater(second.heater);
  slow.capabilitiesObj['onoff.zone'].value = true;
  const heating = slowZoneSettings();
  heating.quick.deviceId = 'quick';
  second.device.store.thermostat_configuration = { sensorId: 'Room', heating };
  await second.device.onInit();
  assert.equal(second.device.values.onoff, false);
  assert.deepEqual(second.writes, []);
  assert.equal(quick.capabilitiesObj.onoff.value, true);
  assert.equal(slow.capabilitiesObj['onoff.zone'].value, true);
  await second.device.onUninit();
});

test('switching thermostat off or on sends no commands; off blocks both heating stages', async () => {
  const { device, sensor, heater, writes } = fixture();
  const source = sensor('Room', 18);
  heater('quick');
  zoneHeater(heater);
  const heating = slowZoneSettings();
  heating.quick.deviceId = 'quick';
  await device.onInit();
  await configureAndRefresh(device, 'Room', heating);
  assert.equal(writes.length, 2);
  await device.listeners.onoff(false);
  assert.equal(writes.length, 2);
  source.capabilitiesObj.measure_temperature.value = 30;
  source.subscriptions.at(-1).listener(30);
  await device.work;
  await device.listeners.target_temperature(10);
  await device.refreshTemperature();
  source.subscriptions.at(-1).listener(null);
  await device.work;
  assert.equal(writes.length, 2);
  await device.listeners.onoff(true);
  assert.equal(writes.length, 2);
  source.subscriptions.at(-1).listener(30);
  await device.work;
  assert.deepEqual(writes.slice(-2).map(write => write.value), [false, false]);
  await device.onUninit();
});

test('changing or removing heating selections while thermostat is off sends no commands', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 18);
  heater('quick');
  zoneHeater(heater);
  const heating = slowZoneSettings();
  heating.quick.deviceId = 'quick';
  await device.onInit();
  await configureAndRefresh(device, 'Room', heating);
  await device.listeners.onoff(false);
  const before = writes.length;
  await configureAndRefresh(device, 'Room', heatingSettings('', ''));
  assert.equal(writes.length, before);
  await device.onUninit();
});

test('toggling the thermostat invalidates an output request still fetching its device', async () => {
  const { device, heater, writes } = fixture();
  heater('quick', true);
  await device.onInit();
  const originalApi = await device.homey.app.getDevicesApi();
  let release;
  let started;
  const waiting = new Promise(resolve => { release = resolve; });
  const fetching = new Promise(resolve => { started = resolve; });
  device.homey.app.getDevicesApi = async () => ({
    ...originalApi,
    getDevice: async options => {
      started();
      await waiting;
      return originalApi.getDevice(options);
    },
  });
  const pendingWrite = device.writeHeatingOutput('quick', false);
  await fetching;
  await device.listeners.onoff(false);
  await device.listeners.onoff(true);
  release();
  await pendingWrite;
  assert.deepEqual(writes, []);
  await device.onUninit();
});

test('heating actions log one concise line per successful command with its reason and no repeated unchanged output', async () => {
  const { device, sensor, heater, logs } = fixture();
  sensor('Room', 18);
  heater('quick');
  await device.onInit();
  device.values.target_temperature = 20;
  await configureAndRefresh(device, 'Room', heatingSettings('quick', ''));
  const commands = () => logs.filter(line => line.includes('onoff ->'));
  assert.equal(commands().length, 1);
  assert.match(commands()[0], /quick: onoff -> on/);
  assert.match(commands()[0], /Quick heat: room 18 °C, target 20 °C, range 19 to 19.8 °C/);
  await device.refreshTemperature();
  assert.equal(commands().length, 1);
  assert.ok(logs.some(line => line.includes('Settings saved: room sensor Room; Quick heat quick')));
  assert.ok(logs.every(line => typeof line === 'string' && !/[\r\n]/.test(line)));
  assert.ok(!logs.some(line => line.includes('capabilitiesObj') || line.includes('Selected device details')));
  await device.onUninit();
});

test('switching and target changes are logged while disabled without sending any output commands', async () => {
  const { device, logs, writes } = fixture();
  await device.onInit();
  await device.listeners.onoff(false);
  await device.listeners.target_temperature(19);
  await device.listeners.onoff(true);
  assert.ok(logs.some(line => line.includes('Thermostat off; automatic control paused; no output commands sent')));
  assert.ok(logs.some(line => line.includes('Target temperature set to 19 °C; thermostat off, outputs unchanged')));
  assert.ok(logs.some(line => line.includes('Thermostat on; control resumes on the next update; no output commands sent')));
  assert.deepEqual(writes, []);
  await device.onUninit();
});

test('failed output writes log one-line errors and are never logged as successful commands', async () => {
  const { device, sensor, heater, logs, errors } = fixture();
  sensor('Room', 18);
  const output = heater('quick');
  output.failWrites = true;
  device.getName = () => 'Thermostat\nLiving room';
  await device.onInit();
  await configureAndRefresh(device, 'Room', heatingSettings('quick', ''));
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Quick heat output quick \/ onoff: Output write failed/);
  assert.ok(!logs.some(line => line.includes('onoff ->')));
  assert.ok([...logs, ...errors].every(line => !/[\r\n]/.test(line)));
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

test('Save only stores settings even when the previous Slow heat control rejects writes', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 18);
  const output = zoneHeater(heater);
  await device.onInit();
  await device.configure('Room', slowZoneSettings());
  await device.refreshTemperature();
  output.failWrites = true;
  const previousWrites = writes.length;
  const settings = slowZoneSettings();
  settings.slow.onoffCapability = 'onoff.tank';
  await device.configure('Room', settings);
  assert.equal(device.store.thermostat_configuration.heating.slow.onoffCapability, undefined);
  assert.equal(writes.length, previousWrites);
});

test('Save sends no commands to new outputs and control starts only on a later refresh', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 18);
  heater('quick');
  zoneHeater(heater);
  await device.onInit();
  const settings = slowZoneSettings();
  settings.quick.deviceId = 'quick';
  const temperatureBefore = device.values.measure_temperature;
  const warningBefore = device.warning;
  await device.configure('Room', settings);
  assert.deepEqual(writes, []);
  assert.equal(device.values.measure_temperature, temperatureBefore);
  assert.equal(device.warning, warningBefore);
  assert.equal(device.store.thermostat_configuration.heating.quick.deviceId, 'quick');
  await device.refreshTemperature();
  assert.equal(writes.length, 2);
  await device.onUninit();
});

test('a changed room sensor blocks control based on the previous reading until a normal refresh', async () => {
  const { device, sensor, heater, writes } = fixture();
  const previous = sensor('Cold room', 18);
  sensor('Warm room', 30);
  heater('quick');
  await device.onInit();
  await configureAndRefresh(device, 'Cold room', heatingSettings('quick', ''));
  assert.equal(writes.length, 1);
  const oldSubscription = previous.subscriptions.at(-1);
  await device.configure('Warm room', heatingSettings('quick', ''));
  oldSubscription.listener(15);
  await device.work;
  await device.listeners.target_temperature(10);
  assert.equal(writes.length, 1);
  await device.refreshTemperature();
  assert.deepEqual(writes.at(-1), { deviceId: 'quick', value: false });
  assert.equal(device.values.measure_temperature, 30);
  await device.onUninit();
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

test('live readings from an unavailable sensor do not turn heating on', async () => {
  const { device, sensor, heater, writes } = fixture();
  const source = sensor('Room', 25);
  heater('quick');
  await device.onInit();
  await configureAndRefresh(device, 'Room', heatingSettings('quick', ''));
  source.available = false;
  source.subscriptions.at(-1).listener(18);
  await device.work;
  assert.equal(device.values.measure_temperature, null);
  assert.deepEqual(writes, []);
  assert.ok(device.warning);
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
  await device.configure('room', heatingHelpers.DEFAULT_HEATING);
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

test('heating readouts follow the selected controls without sending commands', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 20);
  heater('quick', true);
  const slow = heater('slow', false);
  slow.capabilities.push('onoff.zone', 'target_temperature.zone');
  slow.capabilitiesObj['onoff.zone'] = { type: 'boolean', setable: true, value: true };
  slow.capabilitiesObj['target_temperature.zone'] = { type: 'number', setable: true, units: 'K', min: -5, max: 5, value: -2 };
  await device.onInit();
  device.enabled = false;
  const heating = heatingSettings();
  heating.slow.onoffCapability = 'onoff.zone';
  heating.slow.temperatureCapability = 'target_temperature.zone';
  await device.configure('Room', heating);
  await device.refreshTemperature();
  assert.equal(device.values.quick_heat_status, true);
  assert.equal(device.values.slow_heat_status, true);
  assert.equal(device.values.measure_slow_heat_control, -2);
  assert.equal(device.getCapabilityOptions('measure_slow_heat_control').units, 'K');
  slow.capabilitiesObj['onoff.zone'].value = false;
  slow.capabilitiesObj['target_temperature.zone'].value = 1;
  await device.refreshTemperature();
  assert.equal(device.values.slow_heat_status, false);
  assert.equal(device.values.measure_slow_heat_control, 1);
  slow.available = false;
  await device.refreshTemperature();
  assert.equal(device.values.slow_heat_status, null);
  assert.equal(device.values.measure_slow_heat_control, null);
  await device.configure('Room', heatingHelpers.DEFAULT_HEATING);
  await device.refreshTemperature();
  for (const id of ['quick_heat_status', 'slow_heat_status', 'measure_slow_heat_control']) {
    assert.equal(device.hasCapability(id), false);
  }
  assert.deepEqual(writes, []);
  await device.onUninit();
});

async function learningFixture(temperature = 19) {
  const result = fixture();
  const { device, sensor, heater, setTime } = result;
  const start = Date.parse('2026-12-04T20:00:00Z');
  let minute = 0;
  setTime(start);
  device.homey.geolocation = { getLatitude: () => 52.1, getLongitude: () => 5.1 };
  const source = sensor('Room', temperature);
  const output = zoneHeater(heater);
  device.values.target_temperature = 20;
  await device.onInit();
  await configureAndRefresh(device, 'Room', slowZoneSettings());
  return {
    ...result, source, output,
    async advance(minutes, value = source.capabilitiesObj.measure_temperature.value) {
      source.capabilitiesObj.measure_temperature.value = value;
      for (let count = 0; count < minutes; count++) {
        setTime(start + ++minute * 60000);
        await device.refreshTemperature();
      }
    },
  };
}

test('new and existing thermostats initialize all corrections at zero and log targets from 16 through 23 in order', async () => {
  const { device, logs } = fixture();
  await device.onInit();
  const table = device.store.slow_heat_corrections;
  assert.equal(Object.keys(table).length, 61);
  assert.ok(Object.values(table).every(value => value === 0));
  const startup = logs.filter(line => line.includes('Slow heat correction:'));
  assert.equal(startup.length, 15);
  for (let index = 0; index < startup.length; index++) {
    assert.ok(startup[index].endsWith(`target ${(16 + index / 2).toFixed(1).padStart(4)} °C,  0 K; startup`));
  }
  await device.onUninit();
});

test('an actual night-time upper-limit switch-off learns once, propagates, logs and survives restart', async () => {
  const { device, source, output, writes, logs } = await learningFixture();
  source.capabilitiesObj.measure_temperature.value = 20.21;
  await device.refreshTemperature();
  assert.equal(output.capabilitiesObj['onoff.zone'].value, false);
  assert.equal(output.capabilitiesObj.target_temperature.value, -1);
  assert.equal(device.store.slow_heat_corrections[20], -1);
  assert.equal(device.store.slow_heat_corrections[19.5], -1);
  assert.equal(device.store.slow_heat_corrections[20.5], 0);
  const changes = logs.filter(line => line.includes('Slow heat learned:'));
  assert.equal(changes.length, 31);
  assert.ok(changes.some(line => line.endsWith('target 20 °C, correction 0 -> -1 K; switched off above the upper limit')));
  assert.ok(changes.some(line => line.endsWith('target 19.5 °C, correction 0 -> -1 K; keep corrections in order after learning at 20 °C')));
  const writeCount = writes.length;
  await device.refreshTemperature();
  assert.equal(writes.length, writeCount);
  assert.equal(logs.filter(line => line.includes('Slow heat learned:')).length, changes.length);
  await device.onUninit();
  output.capabilitiesObj.target_temperature.value = 3;
  await device.onInit();
  assert.equal(device.slowCorrections[20], -1);
  assert.equal(output.capabilitiesObj.target_temperature.value, -1);
  assert.ok(logs.some(line => line.endsWith('target 20.0 °C, -1 K; startup')));
  // Changing target applies that target's saved correction.
  device.values.target_temperature = 21;
  await device.listeners.target_temperature(21);
  assert.equal(output.capabilitiesObj.target_temperature.value, 0);
  await device.onUninit();
});

test('two hours below the lower limit without a rise learns plus one and starts another period', async () => {
  const { device, output, advance, logs } = await learningFixture();
  await advance(119);
  assert.equal(device.slowCorrections[20], 0);
  await advance(1);
  assert.equal(output.capabilitiesObj.target_temperature.value, 1);
  assert.equal(device.slowCorrections[20], 1);
  assert.equal(device.slowCorrections[19.5], 0);
  assert.equal(device.slowCorrections[20.5], 1);
  assert.equal(logs.filter(line => line.includes('Slow heat learned:')).length, 31);
  await advance(119);
  assert.equal(device.slowCorrections[20], 1);
  await advance(1);
  assert.equal(device.slowCorrections[20], 2);
  await device.onUninit();
});

test('five hours of stable temperature within the band, including either boundary, never raises the correction', async () => {
  for (const temperature of [19.8, 20, 20.2]) {
    const { device, output, source, advance, logs } = await learningFixture();
    // Slow heat remains on when entering the band: stability is still success.
    source.capabilitiesObj.measure_temperature.value = temperature;
    await device.refreshTemperature();
    await advance(300);
    assert.equal(output.capabilitiesObj['onoff.zone'].value, true);
    assert.equal(device.slowCorrections[20], 0);
    assert.equal(logs.filter(line => line.includes('Slow heat learned:')).length, 0);
    await device.onUninit();
  }
});

test('reaching the band or any measured rise cancels the elapsed no-rise time', async () => {
  const { device, source, advance } = await learningFixture();
  await advance(119);
  await advance(1, 19.1);
  assert.equal(device.slowCorrections[20], 0);
  await advance(119);
  assert.equal(device.slowCorrections[20], 0);
  await advance(1, 20);
  assert.equal(device.slowLearningSession, null);
  source.capabilitiesObj.measure_temperature.value = 19;
  await device.refreshTemperature();
  await advance(119);
  assert.equal(device.slowCorrections[20], 0);
  await advance(1);
  assert.equal(device.slowCorrections[20], 1);
  await device.onUninit();
});

test('daytime, missing location, invalid readings and failed switch-off never lower a correction', async () => {
  for (const scenario of ['daytime', 'location', 'reading', 'failure']) {
    const { device, source, output, setTime } = await learningFixture();
    if (scenario === 'daytime') setTime(Date.parse('2026-12-05T12:00:00Z'));
    if (scenario === 'location') device.homey.geolocation = undefined;
    if (scenario === 'failure') output.failWrites = true;
    source.capabilitiesObj.measure_temperature.value = scenario === 'reading' ? null : 21;
    await device.refreshTemperature();
    assert.equal(device.slowCorrections[20], 0, scenario);
    assert.equal(device.slowLearningSession, null, scenario);
    if (scenario === 'failure') {
      output.failWrites = false;
      await device.refreshTemperature();
      assert.equal(device.slowCorrections[20], -1);
    }
    await device.onUninit();
  }
});

test('pausing, target changes, reconfiguration, missing readings and polling gaps reset the two-hour timer', async () => {
  for (const scenario of ['pause', 'target', 'configure', 'reading', 'gap', 'output failure']) {
    const { device, source, output, advance, setTime } = await learningFixture();
    await advance(119);
    if (scenario === 'pause') {
      await device.listeners.onoff(false);
      await device.listeners.onoff(true);
    } else if (scenario === 'target') {
      await device.listeners.target_temperature(21);
      await device.listeners.target_temperature(20);
    } else if (scenario === 'configure') {
      await device.configure('Room', slowZoneSettings());
    } else if (scenario === 'reading') {
      source.capabilitiesObj.measure_temperature.value = null;
      await device.refreshTemperature();
      source.capabilitiesObj.measure_temperature.value = 19;
    } else if (scenario === 'output failure') {
      output.available = false;
      await device.refreshTemperature();
      output.available = true;
    } else {
      setTime(Date.parse('2026-12-04T22:01:00Z'));
      await device.refreshTemperature();
    }
    if (scenario !== 'gap') await advance(1);
    assert.equal(device.slowCorrections[20], 0, scenario);
    await device.onUninit();
  }
});

test('the learning period cannot span daylight or the start of the night window', async () => {
  const { device, setTime } = await learningFixture();
  const window = learningHelpers.learningWindow(Date.parse('2026-12-04T20:00:00Z'), 52.1, 5.1);
  setTime(window.start - 60000);
  await device.refreshTemperature();
  assert.equal(device.slowLearningSession, null);
  for (let minute = 0; minute <= 119; minute++) {
    setTime(window.start + minute * 60000);
    await device.refreshTemperature();
  }
  assert.equal(device.slowCorrections[20], 0);
  setTime(window.end);
  await device.refreshTemperature();
  assert.equal(device.slowLearningSession, null);
  assert.equal(device.slowCorrections[20], 0);
  await device.onUninit();
});

test('a failed learned-correction command is retried without learning an extra step', async () => {
  const { device, output, advance, logs } = await learningFixture();
  const originalWrite = device.devicesApi.setCapabilityValue;
  device.devicesApi.setCapabilityValue = async request => {
    if (request.capabilityId === 'target_temperature' && request.value === 1) throw new Error('Correction write failed');
    return originalWrite(request);
  };
  await advance(120);
  assert.equal(device.store.slow_heat_corrections[20], 1);
  assert.equal(output.capabilitiesObj.target_temperature.value, 0);
  assert.ok(device.warning);
  const changeCount = logs.filter(line => line.includes('Slow heat learned:')).length;
  device.devicesApi.setCapabilityValue = originalWrite;
  await advance(1);
  assert.equal(output.capabilitiesObj.target_temperature.value, 1);
  assert.equal(device.slowCorrections[20], 1);
  assert.equal(logs.filter(line => line.includes('Slow heat learned:')).length, changeCount);
  await device.onUninit();
});

async function addQuickHeatToLearning(fixture, on = false) {
  const quick = fixture.heater('quick', on);
  const settings = slowZoneSettings();
  // Keep Quick heat in its band so observations reflect the real switch state.
  settings.quick = { deviceId: 'quick', zoneId: '', onOffset: -2, offOffset: 2 };
  await configureAndRefresh(fixture.device, 'Room', settings);
  return quick;
}

test('Quick heat must be observed off for a full hour before minus-one learning is allowed', async () => {
  const result = await learningFixture();
  const { device, source, output, advance } = result;
  await addQuickHeatToLearning(result);
  // Stored corrections still apply immediately during the waiting period.
  output.capabilitiesObj.target_temperature.value = 4;
  await device.refreshTemperature();
  assert.equal(output.capabilitiesObj.target_temperature.value, 0);
  await advance(59);
  source.capabilitiesObj.measure_temperature.value = 20.21;
  await device.refreshTemperature();
  assert.equal(output.capabilitiesObj['onoff.zone'].value, false);
  assert.equal(device.slowCorrections[20], 0);
  source.capabilitiesObj.measure_temperature.value = 19;
  await device.refreshTemperature();
  await advance(1);
  source.capabilitiesObj.measure_temperature.value = 20.21;
  await device.refreshTemperature();
  assert.equal(device.slowCorrections[20], -1);
  await device.onUninit();
});

test('actual Quick heat activity blocks both learning rules and starts a fresh hour when it turns off', async () => {
  const result = await learningFixture();
  const { device, source, advance } = result;
  const quick = await addQuickHeatToLearning(result, true);
  await advance(121);
  assert.equal(device.slowCorrections[20], 0);
  source.capabilitiesObj.measure_temperature.value = 20.21;
  await device.refreshTemperature();
  assert.equal(device.slowCorrections[20], 0);
  source.capabilitiesObj.measure_temperature.value = 19;
  quick.capabilitiesObj.onoff.value = false;
  await device.refreshTemperature();
  await advance(59);
  source.capabilitiesObj.measure_temperature.value = 20.21;
  await device.refreshTemperature();
  assert.equal(device.slowCorrections[20], 0);
  source.capabilitiesObj.measure_temperature.value = 19;
  await device.refreshTemperature();
  await advance(1);
  source.capabilitiesObj.measure_temperature.value = 20.21;
  await device.refreshTemperature();
  assert.equal(device.slowCorrections[20], -1);
  await device.onUninit();
});

test('the two-hour learning period starts after the Quick heat cooldown and resets on any new activity', async () => {
  const result = await learningFixture();
  const { device, advance } = result;
  const quick = await addQuickHeatToLearning(result);
  await advance(179);
  assert.equal(device.slowCorrections[20], 0);
  quick.capabilitiesObj.onoff.value = true;
  await device.refreshTemperature();
  assert.equal(device.slowLearningSession, null);
  quick.capabilitiesObj.onoff.value = false;
  await device.refreshTemperature();
  await advance(179);
  assert.equal(device.slowCorrections[20], 0);
  await advance(1);
  assert.equal(device.slowCorrections[20], 1);
  await device.onUninit();
});

test('unknown Quick heat state, availability, polling gaps, replacement and restarts require a new off hour', async () => {
  for (const scenario of ['unknown', 'unavailable', 'missing', 'gap', 'replacement', 'restart']) {
    const result = await learningFixture();
    const { device, advance, sensors, setTime } = result;
    const quick = await addQuickHeatToLearning(result);
    await advance(60);
    assert.equal(device.quickHeatAllowsLearning(Date.parse('2026-12-04T21:00:00Z')), true);
    if (scenario === 'unknown') {
      quick.capabilitiesObj.onoff.value = null;
      await device.refreshTemperature();
      quick.capabilitiesObj.onoff.value = false;
    } else if (scenario === 'unavailable') {
      quick.available = false;
      await device.refreshTemperature();
      quick.available = true;
    } else if (scenario === 'missing') {
      sensors.delete('quick');
      await device.refreshTemperature();
      sensors.set('quick', quick);
    } else if (scenario === 'gap') {
      setTime(Date.parse('2026-12-04T21:02:00Z'));
    } else if (scenario === 'replacement') {
      result.heater('replacement', false);
      const settings = slowZoneSettings();
      settings.quick = { deviceId: 'replacement', zoneId: '', onOffset: -2, offOffset: 2 };
      await device.configure('Room', settings);
    } else {
      await device.onUninit();
      await device.onInit();
    }
    await device.refreshTemperature();
    const now = Date.parse(scenario === 'gap' ? '2026-12-04T21:02:00Z' : '2026-12-04T21:00:00Z');
    assert.equal(device.quickHeatAllowsLearning(now), false, scenario);
    await device.onUninit();
  }
});

test('switching Quick heat off during control starts the cooldown even if it was previously observed off', async () => {
  const result = await learningFixture();
  const { device, source, advance } = result;
  const quick = await addQuickHeatToLearning(result);
  const settings = slowZoneSettings();
  settings.quick = { deviceId: 'quick', zoneId: '', onOffset: -2, offOffset: -1.5 };
  await device.configure('Room', settings);
  await advance(59);
  quick.capabilitiesObj.onoff.value = true;
  await device.refreshTemperature();
  assert.equal(quick.capabilitiesObj.onoff.value, false);
  await advance(1);
  source.capabilitiesObj.measure_temperature.value = 20.21;
  await device.refreshTemperature();
  assert.equal(device.slowCorrections[20], 0);
  source.capabilitiesObj.measure_temperature.value = 19;
  await device.refreshTemperature();
  await advance(59);
  source.capabilitiesObj.measure_temperature.value = 20.21;
  await device.refreshTemperature();
  assert.equal(device.slowCorrections[20], -1);
  await device.onUninit();
});

test('a Slow heat switch found off restarts the two-hour period when control switches it back on', async () => {
  const { device, output, advance } = await learningFixture();
  await advance(119);
  output.capabilitiesObj['onoff.zone'].value = false;
  await device.refreshTemperature();
  assert.equal(output.capabilitiesObj['onoff.zone'].value, true);
  await advance(1);
  assert.equal(device.slowCorrections[20], 0);
  await advance(119);
  assert.equal(device.slowCorrections[20], 1);
  await device.onUninit();
});

test('changing target during an output lookup cancels control and learning for the old target', async () => {
  const { device, source, writes } = await learningFixture();
  const api = device.devicesApi;
  const originalGet = api.getDevice;
  let release;
  let started;
  let blocked = false;
  const waiting = new Promise(resolve => { release = resolve; });
  const fetching = new Promise(resolve => { started = resolve; });
  api.getDevice = async options => {
    if (options.id === 'slow' && !blocked) {
      blocked = true;
      started();
      await waiting;
    }
    return originalGet(options);
  };
  source.capabilitiesObj.measure_temperature.value = 20.21;
  const count = writes.length;
  const refresh = device.refreshTemperature();
  await fetching;
  device.values.target_temperature = 22;
  const targetChange = device.listeners.target_temperature(22);
  release();
  await Promise.all([refresh, targetChange]);
  assert.equal(device.slowCorrections[20], 0);
  assert.equal(writes.length, count);
  await device.onUninit();
});


test('saving a manual correction offset shifts all targets, clips at limits and persists across restart', async () => {
  const { device } = fixture();
  await device.onInit();
  device.slowCorrections = Object.fromEntries(Object.keys(device.slowCorrections).map(target => [target, Number(target) < 18 ? -5 : Number(target) > 21 ? 5 : 0]));
  await device.configure('', device.heating, 2);
  assert.equal(device.slowCorrections[5], -3);
  assert.equal(device.slowCorrections[18], 2);
  assert.equal(device.slowCorrections[21], 2);
  assert.equal(device.slowCorrections[35], 5);
  assert.deepEqual(device.store.slow_heat_corrections, device.slowCorrections);
  await assert.rejects(device.configure('', device.heating, 0.5), /Invalid Slow heat/);
  await device.onUninit();
  await device.onInit();
  assert.equal(device.slowCorrections[5], -3);
  assert.equal(device.slowCorrections[20], 2);
  await device.configure('', device.heating, -10);
  assert.ok(Object.values(device.slowCorrections).every(value => value === -5));
  await device.onUninit();
});

test('HeishaMon space heating preserves pump power, retries mode changes and refuses cooling', async () => {
  const { device, sensor, heater, writes } = fixture();
  const source = sensor('Room', 19);
  const output = heater('heishamon');
  output.driverId = 'homey:app:nl.alexredwood.aquarea-heishamon:heishamon';
  output.class = 'heatpump';
  output.capabilities = ['heishamon_power', 'heishamon_operating_mode'];
  output.capabilitiesObj = {
    heishamon_power: { type: 'boolean', setable: true, value: true },
    heishamon_operating_mode: { type: 'enum', setable: false, value: 'dhw' },
  };
  const modes = [];
  await device.onInit();
  device.homey.app.requestSlowHeat = async (thermostat, enabled) => {
    assert.equal(thermostat, device);
    if (output.failWrites) throw new Error('Rejected');
    const mode = enabled ? 'heat_dhw' : 'dhw';
    modes.push(mode);
    output.capabilitiesObj.heishamon_operating_mode.value = mode;
    return true;
  };
  device.values.target_temperature = 20;
  await device.configure('Room', {
    quick: { ...heatingHelpers.DEFAULT_HEATING.quick },
    slow: { ...heatingHelpers.DEFAULT_HEATING.slow, deviceId: 'heishamon', onoffCapability: 'heishamon_space_heating' },
  });
  assert.deepEqual(modes, []);
  await device.refreshTemperature();
  assert.deepEqual(modes, ['heat_dhw']);
  assert.equal(device.values.slow_heat_status, true);
  await device.refreshTemperature();
  assert.equal(modes.length, 1);
  source.capabilitiesObj.measure_temperature.value = 21;
  output.failWrites = true;
  await device.refreshTemperature();
  assert.equal(modes.length, 1);
  output.failWrites = false;
  await device.refreshTemperature();
  assert.deepEqual(modes, ['heat_dhw', 'dhw']);
  assert.equal(device.values.slow_heat_status, false);
  output.capabilitiesObj.heishamon_operating_mode.value = 'cool_dhw';
  source.capabilitiesObj.measure_temperature.value = 19;
  await device.refreshTemperature();
  assert.equal(modes.length, 2);
  output.capabilitiesObj.heishamon_operating_mode.value = 'dhw';
  output.capabilitiesObj.heishamon_power.value = false;
  await device.refreshTemperature();
  assert.equal(modes.length, 2);
  assert.deepEqual(writes, []);
  await device.onUninit();
});

test('a Flow request does not report heating on before HeishaMon confirms its mode', async () => {
  const { device, sensor, heater, writes } = fixture();
  sensor('Room', 19);
  const output = heater('heishamon');
  output.driverId = 'homey:app:nl.alexredwood.aquarea-heishamon:heishamon';
  output.capabilities = ['heishamon_power', 'heishamon_operating_mode'];
  output.capabilitiesObj = {
    heishamon_power: { type: 'boolean', value: true },
    heishamon_operating_mode: { type: 'enum', value: 'dhw' },
  };
  let requests = 0;
  await device.onInit();
  device.homey.app.requestSlowHeat = async () => { requests++; return true; };
  device.values.target_temperature = 20;
  await device.configure('Room', {
    quick: { ...heatingHelpers.DEFAULT_HEATING.quick },
    slow: { ...heatingHelpers.DEFAULT_HEATING.slow, deviceId: 'heishamon', onoffCapability: 'heishamon_space_heating' },
  });
  await device.refreshTemperature();
  assert.equal(requests, 1);
  assert.equal(device.values.slow_heat_status, false);
  assert.equal(device.slowLearningSession, null);
  output.capabilitiesObj.heishamon_operating_mode.value = 'heat_dhw';
  await device.refreshTemperature();
  assert.equal(requests, 1);
  assert.equal(device.values.slow_heat_status, true);
  assert.deepEqual(writes, []);
  await device.onUninit();
});

test('Slow heat always requests Flows without a selected output and ignores old switch settings', async () => {
  const { device, sensor, writes } = fixture();
  const source = sensor('Room', 19);
  await device.onInit();
  const requests = [];
  device.homey.app.requestSlowHeat = async (thermostat, enabled) => {
    assert.equal(thermostat, device);
    requests.push(enabled);
    return true;
  };
  device.values.target_temperature = 20;
  await device.configure('Room', {
    quick: { ...heatingHelpers.DEFAULT_HEATING.quick },
    slow: { ...heatingHelpers.DEFAULT_HEATING.slow, onoffCapability: 'heishamon_power' },
  });
  assert.equal(Object.hasOwn(device.heating.slow, 'onoffCapability'), false);
  assert.deepEqual(requests, []);
  await device.refreshTemperature();
  assert.deepEqual(requests, [true]);
  await device.refreshTemperature();
  assert.deepEqual(requests, [true]);
  source.subscriptions.at(-1).listener(20);
  await device.work;
  assert.deepEqual(requests, [true]);
  source.subscriptions.at(-1).listener(21);
  await device.work;
  assert.deepEqual(requests, [true, false]);
  source.subscriptions.at(-1).listener(19);
  await device.work;
  assert.deepEqual(requests, [true, false, true]);
  await device.listeners.onoff(false);
  source.subscriptions.at(-1).listener(21);
  await device.work;
  assert.deepEqual(requests, [true, false, true]);
  assert.deepEqual(writes, []);
  await device.onUninit();
});
