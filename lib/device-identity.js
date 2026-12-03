'use strict';

function isOwnDevice(device) {
  return typeof device.driverId === 'string'
    && device.driverId.startsWith('homey:app:app.derksen.virtualthermostat:');
}

module.exports = { isOwnDevice };
