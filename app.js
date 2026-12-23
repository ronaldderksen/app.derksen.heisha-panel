'use strict';

const Homey = require('homey');
const { TemperaturePublisher } = require('./lib/mqtt');

module.exports = class HeishaPanelApp extends Homey.App {
  onInit() {
    this.mqtt = new TemperaturePublisher();
    this.mqtt.configure(this.homey.settings.get('mqtt'));
  }

  async onUninit() {
    this.mqtt?.close();
  }
};
