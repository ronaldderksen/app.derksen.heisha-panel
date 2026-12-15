'use strict';

const driverPrefix = `homey:app:${require('../app.json').id}:`;

function isOwnDevice(device) {
  return typeof device.driverId === 'string'
    && device.driverId.startsWith(driverPrefix);
}

module.exports = { isOwnDevice };
