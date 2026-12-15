'use strict';

function onHomeyReady(Homey) {
  const t = key => Homey.__('settings.' + key);
  const get = id => document.getElementById(id);
  const panel = get('panel');
  const status = get('status');
  const save = get('save');
  const reload = get('reload');
  const sensor = { zone: get('zone'), device: get('sensor') };
  const controls = [panel, sensor.zone, sensor.device, save, reload];
  let configuration;
  let busy = false;

  function api(method, path, body) {
    return new Promise((resolve, reject) => {
      Homey.api(method, path, body, (err, result) => err ? reject(err) : resolve(result));
    });
  }

  function selectedPanel() {
    return configuration?.panels.find(device => device.id === panel.value);
  }

  function updateSave() {
    save.disabled = busy || !configuration || Boolean(selectedPanel() && sensor.device.value === '__choose__');
  }

  function showBroker(settings = {}) {
    const url = settings.url || '';
    const protocol = url.startsWith('mqtts://') ? 'mqtts://' : 'mqtt://';
    get('mqtt-protocol').value = protocol;
    get('mqtt-url').value = url.slice(protocol.length);
    get('mqtt-prefix').value = settings.prefix ?? 'panasonic_heat_pump';
    get('mqtt-user').value = settings.username || '';
    get('mqtt-password').value = '';
    get('mqtt-password').placeholder = settings.hasPassword ? t('savedPassword') : '';
    get('mqtt-clear').checked = false;
    get('mqtt-clear-label').hidden = !settings.hasPassword;
    get('mqtt-status').textContent = 'MQTT: ' + (settings.status || Homey.__('broker.unconfigured')) + '. ' + t('refreshHint');
  }

  function setBusy(value) {
    get('mqtt-fields').disabled = value || !configuration;
    busy = value;
    for (const control of controls) control.disabled = value || !selectedPanel();
    reload.disabled = value;
    updateSave();
  }

  function populateDevices(candidate) {
    const devices = configuration.sensors;
    const visible = devices.filter(device => !sensor.zone.value
      || (sensor.zone.value === '__unassigned__' ? !device.zoneId : device.zoneId === sensor.zone.value));
    const placeholder = new Option(t('choose'), '__choose__');
    placeholder.disabled = true;
    sensor.device.replaceChildren(placeholder, new Option(t('none'), ''));
    for (const device of visible) {
      const label = device.name + ' (' + device.id.slice(-6) + ')' + (device.available ? '' : t('offline'));
      sensor.device.add(new Option(label, device.id));
    }
    if (!sensor.zone.value && candidate && !devices.some(device => device.id === candidate)) {
      sensor.device.add(new Option(t('missing'), candidate));
    }
    sensor.device.value = Array.from(sensor.device.options).some(option => option.value === candidate) ? candidate : '__choose__';
    if (!visible.length) status.textContent = t('emptyZone');
    else if (sensor.device.value === '__choose__') status.textContent = t('chooseInZone');
    updateSave();
  }

  function populatePicker(candidate) {
    const devices = configuration.sensors;
    const source = devices.find(device => device.id === candidate);
    sensor.zone.replaceChildren(new Option(t('allZones'), ''));
    for (const item of configuration.zones) sensor.zone.add(new Option(item.name, item.id));
    if (devices.some(device => !device.zoneId)) sensor.zone.add(new Option(t('noZone'), '__unassigned__'));
    const preferred = source?.zoneId ?? '';
    sensor.zone.value = Array.from(sensor.zone.options).some(option => option.value === preferred) ? preferred : '';
    populateDevices(candidate);
  }

  function showSelectedPanel() {
    const selected = selectedPanel();
    status.textContent = '';
    populatePicker(selected?.sensorId || '');
    if (!selected) status.textContent = t('addPanel');
    setBusy(false);
  }

  async function load() {
    const previous = panel.value;
    setBusy(true);
    status.textContent = t('loading');
    try {
      configuration = await api('GET', '/configuration', null);
      showBroker(configuration.mqtt);
      panel.replaceChildren();
      for (const device of configuration.panels) panel.add(new Option(device.name, device.id));
      if (configuration.panels.some(device => device.id === previous)) panel.value = previous;
      showSelectedPanel();
    } catch (err) {
      status.textContent = [t('loadError'), err.message || String(err), t('retry')].join(' ');
      busy = false;
      reload.disabled = false;
    }
  }

  panel.addEventListener('change', showSelectedPanel);
  sensor.zone.addEventListener('change', () => {
    status.textContent = '';
    populateDevices(sensor.device.value);
  });
  sensor.device.addEventListener('change', () => {
    updateSave();
    status.textContent = t('apply');
  });
  reload.addEventListener('click', load);
  get('configuration').addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    const selected = selectedPanel();
    const body = selected ? { panelId: selected.id, sensorId: sensor.device.value } : {};
    const address = get('mqtt-url').value.trim();
    if (!address) {
      status.textContent = t('required');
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
    status.textContent = t('saving');
    try {
      const result = await api('PUT', '/configuration', body);
      showBroker(result.mqtt);
      if (selected) selected.sensorId = body.sensorId;
      status.textContent = t('saved');
    } catch (err) {
      status.textContent = t('saveError') + ' ' + (err.message || String(err));
    } finally {
      setBusy(false);
    }
  });
  Homey.ready();
  load();
}
