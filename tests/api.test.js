'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const api = require('../api');

function fixture() {
  const writes = [];
  const thermostats = ['Living room', 'Bedroom'].map((name, index) => ({
    getData: () => ({ id: 'thermostat-' + index }),
    getName: () => name,
    getStoreValue: key => key === 'temperature_sensor_id' && index === 0 ? 'sensor-a' : null,
    selectTemperatureSensor: async id => { writes.push({ name, id }); },
    configure: async (sensorId, heating) => { writes.push({ name, sensorId, heating }); },
  }));
  const settings = new Map();
  const homey = {
    settings: { get: key => settings.get(key), set: (key, value) => settings.set(key, value) },
    drivers: { getDriver: () => ({ getDevices: () => thermostats }) },
    app: { getZones: async () => ({ room: { id: 'room', name: 'Living room' }, upstairs: { id: 'upstairs', name: 'Upstairs' } }), getDevicesApi: async () => ({ getDevices: async () => ({
      a: { id: 'sensor-a', name: 'Room sensor', zone: 'room', capabilities: ['measure_temperature'] },
      b: { id: 'socket', name: 'Socket', capabilities: ['onoff'] },
      light: { id: 'light', class: 'light', capabilities: ['onoff'] },
      virtualLight: { id: 'virtual-light', class: 'socket', virtualClass: 'light', capabilities: ['onoff'] },
      c: { id: 'virtual', name: 'Virtual', driverId: 'homey:app:app.derksen.virtualthermostat:virtual-thermostat', capabilities: ['measure_temperature'] },
    }) }) },
  };
  return { homey, writes, settings };
}

test('settings list thermostats with their saved selection and only external temperature sensors', async () => {
  const { homey } = fixture();
  const configuration = await api.getConfiguration({ homey });
  assert.equal(configuration.thermostats.length, 2);
  assert.equal(configuration.sensors[0].zoneId, 'room');
  assert.deepEqual(configuration.zones, [{ id: 'room', name: 'Living room' }, { id: 'upstairs', name: 'Upstairs' }]);
  assert.equal(configuration.thermostats[0].sensorId, 'sensor-a');
  assert.deepEqual(configuration.sensors.map(sensor => sensor.id), ['sensor-a']);
  assert.deepEqual(configuration.switches.map(device => device.id), ['socket']);
  assert.equal(configuration.thermostats[0].heating.quick.onOffset, -1);
});

test('settings update only the selected thermostat and allow disconnecting its sensor', async () => {
  const { homey, writes } = fixture();
  await api.setTemperatureSensor({ homey, body: { thermostatId: 'thermostat-1', sensorId: 'sensor-a' } });
  await api.setTemperatureSensor({ homey, body: { thermostatId: 'thermostat-1', sensorId: '' } });
  assert.deepEqual(writes, [{ name: 'Bedroom', id: 'sensor-a' }, { name: 'Bedroom', id: '' }]);
});

test('settings reject malformed requests and deleted thermostats without changing a selection', async () => {
  const { homey, writes } = fixture();
  for (const body of [null, {}, { thermostatId: 'thermostat-0', sensorId: 7 }, { thermostatId: 'deleted', sensorId: 'sensor-a' }]) {
    await assert.rejects(api.setTemperatureSensor({ homey, body }));
  }
  assert.deepEqual(writes, []);
});

test('the configuration endpoint passes room sensor and heating choices to only the selected thermostat', async () => {
  const { homey, writes } = fixture();
  const heating = {
    quick: { deviceId: 'heater', zoneId: 'room', onOffset: -1, offOffset: -0.2 },
    slow: { deviceId: 'slow', zoneId: 'upstairs' },
  };
  await api.setConfiguration({ homey, body: { thermostatId: 'thermostat-1', sensorId: 'sensor-a', heating } });
  assert.deepEqual(writes, [{ name: 'Bedroom', sensorId: 'sensor-a', heating }]);
  await assert.rejects(api.setConfiguration({ homey, body: null }));
  await assert.rejects(api.setConfiguration({ homey, body: { thermostatId: 'gone', sensorId: '' } }));
});

test('outdoor sensor is a global setting, independent of thermostat configuration', async () => {
  const { homey, writes, settings } = fixture();
  homey.app.getDevicesApi = async () => ({ getDevice: async () => ({
    id: 'outside', name: 'Outside sensor', capabilities: ['measure_temperature.outdoor'],
    capabilitiesObj: { 'measure_temperature.outdoor': { type: 'number', value: 8, units: '°C' } },
  }) });
  await api.setOutdoorTemperatureSensor({ homey, body: { deviceId: 'outside', capabilityId: 'measure_temperature.outdoor', zoneId: 'garden' } });
  assert.deepEqual(settings.get('outdoor_temperature_sensor'), { deviceId: 'outside', capabilityId: 'measure_temperature.outdoor', zoneId: 'garden' });
  assert.deepEqual(writes, []);
  await api.setOutdoorTemperatureSensor({ homey, body: { deviceId: '', capabilityId: '', zoneId: '' } });
  assert.equal(settings.get('outdoor_temperature_sensor').deviceId, '');
});

test('configuration includes persisted global sensor and temperature sub-capabilities', async () => {
  const { homey, settings } = fixture();
  settings.set('outdoor_temperature_sensor', { deviceId: 'pump', capabilityId: 'measure_temperature.outdoor', zoneId: '' });
  homey.app.getDevicesApi = async () => ({ getDevices: async () => ({
    pump: { id: 'pump', name: 'Heat pump', zone: 'room', capabilities: ['measure_temperature.outdoor', 'onoff'],
      capabilitiesObj: { 'measure_temperature.outdoor': { type: 'number', title: 'Outdoor temperature' } } },
    virtual: { id: 'virtual', name: 'Virtual', driverId: 'homey:app:app.derksen.virtualthermostat:virtual-thermostat', capabilities: ['measure_temperature'] },
  }) });
  const config = await api.getConfiguration({ homey });
  assert.deepEqual(config.outdoorSensor, settings.get('outdoor_temperature_sensor'));
  assert.equal(config.outdoorSensors.length, 1);
  assert.equal(config.outdoorSensors[0].capabilityId, 'measure_temperature.outdoor');
  assert.match(config.outdoorSensors[0].name, /Heat pump.*Outdoor temperature/);
});

test('invalid outdoor sensor choices leave the saved global setting unchanged', async () => {
  const { homey, settings } = fixture();
  const saved = { deviceId: 'existing', capabilityId: 'measure_temperature', zoneId: '' };
  settings.set('outdoor_temperature_sensor', saved);
  homey.app.getDevicesApi = async () => ({ getDevice: async () => ({ id: 'socket', capabilities: ['onoff'] }) });
  for (const body of [null, {}, { deviceId: 'socket', capabilityId: '', zoneId: '' },
    { deviceId: 'socket', capabilityId: 'onoff', zoneId: '' }]) {
    await assert.rejects(api.setOutdoorTemperatureSensor({ homey, body }));
  }
  assert.deepEqual(settings.get('outdoor_temperature_sensor'), saved);
});

test('combined Save stores outdoor and thermostat settings together after validation', async () => {
  const { homey, writes, settings } = fixture();
  const outdoorSensor = { deviceId: '', capabilityId: '', zoneId: '' };
  await api.setConfiguration({ homey, body: { thermostatId: 'thermostat-0', sensorId: 'room', heating: {}, outdoorSensor } });
  assert.equal(writes.length, 1);
  assert.deepEqual(settings.get('outdoor_temperature_sensor'), outdoorSensor);
});

test('a rejected thermostat save does not alter the global sensor', async () => {
  const { homey, settings } = fixture();
  const previous = { deviceId: 'outside', capabilityId: 'measure_temperature', zoneId: '' };
  settings.set('outdoor_temperature_sensor', previous);
  homey.drivers.getDriver().getDevices()[0].configure = async () => { throw new Error('Invalid thermostat settings'); };
  await assert.rejects(api.setConfiguration({ homey, body: {
    thermostatId: 'thermostat-0', sensorId: '', heating: {},
    outdoorSensor: { deviceId: '', capabilityId: '', zoneId: '' },
  } }), /Invalid thermostat settings/);
  assert.deepEqual(settings.get('outdoor_temperature_sensor'), previous);
});

test('invalid outdoor settings do not save thermostat settings', async () => {
  const { homey, writes } = fixture();
  await assert.rejects(api.setConfiguration({ homey, body: {
    thermostatId: 'thermostat-0', sensorId: '', heating: {}, outdoorSensor: { deviceId: 3 },
  } }), /Invalid outdoor/);
  assert.deepEqual(writes, []);
});

test('configuration exposes corrections and forwards the whole-range shift on Save', async () => {
  const { homey } = fixture();
  const corrections = { 5: -5, 18: -2, 21: 1, 35: 5 };
  const device = homey.drivers.getDriver().getDevices()[0];
  const getStoreValue = device.getStoreValue;
  device.getStoreValue = key => key === 'slow_heat_corrections' ? corrections : getStoreValue(key);
  let received;
  device.configure = async (...args) => { received = args; };
  homey.drivers.getDriver = () => ({ getDevices: () => [device] });
  const configuration = await api.getConfiguration({ homey });
  assert.deepEqual(configuration.thermostats[0].slowCorrections, corrections);
  const result = await api.setConfiguration({ homey, body: {
    thermostatId: 'thermostat-0', sensorId: '', heating: configuration.thermostats[0].heating, slowCorrectionOffset: -2,
  } });
  assert.equal(received[2], -2);
  assert.deepEqual(result.slowCorrections, corrections);
});
