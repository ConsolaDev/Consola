/**
 * Every bridge the preload exposes on `window`, by name: `workspaceAPI`,
 * `gitAPI` and the rest (`types/electron.d.ts`, `shared/types.ts`).
 */
export type BridgeName = Extract<keyof Window, `${string}API`>;

/**
 * Every bridge, the optional ones included: what a stand-in for the preload
 * provides. The website's demo (`apps/website/demo/mock.ts`) and the renderer's
 * browser tests (`testing/fakeBridge.ts`) are typed by it, so a bridge added to
 * the app, or a member added to one, is a type error in both before it is a
 * blank page or a test that cannot reach it.
 */
export type Bridge = Required<Pick<Window, BridgeName>>;
