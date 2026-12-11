'use strict';

const { isTemperatureSensor, getTemperatureMeasurements } = require('./lib/temperature');
const { initialCorrections } = require('./lib/slow-learning');
const { DEFAULT_HEATING, isHeatingSwitch, isSlowHeatingDevice, getSlowHeatControls } = require('./lib/heating');

async function validateOutdoorSensor(homey, body) {
  if (!body || typeof body.deviceId !== 'string' || typeof body.capabilityId !== 'string'
    || typeof body.zoneId !== 'string' || Boolean(body.deviceId) !== Boolean(body.capabilityId)) {
    throw new Error('Invalid outdoor temperature sensor selection.');
  }
  let name = 'none';
  if (body.deviceId) {
    const api = await homey.app.getDevicesApi();
    const device = await api.getDevice({ id: body.deviceId, $cache: false, $updateCache: false });
    const source = getTemperatureMeasurements(device).find(item => item.capabilityId === body.capabilityId);
    if (!source) throw new Error('Choose a device with a temperature measurement.');
    name = source.name;
  }
  return { value: { deviceId: body.deviceId, capabilityId: body.capabilityId, zoneId: body.zoneId }, name };
}

function storeOutdoorSensor(homey, selection) {
  homey.settings.set('outdoor_temperature_sensor', selection.value);
  process.stdout.write(`${new Date().toISOString()} [Virtual Thermostat] Outdoor temperature sensor saved: ${selection.name.replace(/[\r\n]+/g, ' ')}\n`);
}

module.exports = {
  async getConfiguration({ homey }) {
    const driver = homey.drivers.getDriver('virtual-thermostat');
    const thermostats = driver.getDevices().map(device => ({
      id: device.getData().id,
      name: device.getName(),
      sensorId: device.getStoreValue('thermostat_configuration')?.sensorId ?? device.getStoreValue('temperature_sensor_id') ?? '',
      slowCorrections: device.getStoreValue('slow_heat_corrections') || initialCorrections(),
      heating: device.getStoreValue('thermostat_configuration')?.heating || DEFAULT_HEATING,
    }));
    const api = await homey.app.getDevicesApi();
    const [devices, zoneMap] = await Promise.all([
      api.getDevices({ $cache: false }),
      homey.app.getZones(),
    ]);
    const sensors = Object.values(devices)
      .filter(isTemperatureSensor)
      .map(sensor => ({ id: sensor.id, name: sensor.name, available: sensor.available !== false, zoneId: sensor.zone || null }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const zones = Object.values(zoneMap)
      .map(zone => ({ id: zone.id, name: zone.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const switches = Object.values(devices)
      .filter(isHeatingSwitch)
      .map(device => ({ id: device.id, name: device.name, available: device.available !== false, zoneId: device.zone || null }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const slowDevices = Object.values(devices)
      .filter(isSlowHeatingDevice)
      .map(device => ({
        id: device.id, name: device.name, available: device.available !== false,
        zoneId: device.zone || null, controls: getSlowHeatControls(device),
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const outdoorSensors = Object.values(devices).flatMap(getTemperatureMeasurements)
      .sort((a, b) => a.name.localeCompare(b.name));
    const outdoorSensor = homey.settings.get('outdoor_temperature_sensor')
      || { deviceId: '', capabilityId: '', zoneId: '' };
    return { thermostats, sensors, zones, switches, slowDevices, outdoorSensors, outdoorSensor };
  },

  async setOutdoorTemperatureSensor({ homey, body }) {
    storeOutdoorSensor(homey, await validateOutdoorSensor(homey, body));
    return { success: true };
  },

  async setConfiguration({ homey, body }) {
    if (!body || typeof body.thermostatId !== 'string' || typeof body.sensorId !== 'string') {
      throw new Error('Invalid thermostat or sensor selection.');
    }
    const device = homey.drivers.getDriver('virtual-thermostat').getDevices()
      .find(thermostat => thermostat.getData().id === body.thermostatId);
    if (!device) throw new Error('This thermostat no longer exists. Reload the settings.');
    const outdoor = body.outdoorSensor === undefined ? null : await validateOutdoorSensor(homey, body.outdoorSensor);
    await device.configure(body.sensorId, body.heating, body.slowCorrectionOffset);
    if (outdoor) storeOutdoorSensor(homey, outdoor);
    return { success: true, slowCorrections: device.getStoreValue('slow_heat_corrections') || initialCorrections() };
  },

  async setTemperatureSensor({ homey, body }) {
    if (!body || typeof body.thermostatId !== 'string' || typeof body.sensorId !== 'string') {
      throw new Error('Invalid thermostat or sensor selection.');
    }
    const device = homey.drivers.getDriver('virtual-thermostat').getDevices()
      .find(thermostat => thermostat.getData().id === body.thermostatId);
    if (!device) throw new Error('This thermostat no longer exists. Reload the settings.');
    await device.selectTemperatureSensor(body.sensorId);
    return { success: true };
  },
};
