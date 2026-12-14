'use strict';

const Homey = require('homey');
const { TemperaturePublisher } = require('./lib/mqtt');
const { HomeyAPI } = require('homey-api');

module.exports = class AquareaPanelApp extends Homey.App {
  onInit() {
    if (this.homey.settings.get('outdoor_temperature_sensor') != null) {
      this.homey.settings.unset('outdoor_temperature_sensor');
    }
    this.mqtt = new TemperaturePublisher();
    this.mqtt.configure(this.homey.settings.get('mqtt'));
  }

  async getDevicesApi() {
    if (this.stopping) throw new Error('App is stopping.');
    if (!this.apiPromise) {
      this.apiPromise = this.createDevicesApi();
    }
    return this.apiPromise;
  }

  async createDevicesApi() {
    let api;
    try {
      api = await HomeyAPI.createAppAPI({ homey: this.homey });
      if (this.stopping) throw new Error('App is stopping.');
      await api.devices.connect();
      if (this.stopping) throw new Error('App is stopping.');
      this.api = api;
      return api.devices;
    } catch (err) {
      if (api) {
        await api.devices.disconnect().catch(cleanupError => this.error(cleanupError));
        api.destroy();
      }
      this.apiPromise = null;
      throw err;
    }
  }

  async getZones() {
    await this.getDevicesApi();
    if (this.stopping) throw new Error('App is stopping.');
    return this.api.zones.getZones({ $cache: false });
  }

  async onUninit() {
    this.stopping = true;
    this.mqtt?.close();
    await this.apiPromise?.catch(() => {});
    if (this.api) {
      const api = this.api;
      this.api = null;
      this.apiPromise = null;
      try {
        await api.devices.disconnect();
      } catch (err) {
        this.error(err);
      } finally {
        api.destroy();
      }
    }
  }
};
