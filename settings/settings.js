'use strict';

function onHomeyReady(Homey) {
  const get = id => document.getElementById(id);
  const thermostat = get('thermostat');
  const status = get('status');
  const save = get('save');
  const reload = get('reload');
  const sensor = { zone: get('zone'), device: get('sensor') };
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
    save.disabled = busy || !configuration || Boolean(selectedThermostat() && sensor.device.value === '__choose__');
  }

  function showBroker(settings = {}) {
    const url = settings.url || '';
    const protocol = url.startsWith('mqtts://') ? 'mqtts://' : 'mqtt://';
    get('mqtt-protocol').value = protocol;
    get('mqtt-url').value = url.slice(protocol.length);
    get('mqtt-prefix').value = settings.prefix ?? 'panasonic_heat_pump';
    get('mqtt-user').value = settings.username || '';
    get('mqtt-password').value = '';
    get('mqtt-password').placeholder = settings.hasPassword ? 'Saved ••••••••' : '';
    get('mqtt-clear').checked = false;
    get('mqtt-clear-label').hidden = !settings.hasPassword;
    get('mqtt-status').textContent = 'MQTT: ' + (settings.status || 'Not configured') + '. Press Refresh devices to update.';
  }

  function setBusy(value) {
    get('mqtt-fields').disabled = value || !configuration;
    busy = value;
    for (const control of controls) control.disabled = value || !selectedThermostat();
    reload.disabled = value;
    updateSave();
  }

  function populateDevices(candidate) {
    const devices = configuration.sensors;
    const visible = devices.filter(device => !sensor.zone.value
      || (sensor.zone.value === '__unassigned__' ? !device.zoneId : device.zoneId === sensor.zone.value));
    const placeholder = new Option('Choose a device', '__choose__');
    placeholder.disabled = true;
    sensor.device.replaceChildren(placeholder, new Option('No sensor', ''));
    for (const device of visible) {
      const label = device.name + ' (' + device.id.slice(-6) + ')' + (device.available ? '' : ' — unavailable');
      sensor.device.add(new Option(label, device.id));
    }
    if (!sensor.zone.value && candidate && !devices.some(device => device.id === candidate)) {
      sensor.device.add(new Option('Previously selected device — missing', candidate));
    }
    sensor.device.value = Array.from(sensor.device.options).some(option => option.value === candidate) ? candidate : '__choose__';
    if (!visible.length) status.textContent = 'No matching devices in this zone. Choose another zone or All zones.';
    else if (sensor.device.value === '__choose__') status.textContent = 'Choose a device in this zone, then press Save.';
    updateSave();
  }

  function populatePicker(candidate) {
    const devices = configuration.sensors;
    const source = devices.find(device => device.id === candidate);
    sensor.zone.replaceChildren(new Option('All zones', ''));
    for (const item of configuration.zones) sensor.zone.add(new Option(item.name, item.id));
    if (devices.some(device => !device.zoneId)) sensor.zone.add(new Option('No zone', '__unassigned__'));
    const preferred = source?.zoneId ?? '';
    sensor.zone.value = Array.from(sensor.zone.options).some(option => option.value === preferred) ? preferred : '';
    populateDevices(candidate);
  }

  function showSelectedThermostat() {
    const selected = selectedThermostat();
    status.textContent = '';
    populatePicker(selected?.sensorId || '');
    if (!selected) status.textContent = 'Add a heat pump heating element in Homey first, then refresh this page.';
    setBusy(false);
  }

  async function load() {
    const previous = thermostat.value;
    setBusy(true);
    status.textContent = 'Loading heating elements, zones and devices…';
    try {
      configuration = await api('GET', '/configuration', null);
      showBroker(configuration.mqtt);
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
  sensor.zone.addEventListener('change', () => {
    status.textContent = '';
    populateDevices(sensor.device.value);
  });
  sensor.device.addEventListener('change', () => {
    updateSave();
    status.textContent = 'Press Save to apply these settings.';
  });
  reload.addEventListener('click', load);
  get('configuration').addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    const selected = selectedThermostat();
    const body = selected ? { thermostatId: selected.id, sensorId: sensor.device.value } : {};
    const address = get('mqtt-url').value.trim();
    if (!address) {
      status.textContent = 'Enter the MQTT broker address.';
      return;
    }
    body.mqtt = {
      url: get('mqtt-protocol').value + address,
      prefix: get('mqtt-prefix').value.trim(),
      username: get('mqtt-user').value.trim(),
    };
    if (get('mqtt-clear').checked) body.mqtt.password = '';
    else if (get('mqtt-password').value) body.mqtt.password = get('mqtt-password').value;
    setBusy(true);
    status.textContent = 'Saving…';
    try {
      const result = await api('PUT', '/configuration', body);
      showBroker(result.mqtt);
      if (selected) selected.sensorId = body.sensorId;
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
