import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getTableName, is } from 'drizzle-orm';
import {
  foreignKey,
  getTableConfig,
  integer,
  pgTable,
  PgTable,
  primaryKey,
  text,
} from 'drizzle-orm/pg-core';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { schema as catalogSchema } from './catalog/adapters/persistence/schema.js';
import { SCHEMA } from './persistence/database.js';

/**
 * The two rules that keep the data splittable ("Cloud · Design: One cloud app, one database
 * (40.1)", https://linear.app/consola/document/cloud-design-one-cloud-app-one-database-401-bfb98a2a64db):
 *
 * 1. Every company table carries its workspace id: a `workspace_id text not null`, but the few
 *    `WORKSPACE_FREE_TABLES` names, each with why, which belong to no workspace.
 * 2. Company data refers to people only by id: no foreign key from a company table into an
 *    accounts table, no column that holds an email, and no column that holds a person's name.
 *
 * Both are checked over the one Drizzle schema and over every migration (`drizzle/*.sql`), so a
 * table or column only a migration makes is checked too. Each check is also shown to fail, on a
 * fixture schema and a fixture migration that break it.
 *
 * Rule 2 is also checked over company's code (`src/company/**`, tests included), since company
 * shares the one database client and could read an accounts table without importing a file of
 * accounts': no Drizzle builder there declares a table or view named after an accounts table, and
 * no string or template literal names one as SQL does. Its fixtures are source texts.
 *
 * The public plugin catalog (`src/catalog/`) is platform data, a level above workspaces, as accounts
 * are, so its tables (`CATALOG_TABLES`) carry no workspace id: rule 1 is company's, and has no
 * exception. What keeps them so is checked the same ways: a catalog table holds nothing of a
 * workspace or a person and points at no other part's table, and no other part's table points at it,
 * nor does another part's code name it, nor the catalog's code another part's.
 *
 * Whom rule 2 covers: Consola's accounts, the people in `user`. What GitHub says about its own
 * users is the company's content, as it was in the cell: a push's commit authors in
 * `github_event.payload`, and `github_installation.account_login` on a personal account, stay
 * in company tables.
 */

/** The accounts tables, which have no `workspace_id`, each with why. */
const ACCOUNT_TABLES: Record<string, string> = {
  user: 'accounts: a person',
  account: 'accounts: the Google account a person signs in with',
  session: "accounts: a person's sessions",
  verification: 'accounts: a sign-in in progress',
  organization: 'the workspace registry: its id is the workspace id',
  member: "Better Auth's membership, keyed by organization_id",
  invitation: "Better Auth's membership, keyed by organization_id",
  invitation_send: 'accounts: the invite emails sent, counted for the send limits',
  person_preference:
    "accounts: a person's own settings (the theme they chose), the same in every workspace",
};

/**
 * The public plugin catalog's tables, which have no `workspace_id` either, each with why. Each holds
 * only what anyone can read on GitHub, read with no credential, once for every workspace.
 */
const CATALOG_TABLES: Record<string, string> = {
  public_plugin_listing:
    'catalog: a public marketplace, by its repository’s id on GitHub and its ref',
  public_plugin_listed: 'catalog: a plugin a public list names, as the list says it',
  public_plugin_entry: 'catalog: a plugin a public marketplace lists, and where it led',
  public_plugin: 'catalog: a public plugin’s folder, of a repository at a commit',
  public_plugin_file: 'catalog: a public file’s text, once, by its bytes’ digest',
  public_plugin_file_path: 'catalog: which files a public plugin’s folder holds',
  public_plugin_repository: 'catalog: which repositories anyone can see, and when that was found',
};

/**
 * The company tables that belong to no workspace, each with why: exempt from rule 1 alone. They
 * are not accounts tables, so rule 2 holds for them (no foreign key out, no email, no person's
 * name) and of them (a key into one is no key into accounts).
 */
const WORKSPACE_FREE_TABLES: Record<string, string> = {
  pool_runner:
    'a runner of a pool, as its long poll last said: the shared pool serves every workspace, so its runners belong to none (Cloud · Design: Shared runner pools, "Pools and routing"; https://linear.app/consola/document/cloud-design-shared-runner-pools-fb3d4614cc38)',
};

/**
 * The company columns named `name` or ending in `_name`, each with what it holds: never a
 * person's name. A new one is added here, with its reason, or renamed.
 */
const NAME_COLUMNS: Record<string, string> = {
  'team.name': "the team's name, which the workspace gives it",
  'factory.name': "the factory's name, which the workspace gives it",
  'connection.name': "the slug a factory's files use for the server",
  'connection.display_name': 'what an admin calls the connection on the page',
  'plugin_entry.name': 'the name a marketplace lists a plugin under',
  'plugin_install.name': 'the name a marketplace lists a plugin under',
  'slack_app.team_name': "the Slack workspace's name, which its admins give it",
};

/** A table as the rules read it, from the schema or from the migrations alike. */
type TableFacts = {
  name: string;
  columns: Map<string, { type: string; notNull: boolean }>;
  /** Every table a foreign key of this one points into, by constraint name. */
  references: Map<string, string>;
};

/** Each way the tables break a rule, as `<table>[.<column>]: <what>`, sorted. */
function ruleBreaks(
  tables: readonly TableFacts[],
  accountTables: Record<string, string>,
  nameColumns: Record<string, string>,
  workspaceFreeTables: Record<string, string>,
  catalogTables: Record<string, string> = {},
): string[] {
  const breaks: string[] = [];
  const accounts = new Set(Object.keys(accountTables));
  const workspaceFree = new Set(Object.keys(workspaceFreeTables));
  const catalog = new Set(Object.keys(catalogTables));
  for (const table of tables) {
    const inCatalog = catalog.has(table.name);
    for (const target of new Set(table.references.values())) {
      if (inCatalog !== catalog.has(target)) {
        breaks.push(`${table.name}: has a foreign key into ${target}, across the catalog`);
      }
    }
    if (accounts.has(table.name)) continue;

    // The catalog's: public content alone, of no workspace and no person.
    if (inCatalog) {
      for (const column of table.columns.keys()) {
        if (/workspace|person|email|user|_by$/.test(column)) {
          breaks.push(`${table.name}.${column}: may hold a workspace or a person`);
        }
      }
      continue;
    }

    // Rule 1, but for a table the list says belongs to no workspace, which rule 2 still holds.
    const workspaceId = table.columns.get('workspace_id');
    if (!workspaceFree.has(table.name)) {
      if (!workspaceId) {
        breaks.push(`${table.name}: has no workspace_id`);
      } else {
        if (workspaceId.type !== 'text') {
          breaks.push(`${table.name}.workspace_id: is ${workspaceId.type}, not text`);
        }
        if (!workspaceId.notNull) breaks.push(`${table.name}.workspace_id: may be null`);
      }
    }

    // Rule 2: no foreign key out, no email, no person's name.
    for (const target of new Set(table.references.values())) {
      if (accounts.has(target)) breaks.push(`${table.name}: has a foreign key into ${target}`);
    }
    for (const column of table.columns.keys()) {
      const named = `${table.name}.${column}`;
      if (column.includes('email')) breaks.push(`${named}: may hold an email`);
      const isName = column === 'name' || column.endsWith('_name');
      if (isName && !(named in nameColumns)) {
        breaks.push(`${named}: may hold a person's name, and is not on the allow-list`);
      }
    }
  }
  return breaks.sort();
}

/** The schema's tables, as the rules read them. */
function tablesOfSchema(schema: Record<string, unknown>): TableFacts[] {
  return Object.values(schema)
    .filter((value): value is PgTable => is(value, PgTable))
    .map((table) => {
      const config = getTableConfig(table);
      return {
        name: config.name,
        columns: new Map(
          config.columns.map((column) => [
            column.name,
            { type: column.getSQLType(), notNull: column.notNull },
          ]),
        ),
        references: new Map(
          config.foreignKeys.map((key) => [
            key.getName(),
            getTableName(key.reference().foreignTable),
          ]),
        ),
      };
    });
}

/** `"name"`, `"public"."name"` or a bare name, as drizzle-kit writes one: the name, unquoted. */
const NAME = String.raw`(?:"[^"]+"\.)?"?([^"\s(]+)"?`;

/** What a foreign key in a statement points into: the table after `REFERENCES`. */
const REFERENCED = new RegExp(String.raw`\bREFERENCES ${NAME}`, 'i');

/** `body` split at its commas, but none inside parentheses or quotes. */
function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let at = 0; at < body.length; at += 1) {
    const char = body[at];
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === '(') {
      depth += 1;
    } else if (char === ')') {
      depth -= 1;
    } else if (char === ',' && depth === 0) {
      parts.push(body.slice(start, at));
      start = at + 1;
    }
  }
  parts.push(body.slice(start));
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

/** A column's definition as SQL writes it: its name, its type, and whether it is required. */
function readColumn(definition: string): { name: string; type: string; notNull: boolean } {
  const found = /^"([^"]+)"\s+(.+)$/s.exec(definition.trim());
  if (!found) throw new Error(`Cannot read this column: ${definition}`);
  const [, name = '', rest = ''] = found;
  const [type = ''] = rest.split(
    /\s+(?:PRIMARY|NOT|NULL|DEFAULT|REFERENCES|UNIQUE|CONSTRAINT|GENERATED|CHECK)\b/i,
  );
  // A primary key's column is required whether or not the statement says so.
  const notNull = /\bNOT NULL\b/i.test(rest) || /\bPRIMARY KEY\b/i.test(rest);
  return { name, type: type.trim().toLowerCase(), notNull };
}

/** Adds the column `definition` names to `table`, with the foreign key it holds, if any. */
function addColumn(table: TableFacts, definition: string): void {
  const column = readColumn(definition);
  table.columns.set(column.name, { type: column.type, notNull: column.notNull });
  const inline = REFERENCED.exec(definition);
  if (inline) table.references.set(`${table.name}.${column.name}`, inline[1] ?? '');
}

/**
 * A statement that changes nothing the rules read: an index, a type, or rows written, filled or
 * deleted (a backfill a migration writes after drizzle-kit's SQL).
 */
const LEFT_ALONE =
  /^(?:CREATE (?:UNIQUE )?INDEX|DROP INDEX|CREATE SCHEMA|CREATE TYPE|CREATE EXTENSION|DELETE FROM|INSERT INTO|UPDATE)\b/i;

/** A change to a table that touches neither its columns' names, types and nulls nor its keys out. */
const CHANGE_LEFT_ALONE =
  /^(?:ADD CONSTRAINT "[^"]+" (?:UNIQUE|PRIMARY KEY|CHECK)|ALTER COLUMN "[^"]+" (?:SET|DROP) DEFAULT|(?:ENABLE|DISABLE) ROW LEVEL SECURITY)\b/i;

/** One `ALTER TABLE` change, applied to `table`. */
function applyChange(table: TableFacts, change: string): void {
  const column = (name: string | undefined) => {
    const found = table.columns.get(name ?? '');
    if (!found) throw new Error(`${table.name} has no column ${name} to change`);
    return found;
  };

  const added = /^ADD COLUMN (?:IF NOT EXISTS )?(.+)$/is.exec(change);
  if (added) {
    addColumn(table, added[1] ?? '');
    return;
  }

  const dropped = /^DROP COLUMN (?:IF EXISTS )?"([^"]+)"/i.exec(change);
  if (dropped) {
    table.columns.delete(dropped[1] ?? '');
    return;
  }

  const renamed = /^RENAME COLUMN "([^"]+)" TO "([^"]+)"$/i.exec(change);
  if (renamed) {
    const kept = column(renamed[1]);
    table.columns.delete(renamed[1] ?? '');
    table.columns.set(renamed[2] ?? '', kept);
    return;
  }

  const required = /^ALTER COLUMN "([^"]+)" (SET|DROP) NOT NULL$/i.exec(change);
  if (required) {
    column(required[1]).notNull = required[2]?.toUpperCase() === 'SET';
    return;
  }

  const retyped = /^ALTER COLUMN "([^"]+)" SET DATA TYPE (.+?)(?: USING .*)?$/is.exec(change);
  if (retyped) {
    column(retyped[1]).type = (retyped[2] ?? '').trim().toLowerCase();
    return;
  }

  const keyed = new RegExp(
    `^ADD CONSTRAINT "([^"]+)" FOREIGN KEY .*${REFERENCED.source}`,
    'is',
  ).exec(change);
  if (keyed) {
    table.references.set(keyed[1] ?? '', keyed[2] ?? '');
    return;
  }

  const unkeyed = /^DROP CONSTRAINT (?:IF EXISTS )?"([^"]+)"/i.exec(change);
  if (unkeyed) {
    table.references.delete(unkeyed[1] ?? '');
    return;
  }

  if (!CHANGE_LEFT_ALONE.test(change)) {
    throw new Error(`Cannot read this change to ${table.name}: ${change}`);
  }
}

/**
 * The tables the migrations leave, as the rules read them: every statement applied in order, as
 * drizzle-kit writes them. A statement this cannot read fails the test, so the rules are never
 * checked against a guess.
 */
function tablesOfMigrations(migrations: readonly string[]): TableFacts[] {
  const tables = new Map<string, TableFacts>();
  const tableNamed = (name: string | undefined): TableFacts => {
    const table = tables.get(name ?? '');
    if (!table) throw new Error(`A migration changes ${name}, which no migration made.`);
    return table;
  };
  const statements = migrations.flatMap((migration) =>
    migration
      .split('--> statement-breakpoint')
      // A hand-written migration's comments say why, and change nothing.
      .map((statement) =>
        statement
          .replaceAll(/^\s*--.*$/gm, '')
          .trim()
          .replace(/;$/, ''),
      )
      .filter((statement) => statement !== ''),
  );

  for (const statement of statements) {
    const created = new RegExp(
      String.raw`^CREATE TABLE (?:IF NOT EXISTS )?${NAME} \((.*)\)$`,
      'is',
    ).exec(statement);
    if (created) {
      const table: TableFacts = {
        name: created[1] ?? '',
        columns: new Map(),
        references: new Map(),
      };
      for (const part of splitTopLevel(created[2] ?? '')) {
        if (!/^CONSTRAINT\b/i.test(part)) {
          addColumn(table, part);
          continue;
        }
        const key = /^CONSTRAINT "([^"]+)" FOREIGN KEY\b/i.exec(part);
        const into = REFERENCED.exec(part);
        if (key && into) table.references.set(key[1] ?? '', into[1] ?? '');
      }
      tables.set(table.name, table);
      continue;
    }

    const dropped = new RegExp(`^DROP TABLE (?:IF EXISTS )?${NAME}`, 'i').exec(statement);
    if (dropped) {
      tables.delete(dropped[1] ?? '');
      continue;
    }

    const renamed = new RegExp(`^ALTER TABLE ${NAME} RENAME TO ${NAME}$`, 'i').exec(statement);
    if (renamed) {
      const table = tableNamed(renamed[1]);
      tables.delete(table.name);
      table.name = renamed[2] ?? '';
      tables.set(table.name, table);
      continue;
    }

    const altered = new RegExp(`^ALTER TABLE ${NAME} (.+)$`, 'is').exec(statement);
    if (altered) {
      applyChange(tableNamed(altered[1]), altered[2] ?? '');
      continue;
    }

    if (!LEFT_ALONE.test(statement)) {
      throw new Error(`Cannot read this statement: ${statement.split('\n')[0]}`);
    }
  }
  return [...tables.values()];
}

/** The app's migrations, in the order the journal applies them. */
function readMigrations(): string[] {
  const folder = new URL('../drizzle/', import.meta.url);
  const journal = JSON.parse(readFileSync(new URL('meta/_journal.json', folder), 'utf8')) as {
    entries: Array<{ tag: string }>;
  };
  return journal.entries.map((entry) => readFileSync(new URL(`${entry.tag}.sql`, folder), 'utf8'));
}

const names = (tables: readonly TableFacts[]) => tables.map((table) => table.name).sort();

/** The tables `listed` names that `tables` does not hold: a list that names one is stale. */
const notHeld = (listed: Record<string, string>, tables: readonly TableFacts[]) =>
  Object.keys(listed).filter((name) => !names(tables).includes(name));

/**
 * Drizzle's builders that declare a table, or a view (which `.existing()` lets read any table), by
 * its name in the database: `pgTable('team', …)`, called by its own name, through a namespace
 * (`core.pgTable`) or as `pgTable.withRLS`.
 */
const TABLE_BUILDERS = new Set(['pgTable', 'pgView', 'pgMaterializedView']);

/**
 * Builders this check cannot judge where they are called: `pgTableCreator` names its tables with
 * a function, and `pgSchema` makes builders of its own (`.table`, `.view`). Company declares its
 * tables with `pgTable`, in the public schema, so either is refused there until this check learns
 * to read it.
 */
const UNJUDGED_BUILDERS = new Set(['pgTableCreator', 'pgSchema']);

/** Drizzle's builder of a quoted name, `sql.identifier('team')`. */
const IDENTIFIER_BUILDERS = new Set(['identifier']);

/**
 * The tables of another part that `text` names as SQL does: quoted as an identifier (`"member"`, exactly,
 * since a quoted name keeps its case), or bare after a keyword a table's name follows (`from`,
 * `join`, `into`, `update`, `references`, `table`), with or without its schema, in any case, since
 * SQL folds a bare name to lower case. Never a longer name that starts with one (`team_member`,
 * `"cloud_session"`). The tables' names are plain words, so they go into the patterns as they are.
 */
function tablesNamedAsSql(text: string, tables: readonly string[]): string[] {
  const alternatives = tables.join('|');
  const quoted = new RegExp(`"(${alternatives})"`, 'g');
  const bare = new RegExp(
    String.raw`\b(?:from|join|into|update|references|table)\s+(?:(?:"[^"]*"|\w+)\s*\.\s*)?(${alternatives})\b`,
    'gi',
  );
  return [...text.matchAll(quoted), ...text.matchAll(bare)].map((found) =>
    (found[1] ?? '').toLowerCase(),
  );
}

/**
 * Each way one source file reaches another part's table without importing that part, as
 * `<file>:<line> <what>`: a builder that declares a table or a view named after one, or whose
 * name cannot be read, a builder this cannot judge, or a string or template literal that names one
 * as SQL. It reads the syntax tree, so a comment never counts, and nothing from disk, so a test
 * can feed it any source.
 */
function tablesReachedIn(
  file: string,
  source: string,
  tables: Record<string, string>,
  whose = 'accounts',
): string[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const refused = Object.keys(tables);
  const breaks: string[] = [];
  const at = (node: ts.Node) =>
    `${file}:${tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1}`;
  const nameOf = (node: ts.Expression): string | null => {
    if (ts.isIdentifier(node)) return node.text;
    return ts.isPropertyAccessExpression(node) ? node.name.text : null;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const called = [
        nameOf(callee),
        ts.isPropertyAccessExpression(callee) ? nameOf(callee.expression) : null,
      ];
      const [first] = node.arguments;
      const named = first && ts.isStringLiteralLike(first) ? first.text : null;
      const builder = called.find((name) => name !== null && TABLE_BUILDERS.has(name));
      const unjudged = called.find((name) => name !== null && UNJUDGED_BUILDERS.has(name));
      if (unjudged) {
        breaks.push(`${at(node)} calls ${unjudged}, whose tables this cannot judge`);
      } else if (builder && named === null) {
        breaks.push(`${at(node)} declares a table with ${builder} whose name cannot be read`);
      } else if (builder && named !== null && refused.includes(named.toLowerCase())) {
        breaks.push(`${at(node)} declares the ${whose} table ${named} with ${builder}`);
      } else if (
        ts.isPropertyAccessExpression(callee) &&
        IDENTIFIER_BUILDERS.has(callee.name.text) &&
        named !== null &&
        refused.includes(named.toLowerCase())
      ) {
        breaks.push(`${at(node)} names the ${whose} table ${named} with ${callee.name.text}`);
      }
    }
    if (
      ts.isStringLiteralLike(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      for (const table of new Set(tablesNamedAsSql(node.text, refused))) {
        breaks.push(`${at(node)} names the ${whose} table ${table} as SQL`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return breaks;
}

const SRC = import.meta.dirname;

/** Every source file under a part, tests included, relative to `src/`. */
function filesOf(dir: string): string[] {
  return readdirSync(join(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return filesOf(relative);
    return /\.(?:[cm]?[jt]s|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')
      ? [relative]
      : [];
  });
}

describe('the two rules, over the one schema', () => {
  const tables = tablesOfSchema(SCHEMA);

  it('reads every table the schema declares', () => {
    expect(names(tables)).toEqual(
      expect.arrayContaining(['user', 'organization', 'team', 'run', 'github_installation']),
    );
  });

  it('holds both: every company table has its workspace_id, and people only by id', () => {
    expect(
      ruleBreaks(tables, ACCOUNT_TABLES, NAME_COLUMNS, WORKSPACE_FREE_TABLES, CATALOG_TABLES),
    ).toEqual([]);
  });

  it('names only accounts, workspace-free and catalog tables that exist, and only name columns that exist', () => {
    expect(notHeld(ACCOUNT_TABLES, tables)).toEqual([]);
    expect(notHeld(WORKSPACE_FREE_TABLES, tables)).toEqual([]);
    expect(notHeld(CATALOG_TABLES, tables)).toEqual([]);
    // Every catalog table its part declares, and no other.
    expect(names(tablesOfSchema(catalogSchema))).toEqual(Object.keys(CATALOG_TABLES).sort());
    const columns = new Set(
      tables.flatMap((table) =>
        [...table.columns.keys()].map((column) => `${table.name}.${column}`),
      ),
    );
    expect(Object.keys(NAME_COLUMNS).filter((column) => !columns.has(column))).toEqual([]);
  });
});

describe('the two rules, over every migration', () => {
  const tables = tablesOfMigrations(readMigrations());

  it('reads the tables the schema declares, no more and no fewer', () => {
    expect(names(tables)).toEqual(names(tablesOfSchema(SCHEMA)));
  });

  it('holds both', () => {
    expect(
      ruleBreaks(tables, ACCOUNT_TABLES, NAME_COLUMNS, WORKSPACE_FREE_TABLES, CATALOG_TABLES),
    ).toEqual([]);
  });

  it('reads the same columns and foreign keys as the schema has', () => {
    const shape = (each: readonly TableFacts[]) =>
      Object.fromEntries(
        each.map((table) => [
          table.name,
          {
            columns: Object.fromEntries(
              [...table.columns].map(([name, { notNull }]) => [name, notNull]),
            ),
            references: [...new Set(table.references.values())].sort(),
          },
        ]),
      );
    expect(shape(tables)).toEqual(shape(tablesOfSchema(SCHEMA)));
  });
});

// Fixtures that break each check, so a check that stopped checking would show here.
const fixtureUser = pgTable('user', { id: text('id').primaryKey(), email: text('email') });
const fixtureOrganization = pgTable('organization', { id: text('id').primaryKey() });
const fixtureMember = pgTable('member', { id: text('id').primaryKey() });
const workspaceId = () => text('workspace_id').notNull();

const FIXTURE_SCHEMA = {
  fixtureUser,
  fixtureOrganization,
  fixtureMember,
  // Rule 1.
  widget: pgTable('widget', { id: text('id').primaryKey() }),
  gadget: pgTable('gadget', { workspaceId: text('workspace_id') }),
  gizmo: pgTable('gizmo', { workspaceId: integer('workspace_id').notNull() }),
  // Rule 2: foreign keys out.
  note: pgTable('note', {
    workspaceId: workspaceId(),
    authorId: text('author_id').references(() => fixtureUser.id),
    workspace: text('workspace').references(() => fixtureOrganization.id),
  }),
  // A key declared on the table, as company's composite keys are.
  seat: pgTable(
    'seat',
    { workspaceId: workspaceId(), memberId: text('member_id').notNull() },
    (table) => [
      primaryKey({ columns: [table.workspaceId, table.memberId] }),
      foreignKey({
        name: 'seat_member_fk',
        columns: [table.memberId],
        foreignColumns: [fixtureMember.id],
      }),
    ],
  ),
  // Rule 2: emails and names.
  contact: pgTable('contact', {
    workspaceId: workspaceId(),
    authorEmail: text('author_email'),
    email: text('email'),
  }),
  profile: pgTable('profile', {
    workspaceId: workspaceId(),
    personName: text('person_name'),
    displayName: text('display_name'),
    name: text('name'),
  }),
  // Holds both: its name is on the fixture's allow-list.
  shelf: pgTable('shelf', { workspaceId: workspaceId(), name: text('name') }),
};

const FIXTURE_ACCOUNTS = { user: 'a person', organization: 'workspaces', member: 'membership' };
const FIXTURE_NAMES = { 'shelf.name': "the shelf's name" };

/** What every fixture breaks, as `ruleBreaks` words it. */
const FIXTURE_BREAKS = [
  'contact.author_email: may hold an email',
  'contact.email: may hold an email',
  'gadget.workspace_id: may be null',
  'gizmo.workspace_id: is integer, not text',
  'note: has a foreign key into organization',
  'note: has a foreign key into user',
  "profile.display_name: may hold a person's name, and is not on the allow-list",
  "profile.name: may hold a person's name, and is not on the allow-list",
  "profile.person_name: may hold a person's name, and is not on the allow-list",
  'seat: has a foreign key into member',
  'widget: has no workspace_id',
];

describe('each check fails when its rule is broken', () => {
  it('on a fixture schema', () => {
    expect(ruleBreaks(tablesOfSchema(FIXTURE_SCHEMA), FIXTURE_ACCOUNTS, FIXTURE_NAMES, {})).toEqual(
      FIXTURE_BREAKS,
    );
  });

  it('on a catalog table that holds a workspace or a person, or a key across the catalog', () => {
    const listing = pgTable('listing', { id: text('id').primaryKey() });
    const run = pgTable('run', { id: text('id').primaryKey(), workspaceId: workspaceId() });
    const fixture = {
      listing,
      run,
      entry: pgTable('entry', {
        listingId: text('listing_id').references(() => listing.id),
        workspaceId: text('workspace_id'),
        addedBy: text('added_by'),
        runId: text('run_id').references(() => run.id),
      }),
      added: pgTable('added', {
        workspaceId: workspaceId(),
        listingId: text('listing_id').references(() => listing.id),
      }),
    };
    const catalog = { listing: 'a listing', entry: 'an entry' };
    expect(ruleBreaks(tablesOfSchema(fixture), {}, {}, {}, catalog)).toEqual([
      'added: has a foreign key into listing, across the catalog',
      'entry.added_by: may hold a workspace or a person',
      'entry.workspace_id: may hold a workspace or a person',
      'entry: has a foreign key into run, across the catalog',
    ]);
  });

  it('on a fixture migration, the changes after a table is made included', () => {
    const first = `CREATE TABLE "user" (
	"id" text PRIMARY KEY NOT NULL,
	"email" text
);
--> statement-breakpoint
CREATE TABLE "organization" ("id" text PRIMARY KEY NOT NULL);
--> statement-breakpoint
CREATE TABLE "member" ("id" text PRIMARY KEY NOT NULL);
--> statement-breakpoint
CREATE TABLE "widget" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gadget" (
	"workspace_id" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "gizmo" (
	"workspace_id" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "note" (
	"workspace_id" text NOT NULL,
	"author_id" text REFERENCES "public"."user"("id"),
	"workspace" text
);
--> statement-breakpoint
CREATE TABLE "seat" (
	"workspace_id" text NOT NULL,
	"member_id" text NOT NULL,
	CONSTRAINT "seat_workspace_id_member_id_pk" PRIMARY KEY("workspace_id","member_id")
);
--> statement-breakpoint
CREATE TABLE "contact" (
	"workspace_id" text NOT NULL,
	"author_email" text
);
--> statement-breakpoint
CREATE TABLE "profile" (
	"workspace_id" text NOT NULL,
	"person" text,
	"display_name" text,
	"name" text
);
--> statement-breakpoint
CREATE TABLE "shelf" ("workspace_id" text NOT NULL, "name" text);
--> statement-breakpoint
CREATE INDEX "profile_name_idx" ON "profile" USING btree ("name");`;
    // A later migration that breaks what the first one kept.
    const second = `ALTER TABLE "widget" DROP COLUMN "workspace_id";--> statement-breakpoint
ALTER TABLE "gadget" ALTER COLUMN "workspace_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_workspace_fk" FOREIGN KEY ("workspace") REFERENCES "public"."organization"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "seat" ADD CONSTRAINT "seat_member_fk" FOREIGN KEY ("member_id") REFERENCES "public"."member"("id");--> statement-breakpoint
ALTER TABLE "contact" ADD COLUMN "email" text;--> statement-breakpoint
ALTER TABLE "profile" RENAME COLUMN "person" TO "person_name";`;
    expect(
      ruleBreaks(tablesOfMigrations([first, second]), FIXTURE_ACCOUNTS, FIXTURE_NAMES, {}),
    ).toEqual(FIXTURE_BREAKS);
  });

  it('and a migration that undoes a break is read as undone', () => {
    const made = `CREATE TABLE "user" ("id" text PRIMARY KEY NOT NULL);
--> statement-breakpoint
CREATE TABLE "note" ("workspace_id" text, "author_id" text);
--> statement-breakpoint
ALTER TABLE "note" ADD CONSTRAINT "note_author_fk" FOREIGN KEY ("author_id") REFERENCES "public"."user"("id");`;
    const undone = `ALTER TABLE "note" ALTER COLUMN "workspace_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "note" DROP CONSTRAINT "note_author_fk";`;
    expect(ruleBreaks(tablesOfMigrations([made]), { user: 'a person' }, {}, {})).toEqual([
      'note.workspace_id: may be null',
      'note: has a foreign key into user',
    ]);
    expect(ruleBreaks(tablesOfMigrations([made, undone]), { user: 'a person' }, {}, {})).toEqual(
      [],
    );
  });

  it('reads comments and deleted rows as changing no table', () => {
    const made = `CREATE TABLE "note" ("workspace_id" text);`;
    const cleaned = `-- Why the rows go.
DELETE FROM "note" WHERE "workspace_id" IS NULL;
--> statement-breakpoint
-- And what keeps them out.
CREATE UNIQUE INDEX "note_workspace_unique" ON "note" USING btree ("workspace_id");`;
    expect(tablesOfMigrations([made, cleaned])).toEqual(tablesOfMigrations([made]));
  });

  it('refuses a migration it cannot read rather than guess', () => {
    expect(() =>
      tablesOfMigrations([
        'CREATE TABLE "note" ("workspace_id" text NOT NULL);',
        'TRUNCATE "note"',
      ]),
    ).toThrow(/Cannot read/);
    expect(() =>
      tablesOfMigrations([
        'CREATE TABLE "note" ("workspace_id" text NOT NULL)',
        'ALTER TABLE "note" ADD "email" text',
      ]),
    ).toThrow(/Cannot read/);
  });
});

describe('a table that belongs to no workspace', () => {
  const box = pgTable('relay_box', {
    id: text('id').primaryKey(),
    ownerEmail: text('owner_email'),
    ownerId: text('owner_id').references(() => fixtureUser.id),
  });
  const schema = {
    fixtureUser,
    box,
    // In neither list, so rule 1 holds for it.
    widget: pgTable('widget', { id: text('id').primaryKey() }),
    // A company table that keys into the workspace-free one.
    parcel: pgTable('parcel', {
      workspaceId: workspaceId(),
      boxId: text('box_id').references(() => box.id),
    }),
  };
  const freeOfWorkspace = { relay_box: 'a fixture: a box no workspace owns' };

  it('is exempt from rule 1 alone, and never counted an accounts table', () => {
    expect(ruleBreaks(tablesOfSchema(schema), { user: 'a person' }, {}, freeOfWorkspace)).toEqual([
      'relay_box.owner_email: may hold an email',
      'relay_box: has a foreign key into user',
      'widget: has no workspace_id',
    ]);
  });

  it('fails rule 1 when the list does not name it', () => {
    expect(ruleBreaks(tablesOfSchema(schema), { user: 'a person' }, {}, {})).toContain(
      'relay_box: has no workspace_id',
    );
  });

  it('is named in the list only while it exists', () => {
    expect(
      notHeld({ ...freeOfWorkspace, ghost: 'a table no schema holds' }, tablesOfSchema(schema)),
    ).toEqual(['ghost']);
  });

  it("is not an accounts table to company's code", () => {
    expect(
      tablesReachedIn('company/x.ts', "const t = pgTable('pool_runner', {});", ACCOUNT_TABLES),
    ).toEqual([]);
  });
});

describe('rule 2, over company code', () => {
  const files = filesOf('company');

  it('reads every company file, its tables and its tests included', () => {
    expect(files.length).toBeGreaterThan(60);
    expect(files).toEqual(
      expect.arrayContaining([
        'company/adapters/persistence/tables.ts',
        'company/adapters/persistence/gitHubTables.ts',
        'company/application/teams.test.ts',
      ]),
    );
  });

  it('holds: no company file declares an accounts table or names one as SQL', () => {
    const breaks = files.flatMap((file) =>
      tablesReachedIn(file, readFileSync(join(SRC, file), 'utf8'), ACCOUNT_TABLES),
    );
    expect(breaks).toEqual([]);
  });
});

describe('the catalog, over every part’s code', () => {
  const reached = (part: string, tables: Record<string, string>, whose: string) =>
    filesOf(part).flatMap((file) =>
      tablesReachedIn(file, readFileSync(join(SRC, file), 'utf8'), tables, whose),
    );

  it.each(['company', 'accounts'])('is reached by none of %s’s files', (part) => {
    // A builder this cannot judge is the accounts check's to refuse; only names count here.
    const breaks = reached(part, CATALOG_TABLES, 'catalog');
    expect(breaks.filter((each) => each.includes('the catalog table'))).toEqual([]);
  });

  it('reaches no other part’s tables', () => {
    const others = Object.fromEntries(
      names(tablesOfSchema(SCHEMA))
        .filter((name) => !(name in CATALOG_TABLES))
        .map((name) => [name, 'another part’s']),
    );
    expect(filesOf('catalog').length).toBeGreaterThan(5);
    expect(reached('catalog', others, 'other')).toEqual([]);
  });

  it('is checked to fail: a table of its declared, or named as SQL, by company', () => {
    const declares = "const t = pgTable('public_plugin_file', {});";
    const named = 'await db.execute(sql`select content from public_plugin_file`);';
    for (const source of [declares, named]) {
      const file = 'company/adapters/persistence/x.ts';
      expect(tablesReachedIn(file, source, CATALOG_TABLES, 'catalog')).toHaveLength(1);
    }
  });
});

describe('the check over company code fails when company reaches an accounts table', () => {
  it.each([
    [
      'pgTable',
      "const t = pgTable('member', { id: text('id') });",
      'declares the accounts table member with pgTable',
    ],
    [
      'pgTable through a namespace',
      "const t = core.pgTable('user', {});",
      'declares the accounts table user with pgTable',
    ],
    [
      'pgTable.withRLS',
      "const t = pgTable.withRLS('session', {});",
      'declares the accounts table session with pgTable',
    ],
    [
      'a view, which can read the table',
      "const v = pgView('organization', {}).existing();",
      'declares the accounts table organization with pgView',
    ],
    [
      'a materialized view',
      "const v = pgMaterializedView('invitation', {}).existing();",
      'declares the accounts table invitation with pgMaterializedView',
    ],
    [
      'a name in another case',
      "const t = pgTable('Verification', {});",
      'declares the accounts table Verification with pgTable',
    ],
    [
      'a name it cannot read',
      'const t = pgTable(NAME, {});',
      'declares a table with pgTable whose name cannot be read',
    ],
    [
      'a table creator',
      'const table = pgTableCreator((name) => name);',
      'calls pgTableCreator, whose tables this cannot judge',
    ],
    [
      'a schema of its own',
      "const t = pgSchema('public').table('user', {});",
      'calls pgSchema, whose tables this cannot judge',
    ],
    [
      'a quoted name in a raw query',
      'await db.execute(sql`select "email" from "user" where id = ${id}`);',
      'names the accounts table user as SQL',
    ],
    [
      'a quoted name in a string',
      `const query = 'select * from "member"';`,
      'names the accounts table member as SQL',
    ],
    [
      'a bare name after from',
      'sql`select role from member where organization_id = ${id}`;',
      'names the accounts table member as SQL',
    ],
    [
      'a bare name after join',
      "const q = 'select 1 from team join session on true';",
      'names the accounts table session as SQL',
    ],
    [
      'a bare name after into',
      "const q = 'insert into invitation (id) values ($1)';",
      'names the accounts table invitation as SQL',
    ],
    [
      'a bare name after update',
      "const q = 'update account set scope = $1';",
      'names the accounts table account as SQL',
    ],
    [
      'a bare name after references',
      "const q = 'add foreign key (x) references verification (id)';",
      'names the accounts table verification as SQL',
    ],
    [
      'a bare name after table',
      "const q = 'alter table organization add column x text';",
      'names the accounts table organization as SQL',
    ],
    [
      'a bare name with its schema',
      "const q = 'select * from public.member';",
      'names the accounts table member as SQL',
    ],
    [
      'a bare name in capitals',
      "const q = 'SELECT * FROM Member';",
      'names the accounts table member as SQL',
    ],
    [
      "a template's middle",
      'sql`select * from ${team} join member on true`;',
      'names the accounts table member as SQL',
    ],
    [
      'sql.identifier',
      "sql`select * from ${sql.identifier('user')}`;",
      'names the accounts table user with identifier',
    ],
  ])('%s', (_case, source, what) => {
    expect(tablesReachedIn('company/x.ts', source, ACCOUNT_TABLES)).toEqual([
      `company/x.ts:1 ${what}`,
    ]);
  });

  it('says on which line', () => {
    const source =
      'import { sql } from \'drizzle-orm\';\n\nconst q = sql`select email from "user"`;';
    expect(tablesReachedIn('company/x.ts', source, ACCOUNT_TABLES)).toEqual([
      'company/x.ts:3 names the accounts table user as SQL',
    ]);
  });

  it.each([
    [
      "company's own tables",
      "const a = pgTable('cloud_session', {});\nconst b = pgTable(`team_member`, {});",
    ],
    [
      "company's own tables in SQL",
      'sql`select "member_id" from "team_member" join cloud_session on true`;',
    ],
    ['columns that hold a person by id', "const q = 'select member_id, user_id from team_member';"],
    ['a comment', '// select email from "user"\n/* join member on true */\nconst a = 1;'],
    ['a role', "const role = 'member';\ncallerAs('p', 'member');"],
    ['an ordinary word', "const words = 'Your session ended: sign in again from the start page.';"],
    // A quoted name keeps its case, so GitHub's account types are not accounts' tables.
    [
      "GitHub's account types",
      `const payload = '{"type": "User", "login": "sprocket"}';\nconst t = '"Organization"';`,
    ],
    ['an alias of a company table', "const child = alias(runs, 'child');"],
    ['another method named table', 'console.table(rows);'],
  ])('passes %s', (_case, source) => {
    expect(tablesReachedIn('company/x.ts', source, ACCOUNT_TABLES)).toEqual([]);
  });
});
