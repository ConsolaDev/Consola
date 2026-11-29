import type * as Effect from 'effect/Effect';
import * as RpcClient from 'effect/rpc/RpcClient';

import { ConversationRpcGroup } from './hostWire.ts';

/** The RPC client over every method a conversation calls (`ConversationRpcGroup`). */
export const makeWsRpcProtocolClient = RpcClient.make(ConversationRpcGroup);
type RpcClientFactory = typeof makeWsRpcProtocolClient;
export type WsRpcProtocolClient =
  RpcClientFactory extends Effect.Effect<infer Client, any, any> ? Client : never;

// A server busy for a few seconds stops answering pings. Allow 15 seconds
// without any frame before dropping the socket.
export const PING_TIMEOUT = '15 seconds';
