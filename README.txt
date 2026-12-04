Virtual Thermostat

Add a Virtual thermostat device in Homey. Set the target temperature between
5 and 35 °C, in steps of 0.5 °C. The initial temperature is 20 °C.
The selected temperature is preserved across app restarts.

The app stores a target temperature and can display a selected sensor’s room temperature.

Install on Homey:
  homey app install

Global outdoor temperature sensor

At the top of Configure App, choose a zone and an outdoor temperature sensor,
then press Save all settings. This setting is shared by the whole app and
is independent of the selected virtual thermostat. The same floating Save all
settings button saves the outdoor sensor and selected thermostat together.
The outdoor sensor is also available before
adding a thermostat. No sensor clears the selection.
The list includes temperature sub-capabilities such as a heat pump's outdoor
measurement. The selection is stored across app restarts; it does not change
the heating regulation.

Thermostat on/off

Use the thermostat's own on/off switch to pause or resume automatic control.
Switching on or off sends no commands to heating devices. While off, Quick heat
and Slow heat leave all outputs untouched, including when settings or sensor
readings change. Heating devices keep their existing states.
Room temperature can still be displayed while the thermostat is off.
After switching on, control resumes at the next temperature update, periodic
refresh or target change; switching on does not immediately control outputs.
New and existing thermostats start enabled unless an off state was saved.
The on/off state is preserved across app restarts.
The heating behaviour described below applies only while the thermostat is on.

Room temperature sensor

Open Homey → More → Apps → Virtual Thermostat → Configure App.
Choose your virtual thermostat, filter by Sensor zone, select its room temperature
sensor, then press Save. All zones shows every sensor; a zone filter shows only
sensors assigned directly to that zone. The selected sensor is displayed
on the normal device screen under Room temperature sensor.

The thermostat shows the sensor's measured temperature alongside the target
temperature. Updates are received live and checked again every 30 seconds.
These checks preserve the live subscription to an unchanged sensor.
Select No sensor to disconnect it. Missing, unavailable or invalid readings
are cleared and shown with a warning instead of displaying a false zero.
Existing thermostats gain the measured temperature capability automatically.

Quick heat

Choose a zone and an on/off device. Lights and sockets configured as lights
are excluded. The zone filter applies only to devices directly in that zone.
Set an On offset and Off offset relative to the thermostat target temperature.
Negative offsets mean below the target; positive offsets mean above it.
The On offset must be lower than the Off offset.

Defaults for a target of 20 °C:
  On offset -1 °C: switch on below 19 °C.
  Off offset -0.2 °C: switch off above 19.8 °C.
At the thresholds and between them, the current output state is retained.
Changes to the room temperature or target temperature update Quick heat.
Without a valid room temperature, Quick heat is switched off. Failed output
writes produce a warning and are retried during the next temperature refresh.
Changing or removing the Quick heat device leaves the previous output untouched.
Choose No device to disable Quick heat.

Slow heat

Choose a zone and a different heating device. Devices with writable on/off
or temperature controls are available, including devices without a main on/off
switch. Lights are excluded.

Under Device controls, choose:
  On/off control: Disable on/off, or one of the device's writable on/off controls
  (for example Power, Heating zone or Tank).
  Temperature control: Do not control temperature, or a writable temperature
  curve offset in K with a range below and above zero. The units and allowed
  range are displayed. Absolute temperature setpoints are excluded.

Both controls default to disabled. Changing the heating device resets these
choices so a control from the previous device is not applied accidentally.
Set the Control range on one row using offsets relative to the target.
The default lower offset is -0.2 °C and upper offset is +0.2 °C.
At a target of 20 °C, the selected on/off control switches on below 19.8 °C
and off above 20.2 °C. At and between the limits, its state is retained.
Changes to the room temperature or target temperature recalculate Slow heat.
Disable on/off leaves the switch untouched. Without a valid room temperature,
the selected output is switched off during normal operation. Replacing or
disabling an on/off control leaves the previous output untouched.

Save stores all choices and the range per thermostat.

Slow heat learning

Selecting a temperature control applies a stored K correction for each target
from 5 to 35 °C, in steps of 0.5 °C. All corrections start at 0 for new and
existing thermostats without learning data. Learned values survive app restarts
and updates. They stay between -5 and +5 K; higher targets always have equal
or higher corrections. The chosen control must support the correction's range
and steps; unsupported values produce a warning instead of an invalid command.

Learning requires both a selected on/off control and a K-offset control.
It runs only from one hour after sunset until one hour before sunrise,
calculated locally from Homey's location. The app needs the geolocation
permission. Without a valid location or sunrise/sunset, corrections are still
applied but learning pauses.

Quick heat must also have been observed continuously off for at least one
hour before either learning rule may run. Both its actual switch state and
successful thermostat commands are checked, including within Quick heat's
control band. Any Quick heat activity resets the waiting hour and the
two-hour no-rise measurement. That two-hour measurement starts only after
the waiting hour has passed. Without a selected Quick heat device there is
no waiting hour. On startup, after replacing Quick heat, pausing the
thermostat, an unknown/unavailable Quick heat state, or an observation gap
over 90 seconds, a new full hour of observed off time is required. Existing
stored Slow heat corrections continue to apply during this waiting period.

When the thermostat actually switches Slow heat off above the upper limit,
the correction for that target drops by 1 K, at most once per switch-off.
Corrections at lower targets are lowered only if needed to preserve order.
When Slow heat stays on below the lower limit for two continuous hours without
any measured temperature rise, the correction rises by 1 K. Corrections at
higher targets are raised only if needed to preserve order. Then a new
two-hour period starts. At the -5/+5 limits no further change is made.

A stable temperature within the control band is the intended result, even
for five hours or longer: it never causes an increase. Reaching the band,
any measured rise, a target or configuration change, an output failure,
pausing, restarting, missing readings or a gap of more than 90 seconds between
observations restarts the two-hour measurement. The full period must fit
inside one night's learning window.

Every startup logs one line per target with its stored correction. Every
changed correction, including changes to preserve order, is logged separately
with the previous value, new value and reason.

Save only stores the room sensor, both heating choices and the offsets.
It does not switch old or new outputs, change measured values or start a
calculation. The next normal sensor update, periodic refresh (up to 30 seconds)
or target change uses the saved settings while the thermostat is on.
When selecting a different room sensor, control waits for a reading from that
sensor before using the new configuration. A permission error on the previous
output cannot block saving another control.
All selections are stored per virtual thermostat and survive app restarts.

Console activity log

The thermostat logs each action on one line in the homey app run console:
startup and shutdown, thermostat on/off, target changes, saved settings,
sensor subscriptions, changed room readings, warnings and heating commands.
Heating commands include the device name, capability, on/off value and reason
(room temperature, target and switching range). Successful commands are logged
after the write completes. Failed actions log a short error instead of a dump.
Unchanged measurements and outputs do not produce repeated action messages.
The previous full device dump on selection has been removed.
Action lines use the format:
  2026-12-03T08:26:24.160Z [Thermostat name] Action description
They are written directly to stdout, without the Homey device logger prefixes.
Errors use stderr and include ERROR: after the thermostat name.
