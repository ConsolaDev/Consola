import type {
  SourceControlDriver,
  SourceControlDriverInstance,
} from './core/driver.ts';
import * as SourceControlRateLimit from './core/SourceControlRateLimit.ts';
import * as Context from 'effect/Context';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';

import * as ServerSourceControlHost from './ServerSourceControlHost.ts';
import { BUILT_IN_SOURCE_CONTROL_DRIVER_LIST } from './sourceControlDefinitions.ts';

export interface SourceControlDriverEntry {
  readonly driver: Pick<SourceControlDriver, 'kind' | 'definition'>;
  readonly instance: SourceControlDriverInstance;
}

/** Every driver's instance, in registry order. Everything that reads a host reads it here. */
export class SourceControlDrivers extends Context.Service<
  SourceControlDrivers,
  readonly SourceControlDriverEntry[]
>()('@consola/orchestration/sourceControl/builtInDrivers/SourceControlDrivers') {}

/** Every registered driver's instance; none is registered (`sourceControlDefinitions.ts`). */
const make = Effect.forEach(BUILT_IN_SOURCE_CONTROL_DRIVER_LIST, (driver) =>
  driver.make.pipe(Effect.map((instance) => ({ driver, instance }))),
);

export const layer = Layer.effect(SourceControlDrivers, make).pipe(
  Layer.provideMerge(ServerSourceControlHost.layer),
  Layer.provideMerge(SourceControlRateLimit.layer),
);
