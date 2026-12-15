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

// The ESP32 accepts printable ASCII topics up to 127 bytes.
const MAX_PANEL_LENGTH = 127 - 'sensors//target_temperature'.length;

function panelSegment(name) {
  return name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^a-z0-9.-]+/g, '_')
    .replace(/^_+/, '').slice(0, MAX_PANEL_LENGTH).replace(/_+$/, '') || 'panel';
}

const REFRESH_MS = 5 * 60 * 1000;

function clearPanelTimers(panel) {
  clearTimeout(panel.timer);
  clearTimeout(panel.refresh.temperature);
  clearTimeout(panel.refresh.target_temperature);
  panel.refresh = {};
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
      for (const [device, panel] of this.panels) this.startPanel(device, panel);
    });
    client.on('message', (topic, payload, packet) => {
      if (client !== this.client || !client.connected) return;
      if (topic.startsWith('sensors/') && topic.endsWith('/target_temperature')) {
        this.receiveTarget(topic, payload, packet?.retain);
      } else {
        this.heishamon.receive(topic, payload);
      }
    });
    const disconnected = () => {
      if (client !== this.client) return;
      this.heishamon.reset(settings.prefix);
      this.cancelTimers();
      this.status = 'Disconnected — retrying';
    };
    client.on('error', disconnected);
    client.on('close', disconnected);
  }

  // Keep the two discovery topics alive independently, even when values are stable.
  scheduleRefresh(panel, field) {
    clearTimeout(panel.refresh[field]);
    if (!this.client?.connected || !Number.isFinite(panel.values[field])) return;
    panel.refresh[field] = setTimeout(() => {
      if (panel.device.stopped || this.panels.get(panel.device) !== panel) return;
      this.send(panel, field, panel.values[field]);
    }, REFRESH_MS);
  }

  send(panel, field, value) {
    if (!this.client?.connected) return;
    if (value === null) clearTimeout(panel.refresh[field]);
    else this.scheduleRefresh(panel, field);
    const topic = 'sensors/' + panel.name + '/' + field;
    // A zero-length retained payload removes an obsolete reading.
    const payload = value === null ? '' : String(value);
    this.client.publish(topic, payload, { retain: true }, err => {
      const result = err ? 'PUBLISH FAILED' : 'PUBLISH';
      const details = `topic=${JSON.stringify(topic)} payload=${JSON.stringify(payload)} retain=true`;
      const line = `${new Date().toISOString()} [MQTT] ${result} ${details}\n`;
      if (err) process.stderr.write(line);
      else process.stdout.write(line);
    });
  }

  register(device, target) {
    const panel = {
      device,
      refresh: {},
      name: panelSegment(device.getName()),
      values: { target_temperature: target },
      pending: false,
    };
    this.panels.set(device, panel);
    this.startPanel(device, panel);
  }

  startPanel(device, panel) {
    const client = this.client;
    if (!client?.connected) return;
    clearPanelTimers(panel);
    panel.acceptRetained = !panel.pending;
    client.subscribe(`sensors/${panel.name}/target_temperature`, { qos: 0 }, (err, granted) => {
      if (client !== this.client || !client.connected || this.panels.get(device) !== panel) return;
      if (err || granted?.some(item => item.qos === 128)) {
        this.status = 'Connected — target temperature subscription failed';
        return;
      }
      // Retained messages can arrive after SUBACK. Fill an empty topic only after replay.
      if (panel.acceptRetained) {
        panel.timer = setTimeout(() => {
          if (client === this.client && client.connected && panel.acceptRetained) this.publishTarget(panel);
        }, 2000);
      }
    });
    if (panel.pending) this.publishTarget(panel);
    if ('temperature' in panel.values) this.send(panel, 'temperature', panel.values.temperature);
  }

  publishTarget(panel) {
    clearTimeout(panel.timer);
    panel.acceptRetained = false;
    panel.pending = !this.client?.connected;
    this.send(panel, 'target_temperature', panel.values.target_temperature);
  }

  receiveTarget(topic, payload, retained) {
    const text = payload.toString().trim();
    if (!/^\d+(?:\.\d0*)?$/.test(text)) return;
    const value = Number(text);
    if (value < 5 || value > 35) return;
    for (const [device, panel] of this.panels) {
      if (topic !== `sensors/${panel.name}/target_temperature` || device.stopped) continue;
      if (retained && !panel.acceptRetained) continue;
      panel.acceptRetained = false;
      clearTimeout(panel.timer);
      if (panel.values.target_temperature === value) {
        if (!panel.refresh.target_temperature) this.scheduleRefresh(panel, 'target_temperature');
        continue;
      }
      panel.values.target_temperature = value;
      this.scheduleRefresh(panel, 'target_temperature');
      device.enqueue(async () => {
        if (device.stopped || this.panels.get(device) !== panel || panel.values.target_temperature !== value) return;
        try {
          await device.setCapabilityValue('target_temperature', value);
          device.logAction(`MQTT received ${topic} = ${value} °C`);
        } catch (err) {
          if (panel.values.target_temperature === value) {
            clearTimeout(panel.refresh.target_temperature);
            delete panel.refresh.target_temperature;
            panel.values.target_temperature = device.getCapabilityValue('target_temperature');
          }
          throw err;
        }
      }).catch(() => {}); // The device queue logs failures.
    }
  }

  update(device, field, value) {
    if (!Number.isFinite(value) && value !== null) return;
    const panel = this.panels.get(device);
    if (!panel || panel.values[field] === value) return;
    panel.values[field] = value;
    if (field === 'target_temperature') this.publishTarget(panel);
    else this.send(panel, field, value);
  }

  rename(device, name) {
    const segment = panelSegment(name);
    const previous = this.panels.get(device);
    if (!previous || previous.name === segment) return;
    this.remove(device);
    const panel = { device, refresh: {}, name: segment, values: previous.values, pending: true };
    this.panels.set(device, panel);
    this.startPanel(device, panel);
  }

  remove(device) {
    const panel = this.panels.get(device);
    if (!panel) return;
    clearPanelTimers(panel);
    if (this.client?.connected) this.client.unsubscribe(`sensors/${panel.name}/target_temperature`);
    for (const field of Object.keys(panel.values)) this.send(panel, field, null);
    this.panels.delete(device);
  }

  cancelTimers() {
    for (const panel of this.panels.values()) clearPanelTimers(panel);
  }

  close() {
    this.cancelTimers();
    this.client?.end(true);
    this.client = null;
    this.heishamon.reset();
    this.status = 'Not configured';
  }
}

module.exports = { brokerSettings, TemperaturePublisher };
