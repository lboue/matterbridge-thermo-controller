/**
 * @file src/module.ts
 * @description This file contains the matterbridge-thermo-controller plugin.
 * @author https://github.com/lboue
 * @created 2026-07-23
 * @version 0.1.0
 * @license Apache-2.0
 *
 * Copyright 2026, 2027, 2028 Ludovic Boué.
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  type BasePlatformConfig,
  MatterbridgeBindingServer,
  MatterbridgeDynamicPlatform,
  MatterbridgeEndpoint,
  type PlatformMatterbridge,
  thermostatController,
} from 'matterbridge';
import type { AnsiLogger, LogLevel } from 'matterbridge/logger';
import type { BindingResolution } from 'matterbridge/matter/behaviors';
import { ThermostatClient } from 'matterbridge/matter/behaviors';
import { Thermostat } from 'matterbridge/matter/clusters';
import { debugStringify } from 'node-ansi-logger';

// This allows to have type checking and autocompletion for the instance config.
export type ThermoControllerPlatformConfig = BasePlatformConfig & {
  unregisterOnShutdown: boolean;
};

/**
 * This is the standard interface for Matterbridge plugins.
 * Each plugin should export a default function that follows this signature.
 *
 * @param {PlatformMatterbridge} matterbridge - An instance of MatterBridge.
 * @param {AnsiLogger} log - An instance of AnsiLogger. This is used for logging messages in a format that can be displayed with ANSI color codes and in the frontend.
 * @param {ThermoControllerPlatformConfig} config - The platform configuration.
 * @returns {ThermoControllerPlatform} - An instance of the MatterbridgeDynamicPlatform class. This is the main interface for interacting with the Matterbridge system.
 */
export default function initializePlugin(matterbridge: PlatformMatterbridge, log: AnsiLogger, config: ThermoControllerPlatformConfig): ThermoControllerPlatform {
  return new ThermoControllerPlatform(matterbridge, log, config);
}

// Here we define the ThermoControllerPlatform class, which extends the MatterbridgeDynamicPlatform.
export class ThermoControllerPlatform extends MatterbridgeDynamicPlatform {
  constructor(matterbridge: PlatformMatterbridge, log: AnsiLogger, config: ThermoControllerPlatformConfig) {
    // Always call super(matterbridge, log, config)
    super(matterbridge, log, config);

    // Verify that Matterbridge is the correct version
    if (typeof this.verifyMatterbridgeVersion !== 'function' || !this.verifyMatterbridgeVersion('3.11.0')) {
      throw new Error(
        `This plugin requires Matterbridge version >= "3.11.0". Please update Matterbridge from ${this.matterbridge.matterbridgeVersion} to the latest version in the frontend.`,
      );
    }

    this.log.info('Initializing Platform...');
  }

  override async onStart(reason?: string): Promise<void> {
    this.log.info(`onStart called with reason: ${reason ?? 'none'}`);

    // Wait for the platform to fully load the select if you use them.
    await this.ready;

    // Clean the selectDevice and selectEntity maps, if you want to reset the select.
    await this.clearSelect();

    await this.createThermostatController();
  }

  override async onConfigure(): Promise<void> {
    // Always call super.onConfigure()
    await super.onConfigure();

    this.log.info('onConfigure called');
  }

  // oxlint-disable-next-line typescript/require-await
  override async onChangeLoggerLevel(logLevel: LogLevel): Promise<void> {
    this.log.info(`onChangeLoggerLevel called with: ${logLevel}`);
  }

  override async onShutdown(reason?: string): Promise<void> {
    // Always call super.onShutdown(reason)
    await super.onShutdown(reason);

    this.log.info(`onShutdown called with reason: ${reason ?? 'none'}`);
    if (this.config.unregisterOnShutdown) await this.unregisterAllDevices();
  }

  /**
   * Creates a ThermostatController endpoint. The Thermostat cluster is added as a client cluster only:
   * this endpoint does not expose its own thermostat, it controls a remote one.
   *
   * Once the fabric admin (e.g. Home Assistant) writes a Binding cluster entry pointing this endpoint at a
   * remote Thermostat, MatterbridgeBindingServer enables auto-subscribe on the peer node. From then on the
   * bound endpoint mirrors the remote Thermostat cluster state locally, so we just listen to its
   * thermostatRunningState$Changed, localTemperature$Changed and occupiedHeatingSetpoint$Changed events,
   * no manual read/subscribe interaction is needed.
   */
  private async createThermostatController(): Promise<void> {
    const controller = new MatterbridgeEndpoint(thermostatController, { id: 'thermoController1' })
      .createDefaultBridgedDeviceBasicInformationClusterServer(
        'Thermostat Controller',
        'THERMOCTRL-001',
        this.matterbridge.aggregatorVendorId,
        'Matterbridge',
        'Matterbridge Thermostat Controller',
      )
      .addRequiredClusters(); // Adds the Thermostat client cluster (via MatterbridgeBindingServer) required by the ThermostatController device type.

    this.setSelectDevice('THERMOCTRL-001', 'Thermostat Controller');

    if (this.validateDevice(['Thermostat Controller', 'THERMOCTRL-001'])) {
      await this.registerDevice(controller);
    }

    // The established listener is attached after registration: MatterbridgeBindingServer only
    // starts reacting to bindings once the endpoint is actually constructed (added to the aggregator).
    controller.eventsOf(MatterbridgeBindingServer).established.on((resolution: BindingResolution) => {
      // Only client-kind resolutions point at a remote node; server-kind is a same-node binding.
      if (resolution.kind !== 'client' || resolution.entry.cluster !== Thermostat.id) return;

      // Use the endpoint of this resolution: MatterbridgeBindingServer.getEndpoint() always returns the
      // first bound Thermostat, so any further one would never be subscribed.
      const remoteThermostat = resolution.endpoint;

      // Endpoint numbers are only unique within a node: include the node id to tell several thermostats apart.
      const remoteName = `Remote Thermostat (node ${resolution.entry.node}, endpoint ${resolution.entry.endpoint})`;

      this.log.notice(`${remoteName} bound`);

      // Optional attributes (e.g. OccupiedHeatingSetpoint on a cool-only thermostat) have no
      // $Changed event on remote clusters that do not support them: guard each listener.
      const remoteThermostatEvents = remoteThermostat.eventsOf(ThermostatClient);

      remoteThermostatEvents.thermostatRunningState$Changed?.on((newValue, oldValue) => {
        this.log.notice(`${remoteName} ThermostatRunningState changed from ${debugStringify(oldValue)} to ${debugStringify(newValue)}`);
      });

      remoteThermostatEvents.localTemperature$Changed?.on((newValue, oldValue) => {
        this.log.notice(`${remoteName} LocalTemperature changed from ${debugStringify(oldValue)} to ${debugStringify(newValue)}`);
      });

      remoteThermostatEvents.occupiedHeatingSetpoint$Changed?.on((newValue, oldValue) => {
        this.log.notice(`${remoteName} OccupiedHeatingSetpoint changed from ${debugStringify(oldValue)} to ${debugStringify(newValue)}`);
      });
    });
  }
}
