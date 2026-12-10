import { lazy, Suspense } from 'react';
import type { ReactNode } from 'react';
import type { FactoriesState } from '../domain/factories';
import {
  AUTOMATIONS_NOT_LOADED,
  DEFINITION_NOT_LOADED,
  FACTORY_GONE,
  messageForFactoriesState,
} from '../domain/factoryMessages';
import type { FactoryPageId } from '../domain/factoryNav';
import type { MyWorkspace } from '../domain/workspace';
import { FactorySessionPage } from './FactorySessionPage';
import './FactoryView.css';

/** A factory page rendered on the dashboard sheet (Settings opens in `FactorySettingsDialog`). */
export type FactorySheetPageId = Exclude<FactoryPageId, 'settings'>;

/**
 * A factory's sheet page, as the address names it (`#/factories/<id>/<page>`): a new session
 * with it (`FactorySessionPage`), its automations (`FactoryAutomationsPage`), or its definition
 * (`FactoryDefinitionPage`), all laying themselves out across the whole sheet (`factoryLayout`).
 * A factory's Settings opens in `FactorySettingsDialog` over the sheet instead.
 *
 * The factory is the one the panel's list holds (`useFactories`), so the two always agree: one
 * missing from it is gone, or now belongs to a team the person is not in, and the page says so.
 * `onChanged` reads the list again.
 */
export function FactoryView({
  factoryId,
  page,
  automation = null,
  state,
  personId,
  workspace,
  onChanged,
}: {
  factoryId: string;
  page: FactorySheetPageId;
  automation?: string | null;
  state: FactoriesState | null;
  personId: string;
  workspace: MyWorkspace;
  onChanged: () => Promise<void>;
}) {
  if (state === null) {
    return (
      <WideFrame>
        <p className="factory-quiet" role="status">
          Loading the factory…
        </p>
      </WideFrame>
    );
  }

  if (state.kind !== 'listed') {
    return (
      <WideFrame>
        <div className="factory-notice">
          <p role="alert">{messageForFactoriesState(state)}</p>
          {state.kind === 'unavailable' && (
            <button type="button" className="button" onClick={() => void onChanged()}>
              Try again
            </button>
          )}
        </div>
      </WideFrame>
    );
  }

  const factory = state.factories.find((listed) => listed.id === factoryId);
  if (!factory) {
    return (
      <WideFrame>
        <div className="factory-notice">
          <p role="alert">{FACTORY_GONE}</p>
        </div>
      </WideFrame>
    );
  }

  if (page === 'session') {
    return <FactorySessionPage key={factory.id} factory={factory} workspace={workspace} />;
  }

  if (page === 'automations') {
    return (
      <Suspense
        fallback={
          <WideFrame>
            <p className="factory-quiet" role="status">
              Loading its automations…
            </p>
          </WideFrame>
        }
      >
        <FactoryAutomationsPage
          factory={factory}
          automationName={automation}
          personId={personId}
          workspace={workspace}
          onChanged={onChanged}
        />
      </Suspense>
    );
  }

  return (
    <Suspense
      fallback={
        <WideFrame>
          <p className="factory-quiet" role="status">
            Loading its files…
          </p>
        </WideFrame>
      }
    >
      <FactoryDefinitionPage
        factory={factory}
        personId={personId}
        workspace={workspace}
        onChanged={onChanged}
      />
    </Suspense>
  );
}

// The definition carries the editor and the schema's checker, so it loads only when it opens.
const FactoryDefinitionPage = lazy(() =>
  import('./FactoryDefinitionPage').then(
    (module) => ({ default: module.FactoryDefinitionPage }),
    () => ({ default: DefinitionNotLoaded }),
  ),
);

// Automations also reads and checks the factory's files with `@consola/factory-spec`, so it loads lazily too.
const FactoryAutomationsPage = lazy(() =>
  import('./FactoryAutomationsPage').then(
    (module) => ({ default: module.FactoryAutomationsPage }),
    () => ({ default: AutomationsNotLoaded }),
  ),
);

/** Where the definition would be, when its code could not be loaded. */
function DefinitionNotLoaded() {
  return (
    <WideFrame>
      <div className="factory-notice">
        <p role="alert">{DEFINITION_NOT_LOADED}</p>
      </div>
    </WideFrame>
  );
}

/** Where the automations view would be, when its code could not be loaded. */
function AutomationsNotLoaded() {
  return (
    <WideFrame>
      <div className="factory-notice">
        <p role="alert">{AUTOMATIONS_NOT_LOADED}</p>
      </div>
    </WideFrame>
  );
}

/** The margin a wide page's stand-ins keep. */
function WideFrame({ children }: { children: ReactNode }) {
  return <div className="factory-wide-frame">{children}</div>;
}

/**
 * How a factory's sheet page sits on the page's sheet: the definition, automations and a new
 * session take the whole width and lay themselves out.
 */
export function factoryLayout(_page: FactorySheetPageId): 'wide' {
  return 'wide';
}
