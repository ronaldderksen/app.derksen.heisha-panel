'use strict';

const translate = require('./translate');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function fixture() {
  const timers = new Map();
  const logs = [];
  const errors = [];
  class Device {
    constructor() {
      this.driver = { manifest: require('../drivers/heisha-panel/driver.compose.json') };
      this.values = { target_temperature: 22.5 };
      this.capabilities = new Set(['target_temperature']);
      this.store = {};
      this.events = [];
      this.homey = {
        flow: { getDeviceTriggerCard: id => ({
          trigger: async (device, tokens) => device.events.push([id, tokens.fault_code]),
        }) },
        __: translate('en'),
        settings: { get: () => null },
        app: { mqtt: new (require('../lib/mqtt').TemperaturePublisher)() },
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
    getName() { return 'Living room panel'; }
    log(message) { logs.push(message); }
    error(message) { errors.push(message); }
  }
  const context = {
    process: {
      stdout: { write: line => logs.push(line.replace(/\n$/, '')) },
      stderr: { write: line => errors.push(line.replace(/\n$/, '')) },
    },
    module: { exports: {} },
    require: id => id === 'homey' ? { Device } : require(id),
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../drivers/heisha-panel/device'), 'utf8'), context);
  return { device: new context.module.exports(), timers, logs, errors };
}

test('migrates the old sensor selection without changing the thermostat target', async () => {
  const { device } = fixture();
  device.capabilities.add('temperature_sensor_name');
  device.store.temperature_sensor_id = 'old';
  await device.onInit();
  assert.equal(device.hasCapability('temperature_sensor_name'), false);
  assert.equal(device.store.temperature_sensor_id, undefined);
  assert.equal(device.values.target_temperature, 22.5);
  assert.equal(device.values.measure_temperature, null);
  assert.deepEqual(Object.keys(device.listeners), ['target_temperature']);
  assert.equal(device.warning, null);
  await assert.rejects(device.shareTemperature(20), /broker/);
  await device.onUninit();
});

test('native Flow actions keep a valid reading for hours and across restarts until stopped', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { device } = fixture();
  const context = { module: {}, require: id => id === 'homey' ? { Driver: class {} } : require(id) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../drivers/heisha-panel/driver'), 'utf8'), context);
  const driver = new context.module.exports();
  const actions = {};
  driver.homey = { flow: {
    getActionCard: id => ({ registerRunListener: run => { actions[id] = run; } }),
    getConditionCard: () => ({ registerRunListener() {} }),
  } };
  await driver.onInit();
  const mqtt = device.homey.app.mqtt;
  const sent = [];
  mqtt.client = { connected: true, subscribe() {}, publish(topic, payload) { sent.push([topic, payload]); }, end() {} };
  t.after(() => mqtt.close());
  device.homey.setTimeout = setTimeout;
  device.homey.clearTimeout = clearTimeout;
  await device.onInit();
  const share = temperature => actions.share_temperature({ device, temperature });
  const room = 'sensors/living_room_panel/temperature';
  assert.deepEqual(sent.splice(0), [[room, '']]);
  for (const invalid of [-51, 61, Infinity, NaN, null, '20']) await assert.rejects(share(invalid));
  assert.equal(await share(0), true);
  for (let i = 0; i < 24; i++) t.mock.timers.tick(300000);
  assert.deepEqual(sent.splice(0), Array(25).fill([room, '0']));
  await share(21.3);
  await device.onUninit();
  assert.deepEqual(sent.splice(0), [[room, '21.3']]);
  mqtt.cancelTimers();
  await device.onInit();
  assert.deepEqual(sent.splice(0), [[room, '21.3']]);
  assert.equal(await actions.stop_sharing_temperature({ device }), true);
  assert.equal(device.getStoreValue('shared_temperature'), undefined);
  t.mock.timers.tick(900000);
  assert.deepEqual(sent.splice(0), [[room, '']]);
  await device.onUninit();
});

test('activity log uses only a timestamp, panel name and message without Homey logger prefixes', async () => {
  const { device, logs, errors } = fixture();
  device.log = device.error = () => { throw new Error('SDK logger should not be used'); };
  device.logAction('Started; panel on, target 20 °C');
  device.logFailure('Output failed:', new Error('Device unavailable'));
  assert.match(logs[0], /^\d{4}-\d{2}-\d{2}T[\d:.]+Z \[Living room panel\] Started; panel on, target 20 °C$/);
  assert.match(errors[0], /^\d{4}-\d{2}-\d{2}T[\d:.]+Z \[Living room panel\] ERROR: Output failed: Device unavailable$/);
  assert.ok([...logs, ...errors].every(line => !/\[(log|ManagerDrivers|Driver:|Device:)/.test(line)));
});

test('clears stale outdoor temperature on startup', async () => {
  const { device } = fixture();
  device.capabilities.add('measure_temperature.outdoor');
  device.values['measure_temperature.outdoor'] = 12;
  await device.onInit();
  assert.ok(device.hasCapability('measure_temperature.outdoor'));
  assert.equal(device.values['measure_temperature.outdoor'], null);
  await device.onUninit();
});


test('MQTT retains the latest target and live room reading across reconnects', async () => {
  const { EventEmitter } = require('node:events');
  const { device } = fixture();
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
  await device.onInit();
  await device.shareTemperature(20);
  assert.equal(messages.length, 0);
  client.connected = true;
  client.emit('connect');
  const target = 'sensors/panel_1/target_temperature';
  const room = 'sensors/panel_1/temperature';
  assert.deepEqual(messages.splice(0), [[room, '20']]);
  client.emit('message', target, Buffer.from('22.5'), { retain: true });
  await device.listeners.target_temperature(21.5);
  await device.shareTemperature(25);
  await device.work;
  assert.deepEqual(messages.splice(0), [[target, '21.5'], [room, '25']]);
  client.connected = false;
  client.emit('close');
  await device.listeners.target_temperature(19);
  await device.listeners.target_temperature(20);
  client.connected = true;
  client.emit('connect');
  assert.deepEqual(messages.splice(0), [[target, '20'], [room, '25']]);
  await device.stopSharingTemperature();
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
  device.getName = () => 'Heisha Panel';
  publisher.configure({ url: 'mqtt://localhost' });
  client.emit('connect');
  await device.onInit();
  const target = 'sensors/heisha_panel/target_temperature';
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
  receive('sensors/heisha_panel/target_temp', '20');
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

test('panel room temperature drives the thermostat independently of sensor sharing and pump status', async t => {
  const { EventEmitter } = require('node:events');
  const { device } = fixture();
  const publisher = device.homey.app.mqtt;
  const sent = [];
  const subscriptions = new Set();
  const client = Object.assign(new EventEmitter(), {
    connected: true,
    subscribe(topics, options, done) {
      for (const topic of [topics].flat()) subscriptions.add(topic);
      done(null, []);
    },
    publish(topic, payload) { sent.push([topic, payload]); },
    end() {},
  });
  t.after(() => publisher.close());
  publisher.connect = () => client;
  publisher.configure({ url: 'mqtt://localhost', prefix: 'house/pump' });
  client.emit('connect');
  const topic = 'heisha_panel/house/pump/room_temperature';
  assert.ok(subscriptions.has(topic));
  client.emit('message', topic, Buffer.from('20.5'), { retain: true });
  await device.onInit();
  async function check(value) {
    await device.work;
    assert.equal(device.values.measure_temperature, value);
    assert.equal(device.values['measure_temperature.room'], value);
  }
  await check(20.5);
  sent.length = 0;
  await device.shareTemperature(18);
  client.emit('message', 'house/pump/LWT', 'Offline');
  client.emit('message', 'heisha_panel/other/room_temperature', '23');
  publisher.heishamon.expire(Date.now() + 360000);
  await check(20.5);
  for (const invalid of ['', 'NaN', '20 °C', '61', '-51']) {
    client.emit('message', topic, invalid);
    await check(null);
    client.emit('message', topic, '0.0');
    await check(0);
  }
  assert.deepEqual(sent, [['sensors/living_room_panel/temperature', '18']]);
  client.connected = false;
  client.emit('close');
  await check(null);
  await device.onUninit();
});

test('only live panel presence keeps the panel online and survives independent HeishaMon loss', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { device } = fixture();
  const model = device.homey.app.mqtt.heishamon;
  model.reset('house/pump');
  await device.onInit();
  const topic = 'heisha_panel/house/pump/presence';
  const id = 'a'.repeat(32);
  assert.ok(model.topics().includes(topic));
  model.watchPresence();
  t.mock.timers.tick(6000);
  model.receive(topic, id, 0, true);
  model.receive(topic, 'invalid');
  t.mock.timers.tick(1000);
  await device.work;
  assert.equal(device.values.alarm_connectivity, true);
  model.receive(topic, id);
  model.receive('house/pump/LWT', 'Online');
  model.receive('house/pump/LWT', 'Offline');
  model.receive('house/pump/LWT', 'Offline');
  t.mock.timers.tick(5000);
  model.receive(topic, 'b'.repeat(32));
  t.mock.timers.tick(6999);
  await device.work;
  assert.equal(device.values.alarm_connectivity, false);
  assert.equal(device.values['alarm_connectivity.heishamon'], true);
  model.receive('house/pump/LWT', 'Online');
  t.mock.timers.tick(1);
  await device.work;
  assert.equal(device.values.alarm_connectivity, true);
  assert.equal(device.values['alarm_connectivity.heishamon'], false);
  assert.deepEqual(device.events.map(e => e[0]), ['heishamon_offline', 'heishamon_online']);
  await device.onUninit();
});

test('fault changes deliver the code once and only live No error clears an incident', async () => {
  const { device, errors } = fixture();
  const model = device.homey.app.mqtt.heishamon;
  const topic = 'panasonic_heat_pump/main/Error';
  assert.ok(model.topics().includes(topic));
  await device.onInit();
  model.receive(topic, 'H62', 0, true);
  await device.work;
  assert.equal(device.values.alarm_pump_device, true);
  assert.equal(device.values.fault_code, 'H62');
  assert.match(device.warning, /H62/);
  assert.deepEqual(device.events, []);
  model.receive(topic, 'F9a');
  model.receive(topic, 'F9A');
  model.receive(topic, 'unknown');
  model.disconnect();
  model.receive(topic, 'No error', 1, true);
  await device.work;
  assert.equal(device.values.fault_code, 'F9A');
  assert.equal(device.values.alarm_pump_device, true);
  model.receive(topic, 'No error');
  model.receive(topic, 'H62');
  model.receive(topic, 'No error');
  await device.work;
  assert.equal(device.values.alarm_pump_device, false);
  assert.equal(device.warning, null);
  assert.deepEqual(device.events.filter(e => e[0] === 'heat_pump_fault'),
    [['heat_pump_fault', 'F9A'], ['heat_pump_fault', 'H62']]);
  assert.deepEqual(errors, []);
  await device.onUninit();
});

test('Homey shows compressor activity, power, valve and COP and sends defrost transitions once', async () => {
  const { device, errors } = fixture();
  const model = device.homey.app.mqtt.heishamon;
  await device.onInit();
  const send = (name, value, replay = false) => model.receive('panasonic_heat_pump/main/' + name, String(value), 0, replay);
  for (const [name, value] of Object.entries({
    Heatpump_State: 1, Operating_Mode_State: 4, ThreeWay_Valve_State: 0,
    Defrosting_State: 0, Compressor_Freq: 38, Heat_Power_Consumption: 1240, Heat_Power_Production: 5320,
  })) send(name, value, true);
  await device.work;
  const v = device.values;
  assert.equal(v.measure_power, 1240);
  assert.equal(v.measure_thermal_power, 5320);
  assert.equal(v.measure_cop, 4.29);
  assert.equal(v.heat_pump_activity, 'heat');
  assert.equal(v.alarm_running, true);
  assert.equal(v.three_way_valve, 'space');
  send('Defrosting_State', 1);
  send('Defrosting_State', 1);
  await device.work;
  assert.equal(v.heat_pump_activity, 'defrost');
  assert.equal(v.measure_cop, null);
  send('Defrosting_State', 0);
  send('ThreeWay_Valve_State', 1);
  send('DHW_Power_Consumption', 1000);
  send('DHW_Power_Production', 3000);
  await device.work;
  assert.equal(v.three_way_valve, 'dhw');
  assert.equal(v.heat_pump_activity, 'dhw');
  assert.equal(v.measure_cop, 3);
  assert.deepEqual(device.events.map(e => e[0]), ['defrost_started', 'defrost_ended']);
  send('Compressor_Freq', 0);
  await device.work;
  assert.equal(v.heat_pump_activity, 'idle');
  assert.equal(v.measure_cop, null);
  send('Heatpump_State', 0);
  await device.work;
  assert.equal(v.heat_pump_activity, 'off');
  model.expire(360000);
  await device.work;
  for (const key of ['measure_power', 'measure_thermal_power', 'heat_pump_activity', 'alarm_running', 'alarm_running.defrost', 'three_way_valve']) {
    assert.equal(v[key], null);
  }
  assert.deepEqual(errors, []);
  await device.onUninit();
});

test('cooling uses matching power pairs, respects mode changes and never mixes extra and main', async () => {
  const { device } = fixture();
  const model = device.homey.app.mqtt.heishamon;
  model.reset('custom');
  await device.onInit();
  const send = (name, value, time = 0) => {
    const topic = 'custom/' + name;
    assert.ok(model.topics().includes(topic));
    model.receive(topic, String(value), time);
  };
  send('main/Operating_Mode_State', 0);
  send('main/Heatpump_State', 1);
  send('main/ThreeWay_Valve_State', 0);
  send('main/Compressor_Freq', 40);
  send('main/Defrosting_State', 0);
  send('main/Cool_Power_Production', 5000);
  send('main/Cool_Power_Consumption', 1000);
  send('main/Operating_Mode_State', 8, 4000);
  await device.work;
  const v = device.values;
  assert.equal(v.heat_pump_activity, 'cool');
  assert.equal(v.measure_power, null);
  send('main/Cool_Power_Production', 3000, 4100);
  send('main/Cool_Power_Consumption', 1000, 4100);
  await device.work;
  assert.equal(v.measure_cop, 3);
  send('extra/Cool_Power_Production_Extra', 4000, 4200);
  await device.work;
  assert.equal(v.measure_power, null);
  assert.equal(v.measure_cop, null);
  for (const watts of [0, -200, 1, 60001, 'NaN']) {
    send('extra/Cool_Power_Consumption_Extra', watts, 4300);
    await device.work;
    assert.equal(v.measure_cop, null);
  }
  send('extra/Cool_Power_Consumption_Extra', 1000, 4500);
  await device.work;
  assert.equal(v.measure_cop, 4);
  model.receive('custom/LWT', 'Offline');
  await device.work;
  assert.equal(v.measure_cop, null);
  assert.equal(v.measure_power, null);
  await device.onUninit();
});
