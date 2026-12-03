'use strict';

const { isTemperatureSensor } = require('./lib/temperature');
const { DEFAULT_HEATING, isHeatingSwitch, isSlowHeatingDevice, getSlowHeatControls } = require('./lib/heating');

module.exports = {
  async getConfiguration({ homey }) {
    const driver = homey.drivers.getDriver('virtual-thermostat');
    const thermostats = driver.getDevices().map(device => ({
      id: device.getData().id,
      name: device.getName(),
      sensorId: device.getStoreValue('thermostat_configuration')?.sensorId ?? device.getStoreValue('temperature_sensor_id') ?? '',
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
    return { thermostats, sensors, zones, switches, slowDevices };
  },

  async setConfiguration({ homey, body }) {
    if (!body || typeof body.thermostatId !== 'string' || typeof body.sensorId !== 'string') {
      throw new Error('Invalid thermostat or sensor selection.');
    }
    const device = homey.drivers.getDriver('virtual-thermostat').getDevices()
      .find(thermostat => thermostat.getData().id === body.thermostatId);
    if (!device) throw new Error('This thermostat no longer exists. Reload the settings.');
    await device.configure(body.sensorId, body.heating);
    return { success: true };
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
