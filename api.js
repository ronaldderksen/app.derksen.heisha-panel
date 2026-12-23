'use strict';

const { DEFAULT_PREFIX } = require('./lib/heishamon');
const { brokerSettings } = require('./lib/mqtt');

function prepareBroker(homey, input) {
  const previous = homey.settings.get('mqtt');
  const next = brokerSettings(input, previous, key => homey.__(key));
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
    status: homey.__(homey.app.mqtt?.status || 'broker.unconfigured'),
  };
}

module.exports = {
  async getConfiguration({ homey }) {
    return { mqtt: publicBroker(homey) };
  },

  async setConfiguration({ homey, body }) {
    if (!body?.mqtt) throw new Error(homey.__('broker.required'));
    return saveBroker(homey, prepareBroker(homey, body.mqtt));
  },
};
