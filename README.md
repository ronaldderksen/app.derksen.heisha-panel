# Heisha Panel for Homey

This app is a Homey frontend for the [Heisha Panel touchscreen](https://heishapanel.net/). It shares room readings and targets over MQTT and
displays readings from Panasonic heat pumps through HeishaMon.

This is a separate Homey app (app.derksen.heisha-panel). Add devices again,
configure the broker and room sensors, and update any Flows that used the
previous app. Settings and devices are not imported.

Add a Heisha Panel device in Homey. Set the target temperature between
5 and 35 °C, in steps of 0.5 °C. The initial temperature is 20 °C.
The selected temperature is preserved across app restarts.

The app stores a target temperature and can display a selected sensor’s room temperature.

For local development, run `npm ci`, `npm test` and `homey app install` with the Homey CLI.
See [release notes for maintainers](STORE.md) for validation and manual tests.

## Room temperature sensor

Open Homey → More → Apps → Heisha Panel → Configure App.
Choose your panel, filter by Sensor zone, select its room temperature
sensor, then press Save all settings. All zones shows every sensor; a zone filter shows only
sensors assigned directly to that zone. The selected sensor is displayed
on the normal device screen under Room temperature sensor.

The panel shows the sensor's measured temperature alongside the target
temperature. Updates are received live and checked again every 30 seconds.
These checks preserve the live subscription to an unchanged sensor.
Select No sensor to disconnect it. Missing, unavailable or invalid readings
are cleared and shown with a warning instead of displaying a false zero.


Only the target temperature can be controlled. The app does not send commands
to heating devices. The room temperature is displayed as a measurement.

## MQTT

In Configure App, select MQTT or MQTTS (TLS) from the Protocol menu.
Enter the host and optional port, for example 192.168.1.10:1883 or
broker.example:8883. Username and password are optional.
Press Save all settings. Refresh devices updates the connection status.
The broker address is required. Enter the password again when
changing the protocol, broker address or username.

The app converts Homey device names to lowercase MQTT topic segments.
It strips accents, replaces spaces and special characters with underscores,
and keeps digits, dots and hyphens. The longest topic is limited to 127 bytes.
Choose names that remain unique after conversion. A device named Heisha Panel
publishes retained values in °C without a unit suffix on these topics:

    sensors/heisha_panel/target_temperature    21.5
    sensors/heisha_panel/temperature           20.2

Select the matching temperature topic on your touchscreen. Give each Homey
device a unique name before connecting to MQTT. For example, Living Room
uses sensors/living_room/temperature and sensors/living_room/target_temperature.

Homey also listens on the full target_temperature topic for each panel.
A valid incoming target (5–35 °C, up to one decimal place) updates Homey
without being published back. On connection the app restores the retained
target, unless the user changed it in Homey while disconnected. If no valid
target arrives within two seconds of subscription, Homey publishes its own.
The broker account needs read and write access to the target topic.
Homey publishes changes immediately. While connected, it republishes each
valid room temperature and target at least every five minutes, even when
unchanged. This keeps both topics visible in the panel's selection lists.
Room measurements are published again on connection.
If the room sensor is removed or unavailable, the app clears its retained
reading.

## HeishaMon readings

All panels display readings from one heat pump on the configured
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
