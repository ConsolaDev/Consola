import { useId, useState } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { MoreHorizontal, Plus } from 'lucide-react';
import {
  BROWSER_PROFILE_MAX_COUNT,
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  defaultBrowserProfileId,
  INCOGNITO_BROWSER_PROFILE_ID,
  isBuiltInBrowserProfileId,
  profileName,
  resolveBrowserProfiles,
} from '../../../shared/browserProfiles';
import type { BrowserProfile } from '../../../shared/browserProfiles';
import { preferencesBridge } from '../../services/preferencesBridge';
import { usePreferencesStore } from '../../stores/preferencesStore';
import { showToast } from '../../stores/toastStore';
import { ConfirmDialog } from '../Dialogs/ConfirmDialog';
import './styles.css';

/**
 * Settings → Browser → Browser profiles, as t3code's row: every profile but
 * Incognito, the one new tabs open in marked Default, and "Add profile" for a
 * blank one. The person's own profiles are renamed in place; each row's menu
 * sets it as the default, clears its cookies and cache, or removes it and its
 * data, which asks first. t3code's "Import from" another browser is not here.
 *
 * The list is a preference main keeps for every window; main makes each id and
 * name, and clears a profile's data in every workspace, since each workspace
 * has a partition of its own per profile.
 */
export function BrowserProfilesOption() {
  const profiles = usePreferencesStore((state) => state.browserProfiles);
  const defaultId = usePreferencesStore((state) =>
    defaultBrowserProfileId({
      browserProfiles: state.browserProfiles,
      browserDefaultProfileId: state.browserDefaultProfileId,
    }),
  );
  const [removing, setRemoving] = useState<BrowserProfile | null>(null);
  const id = useId();
  const atCap = profiles.length >= BROWSER_PROFILE_MAX_COUNT;
  const listed = resolveBrowserProfiles(profiles).filter(
    (profile) => profile.id !== INCOGNITO_BROWSER_PROFILE_ID,
  );

  const clear = (profile: BrowserProfile) => {
    preferencesBridge.clearBrowserProfileData(profile.id).then(
      () => showToast(`Cleared ${profile.name}’s cookies and cache`),
      () => showToast(`Could not clear ${profile.name}’s data`),
    );
  };

  return (
    <div className="settings-modal-option">
      <div className="browser-profiles-heading">
        <div className="settings-modal-option-info">
          <span id={`${id}-label`} className="settings-modal-option-label">
            Browser profiles
          </span>
          <span id={`${id}-description`} className="settings-modal-option-description">
            Profiles separate cookies and logins. Incognito data is cleared when the app closes.
          </span>
        </div>
        <button
          type="button"
          className="dialog-button-secondary browser-profiles-add"
          disabled={atCap}
          title={atCap ? 'You’ve reached the profile limit' : undefined}
          onClick={() => void preferencesBridge.addBrowserProfile()}
        >
          <Plus size={14} aria-hidden="true" /> Add profile
        </button>
      </div>
      <ul
        className="browser-profiles-list"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
      >
        {listed.map((profile) => (
          <li key={profile.id} className="browser-profile-row">
            {isBuiltInBrowserProfileId(profile.id) ? (
              <span className="browser-profile-name">{profile.name}</span>
            ) : (
              <ProfileNameField profile={profile} />
            )}
            {profile.id === defaultId && <span className="browser-profile-badge">Default</span>}
            <ProfileMenu
              profile={profile}
              isDefault={profile.id === defaultId}
              onClear={() => clear(profile)}
              onRemove={() => setRemoving(profile)}
            />
          </li>
        ))}
      </ul>
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={`Remove “${removing?.name ?? ''}”?`}
        description="Its cookies and logins are deleted in every workspace, and its open tabs close. New tabs open in Default if it was the default."
        confirmLabel="Remove profile"
        destructive
        onConfirm={async () => {
          if (!removing) return;
          try {
            await preferencesBridge.removeBrowserProfile(removing.id);
          } catch {
            throw new Error('Profile data could not be deleted. Try again.');
          }
        }}
      />
    </div>
  );
}

/**
 * One of the person's profiles' names, edited in place. A name goes to main
 * when the field is left or Enter is pressed; an empty one changes nothing.
 * A name main pushes (from this window or another) replaces what is shown.
 */
function ProfileNameField({ profile }: { profile: BrowserProfile }) {
  const [draft, setDraft] = useState(profile.name);
  const [shown, setShown] = useState(profile.name);
  if (shown !== profile.name) {
    setShown(profile.name);
    setDraft(profile.name);
  }
  const commit = () => {
    const name = profileName(draft);
    if (name === null || name === profile.name) {
      setDraft(profile.name);
      return;
    }
    void preferencesBridge.renameBrowserProfile(profile.id, name);
  };
  return (
    <input
      className="dialog-input browser-profile-name-input"
      aria-label={`Rename ${profile.name}`}
      maxLength={BROWSER_PROFILE_NAME_MAX_LENGTH}
      value={draft}
      spellCheck={false}
      autoComplete="off"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        commit();
      }}
    />
  );
}

interface ProfileMenuProps {
  profile: BrowserProfile;
  isDefault: boolean;
  onClear: () => void;
  onRemove: () => void;
}

function ProfileMenu({ profile, isDefault, onClear, onRemove }: ProfileMenuProps) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="browser-profile-more"
          aria-label={`${profile.name} options`}
          title="Options"
        >
          <MoreHorizontal size={14} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="dropdown-content browser-profile-menu"
          align="end"
          sideOffset={4}
        >
          <DropdownMenu.Item
            className="dropdown-item"
            disabled={isDefault}
            onSelect={() => void preferencesBridge.setBrowserDefaultProfile(profile.id)}
          >
            Set as default
          </DropdownMenu.Item>
          <DropdownMenu.Item className="dropdown-item" onSelect={onClear}>
            Clear cookies and cache
          </DropdownMenu.Item>
          {!isBuiltInBrowserProfileId(profile.id) && (
            <DropdownMenu.Item
              className="dropdown-item dropdown-item-destructive"
              onSelect={onRemove}
            >
              Remove profile and data
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
