'use strict';

const Homey = require('homey');
const { randomUUID } = require('node:crypto');

module.exports = class HeishaPanelDriver extends Homey.Driver {
  async onInit() {
    this.homey.flow.getActionCard('share_temperature').registerRunListener(
      ({ device, temperature }) => device.shareTemperature(temperature),
    );
    this.homey.flow.getActionCard('stop_sharing_temperature').registerRunListener(
      ({ device }) => device.stopSharingTemperature(),
    );
    this.homey.flow.getConditionCard('defrost_active').registerRunListener(({ device }) => {
      const active = device.getCapabilityValue('alarm_running.defrost');
      if (active == null) throw new Error(this.homey.__('device.defrostUnknown'));
      return active;
    });
    this.homey.flow.getConditionCard('heishamon_connected').registerRunListener(({ device }) => {
      const offline = device.getCapabilityValue('alarm_connectivity.heishamon');
      if (offline == null) throw new Error(this.homey.__('device.statusUnknown'));
      return !offline;
    });
  }

  async onPairListDevices() {
    return [{
      name: this.homey.__('device.name'),
      data: { id: randomUUID() },
    }];
  }
};
