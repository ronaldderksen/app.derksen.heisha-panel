'use strict';

function onHomeyReady(Homey) {
  const t = key => Homey.__('settings.' + key);
  const get = id => document.getElementById(id);
  const status = get('status');
  const save = get('save');
  const reload = get('reload');
  function api(method, path, body) {
    return new Promise((resolve, reject) => {
      Homey.api(method, path, body, (err, result) => err ? reject(err) : resolve(result));
    });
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
    get('mqtt-fields').disabled = value;
    save.disabled = value;
    reload.disabled = value;
  }

  async function load() {
    setBusy(true);
    status.textContent = t('initial');
    try {
      const configuration = await api('GET', '/configuration', null);
      showBroker(configuration.mqtt);
      status.textContent = '';
      setBusy(false);
    } catch (err) {
      status.textContent = [t('loadError'), err.message || String(err), t('retry')].join(' ');
      reload.disabled = false;
    }
  }

  reload.addEventListener('click', load);
  get('configuration').addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled) return;
    const address = get('mqtt-url').value.trim();
    if (!address) {
      status.textContent = t('required');
      return;
    }
    const mqtt = {
      url: get('mqtt-protocol').value + address,
      prefix: get('mqtt-prefix').value.trim(),
      username: get('mqtt-user').value.trim(),
    };
    if (get('mqtt-clear').checked) mqtt.password = '';
    else if (get('mqtt-password').value) mqtt.password = get('mqtt-password').value;
    setBusy(true);
    status.textContent = t('saving');
    try {
      const result = await api('PUT', '/configuration', { mqtt });
      showBroker(result.mqtt);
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
