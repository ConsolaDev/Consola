// The types of `closed-source-sdks.mjs`, for the TypeScript that imports it (conversation-ui's
// bundle guard, the apps' Vite configs). Kept by hand: the module is plain JavaScript, so the
// website's deploy can carry it with no build.

/** Each closed-source agent SDK, by its npm name, and the harness package that drives it. */
export declare const SDK_HARNESSES: Readonly<Record<string, string>>;

/** Strings each SDK's own code holds, by which a built file carries it where its name is gone. */
export declare const SDK_FINGERPRINTS: Readonly<Record<string, readonly string[]>>;

/** The entry points of a harness package (any but harness-core and the test kit) a browser may import. */
export declare const HARNESS_CLIENT_ENTRIES: readonly string[];

/** The closed-source SDK a package name is, or is a platform package of, or null. */
export declare function sdkOfPackage(name: string): string | null;

/** The package a bare import specifier names, or null for a relative, absolute or virtual one. */
export declare function packageOf(specifier: string): string | null;

/** The closed-source SDK an import specifier reaches, subpaths and platform packages included. */
export declare function sdkOfSpecifier(specifier: string): string | null;

/** Why a browser bundle may not import `source`, or null when it may. */
export declare function browserImportRefusal(source: string): string | null;

/** Why a browser bundle may not hold the module at `id`, however it was reached, or null. */
export declare function browserFileRefusal(id: string): string | null;

/** The closed-source SDKs a built file's text holds, by name or by a fingerprint, each once. */
export declare function sdksIn(text: string): string[];

/** What is wrong with the built output in each folder, in words; empty when nothing is. */
export declare function builtOutputProblems(folders: string[]): string[];

/** What the guard's hooks use of a build's plugin context. */
type GuardContext = { error(message: string): never };

/** What the guard's output check reads of a build's output. */
type BuiltFile =
  | { readonly type: 'chunk'; readonly code: string }
  | { readonly type: 'asset'; readonly source: string | Uint8Array };

/** The guard, as a Vite (Rollup or Rolldown) plugin. */
export type BrowserBundleGuard = {
  name: string;
  enforce: 'pre';
  resolveId(this: GuardContext, source: string, importer: string | undefined): null;
  load(this: GuardContext, id: string): null;
  generateBundle(this: GuardContext, options: unknown, bundle: Record<string, BuiltFile>): void;
};

/** The guard every browser build runs, first among its resolvers. */
export declare function browserBundleGuard(): BrowserBundleGuard;
