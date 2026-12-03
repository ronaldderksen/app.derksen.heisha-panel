'use strict';

const Homey = require('homey');
const { HomeyAPI } = require('homey-api');

module.exports = class VirtualThermostatApp extends Homey.App {
  async getDevicesApi() {
    if (!this.apiPromise) {
      this.apiPromise = HomeyAPI.createAppAPI({ homey: this.homey })
        .then(async api => {
          this.api = api;
          await api.devices.connect();
          return api.devices;
        })
        .catch(async err => {
          this.api?.destroy();
          this.api = null;
          this.apiPromise = null;
          throw err;
        });
    }
    return this.apiPromise;
  }

  async getZones() {
    await this.getDevicesApi();
    return this.api.zones.getZones({ $cache: false });
  }

  async onUninit() {
    await this.apiPromise?.catch(() => {});
    if (this.api) {
      await this.api.devices.disconnect().catch(err => this.error(err));
      this.api.destroy();
    }
  }
};
