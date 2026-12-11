'use strict';

function onHomeyReady(Homey) {
  const get = id => document.getElementById(id);
  const thermostat = get('thermostat');
  const status = get('status');
  const save = get('save');
  const reload = get('reload');
  const outdoorStatus = get('outdoor-status');
  const outdoor = { zone: get('outdoor-zone'), device: get('outdoor-sensor') };
  const onOffset = get('quick-on');
  const offOffset = get('quick-off');
  const slowOnoff = get('slow-onoff');
  const slowTemperature = get('slow-temperature');
  const slowLower = get('slow-lower');
  const slowUpper = get('slow-upper');
  const correctionMinus = get('slow-correction-minus');
  const correctionPlus = get('slow-correction-plus');
  let correctionOffset = 0;
  const clampCorrection = value => Math.max(-5, Math.min(5, value));

  function showCorrections() {
    const corrections = selectedThermostat()?.slowCorrections || {};
    get('slow-corrections').replaceChildren(...(selectedThermostat() ? Array.from({ length: 12 }, (_, index) => {
      const target = 17 + index / 2;
      const value = clampCorrection((corrections[target] ?? 0) + correctionOffset);
      const item = document.createElement('span');
      item.textContent = `${target.toFixed(1)} °C\n${String(value).padStart(2)} K`;
      return item;
    }) : []));
  }
  const sensor = { zone: get('zone'), device: get('sensor') };
  const quick = { zone: get('quick-zone'), device: get('quick-device') };
  const slow = { zone: get('slow-zone'), device: get('slow-device') };
  const pickers = [sensor, quick, slow];
  const controls = [thermostat, ...pickers.flatMap(picker => [picker.zone, picker.device]), onOffset, offOffset, slowOnoff, slowTemperature, slowLower, slowUpper, correctionMinus, correctionPlus, save, reload];
  let configuration;
  let busy = false;

  function api(method, path, body) {
    return new Promise((resolve, reject) => {
      Homey.api(method, path, body, (err, result) => err ? reject(err) : resolve(result));
    });
  }

  function selectedThermostat() {
    return configuration?.thermostats.find(device => device.id === thermostat.value);
  }

  function validOffsets() {
    return [[onOffset, offOffset], [slowLower, slowUpper]].every(([lower, upper]) => {
      const on = lower.value === '' ? NaN : Number(lower.value);
      const off = upper.value === '' ? NaN : Number(upper.value);
      return Number.isFinite(on) && Number.isFinite(off) && on >= -20 && off <= 20 && on < off;
    });
  }

  function updateSave() {
    const thermostatInvalid = selectedThermostat() && (!validOffsets()
      || pickers.some(picker => picker.device.value === '__choose__'));
    const outdoorInvalid = outdoor.device.value === '__choose__'
      || Boolean(outdoor.device.value && !configuration?.outdoorSensors?.some(item => item.id === outdoor.device.value));
    save.disabled = busy || !configuration || Boolean(thermostatInvalid) || outdoorInvalid;
  }

  function setBusy(value) {
    busy = value;
    for (const control of controls) control.disabled = value || !selectedThermostat();
    reload.disabled = value;
    outdoor.zone.disabled = outdoor.device.disabled = value || !configuration;
    slowOnoff.disabled = slowTemperature.disabled = value || !selectedThermostat()
      || !configuration?.slowDevices?.some(device => device.id === slow.device.value);
    updateSave();
  }

  function devicesForPicker(picker) {
    return picker === outdoor ? configuration.outdoorSensors || [] : picker === sensor ? configuration.sensors
      : picker === slow ? configuration.slowDevices || [] : configuration.switches || [];
  }

  function populateSlowControls(saved = {}) {
    const device = configuration.slowDevices?.find(item => item.id === slow.device.value);
    function fill(select, options, disabledLabel, selectedId) {
      select.replaceChildren(new Option(disabledLabel, ''));
      for (const option of options || []) {
        const range = typeof option.min === 'number' && typeof option.max === 'number'
          ? `${option.min} to ${option.max}` : '';
        const units = [range, option.units].filter(Boolean).join(' ');
        const label = `${option.title} (${option.id})${units ? ' — ' + units : ''}`;
        select.add(new Option(label, option.id));
      }
      if (selectedId && !options?.some(option => option.id === selectedId)) {
        select.add(new Option(`Previously selected control — unavailable (${selectedId})`, selectedId));
      }
      select.value = selectedId || '';
      select.disabled = busy || !device || !selectedThermostat();
    }
    fill(slowOnoff, device?.controls?.onoff, 'Disable on/off', saved.onoffCapability);
    fill(slowTemperature, device?.controls?.temperature, 'Do not control temperature', saved.temperatureCapability);
  }

  function populateDevices(picker, devices, candidate) {
    const feedback = picker === outdoor ? outdoorStatus : status;
    const visible = devices.filter(device => !picker.zone.value
      || (picker.zone.value === '__unassigned__' ? !device.zoneId : device.zoneId === picker.zone.value));
    const placeholder = new Option('Choose a device', '__choose__');
    placeholder.disabled = true;
    picker.device.replaceChildren(placeholder, new Option(picker === sensor || picker === outdoor ? 'No sensor' : 'No device', ''));
    for (const device of visible) {
      const label = device.name + ' (' + device.id.slice(-6) + ')' + (device.available ? '' : ' — unavailable');
      picker.device.add(new Option(label, device.id));
    }
    if (!picker.zone.value && candidate && !devices.some(device => device.id === candidate)) {
      picker.device.add(new Option('Previously selected device — missing', candidate));
    }
    picker.device.value = Array.from(picker.device.options).some(option => option.value === candidate) ? candidate : '__choose__';
    if (!visible.length) feedback.textContent = 'No matching devices in this zone. Choose another zone or All zones.';
    else if (picker.device.value === '__choose__') feedback.textContent = 'Choose a device in this zone, then press Save.';
    if (picker === slow) {
      populateSlowControls(picker.device.value === candidate
        ? { onoffCapability: slowOnoff.value, temperatureCapability: slowTemperature.value } : {});
    }
    updateSave();
  }

  function populatePicker(picker, devices, candidate, savedZone) {
    const source = devices.find(device => device.id === candidate);
    picker.zone.replaceChildren(new Option('All zones', ''));
    for (const item of configuration.zones) picker.zone.add(new Option(item.name, item.id));
    if (devices.some(device => !device.zoneId)) picker.zone.add(new Option('No zone', '__unassigned__'));
    const preferred = savedZone ?? source?.zoneId ?? '';
    picker.zone.value = Array.from(picker.zone.options).some(option => option.value === preferred) ? preferred : '';
    // Ensure an existing selection remains visible if its device moved to another zone.
    if (source && preferred && source.zoneId !== preferred && !(preferred === '__unassigned__' && !source.zoneId)) {
      picker.zone.value = source.zoneId || '';
    }
    populateDevices(picker, devices, candidate);
  }

  function showSelectedThermostat() {
    const selected = selectedThermostat();
    correctionOffset = 0;
    showCorrections();
    const heating = selected?.heating || {
      quick: { deviceId: '', onOffset: -1, offOffset: -0.2 }, slow: { deviceId: '' },
    };
    status.textContent = selected ? '' : 'Add a virtual thermostat in Homey first, then refresh this page.';
    onOffset.value = String(heating.quick.onOffset);
    offOffset.value = String(heating.quick.offOffset);
    slowLower.value = String(heating.slow.onOffset ?? -0.2);
    slowUpper.value = String(heating.slow.offOffset ?? 0.2);
    populatePicker(sensor, configuration.sensors, selected?.sensorId || '');
    populatePicker(quick, configuration.switches || [], heating.quick.deviceId, heating.quick.zoneId);
    populatePicker(slow, configuration.slowDevices || [], heating.slow.deviceId, heating.slow.zoneId);
    populateSlowControls(heating.slow);
    if (!selected) status.textContent = 'Add a virtual thermostat in Homey first, then refresh this page.';
    setBusy(false);
  }

  async function load() {
    const previous = thermostat.value;
    setBusy(true);
    status.textContent = 'Loading thermostats, zones and devices…';
    try {
      configuration = await api('GET', '/configuration', null);
      const outdoorSettings = configuration.outdoorSensor || {};
      outdoorStatus.textContent = '';
      populatePicker(outdoor, configuration.outdoorSensors || [], outdoorSettings.deviceId ? `${outdoorSettings.deviceId}/${outdoorSettings.capabilityId}` : '', outdoorSettings.zoneId);
      thermostat.replaceChildren();
      for (const device of configuration.thermostats) thermostat.add(new Option(device.name, device.id));
      if (configuration.thermostats.some(device => device.id === previous)) thermostat.value = previous;
      showSelectedThermostat();
    } catch (err) {
      status.textContent = 'Could not load devices: ' + (err.message || String(err)) + '. Press Refresh devices to retry.';
      busy = false;
      reload.disabled = false;
    }
  }

  thermostat.addEventListener('change', showSelectedThermostat);
  for (const picker of [outdoor, ...pickers]) {
    picker.zone.addEventListener('change', () => {
      (picker === outdoor ? outdoorStatus : status).textContent = '';
      populateDevices(picker, devicesForPicker(picker), picker.device.value);
    });
    picker.device.addEventListener('change', () => {
      updateSave();
      (picker === outdoor ? outdoorStatus : status).textContent = 'Press Save to apply these settings.';
      if (picker === slow) populateSlowControls();
    });
  }
  for (const select of [slowOnoff, slowTemperature]) select.addEventListener('change', () => {
    status.textContent = 'Press Save to apply these settings.';
  });
  for (const input of [onOffset, offOffset, slowLower, slowUpper]) input.addEventListener('input', () => {
    updateSave();
    status.textContent = validOffsets() ? 'Press Save to apply these settings.' : 'Enter offsets between −20 and 20 °C. Each lower/on offset must be lower than its upper/off offset.';
  });
  for (const [button, delta] of [[correctionMinus, -1], [correctionPlus, 1]]) {
    button.addEventListener('click', () => {
      correctionOffset += delta;
      showCorrections();
      status.textContent = 'Press Save to apply these settings.';
    });
  }
  reload.addEventListener('click', load);
  get('configuration').addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    const selected = selectedThermostat();
    const source = configuration.outdoorSensors?.find(item => item.id === outdoor.device.value);
    const outdoorSensor = { deviceId: source?.deviceId || '', capabilityId: source?.capabilityId || '', zoneId: outdoor.zone.value };
    const body = selected ? {
      thermostatId: selected.id,
      slowCorrectionOffset: correctionOffset,
      sensorId: sensor.device.value,
      outdoorSensor,
      heating: {
        quick: { deviceId: quick.device.value, zoneId: quick.zone.value, onOffset: Number(onOffset.value), offOffset: Number(offOffset.value) },
        slow: { deviceId: slow.device.value, zoneId: slow.zone.value, onoffCapability: slowOnoff.value, temperatureCapability: slowTemperature.value, onOffset: Number(slowLower.value), offOffset: Number(slowUpper.value) },
      },
    } : outdoorSensor;
    setBusy(true);
    status.textContent = 'Saving…';
    try {
      const result = await api('PUT', selected ? '/configuration' : '/outdoor-temperature-sensor', body);
      configuration.outdoorSensor = outdoorSensor;
      if (selected) {
        selected.sensorId = body.sensorId;
        selected.heating = body.heating;
        selected.slowCorrections = result.slowCorrections || Object.fromEntries(
          Object.entries(selected.slowCorrections || {}).map(([target, value]) => [target, clampCorrection(value + correctionOffset)]));
        correctionOffset = 0;
        showCorrections();
      }
      outdoorStatus.textContent = '';
      status.textContent = 'Settings saved.';
    } catch (err) {
      status.textContent = 'Could not save: ' + (err.message || String(err));
    } finally {
      setBusy(false);
    }
  });
  Homey.ready();
  load();
}
