'use strict';

const Homey = require('homey');
const { syncSensorReadings } = require('../../lib/sensor-readings');
const { isTemperatureSensor, temperatureInCelsius } = require('../../lib/temperature');
const { DEFAULT_HEATING, isHeatingSwitch, isSlowHeatingDevice, getSlowHeatControls, validateHeating, resolveHeating } = require('../../lib/heating');

module.exports = class VirtualThermostatDevice extends Homey.Device {
  async onInit() {
    this.stopped = false;
    const configuration = this.getStoreValue('thermostat_configuration');
    this.sensorId = configuration?.sensorId ?? this.getStoreValue('temperature_sensor_id') ?? '';
    this.heating = {
      quick: { ...DEFAULT_HEATING.quick, ...configuration?.heating?.quick },
      slow: { ...DEFAULT_HEATING.slow, ...configuration?.heating?.slow },
    };
    this.generation = 0;
    this.awaitingSensorRefresh = false;
    this.work = Promise.resolve();
    this.controlVersion = 0;
    if (!this.hasCapability('onoff')) {
      await this.addCapability('onoff');
      this.logAction('Added thermostat on/off switch');
    }
    if (this.getCapabilityValue('onoff') == null) {
      await this.setCapabilityValue('onoff', true);
      this.logAction('Initialized thermostat switch: on');
    }
    this.enabled = this.getCapabilityValue('onoff') === true;
    this.registerCapabilityListener('onoff', async value => {
      // Pausing or resuming only changes permission to control outputs.
      // Do not calculate, switch outputs or enqueue work in this listener.
      this.enabled = value === true;
      this.controlVersion++;
      this.logAction(`Thermostat ${this.enabled ? 'on; control resumes on the next update' : 'off; automatic control paused'}; no output commands sent`);
    });
    this.registerCapabilityListener('target_temperature', async value => {
      this.logAction(`Target temperature set to ${value} °C${this.enabled ? '' : '; thermostat off, outputs unchanged'}`);
      if (!this.enabled) return;
      const version = this.controlVersion;
      await this.enqueue(() => version === this.controlVersion ? this.controlHeating(value) : undefined);
    });
    for (const capability of ['measure_temperature', 'measure_temperature.room', 'temperature_sensor_name']) {
      if (!this.hasCapability(capability)) {
        await this.addCapability(capability);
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
    this.logAction(`Started; thermostat ${this.enabled ? 'on' : 'off'}, target ${this.getCapabilityValue('target_temperature')} °C`);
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

  heatingReason(stage, target, settings) {
    const room = this.getCapabilityValue('measure_temperature');
    if (!Number.isFinite(room) || !Number.isFinite(target)) return `${stage}: missing valid room or target temperature`;
    const lower = Number((target + settings.onOffset).toFixed(2));
    const upper = Number((target + settings.offOffset).toFixed(2));
    return `${stage}: room ${room} °C, target ${target} °C, range ${lower} to ${upper} °C`;
  }

  async updateMeasuredTemperature(temperature) {
    const previous = this.getCapabilityValue('measure_temperature');
    await this.setCapabilityValue('measure_temperature', temperature);
    await this.setCapabilityValue('measure_temperature.room', temperature);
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
        await this.refreshTemperature();
      } catch (err) {
        this.logFailure('Refreshing thermostat:', err);
      } finally {
        this.scheduleRefresh();
      }
    }, 30000);
  }

  enqueue(action) {
    const task = this.work.then(action);
    this.work = task.catch(err => this.logFailure('Thermostat operation:', err));
    return task;
  }

  async selectTemperatureSensor(id) {
    return this.configure(id, this.heating);
  }

  async configure(sensorId, heating) {
    if (typeof sensorId !== 'string') throw new Error('Invalid sensor selection.');
    const validated = validateHeating(heating);
    const names = { sensor: 'none', quick: 'none', slow: 'none' };
    const api = await this.homey.app.getDevicesApi();
    // Validate the selections with read-only requests before saving.
    if (sensorId) {
      const sensor = await api.getDevice({ id: sensorId, $cache: false, $updateCache: false });
      if (!isTemperatureSensor(sensor)) throw new Error('Choose a device with a temperature sensor.');
      names.sensor = sensor.name || sensorId;
    }
    if (validated.quick.deviceId) {
      const output = await api.getDevice({ id: validated.quick.deviceId, $cache: false, $updateCache: false });
      if (!isHeatingSwitch(output)) throw new Error('Choose an on/off device. Lights cannot be used for heating.');
      names.quick = output.name || validated.quick.deviceId;
    }
    if (validated.slow.deviceId) {
      const output = await api.getDevice({ id: validated.slow.deviceId, $cache: false, $updateCache: false });
      if (!isSlowHeatingDevice(output)) throw new Error('Choose a Slow heat device with writable heating controls.');
      names.slow = output.name || validated.slow.deviceId;
      const controls = getSlowHeatControls(output);
      if (validated.slow.onoffCapability && !controls.onoff.some(option => option.id === validated.slow.onoffCapability)) {
        throw new Error('The selected Slow heat on/off control is not available on this device.');
      }
      if (validated.slow.temperatureCapability && !controls.temperature.some(option => option.id === validated.slow.temperatureCapability)) {
        throw new Error('The selected Slow heat temperature control is not available on this device.');
      }
    }
    await this.enqueue(async () => {
      if (this.stopped) throw new Error('The thermostat is stopping. Try again after restarting the app.');
      await this.setStoreValue('thermostat_configuration', { sensorId, heating: validated });
      if (this.sensorId !== sensorId) {
        this.generation++;
        this.awaitingSensorRefresh = true;
      }
      this.sensorId = sensorId;
      this.heating = validated;
      this.controlVersion++;
      this.logAction(`Settings saved: room sensor ${names.sensor}; Quick heat ${names.quick} (${validated.quick.onOffset} to ${validated.quick.offOffset} °C); Slow heat ${names.slow} / ${validated.slow.onoffCapability || 'on/off disabled'} (${validated.slow.onOffset} to ${validated.slow.offOffset} °C), temperature control ${validated.slow.temperatureCapability || 'disabled'}; applies on the next update`);
    });
  }

  async writeHeatingOutput(id, value, capabilityId = 'onoff', reason = '') {
    if (!this.enabled || this.stopped) return;
    const version = this.controlVersion;
    const api = await this.homey.app.getDevicesApi();
    const output = await api.getDevice({ id, $cache: false, $updateCache: false });
    // A switch change while fetching invalidates this pending output request.
    if (!this.enabled || this.stopped || version !== this.controlVersion) return;
    const supported = capabilityId === 'onoff' ? isHeatingSwitch(output)
      : isSlowHeatingDevice(output) && getSlowHeatControls(output).onoff.some(option => option.id === capabilityId);
    if (!supported) throw new Error('The selected heating device no longer supports this on/off control.');
    if (output.available === false || output.ready === false) throw new Error('The selected heating device is unavailable.');
    if (output.capabilitiesObj?.[capabilityId]?.value !== value) {
      await api.setCapabilityValue({ deviceId: id, capabilityId, value });
      this.logAction(`${output.name || id}: ${capabilityId} -> ${value ? 'on' : 'off'}${reason ? '; ' + reason : ''}`);
    }
  }

  async controlQuickHeat(target = this.getCapabilityValue('target_temperature')) {
    if (!this.enabled || this.stopped || !this.heating.quick.deviceId) return;
    const quick = this.heating.quick;
    const desired = resolveHeating(this.getCapabilityValue('measure_temperature'), target, quick.onOffset, quick.offOffset);
    if (desired === undefined) return;
    try {
      await this.writeHeatingOutput(quick.deviceId, desired, 'onoff', this.heatingReason('Quick heat', target, quick));
    } catch (err) {
      await this.updateWarning('Quick heat could not be updated. Check the selected heating device.');
      this.logFailure(`Quick heat output ${quick.deviceId} / onoff:`, err);
    }
  }

  async controlSlowHeat(target = this.getCapabilityValue('target_temperature')) {
    const slow = this.heating.slow;
    if (!this.enabled || this.stopped || !slow.deviceId || !slow.onoffCapability) return;
    const desired = resolveHeating(this.getCapabilityValue('measure_temperature'), target, slow.onOffset, slow.offOffset);
    if (desired === undefined) return;
    try {
      await this.writeHeatingOutput(slow.deviceId, desired, slow.onoffCapability, this.heatingReason('Slow heat', target, slow));
    } catch (err) {
      await this.updateWarning('Slow heat could not be updated. Check the selected heating device and on/off control.');
      this.logFailure(`Slow heat output ${slow.deviceId} / ${slow.onoffCapability}:`, err);
    }
  }

  async controlHeating(target = this.getCapabilityValue('target_temperature')) {
    if (!this.enabled || this.stopped || this.awaitingSensorRefresh) return;
    const version = this.controlVersion;
    await this.controlQuickHeat(target);
    if (version !== this.controlVersion) return;
    await this.controlSlowHeat(target);
  }

  refreshTemperature() {
    return this.enqueue(async () => {
      if (this.stopped) return;
      const generation = this.generation;
      try {
        if (!this.sensorId) {
          this.awaitingSensorRefresh = false;
          this.detachSensor();
          await this.updateMeasuredTemperature(null);
          await this.controlHeating();
          await this.setCapabilityValue('temperature_sensor_name', 'Not selected');
          await this.updateWarning('Select a room temperature sensor in the Virtual Thermostat app settings.');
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
        this.awaitingSensorRefresh = false;
        this.detachSensor();
        await this.updateMeasuredTemperature(null);
        await this.controlHeating();
        await this.updateWarning('Room temperature sensor unavailable. Check the sensor or choose another in the Virtual Thermostat app settings.');
        this.logFailure('Reading room temperature:', err);
      } finally {
        if (!this.stopped) {
          try {
            await syncSensorReadings(this);
          } catch (err) {
            this.logFailure('Updating sensor measurements:', err);
          }
        }
      }
    });
  }

  async showTemperature(value, units) {
    this.awaitingSensorRefresh = false;
    const temperature = temperatureInCelsius(value, units);
    await this.updateMeasuredTemperature(temperature);
    if (temperature === null) {
      await this.updateWarning('The selected sensor has no valid temperature reading.');
    } else {
      await this.updateWarning(null);
    }
    await this.controlHeating();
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
    this.generation++;
    if (this.refreshTimer) this.homey.clearTimeout(this.refreshTimer);
    this.detachSensor();
    await this.work;
    if (!wasStopped) this.logAction('Stopped; heating outputs left unchanged');
  }

  async onDeleted() {
    await this.onUninit();
  }
};
