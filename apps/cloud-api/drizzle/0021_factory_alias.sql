-- Every factory gets an alias, its short handle, which its factory.yml holds from now on and the
-- row keeps a copy of, unique in its workspace. A factory made before has none in its files, so
-- its alias is made from its name. Its files are not rewritten: its next save carries a
-- factory.yml with its name and alias.
ALTER TABLE "factory" ADD COLUMN "alias" text;
--> statement-breakpoint
-- Each factory's alias from its name, by factory-spec's `suggestFactoryAlias` rule: accents taken
-- off (NFKD, as the app's UTF8 databases hold text), the letters no accent comes off spelled out,
-- lowercased, each run of anything but a letter or a digit one `-`, none at either end, as many
-- whole words as fit in 63 characters (a first word too long alone is cut), and `factory` when
-- nothing is left.
UPDATE "factory" SET "alias" = "made"."alias"
FROM (
  SELECT "factory_id",
    CASE
      WHEN "words" = '' THEN 'factory'
      WHEN length("words") <= 63
        OR substr("words", 64, 1) = '-'
        OR position('-' IN left("words", 63)) = 0
        THEN left("words", 63)
      ELSE regexp_replace(left("words", 63), '-[^-]*$', '')
    END AS "alias"
  FROM (
    SELECT "factory_id",
      btrim(
        regexp_replace(
          lower(
            translate(
              replace(replace(replace(replace(replace(replace(replace(replace(
                regexp_replace(
                  normalize("name", NFKD),
                  '[̀-ͯ᪰-᫿᷀-᷿⃐-⃿︠-︯]',
                  '',
                  'g'
                ),
                'ß', 'ss'), 'ẞ', 'ss'), 'æ', 'ae'), 'Æ', 'ae'),
                'œ', 'oe'), 'Œ', 'oe'), 'þ', 'th'), 'Þ', 'th'),
              'øØđĐðÐłŁı',
              'ooddddlli'
            )
          ),
          '[^a-z0-9]+',
          '-',
          'g'
        ),
        '-'
      ) AS "words"
    FROM "factory"
  ) AS "spelled"
) AS "made"
WHERE "made"."factory_id" = "factory"."factory_id";
--> statement-breakpoint
-- In each workspace the oldest factory with an alias keeps it, and each later one takes `_2`,
-- `_3`… after it, oldest first, its alias cut to 54 characters to leave room. No alias made from a
-- name holds a `_` (a name's runs of other characters become `-`), so none of these is another's
-- alias, and two of them share a number only after different text: no two factories of a
-- workspace end with one alias, whatever their names.
UPDATE "factory" SET "alias" = "numbered"."alias"
FROM (
  SELECT "factory_id",
    "prefix" || '_' || (1 + row_number() OVER (
      PARTITION BY "workspace_id", "prefix" ORDER BY "created_at", "factory_id"
    )) AS "alias"
  FROM (
    SELECT "later"."factory_id", "later"."workspace_id", "later"."created_at",
      rtrim(left("later"."alias", 54), '-') AS "prefix"
    FROM "factory" AS "later"
    WHERE EXISTS (
      SELECT 1 FROM "factory" AS "earlier"
      WHERE "earlier"."workspace_id" = "later"."workspace_id"
        AND "earlier"."alias" = "later"."alias"
        AND ("earlier"."created_at", "earlier"."factory_id")
          < ("later"."created_at", "later"."factory_id")
    )
  ) AS "later_ones"
) AS "numbered"
WHERE "numbered"."factory_id" = "factory"."factory_id";
--> statement-breakpoint
ALTER TABLE "factory" ALTER COLUMN "alias" SET NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "factory_alias_unique" ON "factory" USING btree ("workspace_id","alias");
