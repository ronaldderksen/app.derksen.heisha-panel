'use strict';

const Homey = require('homey');
const { isTemperatureSensor, temperatureInCelsius } = require('../../lib/temperature');

module.exports = class HeatingElementDevice extends Homey.Device {
  async onInit() {
    this.stopped = false;
    const configuration = this.getStoreValue('thermostat_configuration');
    this.sensorId = configuration?.sensorId ?? this.getStoreValue('temperature_sensor_id') ?? '';
    this.generation = 0;
    this.work = Promise.resolve();
    // Remove controls and stored configuration from previous app versions.
    for (const id of this.getCapabilities()) {
      if (id.startsWith('measure_source')) await this.removeCapability(id);
    }
    for (const id of ['onoff', 'quick_heat_status', 'slow_heat_status', 'measure_slow_heat_control']) {
      if (this.hasCapability(id)) await this.removeCapability(id);
    }
    await this.setStoreValue('thermostat_configuration', { sensorId: this.sensorId });
    await this.unsetStoreValue('slow_heat_corrections');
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
    await this.setCapabilityOptions('measure_temperature.room', {
      title: { en: 'Room temperature' },
      preventInsights: true,
    });
    if (this.getCapabilityValue('target_temperature') == null) {
      await this.setCapabilityValue('target_temperature', 20);
      this.logAction('Initialized target temperature: 20 °C');
    }
    this.homey.app.mqtt.update(this, 'target_temperature', this.getCapabilityValue('target_temperature'));
    this.homey.app.mqtt.heishamon.attach(this);
    this.logAction(`Started; target ${this.getCapabilityValue('target_temperature')} °C`);
    await this.refreshTemperature();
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

  async updateMeasuredTemperature(temperature) {
    const previous = this.getCapabilityValue('measure_temperature');
    await this.setCapabilityValue('measure_temperature', temperature);
    await this.setCapabilityValue('measure_temperature.room', temperature);
    this.homey.app.mqtt.update(this, 'temperature', temperature);
    if (previous !== temperature) {
      this.logAction(temperature === null ? 'Room temperature cleared; no valid reading' : `Room temperature updated: ${temperature} °C`);
    }
  }

  async updateWarning(message) {
    if (message) await this.setWarning(message);
    else await this.unsetWarning();
    if (this.lastWarning !== message && (message || this.lastWarning)) {
      this.logAction(message ? `Warning: ${message}` : 'Warning cleared');
    }
    this.lastWarning = message;
  }

  scheduleRefresh() {
    if (this.stopped) return;
    this.refreshTimer = this.homey.setTimeout(async () => {
      try {
        this.homey.app.mqtt.heishamon.expire();
        await this.refreshTemperature();
      } catch (err) {
        this.logFailure('Refreshing heating element:', err);
      } finally {
        this.scheduleRefresh();
      }
    }, 30000);
  }

  enqueue(action) {
    const task = this.work.then(action);
    this.work = task.catch(err => this.logFailure('Heating element operation:', err));
    return task;
  }

  async selectTemperatureSensor(id) {
    return this.configure(id);
  }

  async configure(sensorId) {
    if (typeof sensorId !== 'string') throw new Error('Invalid sensor selection.');
    let name = 'none';
    if (sensorId) {
      const api = await this.homey.app.getDevicesApi();
      const sensor = await api.getDevice({ id: sensorId, $cache: false, $updateCache: false });
      if (!isTemperatureSensor(sensor)) throw new Error('Choose a device with a temperature sensor.');
      name = sensor.name || sensorId;
    }
    const changed = await this.enqueue(async () => {
      if (this.stopped) throw new Error('The heating element is stopping. Try again after restarting the app.');
      await this.setStoreValue('thermostat_configuration', { sensorId });
      if (this.sensorId === sensorId) return false;
      this.generation++;
      this.sensorId = sensorId;
      this.logAction(`Settings saved: room sensor ${name}`);
      return true;
    });
    if (changed) await this.refreshTemperature();
  }

  refreshTemperature() {
    return this.enqueue(async () => {
      if (this.stopped) return;
      const generation = this.generation;
      try {
        if (!this.sensorId) {
          this.detachSensor();
          await this.updateMeasuredTemperature(null);
          await this.setCapabilityValue('temperature_sensor_name', 'Not selected');
          await this.updateWarning('Select a room temperature sensor in the Aquarea Panel app settings.');
          return;
        }
        const api = await this.homey.app.getDevicesApi();
        const sensor = await api.getDevice({ id: this.sensorId, $cache: false, $updateCache: false });
        if (generation !== this.generation || this.stopped) return;
        await this.setCapabilityValue('temperature_sensor_name', sensor.name);
        if (!isTemperatureSensor(sensor) || sensor.available === false || sensor.ready === false) {
          throw new Error('The selected temperature sensor is unavailable.');
        }
        const capability = sensor.capabilitiesObj?.measure_temperature;
        this.sensorUnits = capability?.units;
        if (!this.subscription || this.sensor?.id !== sensor.id
          || this.subscriptionGeneration !== generation || this.subscriptionApi !== api) {
          // Subscribe to the cached live resource, not the fresh polling snapshot.
          const liveSensor = await api.getDevice({ id: sensor.id });
          if (generation !== this.generation || this.stopped) return;
          this.detachSensor();
          this.sensor = liveSensor;
          this.subscriptionApi = api;
          this.subscriptionGeneration = generation;
          const subscription = liveSensor.makeCapabilityInstance('measure_temperature', value => {
            this.enqueue(async () => {
              if (this.stopped || generation !== this.generation || this.sensor !== liveSensor || this.subscription !== subscription) return;
              const available = isTemperatureSensor(liveSensor) && liveSensor.available !== false && liveSensor.ready !== false;
              await this.showTemperature(available ? value : null, this.sensorUnits);
            }).catch(() => {});
          });
          this.subscription = subscription;
          subscription.once?.('destroy', () => {
            if (this.subscription === subscription) this.subscription = null;
          });
          this.logAction(`Listening to room sensor: ${sensor.name} (${sensor.id})`);
        }
        await this.showTemperature(capability?.value, capability?.units);
      } catch (err) {
        if (generation !== this.generation || this.stopped) return;
        this.detachSensor();
        await this.updateMeasuredTemperature(null);
        await this.updateWarning('Room temperature sensor unavailable. Check the sensor or choose another in the Aquarea Panel app settings.');
        this.logFailure('Reading room temperature:', err);
      }
    });
  }

  async showTemperature(value, units) {
    const temperature = temperatureInCelsius(value, units);
    await this.updateMeasuredTemperature(temperature);
    if (temperature === null) {
      await this.updateWarning('The selected sensor has no valid temperature reading.');
    } else {
      await this.updateWarning(null);
    }
  }

  detachSensor() {
    if (this.subscription) this.logAction(`Stopped listening to room sensor: ${this.sensor?.name || this.sensorId}`);
    this.subscription?.destroy();
    this.subscription = null;
    this.subscriptionApi = null;
    this.sensor = null;
  }

  async onUninit() {
    const wasStopped = this.stopped;
    this.stopped = true;
    this.homey.app.mqtt.heishamon.detach(this);
    this.generation++;
    if (this.refreshTimer) this.homey.clearTimeout(this.refreshTimer);
    this.detachSensor();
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
