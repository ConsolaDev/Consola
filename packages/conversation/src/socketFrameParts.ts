import * as Arr from 'effect/Array';
import * as Effect from 'effect/Effect';
import * as Socket from 'effect/socket/Socket';

// Old clients omit this; old servers ignore it.
export const SOCKET_FRAME_PARTS_QUERY_PARAM = 'frameParts';

// WebSocket messages arrive whole. At 4,000 bytes/s each part takes about
// 12 seconds, leaving margin before the client's 15-second liveness timeout.
const SOCKET_FRAME_PART_BYTES = 48 * 1024;

// No JSON message starts with a record separator. It marks every part but the last.
const PART_PREFIX = '\u001e';

// The RPC client only counts frames that decode to messages as liveness, and
// ignores pongs, so each held-back part reads to it as one.
const PART_RECEIVED_FRAME = '{"_tag":"Pong"}';

/**
 * The largest frame either end of a host's RPC socket sends or takes, in bytes on the wire
 * (Consola's, not t3's): the session gateway's `SOCKET_FRAME_MAX_BYTES`, the cap every cloud
 * conversation's frames already live under (the gateway imports no workspace package, so it keeps
 * its own copy, and `conversation-client`'s tests hold the two equal). A transport that has no cap
 * of its own (a `MessagePort` the desktop's main relays) refuses a frame over it in both
 * directions. A host's long frame comes as parts, each far under it.
 */
export const SOCKET_FRAME_MAX_BYTES = 16 * 1024 * 1024;

/**
 * The largest frame a client joins out of a host's parts, in bytes (Consola's, not t3's): above
 * `SOCKET_FRAME_MAX_BYTES`, since a long thread's snapshot can join larger than any one frame may
 * be, but bounded, so a host that keeps sending parts cannot fill the page's memory. Past it the
 * join fails the socket (`SocketCloseError` `1009`), whatever the transport, and its session ends.
 */
export const SOCKET_JOINED_FRAME_MAX_BYTES = 64 * 1024 * 1024;

/** Why a join was refused, as the socket's close reason. */
const JOINED_FRAME_TOO_BIG_REASON = "A frame's parts joined past the limit of a joined frame.";

/** A string's UTF-8 size, counted as `splitSocketFrame` counts it, stopping once past `stopAbove`. */
function utf8Bytes(frame: string, stopAbove: number): number {
  let bytes = 0;
  for (let index = 0; index < frame.length; ) {
    const code = frame.charCodeAt(index);
    const pair = code >= 0xd8_00 && code <= 0xdb_ff && index + 1 < frame.length;
    bytes += pair ? 4 : code < 0x80 ? 1 : code < 0x8_00 ? 2 : 3;
    if (bytes > stopAbove) return bytes;
    index += pair ? 2 : 1;
  }
  return bytes;
}

/** A frame's size on the wire: a byte frame's length, or a string's UTF-8 size. */
export function socketFrameBytes(frame: string | Uint8Array): number {
  return typeof frame === 'string' ? utf8Bytes(frame, Number.POSITIVE_INFINITY) : frame.byteLength;
}

/**
 * Whether `frame` is at most `maxBytes` on the wire: a byte frame's length, or a string's UTF-8
 * size, counted as `splitSocketFrame` counts it rather than encoded (a frame near the cap is
 * megabytes).
 */
export function socketFrameFits(
  frame: string | Uint8Array,
  maxBytes: number = SOCKET_FRAME_MAX_BYTES,
): boolean {
  if (typeof frame !== 'string') return frame.byteLength <= maxBytes;
  // UTF-8 spends at least 1 and at most 3 bytes on a UTF-16 code unit.
  if (frame.length * 3 <= maxBytes) return true;
  if (frame.length > maxBytes) return false;
  return utf8Bytes(frame, maxBytes) <= maxBytes;
}

/** Splits on the UTF-8 size the frame has on the wire, never inside a surrogate pair. */
export function splitSocketFrame(
  frame: string,
  partBytes = SOCKET_FRAME_PART_BYTES,
): Arr.NonEmptyReadonlyArray<string> {
  // UTF-8 spends at most 3 bytes on a UTF-16 code unit.
  if (frame.length * 3 <= partBytes) return [frame];
  const parts: string[] = [];
  let start = 0;
  let bytes = PART_PREFIX.length;
  for (let index = 0; index < frame.length; ) {
    const code = frame.charCodeAt(index);
    const pair = code >= 0xd8_00 && code <= 0xdb_ff && index + 1 < frame.length;
    const size = pair ? 4 : code < 0x80 ? 1 : code < 0x8_00 ? 2 : 3;
    if (bytes + size > partBytes) {
      parts.push(PART_PREFIX + frame.slice(start, index));
      start = index;
      bytes = PART_PREFIX.length;
    }
    bytes += size;
    index += pair ? 2 : 1;
  }
  return Arr.append(parts, frame.slice(start));
}

/** Server side: sends string frames longer than one part as consecutive parts. */
export function splitLargeSocketFrames(socket: Socket.Socket): Socket.Socket {
  const split = (chunk: string | Uint8Array): Arr.NonEmptyReadonlyArray<string | Uint8Array> =>
    typeof chunk === 'string' ? splitSocketFrame(chunk) : [chunk];
  return Socket.make({
    reader: socket.reader,
    writer: Effect.map(socket.writer, (writer) => ({
      write: (chunk) =>
        typeof chunk === 'string' ? writer.writeAll(splitSocketFrame(chunk)) : writer.write(chunk),
      writeAll: (chunks) => writer.writeAll(Arr.flatMap(chunks, split)),
    })),
  });
}

/**
 * Client side: joins parts back into whole frames, each at most `maxJoinedBytes`
 * (`SOCKET_JOINED_FRAME_MAX_BYTES`). Parts that would join past it are dropped as they come, and
 * the pull fails with close `1009`, as does every pull after it.
 */
export function joinSocketFrameParts(
  socket: Socket.Socket,
  maxJoinedBytes: number = SOCKET_JOINED_FRAME_MAX_BYTES,
): Socket.Socket {
  const tooBig = () =>
    new Socket.SocketError({
      reason: new Socket.SocketCloseError({ code: 1009, closeReason: JOINED_FRAME_TOO_BIG_REASON }),
    });
  return Socket.make({
    reader: Effect.map(socket.reader, (reader) => {
      let pending = '';
      let pendingBytes = 0;
      let joining = false;
      let refused = false;
      /** The frame RpcClient reads, or none once the parts would join past the limit. */
      const join = (frame: string | Uint8Array): string | Uint8Array | undefined => {
        if (typeof frame !== 'string') return frame;
        const part = frame.startsWith(PART_PREFIX);
        if (!part && !joining) return frame;
        const piece = part ? frame.slice(PART_PREFIX.length) : frame;
        pendingBytes += utf8Bytes(piece, maxJoinedBytes - pendingBytes);
        if (pendingBytes > maxJoinedBytes) {
          pending = '';
          refused = true;
          return undefined;
        }
        if (part) {
          pending += piece;
          joining = true;
          return PART_RECEIVED_FRAME;
        }
        const whole = pending + piece;
        pending = '';
        pendingBytes = 0;
        joining = false;
        return whole;
      };
      const joinAll = (
        frames: Arr.NonEmptyReadonlyArray<string | Uint8Array>,
      ): Effect.Effect<Arr.NonEmptyReadonlyArray<string | Uint8Array>, Socket.SocketError> => {
        const joined: Array<string | Uint8Array> = [];
        for (const frame of frames) {
          const read = refused ? undefined : join(frame);
          if (read === undefined) return Effect.fail(tooBig());
          joined.push(read);
        }
        return Effect.succeed(joined as unknown as Arr.NonEmptyReadonlyArray<string | Uint8Array>);
      };
      return {
        upgrade: reader.upgrade,
        pull: Effect.suspend(() =>
          refused ? Effect.fail(tooBig()) : Effect.flatMap(reader.pull, joinAll),
        ),
      };
    }),
    writer: socket.writer,
  });
}
