import type { DatabaseMigrationProgress as Progress } from '../contracts/index.ts';
import * as Context from 'effect/Context';
import * as Layer from 'effect/Layer';
import * as Ref from 'effect/Ref';
import * as Effect from 'effect/Effect';

export class DatabaseMigrationProgress extends Context.Service<
  DatabaseMigrationProgress,
  { readonly current: Ref.Ref<Progress | null> }
>()('@consola/orchestration/persistence/DatabaseMigrationProgress') {}

export const layer = Layer.effect(
  DatabaseMigrationProgress,
  Effect.map(Ref.make<Progress | null>(null), (current) => ({ current })),
);
