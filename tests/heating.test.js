'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { isHeatingSwitch, validateHeating, resolveHeating, DEFAULT_HEATING } = require('../lib/heating');

test('Quick heat switches strictly outside the offsets and holds state at and between boundaries', () => {
  assert.equal(resolveHeating(18.99, 20, -1, -0.2), true);
  for (const value of [19, 19.01, 19.5, 19.79, 19.8]) {
    assert.equal(resolveHeating(value, 20, -1, -0.2), undefined);
  }
  assert.equal(resolveHeating(19.81, 20, -1, -0.2), false);
  assert.equal(resolveHeating(21.1, 20, 0.5, 1), false);
  assert.equal(resolveHeating(20.4, 20, 0.5, 1), true);
});

test('Quick heat turns off when room or target temperature is missing or invalid', () => {
  for (const value of [null, undefined, NaN, Infinity, '20']) {
    assert.equal(resolveHeating(value, 20, -1, -0.2), false);
    assert.equal(resolveHeating(18, value, -1, -0.2), false);
  }
  assert.equal(resolveHeating(0, 20, -1, -0.2), true);
});

test('heating devices exclude lights, sockets acting as lights, own devices and readonly switches', () => {
  const socket = { class: 'socket', capabilities: ['onoff'] };
  assert.equal(isHeatingSwitch(socket), true);
  for (const extra of [
    { class: 'light' }, { virtualClass: 'light' },
    { driverId: 'homey:app:app.derksen.virtualthermostat:virtual-thermostat' },
    { capabilities: ['measure_temperature'] },
    { capabilitiesObj: { onoff: { setable: false } } },
  ]) assert.equal(isHeatingSwitch({ ...socket, ...extra }), false);
});

test('validates offsets and prevents assigning one device to both heating roles', () => {
  assert.deepEqual(validateHeating(DEFAULT_HEATING), DEFAULT_HEATING);
  for (const onOffset of [NaN, Infinity, null, '', -21, 21, -0.2, 0]) {
    assert.throws(() => validateHeating({ ...DEFAULT_HEATING, quick: { ...DEFAULT_HEATING.quick, onOffset } }));
  }
  assert.throws(() => validateHeating({ quick: { ...DEFAULT_HEATING.quick, deviceId: 'same' }, slow: { deviceId: 'same', zoneId: '' } }));
});

test('device filters use driverId without reading the deprecated driverUri getter', () => {
  const { isTemperatureSensor } = require('../lib/temperature');
  const device = {
    driverId: 'homey:app:other.app:device',
    capabilities: ['onoff', 'measure_temperature'],
    get driverUri() { throw new Error('Deprecated getter accessed'); },
  };
  assert.equal(isHeatingSwitch(device), true);
  assert.equal(isTemperatureSensor(device), true);
  device.driverId = 'homey:app:app.derksen.virtualthermostat:virtual-thermostat';
  assert.equal(isHeatingSwitch(device), false);
  assert.equal(isTemperatureSensor(device), false);
  device.driverId = 'homey:app:app.derksen.virtualthermostat.other:device';
  assert.equal(isHeatingSwitch(device), true);
  assert.equal(isTemperatureSensor(device), true);
});

test('Slow heat exposes writable on/off sub-capabilities and temperature regulators with their units', () => {
  const { getSlowHeatControls, isSlowHeatingDevice } = require('../lib/heating');
  const device = {
    capabilities: ['onoff', 'onoff.zone', 'onoff.tank', 'target_temperature', 'target_temperature.tank', 'measure_temperature', 'pump_running', 'target_humidity'],
    capabilitiesObj: {
      onoff: { type: 'boolean', setable: true, title: 'Power' },
      'onoff.zone': { type: 'boolean', setable: true, title: 'Heating zone' },
      'onoff.tank': { type: 'boolean', setable: false, title: 'Tank' },
      target_temperature: { type: 'number', setable: true, title: 'Zone curve offset', units: 'K', min: -5, max: 5, step: 1 },
      'target_temperature.tank': { type: 'number', setable: true, title: 'Tank setpoint', units: '°C', min: 40, max: 65 },
      measure_temperature: { type: 'number', setable: false, units: '°C' },
      pump_running: { type: 'boolean', setable: false },
      target_humidity: { type: 'number', setable: true, units: '%' },
    },
  };
  const controls = getSlowHeatControls(device);
  assert.deepEqual(controls.onoff.map(option => option.id), ['onoff', 'onoff.zone']);
  assert.deepEqual(controls.temperature.map(option => option.id), ['target_temperature']);
  assert.equal(controls.temperature[0].units, 'K');
  assert.equal(controls.temperature[0].min, -5);
  assert.equal(isSlowHeatingDevice(device), true);
  assert.equal(isSlowHeatingDevice({ ...device, class: 'light' }), false);
});

test('Slow heat accepts custom offset controls with K and a range crossing zero', () => {
  const { getSlowHeatControls, isSlowHeatingDevice } = require('../lib/heating');
  const device = { capabilities: ['water_setpoint'], capabilitiesObj: { water_setpoint: { type: 'number', units: 'K', min: -5, max: 5, setable: true } } };
  assert.equal(isSlowHeatingDevice(device), true);
  assert.equal(getSlowHeatControls(device).temperature[0].id, 'water_setpoint');
  assert.deepEqual(getSlowHeatControls(device).onoff, []);
});

test('old Slow heat settings default to disabled controls and invalid capability types are rejected', () => {
  const old = { ...DEFAULT_HEATING, slow: { deviceId: 'heater', zoneId: '' } };
  assert.equal(validateHeating(old).slow.onoffCapability, '');
  assert.equal(validateHeating(old).slow.temperatureCapability, '');
  assert.throws(() => validateHeating({ ...old, slow: { ...old.slow, onoffCapability: 42 } }));
  assert.throws(() => validateHeating({ ...old, slow: { deviceId: '', zoneId: '', temperatureCapability: 'target_temperature' } }));
});

test('Slow heat defaults to ±0.2 °C and keeps state exactly at either limit', () => {
  const settings = validateHeating({ ...DEFAULT_HEATING, slow: { deviceId: 'slow', zoneId: '' } });
  assert.equal(settings.slow.onOffset, -0.2);
  assert.equal(settings.slow.offOffset, 0.2);
  for (const [temperature, expected] of [[19.79, true], [19.8, undefined], [20, undefined], [20.2, undefined], [20.21, false]]) {
    assert.equal(resolveHeating(temperature, 20, settings.slow.onOffset, settings.slow.offOffset), expected);
  }
  for (const slow of [
    { onOffset: 0.2, offOffset: -0.2 }, { onOffset: 0, offOffset: 0 },
    { onOffset: null, offOffset: 0.2 }, { onOffset: -0.2, offOffset: Infinity },
  ]) assert.throws(() => validateHeating({ ...DEFAULT_HEATING, slow: { deviceId: '', zoneId: '', ...slow } }));
});


test('Slow heat rejects setpoints and offsets without both K and a signed range', () => {
  const { getSlowHeatControls } = require('../lib/heating');
  for (const metadata of [
    { units: '°C', min: -5, max: 5 },
    { units: 'K', min: 0, max: 10 },
    { units: 'K', min: -10, max: 0 },
    { units: 'K' },
    { units: 'K', min: -Infinity, max: 5 },
    { units: 'K', min: -5, max: Infinity },
    { units: '°C', min: 5, max: 35 },
  ]) {
    const device = { capabilities: ['target_temperature'], capabilitiesObj: {
      target_temperature: { type: 'number', setable: true, ...metadata },
    } };
    assert.deepEqual(getSlowHeatControls(device).temperature, []);
  }
});

test('Slow heat recognizes HeishaMon power only on its heat pump and only when writable', () => {
  const { getSlowHeatControls, isSlowHeatingDevice } = require('../lib/heating');
  const device = {
    driverId: 'homey:app:nl.alexredwood.aquarea-heishamon:heishamon',
    class: 'heatpump',
    capabilities: ['heishamon_power', 'heishamon_eco', 'heishamon_defrosting'],
    capabilitiesObj: {
      heishamon_power: { type: 'boolean', setable: true, title: 'Heat pump power' },
      heishamon_eco: { type: 'boolean', setable: true },
      heishamon_defrosting: { type: 'boolean', setable: false },
    },
  };
  assert.deepEqual(getSlowHeatControls(device).onoff.map(option => option.id), ['heishamon_power']);
  assert.equal(isSlowHeatingDevice(device), true);
  assert.equal(isHeatingSwitch(device), false);
  assert.equal(isSlowHeatingDevice({ ...device, driverId: 'homey:app:other:heater' }), false);
  for (const metadata of [{ type: 'boolean', setable: false }, { type: 'boolean' }, { type: 'string', setable: true }]) {
    assert.equal(isSlowHeatingDevice({ ...device, capabilitiesObj: { heishamon_power: metadata } }), false);
  }
});

test('HeishaMon signed target temperature is a curve offset even with standard Celsius metadata', () => {
  const { getSlowHeatControls } = require('../lib/heating');
  const device = {
    driverId: 'homey:app:nl.alexredwood.aquarea-heishamon:heishamon',
    capabilities: ['target_temperature'],
    capabilitiesObj: { target_temperature: { type: 'number', setable: true, min: -5, max: 5, step: 1 } },
  };
  for (const units of [undefined, '', '°C', 'K']) {
    device.capabilitiesObj.target_temperature.units = units;
    const controls = getSlowHeatControls(device).temperature;
    assert.equal(controls.length, 1);
    assert.equal(controls[0].id, 'target_temperature');
    assert.equal(controls[0].units, 'K');
  }
  for (const metadata of [
    { min: 20, max: 55, units: '°C' },
    { min: 0, max: 5 },
    { min: -5, max: 0 },
    { min: undefined },
    { setable: false },
    { units: '°F' },
  ]) {
    const control = { type: 'number', setable: true, min: -5, max: 5, units: '°C', ...metadata };
    assert.deepEqual(getSlowHeatControls({ ...device, capabilitiesObj: { target_temperature: control } }).temperature, []);
  }
  device.capabilitiesObj.target_temperature.units = '°C';
  assert.deepEqual(getSlowHeatControls({ ...device, driverId: 'homey:app:other:heater' }).temperature, []);
});
