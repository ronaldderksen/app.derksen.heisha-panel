'use strict';

const { isOwnDevice } = require('./device-identity');

const DEFAULT_HEATING = {
  quick: { deviceId: '', zoneId: '', onOffset: -1, offOffset: -0.2 },
  slow: { deviceId: '', zoneId: '', temperatureCapability: '', onOffset: -0.2, offOffset: 0.2 },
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
  if (isHeishaMon && device.capabilities?.includes('heishamon_operating_mode')) {
    controls.onoff.push({ id: 'heishamon_space_heating', title: 'Space heating via Flows (keeps hot water enabled)', units: '' });
  }
  for (const id of device.capabilities || []) {
    const capability = device.capabilitiesObj?.[id];
    if (!capability || capability.setable !== true) continue;
    const option = {
      id, title: capability.title || id, units: capability.units || '',
      min: capability.min, max: capability.max, step: capability.step,
    };
    if (/^onoff(?:\.|$)/.test(id) && capability.type === 'boolean') controls.onoff.push(option);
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
  const temperatureCapability = slow.temperatureCapability ?? '';
  if (typeof temperatureCapability !== 'string'
    || (!slow.deviceId && temperatureCapability)) {
    throw new Error('Choose a Slow heat device before selecting its controls.');
  }
  return {
    quick: { deviceId: quick.deviceId, zoneId: quick.zoneId, onOffset: quick.onOffset, offOffset: quick.offOffset },
    slow: { deviceId: slow.deviceId, zoneId: slow.zoneId, temperatureCapability, onOffset: slowOnOffset, offOffset: slowOffOffset },
  };
}

function resolveHeating(temperature, target, onOffset, offOffset) {
  if (!Number.isFinite(temperature) || !Number.isFinite(target)) return false;
  if (temperature < target + onOffset) return true;
  if (temperature > target + offOffset) return false;
  return undefined;
}

module.exports = { DEFAULT_HEATING, isHeatingSwitch, isSlowHeatingDevice, getSlowHeatControls, validateHeating, resolveHeating };

function heatingState(device, capabilityId) {
  if (capabilityId !== 'heishamon_space_heating') return device.capabilitiesObj?.[capabilityId]?.value;
  const power = device.capabilitiesObj?.heishamon_power?.value;
  const mode = device.capabilitiesObj?.heishamon_operating_mode?.value;
  if (power === false) return false;
  if (power !== true) return null;
  if (mode === 'heat_dhw') return true;
  if (mode === 'dhw') return false;
  return null;
}

module.exports.heatingState = heatingState;

function slowHeatState(device) {
  if (!device || device.available === false || device.ready === false) return null;
  if (device.driverId === 'homey:app:nl.alexredwood.aquarea-heishamon:heishamon') {
    return heatingState(device, 'heishamon_space_heating');
  }
  // Read only: all switching is delegated to the user's Flows.
  const id = device.capabilities?.includes('onoff.zone') ? 'onoff.zone' : 'onoff';
  const value = device.capabilitiesObj?.[id]?.value;
  return typeof value === 'boolean' ? value : null;
}
module.exports.slowHeatState = slowHeatState;
