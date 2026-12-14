'use strict';

const mqtt = require('mqtt');
const { DEFAULT_PREFIX, HeishaMon } = require('./heishamon');

function brokerSettings(input, previous) {
  if (!input || typeof input.url !== 'string' || typeof input.username !== 'string'
    || (input.password !== undefined && typeof input.password !== 'string')) {
    throw new Error('Invalid MQTT settings.');
  }
  const url = input.url.trim();
  if (!url) throw new Error('An MQTT broker address is required.');
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Enter a broker address such as 192.168.1.10:1883.');
  }
  if (!/^mqtts?:\/\/[^\s/?#@]+\/?$/.test(url) || !parsed.hostname || parsed.port === '0') {
    throw new Error('Enter only the MQTT host and optional port. Enter credentials separately.');
  }
  const username = input.username.trim();
  const sameLogin = previous?.url === url && previous.username === username;
  const password = input.password ?? (sameLogin ? previous.password : '');
  if (password && !username) throw new Error('Enter an MQTT username with the password.');
  const prefix = input.prefix ?? previous?.prefix ?? DEFAULT_PREFIX;
  if (typeof prefix !== 'string' || !/^[^+#\s\0]{1,96}$/.test(prefix) || prefix.endsWith('/')) {
    throw new Error('Enter a HeishaMon topic prefix without spaces, wildcards or a trailing slash.');
  }
  return { url, username, password, prefix };
}

class TemperaturePublisher {
  constructor(connect = mqtt.connect) {
    this.connect = connect;
    this.panels = new Map();
    this.heishamon = new HeishaMon();
    this.status = 'Not configured';
  }

  configure(settings) {
    this.close();
    if (!settings?.url) return;
    this.heishamon.reset(settings.prefix);
    this.status = 'Connecting';
    const client = this.connect(settings.url, {
      username: settings.username || undefined,
      password: settings.password || undefined,
      reconnectPeriod: 5000,
      queueQoSZero: false,
      resubscribe: false,
    });
    this.client = client;
    client.on('connect', () => {
      if (client !== this.client) return;
      this.status = 'Connected';
      client.subscribe(this.heishamon.topics(), { qos: 0 }, (err, granted) => {
        if (client !== this.client || !client.connected) return;
        if (err || granted?.some(item => item.qos === 128)) {
          this.status = 'Connected — HeishaMon subscription failed';
        }
      });
      for (const panel of this.panels.values()) this.sendAll(panel);
    });
    client.on('message', (topic, payload) => {
      if (client === this.client && client.connected) this.heishamon.receive(topic, payload);
    });
    const disconnected = () => {
      if (client !== this.client) return;
      this.heishamon.reset(settings.prefix);
      this.status = 'Disconnected — retrying';
    };
    client.on('error', disconnected);
    client.on('close', disconnected);
  }

  send(name, field, value) {
    if (!this.client?.connected) return;
    const topic = 'sensors/' + name + '/' + field;
    // A zero-length retained payload removes an obsolete reading.
    this.client.publish(topic, value === null ? '' : String(value), { retain: true });
  }

  sendAll(panel) {
    for (const [field, value] of Object.entries(panel.values)) this.send(panel.name, field, value);
  }

  update(device, field, value) {
    if (!Number.isFinite(value) && value !== null) return;
    if (!this.panels.has(device)) this.rename(device, device.getName());
    const panel = this.panels.get(device);
    if (panel.values[field] === value) return;
    panel.values[field] = value;
    this.send(panel.name, field, value);
  }

  rename(device, name) {
    const segment = name.replace(/[\/+#\0]/g, '_');
    const previous = this.panels.get(device);
    if (previous?.name === segment) return;
    this.remove(device);
    const panel = { name: segment, values: previous?.values || {} };
    this.panels.set(device, panel);
    this.sendAll(panel);
  }

  remove(device) {
    const panel = this.panels.get(device);
    if (!panel) return;
    for (const field of Object.keys(panel.values)) this.send(panel.name, field, null);
    this.panels.delete(device);
  }

  close() {
    this.client?.end(true);
    this.client = null;
    this.heishamon.reset();
    this.status = 'Not configured';
  }
}

module.exports = { brokerSettings, TemperaturePublisher };
