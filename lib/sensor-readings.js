'use strict';

const { temperatureInCelsius } = require('./temperature');

async function syncSensorReadings(device) {
  // Remove fields from the earlier implementation that copied every measurement.
  for (const id of device.getCapabilities()) {
    if (id.startsWith('measure_source')) await device.removeCapability(id);
  }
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
