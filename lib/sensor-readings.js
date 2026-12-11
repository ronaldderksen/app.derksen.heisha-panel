'use strict';

const { heatingState, slowHeatState } = require('./heating');
const { temperatureInCelsius } = require('./temperature');

async function syncHeatingReadings(device) {
  const { quick, slow } = device.heating;
  const controls = [
    ['quick_heat_status', quick.deviceId, 'onoff', 'boolean'],
    ['slow_heat_status', slow.deviceId, 'space_heating', 'boolean'],
    ['measure_slow_heat_control', slow.deviceId, slow.temperatureCapability, 'number'],
  ];
  const sources = new Map();
  for (const [id, sourceId, sourceCapability, type] of controls) {
    if (!sourceId || !sourceCapability) {
      if (device.hasCapability(id)) await device.removeCapability(id);
      continue;
    }
    if (!device.hasCapability(id)) await device.addCapability(id);
    let value = null;
    try {
      if (!sources.has(sourceId)) {
        const api = await device.homey.app.getDevicesApi();
        sources.set(sourceId, await api.getDevice({ id: sourceId, $cache: false, $updateCache: false }));
      }
      const source = sources.get(sourceId);
      const control = source.capabilitiesObj?.[sourceCapability];
      const reading = id === 'slow_heat_status' ? slowHeatState(source)
        : type === 'boolean' ? heatingState(source, sourceCapability) : control?.value;
      if (source.available !== false && source.ready !== false && typeof reading === type
        && (type !== 'number' || Number.isFinite(reading))) value = reading;
      if (type === 'number' && control) {
        const units = control.units || '';
        if (device.getCapabilityOptions(id).units !== units) {
          await device.setCapabilityOptions(id, { units });
        }
      }
    } catch {
      // These are actual device readings, never inferred from thermostat demand.
    }
    if (device.stopped) return;
    await device.setCapabilityValue(id, value);
  }
}

async function syncSensorReadings(device) {
  // Remove fields from the earlier implementation that copied every measurement.
  for (const id of device.getCapabilities()) {
    if (id.startsWith('measure_source')) await device.removeCapability(id);
  }
  await syncHeatingReadings(device);
  const selection = device.homey.settings.get('outdoor_temperature_sensor');
  const capabilityId = 'measure_temperature.outdoor';
  if (!selection?.deviceId || !selection.capabilityId) {
    if (device.hasCapability(capabilityId)) await device.removeCapability(capabilityId);
    return;
  }
  if (!device.hasCapability(capabilityId)) {
    await device.addCapability(capabilityId);
    await device.setCapabilityOptions(capabilityId, { title: { en: 'Outdoor temperature' } });
  }
  let temperature = null;
  try {
    const api = await device.homey.app.getDevicesApi();
    const sensor = await api.getDevice({ id: selection.deviceId, $cache: false, $updateCache: false });
    const measurement = sensor.capabilitiesObj?.[selection.capabilityId];
    if (sensor.available !== false && sensor.ready !== false) {
      temperature = temperatureInCelsius(measurement?.value, measurement?.units);
    }
  } catch {
    // An unavailable sensor must not leave a stale temperature on the thermostat.
  }
  if (!device.stopped) await device.setCapabilityValue(capabilityId, temperature);
}

module.exports = { syncSensorReadings };
