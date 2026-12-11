'use strict';

const Homey = require('homey');
const { HomeyAPI } = require('homey-api');

module.exports = class VirtualThermostatApp extends Homey.App {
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

  async requestSlowHeat(thermostat, enabled) {
    if (this.stopping) throw new Error('App is stopping.');
    const version = thermostat.controlVersion;
    const card = this.homey.flow.getDeviceTriggerCard(enabled ? 'slow_heat_on_requested' : 'slow_heat_off_requested');
    const flows = await card.getArgumentValues(thermostat);
    if (!flows.length) return false;
    if (this.stopping || thermostat.stopped || !thermostat.enabled || version !== thermostat.controlVersion) return false;
    await card.trigger(thermostat);
    return true;
  }

  async getZones() {
    await this.getDevicesApi();
    if (this.stopping) throw new Error('App is stopping.');
    return this.api.zones.getZones({ $cache: false });
  }

  async onUninit() {
    this.stopping = true;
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
