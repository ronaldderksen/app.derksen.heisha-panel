'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const helpers = require('../lib/temperature');

function fixture() {
  let now = Date.now();
  const sensors = new Map();
  const timers = new Map();
  const writes = [];
  const logs = [];
  const errors = [];
  class Device {
    constructor() {
      this.driver = { manifest: require('../drivers/heating-element/driver.compose.json') };
      this.values = { target_temperature: 22.5 };
      this.capabilities = new Set(['target_temperature']);
      this.store = {};
      this.homey = {
        settings: { get: () => null },
        app: { mqtt: new (require('../lib/mqtt').TemperaturePublisher)(), getDevicesApi: async () => (this.devicesApi ||= { getDevice: async ({ id }) => {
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
    require: id => id === 'homey' ? { Device } : helpers,
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../drivers/heating-element/device'), 'utf8'), context);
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
  assert.equal(helpers.isTemperatureSensor({ driverId: 'homey:app:app.derksen.aquarea-panel:heating-element', capabilities: ['measure_temperature'] }), false);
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

test('removes measurement fields from the earlier implementation', async () => {
  const { device } = fixture();
  device.capabilities.add('measure_temperature.outdoor');
  device.values['measure_temperature.outdoor'] = 12;
  device.capabilities.add('measure_source.vt_old');
  device.capabilities.add('measure_source_1');
  await device.onInit();
  assert.ok(device.hasCapability('measure_temperature.outdoor'));
  assert.equal(device.values['measure_temperature.outdoor'], null);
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

test('MQTT retains the latest target and live room reading across reconnects', async () => {
  const { EventEmitter } = require('node:events');
  const { device, sensor } = fixture();
  const messages = [];
  const client = Object.assign(new EventEmitter(), {
    connected: false,
    subscribe() {},
    unsubscribe() {},
    publish(topic, payload, options) {
      assert.equal(options.retain, true);
      messages.push([topic, payload]);
    },
    end() {},
  });
  const publisher = device.homey.app.mqtt;
  publisher.connect = () => client;
  publisher.configure({ url: 'mqtt://localhost' });
  device.getName = () => 'Panel 1';
  const source = sensor('Room', 68, '°F');
  device.store.temperature_sensor_id = 'Room';
  await device.onInit();
  assert.equal(messages.length, 0);
  client.connected = true;
  client.emit('connect');
  const target = 'sensors/panel_1/target_temperature';
  const room = 'sensors/panel_1/temperature';
  assert.deepEqual(messages.splice(0), [[room, '20']]);
  client.emit('message', target, Buffer.from('22.5'), { retain: true });
  await device.refreshTemperature();
  await device.listeners.target_temperature(21.5);
  source.subscriptions[0].listener(77);
  await device.work;
  assert.deepEqual(messages.splice(0), [[target, '21.5'], [room, '25']]);
  client.connected = false;
  client.emit('close');
  await device.listeners.target_temperature(19);
  await device.listeners.target_temperature(20);
  client.connected = true;
  client.emit('connect');
  assert.deepEqual(messages.splice(0), [[target, '20'], [room, '25']]);
  source.subscriptions[0].listener(null);
  await device.work;
  assert.deepEqual(messages.splice(0), [[room, '']]);
  device.onRenamed('Kitchen');
  assert.ok(messages.some(([topic, value]) => topic === 'sensors/kitchen/target_temperature' && value === '20'));
  await device.onDeleted();
  messages.length = 0;
  client.emit('connect');
  assert.equal(messages.length, 0);
});

test('HeishaMon readings are read-only, scoped to the prefix and cleared on loss', async () => {
  const { device } = fixture();
  const model = device.homey.app.mqtt.heishamon;
  model.reset('house/pump');
  const send = (name, value) => model.receive('house/pump/main/' + name, Buffer.from(value));
  send('Main_Outlet_Temp', '32.25');
  send('Main_Inlet_Temp', '28');
  await device.onInit();
  send('Outside_Temp', '-3.5');
  send('DHW_Temp', '45');
  send('Pump_Flow', '17.20');
  send('Water_Pressure', '1.66');
  send('Compressor_Freq', '36');
  model.receive('other/main/Main_Inlet_Temp', '20');
  await device.work;
  const expected = {
    'measure_temperature.supply': 32.25, 'measure_temperature.return': 28,
    'measure_temperature.outdoor': -3.5,
    'measure_temperature.tank': 45, measure_water_delta: 4.25,
    measure_water_flow: 17.2, measure_water_pressure: 1.66, measure_compressor_frequency: 36,
  };
  for (const [id, value] of Object.entries(expected)) {
    assert.ok(device.hasCapability(id));
    assert.equal(device.values[id], value);
    assert.equal(device.listeners[id], undefined);
  }
  send('Main_Inlet_Temp', '');
  send('Water_Pressure', '20');
  send('Compressor_Freq', '1.5');
  send('Pump_Flow', '0');
  await device.work;
  assert.equal(device.values.measure_water_delta, null);
  assert.equal(device.values.measure_water_pressure, null);
  assert.equal(device.values.measure_compressor_frequency, null);
  assert.equal(device.values.measure_water_flow, 0);
  model.receive('house/pump/LWT', 'Offline');
  send('Pump_Flow', '15');
  await device.work;
  for (const id of Object.keys(expected)) assert.equal(device.values[id], null);
  model.receive('house/pump/LWT', 'Online');
  send('Pump_Flow', '15');
  await device.work;
  assert.equal(device.values.measure_water_flow, 15);
  model.expire(Date.now() + 360000);
  await device.work;
  assert.equal(device.values.measure_water_flow, null);
  await device.onUninit();
  assert.equal(model.devices.size, 0);
});

test('only the full target_temperature topic updates Homey, without echo or stale replay', async () => {
  const { EventEmitter } = require('node:events');
  const { device, logs } = fixture();
  const sent = [];
  const subscriptions = new Set();
  const client = Object.assign(new EventEmitter(), {
    connected: true,
    subscribe(topics, options, done) {
      for (const topic of [topics].flat()) subscriptions.add(topic);
      done(null, []);
    },
    unsubscribe(topic) { subscriptions.delete(topic); },
    publish(topic, payload) { sent.push([topic, payload]); },
    end() {},
  });
  const publisher = device.homey.app.mqtt;
  publisher.connect = () => client;
  device.getName = () => 'Aquarea Panel';
  publisher.configure({ url: 'mqtt://localhost' });
  client.emit('connect');
  await device.onInit();
  const target = 'sensors/aquarea_panel/target_temperature';
  assert.deepEqual([...subscriptions].filter(topic => topic.startsWith('sensors/')), [target]);
  const receive = (topic, value, retain = false) => client.emit('message', topic, Buffer.from(value), { retain });
  sent.length = 0;
  receive(target, '21.3', true);
  await device.work;
  assert.equal(device.values.target_temperature, 21.3);
  assert.ok(logs.some(line => line.includes(target + ' = 21.3')));
  receive(target, '22.5');
  await device.work;
  receive(target, '20', true);
  receive('sensors/other/target_temperature', '20');
  receive('sensors/aquarea_panel/target_temp', '20');
  for (const value of ['', 'NaN', '21.55', '0x10', '36', '4.9', '22 °C']) receive(target, value);
  await device.work;
  assert.equal(device.values.target_temperature, 22.5);
  assert.deepEqual(sent, []);
  await device.listeners.target_temperature(19);
  receive(target, '19');
  await device.work;
  assert.deepEqual(sent, [[target, '19']]);
  device.onRenamed('Kitchen');
  const next = 'sensors/kitchen/target_temperature';
  assert.ok(!subscriptions.has(target) && subscriptions.has(next));
  receive(target, '25');
  receive(next, '18');
  await device.work;
  assert.equal(device.values.target_temperature, 18);
  await device.onDeleted();
  assert.ok(!subscriptions.has(next));
  publisher.close();
});
