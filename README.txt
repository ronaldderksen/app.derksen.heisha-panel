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
measurement. The selection is stored across app restarts; it only changes the displayed outdoor temperature.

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


Only the target temperature can be controlled. The app does not send commands
to heating devices. Room and outdoor temperatures are displayed as measurements.
