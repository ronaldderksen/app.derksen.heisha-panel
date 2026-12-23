# Heisha Panel for Homey

This app is a Homey frontend for the [Heisha Panel touchscreen](https://heishapanel.net/). It shares room readings and targets over MQTT and
displays readings from Panasonic heat pumps through HeishaMon.

This is a separate Homey app (app.derksen.heisha-panel). Add devices again,
configure the broker and optional sharing Flows, and update any Flows that used the
previous app. Settings and devices are not imported.

Add a Heisha Panel device in Homey. Set the target temperature between
5 and 35 °C, in steps of 0.5 °C. The initial temperature is 20 °C.
The selected temperature is preserved across app restarts.

The thermostat and its Room temperature reading use the active temperature
published by the master panel. Allow MQTT read access to
`heisha_panel/<prefix>/room_temperature` (default prefix `panasonic_heat_pump`).
All Homey thermostats share this reading. Empty or invalid messages and
broker disconnection clear it. The panel publishes on change and takeover,
so the last retained value may be old if the panel goes offline.

For local development, run `npm ci`, `npm test` and `homey app install` with the Homey CLI.
See [release notes for maintainers](STORE.md) for validation and manual tests.

## Share a Homey sensor (optional)

When a sensor's temperature changes, use the Heisha Panel action
**Share a temperature with the panel** and insert the numeric temperature
tag in °C (−50 to 60). Run it once to send the initial value.
Select the matching `sensors/<device>/temperature` topic on the touchscreen
to use it for the thermostat. Each device has its own sharing topic.

Homey keeps the last value across restarts without a time limit. If a
sensor stops reporting, its last reading remains active. Use **Stop sharing
the temperature** to clear it and disable the sending Flow to keep it
stopped. If disconnected, the clear is sent on reconnect.
Earlier sensor selections are removed during upgrade. Recreate sharing with
a Flow if needed.

Only the target temperature can be controlled. The app does not send commands
to heating devices. The room temperature is displayed as a measurement.

## MQTT

Open Homey → More → Apps → Heisha Panel → Configure App. Select MQTT or MQTTS (TLS) from the Protocol menu.
Enter the host and optional port, for example 192.168.1.10:1883 or
broker.example:8883. Username and password are optional.
Press Save all settings. Refresh status updates the connection status.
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
The latest shared value is restored on reconnection.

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
    Heatpump_State     Power state
    Operating_Mode_State    Operating mode
    ThreeWay_Valve_State    Space or hot water
    Defrosting_State   Defrost cycle
    Error              Heat pump fault code

Homey calculates ΔT in kelvin as supply minus return. Invalid readings,
connection loss and an Offline message clear affected values. The app checks
for readings older than six minutes every 30 seconds. Age is measured from
receipt, including for retained messages. No heat pump commands are sent.

## Connection and fault alarms

Allow read access to `heisha_panel/<prefix>/presence`. At least one panel
must send a live presence message every seven seconds. All thermostats
use the same panel status. A timeout clears the room reading. HeishaMon
has its own status from `<prefix>/LWT` (Online or Offline). Losing the
broker connection activates both connection alarms. You can still change
the target while disconnected.

A valid H or F code appears on the thermostat as a warning and activates
the heat pump alarm. The alarm survives connection loss. A live
`No error` message clears it. For push notifications, create a Homey Flow
using “A new heat pump fault occurred” and insert the Fault code tag into
the notification. Repeated codes and retained replays do not trigger this
card. Additional cards cover HeishaMon connection changes and defrost cycles.

## Power and activity

Allow read access under the HeishaMon prefix to the six combinations of
`main/{Heat,Cool,DHW}_Power_{Consumption,Production}` and the matching
`extra/{Heat,Cool,DHW}_Power_{Consumption,Production}_Extra` topics.
The app follows the panel's mode and valve selection. Once extra power
data arrives it uses that source exclusively. COP is thermal output
divided by electrical input. It stays blank while idle, defrosting, or
when readings are missing or implausible.

Every thermostat mirrors the same pump. Homey Energy excludes new devices
by default to prevent double counting. To include the pump once, disable
“Exclude from Energy” for one thermostat only, provided no other device
already accounts for the pump. Only electrical input counts toward usage.
