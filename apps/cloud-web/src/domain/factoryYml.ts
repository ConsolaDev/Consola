import {
  completedFactoryYmlText,
  FACTORY_YML_VERSION,
  FACTORY_YML_VERSIONS,
  factoryYmlNames,
  newFactoryYmlText,
  renameFactoryYmlText,
  suggestFactoryAlias,
} from '@consola/factory-spec';

/**
 * A factory's `factory.yml` as the definition page changes it. The file is the truth for the
 * factory's name and alias (the API keeps a copy of them on the factory), so every change here
 * goes through factory-spec, which reads and writes the file by the rules a save is checked with,
 * and keeps the person's comments and other keys where it edits.
 *
 * The page never rewrites the person's `factory.yml` on its own: a missing or version 1 file shows
 * its problem as any other does, and changes only when the person adds the file or moves it to
 * the current version (`factoryYmlFixOf`, a press of theirs).
 */

/** Where every factory keeps its `factory.yml`. */
export const FACTORY_YML = 'factory.yml';

/** What names a factory, as the list and its `factory.yml` hold it. */
export type FactoryIdentity = { readonly name: string; readonly alias: string };

/**
 * What names `factory` in a `factory.yml` the page writes for it: its name and alias as the list
 * holds them, or, where the list holds no alias (an API not yet migrated to aliases, for a moment
 * of a rolling deploy, which the services read as an empty one), the alias its name suggests: never
 * an empty one, which no `factory.yml` takes.
 */
export function identityOf(factory: FactoryIdentity): FactoryIdentity {
  if (factory.alias !== '') return factory;
  return { name: factory.name, alias: suggestFactoryAlias(factory.name) };
}

/**
 * The `factory.yml` a factory with none is given (one made before every factory had one): the
 * current version, naming it as the list names it (`identityOf`). The API keeps both by
 * `factory.yml`'s rules, so they are always ones it takes.
 */
export function factoryYmlFor(factory: FactoryIdentity): string {
  return newFactoryYmlText(identityOf(factory));
}

/** A change to a factory's `factory.yml` the page offers on a press, and the text it comes to. */
export type FactoryYmlFix =
  | { readonly kind: 'add'; readonly text: string }
  | { readonly kind: 'move'; readonly from: number; readonly to: number; readonly text: string };

/**
 * The change the page offers, on a press, for a factory whose `factory.yml` (`own`, or none) keeps
 * it from being saved or renamed because it is from before every factory named itself in one: a
 * factory with none is given one naming it (`add`), and a file of an older version this Consola
 * reads is moved to the current one (`move`, `from` that version `to` it), naming the factory where it
 * does not, its repositories, comments and every other key kept (`completedFactoryYmlText`). It
 * changes the draft alone: the person reviews it and saves, and its other problems, a steps key
 * say, stay for them. Null for any other file: one in the current version, one that cannot be
 * read, or a version this Consola does not know, whose problems say what to do.
 */
export function factoryYmlFixOf(
  own: string | undefined,
  factory: FactoryIdentity,
): FactoryYmlFix | null {
  if (own === undefined) return { kind: 'add', text: factoryYmlFor(factory) };
  const from = factoryYmlNames(own)?.version ?? null;
  if (from === null || from >= FACTORY_YML_VERSION || !FACTORY_YML_VERSIONS.includes(from)) {
    return null;
  }
  const text = completedFactoryYmlText(own, { factory: identityOf(factory) });
  return text === own ? null : { kind: 'move', from, to: FACTORY_YML_VERSION, text };
}

/**
 * The person's `factory.yml` (`mine`, edited from `base`) with the rename a newer version
 * (`theirs`) made carried into it: its name and its alias, each only where the person left it as
 * `base` had it, so bringing in a rename saved meanwhile (from Settings, say) keeps both. It is
 * carried whatever else is wrong with the person's file (an unknown key, a bad default), as long
 * as each of the three parses as a mapping (`factoryYmlNames`); else `mine` is unchanged.
 */
export function withRenameCarried(mine: string, base: string, theirs: string): string {
  const [own, was, now] = [mine, base, theirs].map(factoryYmlNames);
  if (!own || !was || !now) return mine;
  const carried = (key: 'name' | 'alias') =>
    now[key] !== null && now[key] !== was[key] && own[key] === was[key] ? now[key] : null;
  const name = carried('name');
  const alias = carried('alias');
  if (name === null && alias === null) return mine;
  const renamed = name === null ? mine : renameFactoryYmlText(mine, { name });
  return alias === null ? renamed : renameFactoryYmlText(renamed, { alias });
}
