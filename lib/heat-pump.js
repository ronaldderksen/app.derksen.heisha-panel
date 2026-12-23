'use strict';

// HeishaMon publishes separate input/output pairs for heating, cooling and DHW.
const inputs = new Map([
  ['main/Heatpump_State', 1],
  ['main/Operating_Mode_State', 8],
  ['main/ThreeWay_Valve_State', 1],
  ['main/Defrosting_State', 1],
]);
for (const mode of ['Heat', 'Cool', 'DHW']) {
  for (const kind of ['Consumption', 'Production']) {
    const name = mode + '_Power_' + kind;
    inputs.set('main/' + name, 60000);
    inputs.set('extra/' + name + '_Extra', 60000);
  }
}

class HeatPump {
  constructor() {
    this.extra = false;
    this.modeChanged = null;
  }

  topics(prefix) {
    return Array.from(inputs.keys(), name => prefix + '/' + name);
  }

  receive(readings, name, text, now) {
    const max = inputs.get(name);
    if (!max) return false;
    if (name.startsWith('extra/')) this.extra = true;
    const value = Number(text);
    const previous = readings.get(name);
    if (!/^\d+(?:\.\d+)?$/.test(text) || value > max || (max < 60000 && !Number.isInteger(value))) {
      readings.delete(name);
    } else {
      if ((name === 'main/Operating_Mode_State' || name === 'main/ThreeWay_Valve_State')
        && previous && previous.value !== value) this.modeChanged = now;
      readings.set(name, { value, time: now });
    }
    return true;
  }

  values(readings) {
    const get = name => readings.get(name)?.value;
    const mode = get('main/Operating_Mode_State');
    const valve = get('main/ThreeWay_Valve_State');
    const enabled = get('main/Heatpump_State');
    const defrost = get('main/Defrosting_State');
    const hz = get('measure_compressor_frequency');
    const running = hz == null ? null : hz > 0;
    const cooling = [1, 5, 7, 8].includes(mode);
    let circuit = null;
    if (mode != null && valve != null && !(mode === 3 && valve === 0)) {
      circuit = valve === 1 ? 'DHW' : cooling ? 'Cool' : 'Heat';
    }
    const power = kind => {
      if (!circuit) return null;
      const key = circuit + '_Power_' + kind;
      const reading = readings.get(this.extra ? 'extra/' + key + '_Extra' : 'main/' + key);
      // One HeishaMon burst may deliver power just before a mode or valve change.
      if (!reading || (this.modeChanged != null && reading.time < this.modeChanged - 2000)) return null;
      return reading.value;
    };
    const input = power('Consumption');
    const output = power('Production');
    const ratio = enabled === 1 && running && defrost === 0 && input > 0 && output > 0 ? output / input : null;
    let activity = null;
    if (enabled === 0) activity = 'off';
    else if (enabled === 1 && defrost === 1) activity = 'defrost';
    else if (enabled === 1 && defrost === 0 && running === false) activity = 'idle';
    else if (enabled === 1 && defrost === 0 && running && circuit) activity = circuit.toLowerCase();
    return {
      measure_power: input,
      measure_thermal_power: output,
      measure_cop: ratio > 0 && ratio <= 20 ? Math.round(ratio * 100) / 100 : null,
      alarm_running: running,
      'alarm_running.defrost': defrost == null ? null : defrost === 1,
      three_way_valve: valve == null ? null : valve === 1 ? 'dhw' : 'space',
      heat_pump_activity: activity,
    };
  }
}

module.exports = { HeatPump };
