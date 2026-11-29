import type { ChatAttachment } from '@consola/conversation';
import { createContext, useContext } from 'react';

import type { ConversationAppHost } from './apps/appHost.ts';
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
   * Where MCP apps' documents are served and how their requests run (`apps/appHost.ts`). Without
   * it, a tool with an app is drawn as a plain row.
   */
  readonly appHost?: ConversationAppHost | undefined;
}

const DEFAULT_SETTINGS: ConversationViewSettings = { imagePolicy: NO_IMAGES };

export const ConversationViewContext = createContext<ConversationViewSettings>(DEFAULT_SETTINGS);

export const useConversationView = (): ConversationViewSettings =>
  useContext(ConversationViewContext);
