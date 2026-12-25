# <img src="https://matterbridge.io/assets/matterbridge.svg" alt="Matterbridge Logo" width="64px" height="64px">&nbsp;&nbsp;&nbsp;Matterbridge Thermo Controller changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Breaking changes

- Require Matterbridge 3.11.0 or newer.
- Require Node.js 22.13.0 or newer (supported majors: 22, 24 and 26); Node.js 20 is no longer supported.

### Changed

- Update dependencies and development tooling to the versions used by the plugin template.
- Migrate the tests from `matterbridge/vitest-utils` to `matterbridge/test-utils/vitest`.
- Include the node id and endpoint number of the remote Thermostat in the log messages.

### Fixed

- Subscribe to every bound remote Thermostat: with several bindings, only the first Thermostat was subscribed.

## [0.1.0] - 2026-07-23

### Added

- Initial version, bootstrapped from [matterbridge-plugin-template](https://github.com/Luligu/matterbridge-plugin-template).
- Registers a `ThermostatController` (`0x030a`) endpoint exposing the `Thermostat` cluster as a client.
- Once bound (via the Matter Binding cluster) to a remote Thermostat, subscribes to and logs `ThermostatRunningState` changes.
