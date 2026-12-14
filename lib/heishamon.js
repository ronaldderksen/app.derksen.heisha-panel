'use strict';

const DEFAULT_PREFIX = 'panasonic_heat_pump';
const EXPIRY_MS = 360_000;

// Topic suffixes and valid ranges match the Aquarea panel's HeishaMon model.
const fields = new Map([
  ['Main_Outlet_Temp', ['measure_temperature.supply', -40, 120]],
  ['Main_Inlet_Temp', ['measure_temperature.return', -40, 120]],
  ['Outside_Temp', ['measure_temperature.outdoor', -60, 65]],
  ['DHW_Temp', ['measure_temperature.tank', -20, 90]],
  ['Pump_Flow', ['measure_water_flow', 0, 200]],
  ['Water_Pressure', ['measure_water_pressure', 0, 10]],
  ['Compressor_Freq', ['measure_compressor_frequency', 0, 200]],
]);

class HeishaMon {
  constructor() {
    this.devices = new Set();
    this.readings = new Map();
    this.reset();
  }

  reset(prefix = DEFAULT_PREFIX) {
    this.prefix = prefix;
    this.offline = false;
    this.clear();
  }

  topics() {
    return [this.prefix + '/LWT', ...Array.from(fields.keys(), key => this.prefix + '/main/' + key)];
  }

  attach(device) {
    this.expire();
    this.devices.add(device);
    this.sync(device);
  }

  detach(device) {
    this.devices.delete(device);
  }

  clear() {
    this.readings.clear();
    this.syncAll();
  }

  receive(topic, payload, now = Date.now()) {
    const text = payload.toString().trim();
    if (topic === this.prefix + '/LWT') {
      this.offline = text.toLowerCase() !== 'online';
      if (this.offline) this.clear();
      return;
    }
    const root = this.prefix + '/main/';
    if (this.offline || !topic.startsWith(root)) return;
    const field = fields.get(topic.slice(root.length));
    if (!field) return;
    const [id, min, max] = field;
    const value = Number(text);
    if (/^[+-]?\d+(?:\.\d+)?$/.test(text) && value >= min && value <= max
      && (id !== 'measure_compressor_frequency' || Number.isInteger(value))) {
      this.readings.set(id, { value, time: now });
    } else {
      this.readings.delete(id);
    }
    this.syncAll();
  }

  expire(now = Date.now()) {
    let changed = false;
    for (const [id, reading] of this.readings) {
      if (now - reading.time >= EXPIRY_MS) {
        this.readings.delete(id);
        changed = true;
      }
    }
    if (changed) this.syncAll();
  }

  syncAll() {
    for (const device of this.devices) this.sync(device);
  }

  sync(device) {
    device.enqueue(async () => {
      if (!this.devices.has(device)) return;
      const values = {};
      for (const [id] of fields.values()) values[id] = this.readings.get(id)?.value ?? null;
      const supply = values['measure_temperature.supply'];
      const inlet = values['measure_temperature.return'];
      values.measure_water_delta = supply === null || inlet === null ? null : Math.round((supply - inlet) * 100) / 100;
      for (const [id, value] of Object.entries(values)) {
        if (device.getCapabilityValue(id) !== value) await device.setCapabilityValue(id, value);
      }
    }).catch(() => {}); // The device queue logs failures.
  }
}

module.exports = { DEFAULT_PREFIX, HeishaMon };
