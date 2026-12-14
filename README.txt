Aquarea Panel

Add a Heat pump heating element device in Homey. Set the target temperature between
5 and 35 °C, in steps of 0.5 °C. The initial temperature is 20 °C.
The selected temperature is preserved across app restarts.

The app stores a target temperature and can display a selected sensor’s room temperature.

Install on Homey:
  homey app install

Room temperature sensor

Open Homey → More → Apps → Aquarea Panel → Configure App.
Choose your heating element, filter by Sensor zone, select its room temperature
sensor, then press Save all settings. All zones shows every sensor; a zone filter shows only
sensors assigned directly to that zone. The selected sensor is displayed
on the normal device screen under Room temperature sensor.

The heating element shows the sensor's measured temperature alongside the target
temperature. Updates are received live and checked again every 30 seconds.
These checks preserve the live subscription to an unchanged sensor.
Select No sensor to disconnect it. Missing, unavailable or invalid readings
are cleared and shown with a warning instead of displaying a false zero.


Only the target temperature can be controlled. The app does not send commands
to heating devices. The room temperature is displayed as a measurement.

MQTT

In Configure App, select MQTT or MQTTS (TLS) from the Protocol menu.
Enter the host and optional port, for example 192.168.1.10:1883 or
broker.example:8883. Username and password are optional.
Press Save all settings. Refresh devices updates the connection status.
The broker address is required. Enter the password again when
changing the protocol, broker address or username.

Give each panel a unique Homey device name. The app replaces /, + and # in
names with underscores. A panel named Living room publishes these retained
values as numbers in °C without a unit suffix:

  sensors/Living room/target_temperature    21.5
  sensors/Living room/temperature           20.2

The app publishes changes and sends the latest values again on connection.
If the room sensor is removed or unavailable, the app clears its retained
reading.

HeishaMon readings

All heating elements display readings from one heat pump on the configured
MQTT broker. Set the HeishaMon topic prefix in Configure App if it differs
from panasonic_heat_pump. The broker account needs read access to the LWT
topic under that prefix and the following topics under its main/ branch.

  Main_Outlet_Temp   Supply temperature (°C)
  Main_Inlet_Temp    Return temperature (°C)
  Outside_Temp       Outdoor temperature (°C)
  DHW_Temp           Hot water tank temperature (°C)
  Pump_Flow          Water flow (L/min)
  Water_Pressure     Water pressure (bar)
  Compressor_Freq    Compressor frequency (Hz)

Homey calculates ΔT in kelvin as supply minus return. Invalid readings,
connection loss and an Offline message clear affected values. The app checks
for readings older than six minutes every 30 seconds. Age is measured from
receipt, including for retained messages. No heat pump commands are sent.
