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
  const homey = {
    drivers: { getDriver: () => ({ getDevices: () => thermostats }) },
    app: { getZones: async () => ({ room: { id: 'room', name: 'Living room' }, upstairs: { id: 'upstairs', name: 'Upstairs' } }), getDevicesApi: async () => ({ getDevices: async () => ({
      a: { id: 'sensor-a', name: 'Room sensor', zone: 'room', capabilities: ['measure_temperature'] },
      b: { id: 'socket', name: 'Socket', capabilities: ['onoff'] },
      light: { id: 'light', class: 'light', capabilities: ['onoff'] },
      virtualLight: { id: 'virtual-light', class: 'socket', virtualClass: 'light', capabilities: ['onoff'] },
      c: { id: 'virtual', name: 'Virtual', driverId: 'homey:app:app.derksen.virtualthermostat:virtual-thermostat', capabilities: ['measure_temperature'] },
    }) }) },
  };
  return { homey, writes };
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
