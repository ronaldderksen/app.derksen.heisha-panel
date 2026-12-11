'use strict';

function onHomeyReady(Homey) {
  const get = id => document.getElementById(id);
  const thermostat = get('thermostat');
  const status = get('status');
  const save = get('save');
  const reload = get('reload');
  const outdoorStatus = get('outdoor-status');
  const outdoor = { zone: get('outdoor-zone'), device: get('outdoor-sensor') };
  const sensor = { zone: get('zone'), device: get('sensor') };
  const pickers = [sensor];
  const controls = [thermostat, sensor.zone, sensor.device, save, reload];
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

  function updateSave() {
    const thermostatInvalid = selectedThermostat() && pickers.some(picker => picker.device.value === '__choose__');
    const outdoorInvalid = outdoor.device.value === '__choose__'
      || Boolean(outdoor.device.value && !configuration?.outdoorSensors?.some(item => item.id === outdoor.device.value));
    save.disabled = busy || !configuration || Boolean(thermostatInvalid) || outdoorInvalid;
  }

  function setBusy(value) {
    busy = value;
    for (const control of controls) control.disabled = value || !selectedThermostat();
    reload.disabled = value;
    outdoor.zone.disabled = outdoor.device.disabled = value || !configuration;
    updateSave();
  }

  function devicesForPicker(picker) {
    return picker === outdoor ? configuration.outdoorSensors || [] : configuration.sensors;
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
    status.textContent = '';
    populatePicker(sensor, configuration.sensors, selected?.sensorId || '');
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
      sensorId: sensor.device.value,
      outdoorSensor,
    } : outdoorSensor;
    setBusy(true);
    status.textContent = 'Saving…';
    try {
      await api('PUT', selected ? '/configuration' : '/outdoor-temperature-sensor', body);
      configuration.outdoorSensor = outdoorSensor;
      if (selected) {
        selected.sensorId = body.sensorId;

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
