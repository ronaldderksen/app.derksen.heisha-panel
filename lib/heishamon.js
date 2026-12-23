'use strict';

const { HeatPump } = require('./heat-pump');

const DEFAULT_PREFIX = 'panasonic_heat_pump';
const PRESENCE_MS = 7000;
const EXPIRY_MS = 360_000;

// Topic suffixes and valid ranges match the Heisha Panel's HeishaMon model.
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
    clearTimeout(this.presenceTimer);
    this.pump = new HeatPump();
    this.panelOffline = null;
    this.monitorOffline = null;
    this.fault = null;
    this.liveFaultSeen = false;
    for (const device of this.devices) this.syncFault(device, null, true);
    this.prefix = prefix;
    this.presenceTopic = `heisha_panel/${prefix}/presence`;
    this.roomTopic = `heisha_panel/${prefix}/room_temperature`;
    this.roomTemperature = null;
    this.offline = false;
    this.clear();
  }

  watchPresence() {
    clearTimeout(this.presenceTimer);
    this.presenceTimer = setTimeout(() => {
      this.panelOffline = true;
      this.roomTemperature = null;
      this.syncAll();
    }, PRESENCE_MS);
    this.presenceTimer.unref?.();
  }

  disconnect() {
    clearTimeout(this.presenceTimer);
    this.panelOffline = true;
    this.monitorOffline = true;
    this.liveFaultSeen = false;
    this.roomTemperature = null;
    this.offline = false;
    this.clear();
  }

  topics() {
    return [this.roomTopic, this.presenceTopic, this.prefix + '/LWT', this.prefix + '/main/Error',
      ...this.pump.topics(this.prefix),
      ...Array.from(fields.keys(), key => this.prefix + '/main/' + key)];
  }

  attach(device) {
    this.expire();
    this.devices.add(device);
    this.sync(device);
    if (this.fault !== null) this.syncFault(device, this.fault, true);
  }

  detach(device) {
    this.devices.delete(device);
  }

  clear() {
    this.readings.clear();
    this.syncAll();
  }

  syncFault(device, code, retained) {
    // Queue each transition separately so a quick clear cannot hide an incident.
    device.enqueue(async () => {
      if (!this.devices.has(device) || device.stopped) return;
      await device.updateFault(code, retained);
    }).catch(() => {}); // The device queue logs failures.
  }

  receive(topic, payload, now = Date.now(), retained = false) {
    const text = payload.toString().trim();
    if (topic === this.presenceTopic) {
      if (retained || !/^[0-9a-f]{32}$/.test(payload.toString())) return;
      this.watchPresence();
      if (this.panelOffline !== false) {
        this.panelOffline = false;
        this.syncAll();
      }
      return;
    }
    // The master publishes on change, independently of pump LWT and expiry.
    if (topic === this.roomTopic) {
      const value = Number(text);
      this.roomTemperature = /^[+-]?\d+(?:\.\d+)?$/.test(text) && value >= -50 && value <= 60 ? value : null;
      this.syncAll();
      return;
    }
    if (topic === this.prefix + '/LWT') {
      if (!/^(online|offline)$/i.test(text)) return;
      this.offline = text.toLowerCase() === 'offline';
      this.monitorOffline = this.offline;
      if (this.offline) this.clear();
      else this.syncAll();
      return;
    }
    const root = this.prefix + '/main/';
    if (this.offline || !topic.startsWith(this.prefix + '/')) return;
    const name = topic.slice(this.prefix.length + 1);
    if (this.pump.receive(this.readings, name, text, now)) {
      this.syncAll(name === 'main/Defrosting_State' && !retained);
      return;
    }
    if (!topic.startsWith(root)) return;
    if (topic === root + 'Error') {
      if (text !== 'No error' && !/^[HF][0-9a-fA-F]{2}$/.test(text)) return;
      if (retained && (this.liveFaultSeen || (this.fault && text === 'No error'))) return;
      if (!retained) this.liveFaultSeen = true;
      const code = text === 'No error' ? '' : text.toUpperCase();
      this.fault = code;
      for (const device of this.devices) this.syncFault(device, code, retained);
      return;
    }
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

  syncAll(liveDefrost = false) {
    for (const device of this.devices) this.sync(device, liveDefrost);
  }

  sync(device, liveDefrost = false) {
    const { panelOffline, monitorOffline } = this;
    // Keep queued status transitions and derived measurements from the same snapshot.
    const values = {
      ...this.pump.values(this.readings),
      measure_temperature: this.roomTemperature,
      'measure_temperature.room': this.roomTemperature,
    };
    for (const [id] of fields.values()) values[id] = this.readings.get(id)?.value ?? null;
    const supply = values['measure_temperature.supply'];
    const inlet = values['measure_temperature.return'];
    values.measure_water_delta = supply === null || inlet === null ? null : Math.round((supply - inlet) * 100) / 100;
    device.enqueue(async () => {
      if (!this.devices.has(device) || device.stopped) return;
      await device.updateConnectivity(panelOffline, monitorOffline);
      const previousDefrost = device.getCapabilityValue('alarm_running.defrost');
      for (const [id, value] of Object.entries(values)) {
        if (device.getCapabilityValue(id) !== value) await device.setCapabilityValue(id, value);
      }
      const active = values['alarm_running.defrost'];
      if (liveDefrost && active != null && previousDefrost !== active && (active || previousDefrost === true)) {
        await device.triggerFlow(active ? 'defrost_started' : 'defrost_ended');
      }
    }).catch(() => {}); // The device queue logs failures.
  }
}

module.exports = { DEFAULT_PREFIX, HeishaMon };
