import type { InlineSkill } from '@consola/conversation-client/shared/inline-skills';
import type { ChatAttachment, RunId } from '@consola/conversation';
import { createContext, useContext } from 'react';

import type { ConversationAppHost } from './apps/appHost.ts';
import type { CurrentFailure } from './items/failure.ts';
import type { HostMessagePresenter } from './items/hostMessages.ts';
import type { ConversationItemSource, OpenFileChange } from './items/itemSource.ts';
import type { ConversationSignIn } from './items/signIn.ts';
import type { LinkClick } from './links/linkClick.ts';
import type { ConversationLinkMenu } from './links/linkMenu.tsx';
import type { ConversationSandboxLinks } from './links/sandboxLinks.ts';
import { NO_IMAGES } from './markdown/imagePolicy.ts';
import type { ImagePolicy } from './markdown/imagePolicy.ts';

/** What the embedding app decides for every item the view draws. */
export interface ConversationViewSettings {
  /** Where images may load from (`makeImagePolicy`). By default, nowhere. */
  readonly imagePolicy: ImagePolicy;
  /**
   * A preview of an attachment the app holds, as a `data:` or `blob:` URL it made. Any other URL
   * it answers is ignored, and without it an attachment is drawn as its name and size.
   */
  readonly attachmentPreviewUrl?: ((attachment: ChatAttachment) => string | undefined) | undefined;
  /**
   * Reads a picture an answer embeds by its absolute path on the conversation's own computer, as its
   * bytes (a raster image); undefined, or a rejection, when there is none. The path is untrusted: the
   * app decides which files it reads. Keep it the same function across renders. Without it, such an
   * image is not loaded.
   */
  readonly loadLocalImage?: ((path: string) => Promise<Blob | undefined>) | undefined;
  /**
   * Loads an image a message carries, as its bytes (a PNG, JPEG, GIF or WebP), for one
   * `attachmentPreviewUrl` answers nothing for; undefined, or a rejection, when there is none. It
   * is asked each time the message is drawn, so the app keeps what it loaded. While it loads, the
   * image's place is held; one that does not load is drawn as its name and size.
   */
  readonly loadAttachmentImage?:
    | ((attachment: ChatAttachment) => Promise<Blob | undefined>)
    | undefined;
  /**
   * Where MCP apps' documents are served and how their requests run (`apps/appHost.ts`). Without
   * it, a tool with an app is drawn as a plain row.
   */
  readonly appHost?: ConversationAppHost | undefined;
  /**
   * The session's sandbox links and the person's choice of who opens them
   * (`links/sandboxLinks.ts`, 42.49, CON-217). Without it, Consola's sandbox link tool is drawn as
   * a plain row.
   */
  readonly sandboxLinks?: ConversationSandboxLinks | undefined;
  /**
   * The skills the thread's harness lists (CON-262): a `$skill` of a person's message that names
   * one is drawn as a chip. Without it, only file links are.
   */
  readonly skills?: readonly InlineSkill[] | undefined;
  /**
   * How the messages the host dispatched itself are drawn (`items/hostMessages.ts`). Without it,
   * each says "Sent by Consola" over its text, never as the person's own.
   */
  readonly hostMessages?: HostMessagePresenter | undefined;
  /**
   * The id of the thread's first message, which the timeline sets from its rows: a host's message
   * with it is told it opens the thread (`HostMessage.first`).
   */
  readonly firstMessageId?: string | undefined;
  /** The thread's first message is a subagent's task, of this name: one line until it is opened. */
  readonly taskTitle?: string | undefined;
  /**
   * Reads what the projection leaves out of an item, for a row the person opens
   * (`items/itemSource.ts`). Without it, an opened row says its output was not kept.
   */
  readonly itemSource?: ConversationItemSource | undefined;
  /** Shows a file an edit changed in the app's own view. Without it, no row offers to. */
  readonly onOpenFileChange?: ((change: OpenFileChange) => void) | undefined;
  /** The folder the session works in, which paths are shortened against. */
  readonly workspaceRoot?: string | undefined;
  /**
   * The failure that ended the thread's latest run, which the timeline reads from the projection
   * (`currentFailure`): the one failed row that offers a way on. Every other is history.
   */
  readonly currentFailure?: CurrentFailure | null | undefined;
  /**
   * How a run that failed because its agent is signed out is fixed (`items/signIn.ts`). Without
   * it, the row says what happened and offers no sign-in.
   */
  readonly signIn?: ConversationSignIn | undefined;
  /** Sends a failed run's message again. Without it, no row offers to. */
  readonly onTryAgain?: ((runId: RunId) => Promise<void>) | undefined;
  /**
   * Is asked on a click of a web link the view draws (a message's link, a refused image's, a
   * search result's: `links/linkClick.ts`), with the keys held and the button pressed. True: the
   * app opened it itself, and the page's own opening is stopped. False: the link opens apart from
   * the page, as it does without it.
   */
  readonly onOpenLink?: ((url: string, click: LinkClick) => boolean) | undefined;
  /**
   * How the app opens a web link the view draws from its menu (a right-click, or the menu key or
   * Shift+F10 on it: `links/linkMenu.tsx`): in its own browser, where it has one, or the person's
   * default browser; the menu copies the address too. Without it, a link has no menu.
   */
  readonly linkMenu?: ConversationLinkMenu | undefined;
}

const DEFAULT_SETTINGS: ConversationViewSettings = { imagePolicy: NO_IMAGES };

export const ConversationViewContext = createContext<ConversationViewSettings>(DEFAULT_SETTINGS);

export const useConversationView = (): ConversationViewSettings =>
  useContext(ConversationViewContext);
