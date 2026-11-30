import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as Stream from 'effect/Stream';

import type { NetworkStatus } from './model.ts';

export class Connectivity extends Context.Service<
  Connectivity,
  {
    readonly status: Effect.Effect<NetworkStatus>;
    readonly changes: Stream.Stream<NetworkStatus>;
  }
>()('@consola/conversation-client/connection/connectivity') {}

const make = (service: Connectivity['Service']) => Connectivity.of(service);

export const layer = (service: Connectivity['Service']) =>
  Layer.succeed(Connectivity, make(service));

/** For an app that knows nothing of the network: its status is unknown, and never changes. */
export const layerUnknown = layer({ status: Effect.succeed('unknown'), changes: Stream.never });
