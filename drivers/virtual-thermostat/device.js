'use strict';

const Homey = require('homey');

module.exports = class VirtualThermostatDevice extends Homey.Device {
  async onInit() {
    // Homey stores the requested value after this listener succeeds.
    this.registerCapabilityListener('target_temperature', async () => {});

    // Preserve the saved setpoint across app restarts.
    if (this.getCapabilityValue('target_temperature') == null) {
      await this.setCapabilityValue('target_temperature', 20);
    }
  }
};
