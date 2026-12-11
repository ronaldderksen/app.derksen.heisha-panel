'use strict';

const { isOwnDevice } = require('./device-identity');

const DEFAULT_HEATING = {
  quick: { deviceId: '', zoneId: '', onOffset: -1, offOffset: -0.2 },
  slow: { deviceId: '', zoneId: '', onoffCapability: '', temperatureCapability: '', onOffset: -0.2, offOffset: 0.2 },
};

function isHeatingSwitch(device) {
  return !isOwnDevice(device)
    && device.class !== 'light' && device.virtualClass !== 'light'
    && device.capabilities?.includes('onoff') === true
    && device.capabilitiesObj?.onoff?.setable !== false;
}

function getSlowHeatControls(device) {
  const controls = { onoff: [], temperature: [] };
  const isHeishaMon = device.driverId === 'homey:app:nl.alexredwood.aquarea-heishamon:heishamon';
  for (const id of device.capabilities || []) {
    const capability = device.capabilitiesObj?.[id];
    if (!capability || capability.setable !== true) continue;
    const option = {
      id, title: capability.title || id, units: capability.units || '',
      min: capability.min, max: capability.max, step: capability.step,
    };
    // HeishaMon deliberately uses its own power control to avoid "all off" actions.
    const heishamonPower = id === 'heishamon_power' && isHeishaMon;
    if ((/^onoff(?:\.|$)/.test(id) || heishamonPower) && capability.type === 'boolean') controls.onoff.push(option);
    // Its standard target_temperature represents a curve offset only in a signed range.
    const heishamonOffset = isHeishaMon && id === 'target_temperature'
      && (!capability.units || capability.units === '°C');
    if (capability.type === 'number' && (capability.units === 'K' || heishamonOffset)
      && Number.isFinite(capability.min) && capability.min < 0
      && Number.isFinite(capability.max) && capability.max > 0) controls.temperature.push({ ...option, units: 'K' });
  }
  return controls;
}

function isSlowHeatingDevice(device) {
  if (isOwnDevice(device) || device.class === 'light' || device.virtualClass === 'light') return false;
  const controls = getSlowHeatControls(device);
  return controls.onoff.length > 0 || controls.temperature.length > 0;
}

function validateHeating(heating) {
  if (!heating || !heating.quick || !heating.slow) throw new Error('Invalid heating configuration.');
  const { quick, slow } = heating;
  for (const section of [quick, slow]) {
    if (typeof section.deviceId !== 'string' || typeof section.zoneId !== 'string') {
      throw new Error('Choose a heating device and zone.');
    }
  }
  const slowOnOffset = slow.onOffset === undefined ? -0.2 : slow.onOffset;
  const slowOffOffset = slow.offOffset === undefined ? 0.2 : slow.offOffset;
  for (const [label, onOffset, offOffset] of [
    ['Quick heat', quick.onOffset, quick.offOffset],
    ['Slow heat', slowOnOffset, slowOffOffset],
  ]) {
    for (const value of [onOffset, offOffset]) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < -20 || value > 20) {
        throw new Error(`${label}: offsets must be numbers between -20 and 20 °C.`);
      }
    }
    if (onOffset >= offOffset) throw new Error(`${label}: the lower offset must be below the upper offset.`);
  }
  if (quick.deviceId && quick.deviceId === slow.deviceId) {
    throw new Error('Choose different devices for Quick heat and Slow heat.');
  }
  const onoffCapability = slow.onoffCapability ?? '';
  const temperatureCapability = slow.temperatureCapability ?? '';
  if (typeof onoffCapability !== 'string' || typeof temperatureCapability !== 'string'
    || (!slow.deviceId && (onoffCapability || temperatureCapability))) {
    throw new Error('Choose a Slow heat device before selecting its controls.');
  }
  return {
    quick: { deviceId: quick.deviceId, zoneId: quick.zoneId, onOffset: quick.onOffset, offOffset: quick.offOffset },
    slow: { deviceId: slow.deviceId, zoneId: slow.zoneId, onoffCapability, temperatureCapability, onOffset: slowOnOffset, offOffset: slowOffOffset },
  };
}

function resolveHeating(temperature, target, onOffset, offOffset) {
  if (!Number.isFinite(temperature) || !Number.isFinite(target)) return false;
  if (temperature < target + onOffset) return true;
  if (temperature > target + offOffset) return false;
  return undefined;
}

module.exports = { DEFAULT_HEATING, isHeatingSwitch, isSlowHeatingDevice, getSlowHeatControls, validateHeating, resolveHeating };
