'use strict';

const { isTemperatureSensor } = require('./lib/temperature');
const { DEFAULT_PREFIX } = require('./lib/heishamon');
const { brokerSettings } = require('./lib/mqtt');

function prepareBroker(homey, input) {
  const previous = homey.settings.get('mqtt');
  if (input === undefined) {
    if (!previous?.url) throw new Error('An MQTT broker address is required.');
    return null;
  }
  const next = brokerSettings(input, previous);
  if (next.url === previous?.url && next.username === previous.username && next.password === previous.password
    && next.prefix === (previous.prefix ?? DEFAULT_PREFIX)) return null;
  return next;
}

function saveBroker(homey, settings) {
  if (settings) {
    homey.settings.set('mqtt', settings);
    homey.app.mqtt.configure(settings);
  }
  return { success: true, mqtt: publicBroker(homey) };
}

function publicBroker(homey) {
  const settings = homey.settings.get('mqtt');
  return {
    url: settings?.url || '',
    prefix: settings?.prefix ?? DEFAULT_PREFIX,
    username: settings?.username || '',
    hasPassword: Boolean(settings?.password),
    status: homey.app.mqtt?.status || 'Not configured',
  };
}

module.exports = {
  async getConfiguration({ homey }) {
    const driver = homey.drivers.getDriver('heating-element');
    const thermostats = driver.getDevices().map(device => ({
      id: device.getData().id,
      name: device.getName(),
      sensorId: device.getStoreValue('thermostat_configuration')?.sensorId ?? device.getStoreValue('temperature_sensor_id') ?? '',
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
    return { mqtt: publicBroker(homey), thermostats, sensors, zones };
  },

  async setConfiguration({ homey, body }) {
    if (body?.mqtt !== undefined && body.thermostatId === undefined && body.sensorId === undefined) {
      return saveBroker(homey, prepareBroker(homey, body.mqtt));
    }
    if (!body || typeof body.thermostatId !== 'string' || typeof body.sensorId !== 'string') {
      throw new Error('Invalid heating element or sensor selection.');
    }
    const device = homey.drivers.getDriver('heating-element').getDevices()
      .find(thermostat => thermostat.getData().id === body.thermostatId);
    if (!device) throw new Error('This heating element no longer exists. Reload the settings.');
    const broker = prepareBroker(homey, body.mqtt);
    await device.configure(body.sensorId);
    return saveBroker(homey, broker);
  },

  async setTemperatureSensor({ homey, body }) {
    if (!body || typeof body.thermostatId !== 'string' || typeof body.sensorId !== 'string') {
      throw new Error('Invalid heating element or sensor selection.');
    }
    const device = homey.drivers.getDriver('heating-element').getDevices()
      .find(thermostat => thermostat.getData().id === body.thermostatId);
    if (!device) throw new Error('This heating element no longer exists. Reload the settings.');
    prepareBroker(homey);
    await device.selectTemperatureSensor(body.sensorId);
    return { success: true };
  },
};
