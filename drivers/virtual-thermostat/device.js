'use strict';

const Homey = require('homey');
const { syncSensorReadings } = require('../../lib/sensor-readings');
const { isTemperatureSensor, temperatureInCelsius } = require('../../lib/temperature');
const { DEFAULT_HEATING, isHeatingSwitch, isSlowHeatingDevice, getSlowHeatControls, validateHeating, resolveHeating, heatingState, slowHeatState } = require('../../lib/heating');
const { initialCorrections, adjustCorrections, learningWindow, observeHeating } = require('../../lib/slow-learning');

module.exports = class VirtualThermostatDevice extends Homey.Device {
  async onInit() {
    this.stopped = false;
    const configuration = this.getStoreValue('thermostat_configuration');
    this.sensorId = configuration?.sensorId ?? this.getStoreValue('temperature_sensor_id') ?? '';
    this.heating = {
      quick: { ...DEFAULT_HEATING.quick, ...configuration?.heating?.quick },
      slow: { ...DEFAULT_HEATING.slow, ...configuration?.heating?.slow },
    };
    delete this.heating.slow.onoffCapability;
    this.lastSlowHeatRequest = undefined;
    this.previousSlowHeatState = null;
    this.pendingSlowHeatRequest = undefined;
    this.generation = 0;
    this.awaitingSensorRefresh = false;
    this.work = Promise.resolve();
    this.controlVersion = 0;
    this.slowCorrections = this.getStoreValue('slow_heat_corrections');
    if (!this.slowCorrections) {
      this.slowCorrections = initialCorrections();
      await this.setStoreValue('slow_heat_corrections', this.slowCorrections);
    }
    this.slowLearningSession = null;
    this.quickHeatObservation = null;
    for (const [target, correction] of Object.entries(this.slowCorrections).sort((a, b) => Number(a[0]) - Number(b[0]))) {
      if (Number(target) < 16 || Number(target) > 23) continue;
      this.logAction(`Slow heat correction: target ${Number(target).toFixed(1).padStart(4)} °C, ${String(correction).padStart(2)} K; startup`);
    }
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
      this.slowLearningSession = null;
      this.quickHeatObservation = null;
      this.logAction(`Thermostat ${this.enabled ? 'on; control resumes on the next update' : 'off; automatic control paused'}; no output commands sent`);
    });
    this.registerCapabilityListener('target_temperature', async value => {
      this.controlVersion++;
      this.slowLearningSession = null;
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

  async configure(sensorId, heating, slowCorrectionOffset = 0) {
    if (!Number.isSafeInteger(slowCorrectionOffset)) throw new Error('Invalid Slow heat correction offset.');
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
      if (validated.slow.temperatureCapability && !controls.temperature.some(option => option.id === validated.slow.temperatureCapability)) {
        throw new Error('The selected Slow heat temperature control is not available on this device.');
      }
    }
    await this.enqueue(async () => {
      if (this.stopped) throw new Error('The thermostat is stopping. Try again after restarting the app.');
      await this.setStoreValue('thermostat_configuration', { sensorId, heating: validated });
      if (slowCorrectionOffset !== 0) {
        const corrections = Object.fromEntries(Object.entries(this.slowCorrections).map(([target, value]) =>
          [target, Math.max(-5, Math.min(5, value + slowCorrectionOffset))]));
        await this.setStoreValue('slow_heat_corrections', corrections);
        this.slowCorrections = corrections;
        this.logAction(`Slow heat corrections shifted by ${slowCorrectionOffset} K; limited to -5 through +5 K`);
      }
      if (this.sensorId !== sensorId) {
        this.generation++;
        this.awaitingSensorRefresh = true;
      }
      if (this.heating.quick.deviceId !== validated.quick.deviceId) this.quickHeatObservation = null;
      this.sensorId = sensorId;
      this.heating = validated;
      this.lastSlowHeatRequest = undefined;
      this.previousSlowHeatState = null;
      this.pendingSlowHeatRequest = undefined;
      this.controlVersion++;
      this.slowLearningSession = null;
      this.logAction(`Settings saved: room sensor ${names.sensor}; Quick heat ${names.quick} (${validated.quick.onOffset} to ${validated.quick.offOffset} °C); Slow heat ${names.slow} / Flow triggers (${validated.slow.onOffset} to ${validated.slow.offOffset} °C), temperature control ${validated.slow.temperatureCapability || 'disabled'}; applies on the next update`);
    });
  }

  async writeHeatingOutput(id, value, capabilityId = 'onoff', reason = '') {
    if (!this.enabled || this.stopped) return;
    const version = this.controlVersion;
    const api = await this.homey.app.getDevicesApi();
    const output = await api.getDevice({ id, $cache: false, $updateCache: false });
    // A switch change while fetching invalidates this pending output request.
    if (!this.enabled || this.stopped || version !== this.controlVersion) return;
    const numeric = typeof value === 'number';
    const controls = getSlowHeatControls(output);
    const option = numeric ? controls.temperature.find(option => option.id === capabilityId) : null;
    const supported = numeric ? isSlowHeatingDevice(output) && option
      : id === this.heating.quick.deviceId && capabilityId === 'onoff' && isHeatingSwitch(output);
    if (!supported) throw new Error('The selected heating device no longer supports this control.');
    if (numeric && (!Number.isFinite(value) || value < option.min || value > option.max
      || (Number.isFinite(option.step) && option.step > 0
        && Math.abs((value - option.min) / option.step - Math.round((value - option.min) / option.step)) > 1e-8))) {
      throw new Error('The learned correction is outside the selected control range or step.');
    }
    if (output.available === false || output.ready === false) throw new Error('The selected heating device is unavailable.');
    const previous = heatingState(output, capabilityId);
    if (previous !== value) {
      await api.setCapabilityValue({ deviceId: id, capabilityId, value });
      this.logAction(`${output.name || id}: ${capabilityId} -> ${numeric ? `${value} K` : value ? 'on' : 'off'}${reason ? '; ' + reason : ''}`);
    }
    return { previous, changed: previous !== value };
  }

  async controlQuickHeat(target = this.getCapabilityValue('target_temperature')) {
    if (!this.enabled || this.stopped || !this.heating.quick.deviceId) return;
    const quick = this.heating.quick;
    const desired = resolveHeating(this.getCapabilityValue('measure_temperature'), target, quick.onOffset, quick.offOffset);
    const version = this.controlVersion;
    try {
      // Observe the actual switch even in the hysteresis band, when no command is needed.
      const api = await this.homey.app.getDevicesApi();
      const output = await api.getDevice({ id: quick.deviceId, $cache: false, $updateCache: false });
      if (!this.enabled || this.stopped || version !== this.controlVersion) return;
      if (!isHeatingSwitch(output) || output.available === false || output.ready === false) {
        throw new Error('The selected Quick heat device is unavailable.');
      }
      this.observeQuickHeat(output.capabilitiesObj?.onoff?.value);
      if (desired !== undefined) {
        const result = await this.writeHeatingOutput(quick.deviceId, desired, 'onoff', this.heatingReason('Quick heat', target, quick));
        if (!result || !this.enabled || this.stopped || version !== this.controlVersion) return;
        this.observeQuickHeat(result.previous);
        this.observeQuickHeat(desired);
      }
    } catch (err) {
      this.quickHeatObservation = null;
      this.slowLearningSession = null;
      await this.updateWarning('Quick heat could not be updated. Check the selected heating device.');
      this.logFailure(`Quick heat output ${quick.deviceId} / onoff:`, err);
    }
  }

  observeQuickHeat(on, now = Date.now()) {
    const previous = this.quickHeatObservation;
    const continuous = previous && now >= previous.lastAt && now - previous.lastAt <= 90000;
    this.quickHeatObservation = typeof on === 'boolean' ? {
      on, lastAt: now,
      offSince: on ? null : continuous && previous.on === false ? previous.offSince : now,
    } : null;
    if (on !== false) this.slowLearningSession = null;
  }

  quickHeatAllowsLearning(now) {
    if (!this.heating.quick.deviceId) return true;
    const observation = this.quickHeatObservation;
    return observation?.on === false && now >= observation.lastAt && now - observation.lastAt <= 90000
      && now - observation.offSince >= 3600000;
  }

  async controlSlowHeat(target = this.getCapabilityValue('target_temperature')) {
    const slow = this.heating.slow;
    if (!this.enabled || this.stopped) {
      this.slowLearningSession = null;
      return;
    }
    const version = this.controlVersion;
    const temperature = this.getCapabilityValue('measure_temperature');
    const desired = resolveHeating(temperature, target, slow.onOffset, slow.offOffset);
    try {
      const api = slow.deviceId ? await this.homey.app.getDevicesApi() : null;
      let output = slow.deviceId ? await api.getDevice({ id: slow.deviceId, $cache: false, $updateCache: false }) : null;
      if (!this.enabled || this.stopped || version !== this.controlVersion) return;
      let state = slowHeatState(output);
      let switchedOff = this.pendingSlowHeatRequest === false && this.previousSlowHeatState === true && state === false;
      if (state === this.pendingSlowHeatRequest) this.pendingSlowHeatRequest = undefined;
      this.previousSlowHeatState = state;
      let on = state === true;
      if (!on) this.slowLearningSession = null;
      const current = state === null ? this.lastSlowHeatRequest : state;
      if (desired !== undefined && desired !== current) {
        if (output?.driverId === 'homey:app:nl.alexredwood.aquarea-heishamon:heishamon'
          && (output.capabilitiesObj?.heishamon_power?.value !== true
            || !['heat_dhw', 'dhw'].includes(output.capabilitiesObj?.heishamon_operating_mode?.value))) {
          throw new Error('Space heating requires the heat pump on in Heat + hot water or Hot water only mode.');
        }
        const requested = await this.homey.app.requestSlowHeat(this, desired);
        if (!this.enabled || this.stopped || version !== this.controlVersion) return;
        if (requested) {
          this.lastSlowHeatRequest = desired;
          this.pendingSlowHeatRequest = desired;
          this.logAction(`Slow heat ${desired ? 'on' : 'off'} requested via Flow; ${this.heatingReason('Slow heat', target, slow)}`);
          // Only confirmed device readings may count towards learning.
          if (slow.deviceId) {
            output = await api.getDevice({ id: slow.deviceId, $cache: false, $updateCache: false });
            if (!this.enabled || this.stopped || version !== this.controlVersion) return;
            const confirmed = slowHeatState(output);
            switchedOff = switchedOff || state === true && confirmed === false;
            state = confirmed;
            if (state === this.pendingSlowHeatRequest) this.pendingSlowHeatRequest = undefined;
            this.previousSlowHeatState = state;
            on = state === true;
          }
        }
      }
      if (!slow.temperatureCapability || !Number.isFinite(temperature) || !Object.hasOwn(this.slowCorrections, target)) {
        this.slowLearningSession = null;
        return;
      }
      const appliedCorrection = this.slowCorrections[target];
      const result = await this.writeHeatingOutput(slow.deviceId, appliedCorrection, slow.temperatureCapability, `Slow heat: stored correction for ${target} °C`);
      if (!result || !this.enabled || this.stopped || version !== this.controlVersion) return;
      if (result.changed) this.slowLearningSession = null;
      const now = Date.now();
      if (!this.quickHeatAllowsLearning(now)) {
        this.slowLearningSession = null;
        return;
      }
      const window = learningWindow(now, this.homey.geolocation?.getLatitude(), this.homey.geolocation?.getLongitude());
      if (switchedOff && temperature > target + slow.offOffset && window) {
        this.slowLearningSession = null;
        await this.learnSlowCorrection(target, -1, 'switched off above the upper limit');
      } else {
        const observation = observeHeating(this.slowLearningSession, {
          now, target, temperature, window,
          on: on && temperature < target + slow.onOffset,
        });
        this.slowLearningSession = observation.session;
        if (observation.increase) await this.learnSlowCorrection(target, 1, 'no temperature rise for two hours below the lower limit');
      }
      if (!this.enabled || this.stopped || version !== this.controlVersion) return;
      if (this.slowCorrections[target] !== appliedCorrection) {
        await this.writeHeatingOutput(slow.deviceId, this.slowCorrections[target], slow.temperatureCapability, `Slow heat: learned correction for ${target} °C`);
      }
    } catch (err) {
      this.slowLearningSession = null;
      await this.updateWarning('Slow heat could not be updated. Check the selected heating device and controls.');
      this.logFailure(`Slow heat output ${slow.deviceId || 'Flow triggers'}:`, err);
    }
  }

  async learnSlowCorrection(target, delta, reason) {
    const corrections = adjustCorrections(this.slowCorrections, target, delta);
    if (corrections === this.slowCorrections) return;
    await this.setStoreValue('slow_heat_corrections', corrections);
    const previous = this.slowCorrections;
    this.slowCorrections = corrections;
    for (const [temperature, correction] of Object.entries(corrections).sort((a, b) => Number(a[0]) - Number(b[0]))) {
      if (correction === previous[temperature]) continue;
      this.logAction(`Slow heat learned: target ${temperature} °C, correction ${previous[temperature]} -> ${correction} K; ${Number(temperature) === target ? reason : `keep corrections in order after learning at ${target} °C`}`);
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
    this.slowLearningSession = null;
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
