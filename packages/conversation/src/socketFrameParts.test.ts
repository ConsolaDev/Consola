import { describe, expect, it } from "vite-plus/test";

import { SOCKET_FRAME_MAX_BYTES, socketFrameFits, splitSocketFrame } from "./socketFrameParts.ts";

const utf8Bytes = (frame: string) => new TextEncoder().encode(frame).length;

describe("socketFrameFits", () => {
  it("counts a string's UTF-8 size as the wire carries it", () => {
    for (const unit of ["a", "é", "€", "😀"]) {
      const frame = unit.repeat(1000);
      const bytes = utf8Bytes(frame);
      expect(socketFrameFits(frame, bytes)).toBe(true);
      expect(socketFrameFits(frame, bytes - 1)).toBe(false);
    }
  });

  it("counts a byte frame by its length", () => {
    expect(socketFrameFits(new Uint8Array(10), 10)).toBe(true);
    expect(socketFrameFits(new Uint8Array(11), 10)).toBe(false);
  });

  it("takes a frame at the cap and refuses one byte more", () => {
    expect(SOCKET_FRAME_MAX_BYTES).toBe(16 * 1024 * 1024);
    expect(socketFrameFits("x".repeat(SOCKET_FRAME_MAX_BYTES))).toBe(true);
    expect(socketFrameFits("x".repeat(SOCKET_FRAME_MAX_BYTES + 1))).toBe(false);
    // Under the cap in code units, over it in bytes.
    expect(socketFrameFits("€".repeat(SOCKET_FRAME_MAX_BYTES / 2))).toBe(false);
  });

  it("fits every part a long frame is split into", () => {
    const parts = splitSocketFrame("€😀a".repeat(40_000));
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(socketFrameFits(part, 48 * 1024)).toBe(true);
  });
});
