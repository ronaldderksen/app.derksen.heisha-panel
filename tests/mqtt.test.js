'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { TemperaturePublisher } = require('../lib/mqtt');

test('outgoing MQTT logs include the actual topic and retained payload, including clears', t => {
  const logs = [];
  const errors = [];
  t.mock.method(process.stdout, 'write', line => logs.push(line));
  t.mock.method(process.stderr, 'write', line => errors.push(line));
  const publisher = new TemperaturePublisher();
  t.after(() => publisher.cancelTimers());
  const device = { getName: () => 'Panel 1' };
  publisher.register(device, 20);
  publisher.update(device, 'temperature', 18);
  assert.equal(logs.length, 0);
  publisher.client = {
    connected: true,
    publish(topic, payload, options, done) {
      done(payload === '19' ? new Error('Write failed') : null);
    },
  };
  publisher.update(device, 'target_temperature', 21.5);
  publisher.update(device, 'temperature', 20);
  publisher.update(device, 'temperature', 20);
  publisher.update(device, 'temperature', null);
  publisher.update(device, 'temperature', 19);
  assert.deepEqual(logs.map(line => line.slice(25).trim()), [
    '[MQTT] PUBLISH topic="sensors/panel_1/target_temperature" payload="21.5" retain=true',
    '[MQTT] PUBLISH topic="sensors/panel_1/temperature" payload="20" retain=true',
    '[MQTT] PUBLISH topic="sensors/panel_1/temperature" payload="" retain=true',
  ]);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /PUBLISH FAILED topic="sensors\/panel_1\/temperature" payload="19"/);
});

test('both temperature topics fit the ESP32 topic rules without renaming the device', t => {
  for (const [name, segment] of [
    ['Heisha Panel', 'heisha_panel'],
    ['  Étage  1 / Café + # ', 'etage_1_cafe'],
    ['Panel-2.1', 'panel-2.1'],
    ['🌡️', 'panel'],
    ['A'.repeat(250), 'a'.repeat(100)],
  ]) {
    const publisher = new TemperaturePublisher();
    t.after(() => publisher.cancelTimers());
    const device = { getName: () => name };
    publisher.register(device, 20);
    const topics = [];
    publisher.client = { connected: true, publish: topic => topics.push(topic) };
    publisher.update(device, 'temperature', 20);
    publisher.update(device, 'target_temperature', 21);
    publisher.rename(device, segment);
    assert.deepEqual(topics, [`sensors/${segment}/temperature`, `sensors/${segment}/target_temperature`]);
    assert.ok(topics.every(topic => Buffer.byteLength(topic) <= 127));
    assert.equal(device.getName(), name);
  }
});

test('pairing in English and Dutch produces the same Heisha Panel topics', async t => {
  const fs = require('node:fs');
  const vm = require('node:vm');
  const manifest = require('../app.json');
  assert.equal(manifest.id, 'app.derksen.heisha-panel');
  assert.equal(require('../package.json').name, manifest.id);
  const driverId = manifest.drivers[0].id;
  assert.equal(driverId, 'heisha-panel');
  assert.equal(manifest.flow.triggers[0].args[0].filter, 'driver_id=' + driverId);
  const context = {
    module: { exports: {} },
    require: id => id === 'homey' ? { Driver: class {} } : require(id),
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../drivers/' + driverId + '/driver'), 'utf8'), context);
  for (const language of ['en', 'nl']) {
    const driver = new context.module.exports();
    const locale = require('../locales/' + language + '.json');
    driver.homey = { __: key => key.split('.').reduce((value, part) => value[part], locale) };
    const [paired] = await driver.onPairListDevices();
    assert.equal(paired.name, 'Heisha Panel');
    const device = { getName: () => paired.name };
    const publisher = new TemperaturePublisher();
    t.after(() => publisher.cancelTimers());
    publisher.register(device, 20);
    const messages = [];
    publisher.client = {
      connected: true,
      publish: (topic, value, options) => messages.push([topic, value, options.retain]),
    };
    publisher.update(device, 'temperature', 19);
    publisher.update(device, 'target_temperature', 21);
    assert.deepEqual(messages, [
      ['sensors/heisha_panel/temperature', '19', true],
      ['sensors/heisha_panel/target_temperature', '21', true],
    ]);
  }
});

test('stable MQTT topics refresh independently after five minutes and stop when unavailable', async t => {
  const { EventEmitter } = require('node:events');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const tick = ms => t.mock.timers.tick(ms);
  const sent = [];
  const client = Object.assign(new EventEmitter(), {
    connected: true,
    subscribe(topics, options, done) { done(null, []); },
    unsubscribe() {},
    publish(topic, payload, options) {
      assert.equal(options.retain, true);
      sent.push([topic, payload]);
    },
    end() {},
  });
  const publisher = new TemperaturePublisher(() => client);
  const device = {
    getName: () => 'Room',
    enqueue: task => task(),
    setCapabilityValue: async () => {},
    logAction() {},
  };
  const room = 'sensors/room/temperature';
  const target = 'sensors/room/target_temperature';
  publisher.register(device, 20);
  publisher.update(device, 'temperature', 18);
  publisher.configure({ url: 'mqtt://localhost' });
  client.emit('connect');
  client.emit('message', target, Buffer.from('20'), { retain: true });
  assert.deepEqual(sent.splice(0), [[room, '18']]);
  tick(120000);
  publisher.update(device, 'temperature', 19);
  assert.deepEqual(sent.splice(0), [[room, '19']]);
  tick(179999);
  publisher.update(device, 'temperature', 19);
  assert.deepEqual(sent, []);
  tick(1);
  assert.deepEqual(sent.splice(0), [[target, '20']]);
  tick(120000);
  assert.deepEqual(sent.splice(0), [[room, '19']]);
  publisher.update(device, 'temperature', null);
  client.emit('message', target, Buffer.from('21.5'), { retain: false });
  await Promise.resolve();
  assert.deepEqual(sent.splice(0), [[room, '']]);
  tick(300000);
  assert.deepEqual(sent.splice(0), [[target, '21.5']]);
  tick(300000);
  assert.deepEqual(sent.splice(0), [[target, '21.5']]);
  client.connected = false;
  client.emit('close');
  tick(300000);
  client.connected = true;
  client.emit('connect');
  assert.deepEqual(sent.splice(0), [[room, '']]);
  tick(1999);
  assert.deepEqual(sent, []);
  tick(1);
  assert.deepEqual(sent.splice(0), [[target, '21.5']]);
  publisher.rename(device, 'Office');
  sent.length = 0;
  tick(300000);
  assert.deepEqual(sent.splice(0), [['sensors/office/target_temperature', '21.5']]);
  publisher.remove(device);
  sent.length = 0;
  tick(300000);
  assert.deepEqual(sent, []);
  publisher.close();
});
