/**
 * @file vitest/module.test.ts
 * @description This file contains the tests for the matterbridge-thermo-controller plugin.
 * @author https://github.com/lboue
 */

/**
 * WARNING!!!
 * The tests in this unit are supposed to run sequentially because they depend on the Matterbridge/Matter state.
 * Is not possible for timing reasons to create and destroy a Matter node each test to keep isolation.
 */

import { MatterbridgeBindingServer, thermostatController } from 'matterbridge';
import { LogLevel } from 'matterbridge/logger';
import { EndpointNumber, FabricIndex, NodeId } from 'matterbridge/matter';
import type { BindingResolution } from 'matterbridge/matter/behaviors';
import { ThermostatClient } from 'matterbridge/matter/behaviors';
import { Binding, OnOff, Thermostat } from 'matterbridge/matter/clusters';
import { flushAsync } from 'matterbridge/test-utils';
import { loggerInfoSpy, loggerNoticeSpy, log, setupTest } from 'matterbridge/test-utils/vitest';
import {
  addBridgedEndpoint as realAddBridgedEndpoint,
  aggregator,
  createServerNode,
  createTestEnvironment,
  destroyTestEnvironment,
  flushServerNode,
  getMatterbridge,
  removeAllBridgedEndpoints as realRemoveAllBridgedEndpoints,
  removeBridgedEndpoint as realRemoveBridgedEndpoint,
} from 'matterbridge/test-utils/vitest/matter';

import { ThermoControllerPlatform, type ThermoControllerPlatformConfig } from '../src/module.js';

const NAME = 'ThermoController';
const MATTER_PORT = 11700;

const mockConfig: ThermoControllerPlatformConfig = {
  name: 'matterbridge-thermo-controller',
  type: 'DynamicPlatform',
  version: '0.1.0',
  debug: false,
  unregisterOnShutdown: false,
};

// Spies wrapping the real test-utils matter helpers so devices are genuinely added to a live aggregator.
const addBridgedEndpoint = vi.fn(realAddBridgedEndpoint);
const removeBridgedEndpoint = vi.fn(realRemoveBridgedEndpoint);
const removeAllBridgedEndpoints = vi.fn(realRemoveAllBridgedEndpoints);
const registerVirtualDevice = vi.fn(async () => {});

describe('Matterbridge Thermo Controller', () => {
  let instance: ThermoControllerPlatform;

  beforeAll(async () => {
    await setupTest(NAME, false);
    await createTestEnvironment();
    await createServerNode(MATTER_PORT);
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterAll(async () => {
    await flushServerNode();
    await destroyTestEnvironment();
    vi.restoreAllMocks();
  });

  it('should throw an error if matterbridge is not the required version', () => {
    expect(() => new ThermoControllerPlatform({ ...getMatterbridge(), matterbridgeVersion: '2.0.0' }, log, mockConfig)).toThrow(
      'This plugin requires Matterbridge version >= "3.11.0". Please update Matterbridge from 2.0.0 to the latest version in the frontend.',
    );
  });

  it('should create an instance of the platform', async () => {
    instance = (await import('../src/module.js')).default(getMatterbridge(), log, mockConfig);
    expect(instance).toBeInstanceOf(ThermoControllerPlatform);
    // @ts-expect-error Accessing private method for testing purposes
    instance.setMatterNode(addBridgedEndpoint, removeBridgedEndpoint, removeAllBridgedEndpoints, registerVirtualDevice);
    expect(instance.log).toBe(log);
    expect(instance.config).toBe(mockConfig);
    expect(loggerInfoSpy).toHaveBeenCalledWith('Initializing Platform...');
  });

  it('should start and register the ThermostatController device', async () => {
    await instance.onStart('Vitest');
    expect(loggerInfoSpy).toHaveBeenCalledWith('onStart called with reason: Vitest');
    expect(addBridgedEndpoint).toHaveBeenCalledTimes(1);

    const [device] = instance.getDevices();
    expect(device).toBeDefined();
    expect(device.deviceTypes.has(thermostatController.code)).toBe(true);
    expect(aggregator.parts.has(device)).toBe(true);
  });

  it('should ignore client-kind binding resolutions for clusters other than Thermostat', async () => {
    const [device] = instance.getDevices();
    const resolution = {
      kind: 'client',
      node: { set: vi.fn(async () => {}) } as unknown as BindingResolution['node'],
      endpoint: device,
      entry: new Binding.Target({ node: NodeId(3), endpoint: EndpointNumber(3), cluster: OnOff.id, fabricIndex: FabricIndex(1) }),
    } as BindingResolution;

    await device.eventsOf(MatterbridgeBindingServer).established.emit(resolution);
    await flushAsync();

    await device.act((agent) => {
      expect(agent.get(MatterbridgeBindingServer).getEndpoint(OnOff.id)).toBe(device);
      expect(agent.get(MatterbridgeBindingServer).getEndpoint(Thermostat.id)).toBeUndefined();
    });
    expect(loggerNoticeSpy).not.toHaveBeenCalledWith(expect.stringContaining('Remote Thermostat ('));
  });

  it('should log the remote ThermostatRunningState when the client binding is established', async () => {
    const [device] = instance.getDevices();
    expect(device).toBeDefined();

    // Stand in for the remote Thermostat endpoint proxy that matter.js resolves and installs the
    // Thermostat client behavior on once the fabric admin writes the Binding cluster entry. A plain
    // stub is used because a real ClientBehavior backing only initializes correctly when the endpoint
    // is part of a genuine peer/ClientNode tree (established via a real CASE session), which is out
    // of scope for a unit test: this test verifies our own subscription wiring, not matter.js's peer stack.
    let capturedListener: ((newValue: unknown, oldValue: unknown) => void) | undefined;
    const remoteThermostat = {
      maybeId: 'remoteThermostat',
      maybeNumber: 1,
      eventsOf: vi.fn(() => ({
        thermostatRunningState$Changed: {
          on: (listener: (newValue: unknown, oldValue: unknown) => void): void => {
            capturedListener = listener;
          },
        },
      })),
    };

    const resolution: BindingResolution = {
      kind: 'client',
      node: { set: vi.fn(async () => {}) } as unknown as BindingResolution['node'],
      endpoint: remoteThermostat as unknown as BindingResolution['endpoint'],
      entry: new Binding.Target({ node: NodeId(1), endpoint: EndpointNumber(1), cluster: Thermostat.id, fabricIndex: FabricIndex(1) }),
    } as BindingResolution;

    await device.eventsOf(MatterbridgeBindingServer).established.emit(resolution);
    await flushAsync();

    await device.act((agent) => {
      expect(agent.get(MatterbridgeBindingServer).getEndpoint(Thermostat.id)).toBe(remoteThermostat);
    });
    expect(loggerNoticeSpy).toHaveBeenCalledWith('Remote Thermostat (node 1, endpoint 1) bound');
    expect(remoteThermostat.eventsOf).toHaveBeenCalledWith(ThermostatClient);

    expect(capturedListener).toBeDefined();
    capturedListener?.(new Thermostat.RelayState({ heat: true }), new Thermostat.RelayState());
    expect(loggerNoticeSpy).toHaveBeenCalledWith(expect.stringContaining('Remote Thermostat (node 1, endpoint 1) ThermostatRunningState changed from'));
  });

  it('should subscribe to a second remote Thermostat, without ThermostatRunningState, while the first is still bound', async () => {
    const [device] = instance.getDevices();

    type Listener = (newValue: unknown, oldValue: unknown) => void;
    const listeners = new Map<string, Listener>();
    const captureAs = (name: string): { on: (listener: Listener) => void } => ({
      on: (listener): void => {
        listeners.set(name, listener);
      },
    });
    const remoteThermostat = {
      maybeId: 'secondThermostat',
      maybeNumber: 4,
      eventsOf: vi.fn(() => ({
        localTemperature$Changed: captureAs('localTemperature'),
        occupiedHeatingSetpoint$Changed: captureAs('occupiedHeatingSetpoint'),
      })),
    };
    const resolution = {
      kind: 'client',
      node: { set: vi.fn(async () => {}) } as unknown as BindingResolution['node'],
      endpoint: remoteThermostat as unknown as BindingResolution['endpoint'],
      entry: new Binding.Target({ node: NodeId(4), endpoint: EndpointNumber(4), cluster: Thermostat.id, fabricIndex: FabricIndex(1) }),
    } as BindingResolution;

    await device.eventsOf(MatterbridgeBindingServer).established.emit(resolution);
    await flushAsync();

    expect(loggerNoticeSpy).toHaveBeenCalledWith('Remote Thermostat (node 4, endpoint 4) bound');
    expect(remoteThermostat.eventsOf).toHaveBeenCalledTimes(1);
    expect([...listeners.keys()]).toEqual(['localTemperature', 'occupiedHeatingSetpoint']);
    listeners.get('localTemperature')?.(2150, 2100);
    expect(loggerNoticeSpy).toHaveBeenCalledWith(expect.stringMatching(/Remote Thermostat \(node 4, endpoint 4\) LocalTemperature changed from .*2100.* to .*2150/));
    listeners.get('occupiedHeatingSetpoint')?.(2200, 2000);
    expect(loggerNoticeSpy).toHaveBeenCalledWith(expect.stringMatching(/Remote Thermostat \(node 4, endpoint 4\) OccupiedHeatingSetpoint changed from .*2000.* to .*2200/));
  });

  it('should ignore server-kind binding resolutions', async () => {
    const [device] = instance.getDevices();
    const resolution: BindingResolution = {
      kind: 'server',
      node: {} as unknown as BindingResolution['node'],
      endpoint: device,
      entry: new Binding.Target({ node: NodeId(2), endpoint: EndpointNumber(2), cluster: Thermostat.id, fabricIndex: FabricIndex(1) }),
    };

    await device.eventsOf(MatterbridgeBindingServer).established.emit(resolution);
    await flushAsync();

    expect(loggerNoticeSpy).not.toHaveBeenCalledWith(expect.stringContaining('Remote Thermostat ('));
  });

  it('should configure', async () => {
    await instance.onConfigure();
    expect(loggerInfoSpy).toHaveBeenCalledWith('onConfigure called');
  });

  it('should change logger level', async () => {
    await instance.onChangeLoggerLevel(LogLevel.DEBUG);
    expect(loggerInfoSpy).toHaveBeenCalledWith('onChangeLoggerLevel called with: debug');
  });

  it('should not register the ThermostatController device when it is blacklisted', async () => {
    instance.config.blackList = ['THERMOCTRL-001'];
    try {
      await expect(instance.onStart()).resolves.toBeUndefined();
    } finally {
      delete instance.config.blackList;
    }
    expect(loggerInfoSpy).toHaveBeenCalledWith('onStart called with reason: none');
    expect(addBridgedEndpoint).not.toHaveBeenCalled();
  });

  it('should shutdown', async () => {
    await instance.onShutdown('Vitest');
    expect(loggerInfoSpy).toHaveBeenCalledWith('onShutdown called with reason: Vitest');
    expect(removeAllBridgedEndpoints).not.toHaveBeenCalled();

    // Mock the unregisterOnShutdown behavior
    mockConfig.unregisterOnShutdown = true;
    await instance.onShutdown();
    expect(loggerInfoSpy).toHaveBeenCalledWith('onShutdown called with reason: none');
    expect(removeAllBridgedEndpoints).toHaveBeenCalled();
    mockConfig.unregisterOnShutdown = false;
  });
});
