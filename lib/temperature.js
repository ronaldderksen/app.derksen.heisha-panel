'use strict';

const { isOwnDevice } = require('./device-identity');

function isTemperatureSensor(device) {
  return !isOwnDevice(device)
    && device.capabilities?.includes('measure_temperature');
}

function temperatureInCelsius(value, units) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return ['°F', 'F', 'Fahrenheit'].includes(units) ? (value - 32) * 5 / 9 : value;
}

module.exports = { isTemperatureSensor, temperatureInCelsius };
