import { EnvironmentId, ORCHESTRATION_PROTOCOL_VERSION } from "@consola/conversation";
import { describe, expect, it } from "vite-plus/test";

import type { HostEnvironmentDescriptor } from "../rpc/hostWire.ts";
import {
  appendOrchestrationProtocol,
  orchestrationProtocolCompatibilityError,
} from "./compatibility.ts";

const descriptor = (orchestrationProtocolVersion?: number): HostEnvironmentDescriptor => ({
  environmentId: EnvironmentId.make("session-sprocket"),
  label: "Consola host",
  serverVersion: "9.0.0",
  ...(orchestrationProtocolVersion === undefined ? {} : { orchestrationProtocolVersion }),
});

describe("orchestration protocol compatibility", () => {
  it("accepts the current protocol and announces it without disturbing the socket's ticket", () => {
    expect(
      orchestrationProtocolCompatibilityError(descriptor(ORCHESTRATION_PROTOCOL_VERSION)),
    ).toBeNull();

    const socketUrl = new URL(appendOrchestrationProtocol("wss://host.test/ws?wsTicket=secret"));
    expect(socketUrl.searchParams.get("orchestrationProtocol")).toBe(
      String(ORCHESTRATION_PROTOCOL_VERSION),
    );
    expect(socketUrl.searchParams.get("wsTicket")).toBe("secret");
  });

  it("treats missing metadata as protocol 1", () => {
    const error = orchestrationProtocolCompatibilityError(descriptor());
    if (Number(ORCHESTRATION_PROTOCOL_VERSION) === 1) {
      expect(error).toBeNull();
    } else {
      expect(error).toMatchObject({ reason: "unsupported" });
    }
  });

  it("blocks a different protocol before connecting, either way", () => {
    const newer = orchestrationProtocolCompatibilityError(
      descriptor(ORCHESTRATION_PROTOCOL_VERSION + 1),
    );
    expect(newer).toMatchObject({ reason: "unsupported" });
    expect(newer?.message).toContain("This client is not supported");

    const older = orchestrationProtocolCompatibilityError(
      descriptor(ORCHESTRATION_PROTOCOL_VERSION - 1),
    );
    expect(older).toMatchObject({ reason: "unsupported" });
    expect(older?.message).toBe("This client requires a newer host. Update Consola host to connect.");
  });
});
