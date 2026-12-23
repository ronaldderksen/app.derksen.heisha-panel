# Heisha Panel release checklist

## Suggested reviewer note

Heisha Panel is a Homey frontend for the [Heisha Panel touchscreen](https://heishapanel.net/). It lets a user share a temperature tag via Flow for each panel and change the room target from either screen. Each panel has its own MQTT topics. The app can share temperatures and targets without a HeishaMon gateway or another Homey app.

The separate [Panasonic Aquarea via HeishaMon integration](https://homey.app/nl-nl/app/nl.alexredwood.aquarea-heishamon/test/) focuses on heat pump control. Our frontend implements the panel's sensor and target topic conventions. HeishaMon readings are optional and read-only. This app publishes room measurements and targets to the configured MQTT broker. It sends no direct heat pump commands.

Temperature sharing uses device Flow actions. Users choose the numeric tag in Homey and can stop sharing with another action. No Homey Web API permissions are requested.

## Test release

1. Check the version and changelog, then run the checks below. Keep the existing app ID.
2. Run `homey app publish` to upload a draft. In [My Apps](https://tools.developer.homey.app/apps), verify the images, translations, permissions and release notes.
3. Release to **Test** and share the test URL with the intended testers. Leave certification and public release for a later decision.

## Before submission

- Run `npm ci`, `npm test` and `homey app validate --level publish` from the repository root.
- Check both store texts, the support address and the generated product illustrations against the physical panel. The design references are the [dashboard](https://heishapanel.net/img/home.webp?c=2) and [S3 hardware](https://heishapanel.net/img/waveshare-s3.webp).
- Review the [store guidelines](https://apps.developer.homey.app/app-store/guidelines) and [permission rules](https://apps.developer.homey.app/the-basics/app/permissions). Include any relevant collaboration history with the other developer only if it actually occurred.
- Verify the developer account and app ID `app.derksen.heisha-panel`. Only add a source link once a repository for this Homey frontend is available.

## Test on Homey Pro

- [ ] Pair two panels with unique names in a clean installation. Check the settings and device screens in English and Dutch.
- [ ] Connect to the same broker as the panel. Check MQTT and MQTTS, authentication, saved credentials and the effect of changing the host.
- [ ] Share distinct temperature tags using Flow actions on each panel. Check the topics, the stop action and a stable value for more than an hour. Verify that every thermostat displays the master panel’s room temperature.
- [ ] Change the target on Homey and on the touchscreen. Check both displays, retained values and one Flow execution per change. Check for duplicate target triggers.
- [ ] Restart the app and broker. Check that the latest shared temperatures return without another Flow update and that a change made in Homey while offline survives reconnection.
- [ ] Test without HeishaMon, then connect it. Check readings and verify they clear after an offline message. Confirm that no heat pump commands are published.

## Certification

After testing, add the reviewer note and follow the [certification process](https://apps.developer.homey.app/app-store/publishing).

## Monitoring checks

- [ ] Verify separate panel and HeishaMon alarms, MQTT loss and recovery on Homey.
- [ ] On a test broker, replay a fault, change the code, then clear it. Check the warning, Flow tag and repeated-message suppression.
- [ ] Verify compressor, valve, activity, defrost cards, electrical and thermal power, and COP against the panel. Keep only one source of pump consumption in Homey Energy.
