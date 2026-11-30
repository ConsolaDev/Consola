import * as Cause from 'effect/Cause';
import * as Option from 'effect/Option';

function isStructuralTag(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[A-Za-z][A-Za-z0-9._:/-]*$/.test(value)
  );
}

export function errorTag(error: unknown): string {
  try {
    if (typeof error === 'object' && error !== null && '_tag' in error) {
      return isStructuralTag(error._tag) ? error._tag : 'TaggedError';
    }
    if (error instanceof Error) {
      return isStructuralTag(error.name) ? error.name : 'Error';
    }
  } catch {
    return 'UnknownError';
  }
  return typeof error;
}

export function causeErrorTag(cause: Cause.Cause<unknown>): string {
  const failure = Cause.findErrorOption(cause);
  if (Option.isSome(failure)) {
    return errorTag(failure.value);
  }
  return cause.reasons[0]?._tag ?? 'Empty';
}

/** The span attribute that marks a routine span, also read by `shared`'s tracer. */
export const ROUTINE_ATTRIBUTE = 't3.trace.routine';
/** Marks high-volume bookkeeping spans the local trace file may sample. SQLite spans count without it. */
export const routineSpan = { [ROUTINE_ATTRIBUTE]: true } as const;
