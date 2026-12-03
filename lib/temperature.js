'use strict';

const { isOwnDevice } = require('./device-identity');

function isTemperatureSensor(device) {
  return !isOwnDevice(device)
    && device.capabilities?.includes('measure_temperature');
}

function getTemperatureMeasurements(device) {
  if (isOwnDevice(device)) return [];
  return (device.capabilities || [])
    .filter(id => /^measure_temperature(?:\.|$)/.test(id)
      && (!device.capabilitiesObj?.[id]?.type || device.capabilitiesObj[id].type === 'number'))
    .map(capabilityId => ({
      id: `${device.id}/${capabilityId}`,
      deviceId: device.id,
      capabilityId,
      name: `${device.name} — ${device.capabilitiesObj?.[capabilityId]?.title || capabilityId}`,
      zoneId: device.zone || null,
      available: device.available !== false && device.ready !== false,
    }));
}

function temperatureInCelsius(value, units) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return ['°F', 'F', 'Fahrenheit'].includes(units) ? (value - 32) * 5 / 9 : value;
}

module.exports = { isTemperatureSensor, getTemperatureMeasurements, temperatureInCelsius };
