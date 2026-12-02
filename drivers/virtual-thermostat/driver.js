'use strict';

const Homey = require('homey');
const { randomUUID } = require('node:crypto');

module.exports = class VirtualThermostatDriver extends Homey.Driver {
  async onPairListDevices() {
    return [{
      name: this.homey.__('device.name'),
      data: { id: randomUUID() },
    }];
  }
};
