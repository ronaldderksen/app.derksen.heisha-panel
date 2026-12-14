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

test('both temperature topics fit the ESP32 topic rules without renaming the device', () => {
  for (const [name, segment] of [
    ['Aquarea Panel', 'aquarea_panel'],
    ['  Étage  1 / Café + # ', 'etage_1_cafe'],
    ['Panel-2.1', 'panel-2.1'],
    ['🌡️', 'panel'],
    ['A'.repeat(250), 'a'.repeat(100)],
  ]) {
    const publisher = new TemperaturePublisher();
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
