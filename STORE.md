# Heisha Panel release checklist

## Suggested reviewer note

Heisha Panel is a Homey frontend for the [Heisha Panel touchscreen](https://heishapanel.net/). It lets a user choose an existing Homey room sensor for each panel and change the room target from either screen. Each panel has its own MQTT topics. The app can share temperatures and targets without a HeishaMon gateway or another Homey app.

The separate [Panasonic Aquarea via HeishaMon integration](https://homey.app/nl-nl/app/nl.alexredwood.aquarea-heishamon/test/) focuses on heat pump control. Our frontend implements the panel's sensor and target topic conventions. HeishaMon readings are optional and read-only. This app publishes room measurements and targets to the configured MQTT broker. It sends no direct heat pump commands.

The `homey:manager:api` permission enables the room sensor picker and live sensor updates. Opening settings lists devices and zones so the user can filter eligible external temperature sensors. The app subscribes to the selected sensor's `measure_temperature` capability and checks it every 30 seconds. A Flow would require the user to maintain a separate automation for each sensor and would not provide sensor discovery or availability checks. The app does not write to other Homey devices, Flows or system settings.

## Before submission

- Run `npm ci`, `npm test` and `homey app validate --level publish` from the repository root.
- Check both store texts, the support address and the generated product illustrations against the physical panel. The design references are the [dashboard](https://heishapanel.net/img/home.webp?c=2) and [S3 hardware](https://heishapanel.net/img/waveshare-s3.webp).
- Review the [store guidelines](https://apps.developer.homey.app/app-store/guidelines) and [permission rules](https://apps.developer.homey.app/the-basics/app/permissions). Include any relevant collaboration history with the other developer only if it actually occurred.
- Verify the developer account and app ID `app.derksen.heisha-panel`. Only add a source link once a repository for this Homey frontend is available.

## Test on Homey Pro

- [ ] Pair two panels with unique names in a clean installation. Check the settings and device screens in English and Dutch.
- [ ] Connect to the same broker as the panel. Check MQTT and MQTTS, authentication, saved credentials and the effect of changing the host.
- [ ] Select sensors in different zones. Confirm that each panel receives only its own room temperature. Disconnect a sensor and verify that its retained reading clears.
- [ ] Change the target on Homey and on the touchscreen. Check both displays, retained values and one Flow execution per change. Check for duplicate target triggers.
- [ ] Restart the app and broker. Check that the selected sensors return and that a change made in Homey while offline survives reconnection.
- [ ] Test without HeishaMon, then connect it. Check readings and verify they clear after an offline message. Confirm that no heat pump commands are published.

## Upload

Use `homey app publish` only when ready to upload a draft. In [My Apps](https://tools.developer.homey.app/), add the reviewer note and follow the [certification process](https://apps.developer.homey.app/app-store/publishing). For a test release, disable automatic publication after approval.
