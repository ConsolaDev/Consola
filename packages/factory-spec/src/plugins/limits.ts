/*
 * Where a marketplace and a plugin are, and how much of either Consola reads. What is past a cap is
 * refused or left out with a problem, so no repository can make a reader hold more than this.
 */

/** A marketplace's file, from the root of its repository. */
export const MARKETPLACE_PATH = '.claude-plugin/marketplace.json';
/** A plugin's manifest, from the plugin's root. */
export const PLUGIN_MANIFEST_PATH = '.claude-plugin/plugin.json';

/** The longest `marketplace.json` (or `plugin.json`) text read, in UTF-16 units. */
export const MARKETPLACE_TEXT_MAX = 2 * 1024 * 1024;
export const MARKETPLACE_PLUGINS_MAX = 1000;
/** The most files a plugin's folder holds, its binaries included. */
export const PLUGIN_FILES_MAX = 400;
/** The most its texts weigh together, as UTF-8. */
export const PLUGIN_BYTES_MAX = 4 * 1024 * 1024;

export const MCP_SERVERS_MAX = 50;
export const MCP_HEADERS_MAX = 30;
export const MCP_ARGS_MAX = 100;
export const HOOKS_MAX = 200;
export const COMPONENTS_MAX = 400;
export const DEPENDENCIES_MAX = 50;
export const KEYWORDS_MAX = 30;
/** The most paths one component key names. */
export const PATHS_MAX = 200;
/**
 * The most files of servers and hooks a manifest and its entry name together: past it, none of the
 * plugin's files is carried, since one of them could be one it names.
 */
export const SERVER_FILES_NAMED_MAX = 200;
/** The most what is read of one plugin weighs, as JSON in UTF-16 units. */
export const PLUGIN_SUMMARY_MAX = 256 * 1024;
/** The most a marketplace's entry weighs, its author's own fields included, the same way. */
export const ENTRY_MAX = 64 * 1024;
/** The most one plugin's carried files hold together, in characters: a run carries no more. */
export const CARRIED_CHARACTERS_MAX = 1024 * 1024;

/** Past this, problems are counted, and the list ends with how many more there are. */
export const PROBLEMS_MAX = 100;

export const PATH_CHARS_MAX = 400;
export const NAME_CHARS_MAX = 100;
export const LINE_CHARS_MAX = 200;
export const DESCRIPTION_CHARS_MAX = 2000;
export const VALUE_CHARS_MAX = 4000;
/** The longest frontmatter read. */
export const FRONTMATTER_CHARS_MAX = 32 * 1024;
/** The most frontmatter one plugin has read as YAML, which is slow to read when it is hostile. */
export const FRONTMATTER_TOTAL_MAX = 256 * 1024;
/** How deep a JSON file's values may nest. */
export const JSON_DEPTH_MAX = 32;
