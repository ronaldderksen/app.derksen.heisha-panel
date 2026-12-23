'use strict';

const Homey = require('homey');

function validTemperature(value) {
  return Number.isFinite(value) && value >= -50 && value <= 60;
}

module.exports = class HeishaPanelDevice extends Homey.Device {
  async onInit() {
    this.stopped = false;
    if (this.hasCapability('temperature_sensor_name')) await this.removeCapability('temperature_sensor_name');
    if (this.getStoreValue('temperature_sensor_id') != null) await this.unsetStoreValue('temperature_sensor_id');
    this.work = Promise.resolve();
    this.registerCapabilityListener('target_temperature', async value => {
      this.homey.app.mqtt.update(this, 'target_temperature', value);
      this.logAction(`Target temperature set to ${value} °C`);
    });
    for (const capability of this.driver.manifest.capabilities) {
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability);
        const options = this.driver.manifest.capabilitiesOptions[capability];
        if (options) await this.setCapabilityOptions(capability, options);
        this.logAction(`Added capability: ${capability}`);
      }
    }
    await this.setCapabilityOptions('measure_temperature.room', this.driver.manifest.capabilitiesOptions['measure_temperature.room']);
    if (this.getCapabilityValue('target_temperature') == null) {
      await this.setCapabilityValue('target_temperature', 20);
      this.logAction('Initialized target temperature: 20 °C');
    }
    this.homey.app.mqtt.register(this, this.getCapabilityValue('target_temperature'));
    this.homey.app.mqtt.heishamon.attach(this);
    this.logAction(`Started; target ${this.getCapabilityValue('target_temperature')} °C`);
    const shared = this.getStoreValue('shared_temperature');
    this.homey.app.mqtt.update(this, 'temperature', validTemperature(shared) ? shared : null);
    await this.work;
    await this.updateWarning();
    this.scheduleRefresh();
  }

  logAction(message) {
    const line = `[${this.getName()}] ${message}`.replace(/[\r\n]+/g, ' ');
    process.stdout.write(`${new Date().toISOString()} ${line}\n`);
  }

  logFailure(action, err) {
    const line = `[${this.getName()}] ERROR: ${action} ${err?.message || String(err)}`.replace(/[\r\n]+/g, ' ');
    process.stderr.write(`${new Date().toISOString()} ${line}\n`);
  }

  async triggerFlow(id, tokens = {}) {
    try {
      await this.homey.flow.getDeviceTriggerCard(id).trigger(this, tokens);
    } catch (err) {
      this.logFailure('Triggering ' + id, err);
    }
  }

  async updateConnectivity(panelOffline, monitorOffline) {
    if (this.getCapabilityValue('alarm_connectivity') !== panelOffline) {
      await this.setCapabilityValue('alarm_connectivity', panelOffline);
    }
    const previous = this.getCapabilityValue('alarm_connectivity.heishamon');
    if (previous === monitorOffline) return;
    await this.setCapabilityValue('alarm_connectivity.heishamon', monitorOffline);
    if (monitorOffline === true || (monitorOffline === false && previous === true)) {
      const id = monitorOffline ? 'heishamon_offline' : 'heishamon_online';
      await this.triggerFlow(id);
    }
  }

  async updateFault(code, retained) {
    const previous = this.getCapabilityValue('fault_code');
    const active = code == null ? null : Boolean(code);
    if (previous !== code) await this.setCapabilityValue('fault_code', code);
    if (this.getCapabilityValue('alarm_pump_device') !== active) {
      await this.setCapabilityValue('alarm_pump_device', active);
    }
    if (active && !retained && previous !== code) {
      await this.triggerFlow('heat_pump_fault', { fault_code: code });
    }
    await this.updateWarning();
  }

  async updateWarning() {
    const fault = this.getCapabilityValue('fault_code');
    const message = fault ? this.homey.__('device.fault') + ' ' + fault : null;
    if (this.lastWarning === message) return;
    if (message) await this.setWarning(message);
    else await this.unsetWarning();
    if (message || this.lastWarning) {
      this.logAction(message ? `Warning: ${message}` : 'Warning cleared');
    }
    this.lastWarning = message;
  }

  scheduleRefresh() {
    if (this.stopped) return;
    this.refreshTimer = this.homey.setTimeout(async () => {
      try {
        this.homey.app.mqtt.heishamon.expire();
      } catch (err) {
        this.logFailure('Refreshing panel:', err);
      } finally {
        this.scheduleRefresh();
      }
    }, 30000);
  }

  enqueue(action) {
    const task = this.work.then(action);
    this.work = task.catch(err => this.logFailure('Panel operation:', err));
    return task;
  }

  async shareTemperature(value) {
    if (!validTemperature(value)) throw new Error(this.homey.__('device.invalidReading'));
    if (!this.homey.app.mqtt.client) throw new Error(this.homey.__('broker.required'));
    return this.saveSharedTemperature(value);
  }

  stopSharingTemperature() {
    return this.saveSharedTemperature(null);
  }

  saveSharedTemperature(value) {
    return this.enqueue(async () => {
      if (this.stopped) throw new Error(this.homey.__('device.stopping'));
      const previous = this.getStoreValue('shared_temperature') ?? null;
      if (value !== previous) {
        if (value === null) await this.unsetStoreValue('shared_temperature');
        else await this.setStoreValue('shared_temperature', value);
      }
      this.homey.app.mqtt.update(this, 'temperature', value);
      return true;
    });
  }

  async onUninit() {
    const wasStopped = this.stopped;
    this.stopped = true;
    this.homey.app.mqtt.heishamon.detach(this);
    if (this.refreshTimer) this.homey.clearTimeout(this.refreshTimer);
    await this.work;
    if (!wasStopped) this.logAction('Stopped');
  }

  onRenamed(name) {
    this.homey.app.mqtt.rename(this, name);
  }

  async onDeleted() {
    await this.onUninit();
    this.homey.app.mqtt.remove(this);
  }
};
