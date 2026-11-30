/**
 * Files dropped anywhere on a conversation join the composer's draft, as t3's chat takes them.
 *
 * An app puts `ConversationDropArea` around the timeline and the composer, as the element it lays
 * them out in (`className` is the app's). While files are dragged over it, the area draws a dashed
 * outline around the whole conversation and the composer inside it a pill in its card ("Drop files
 * to attach"); a drop anywhere in it hands the files to that composer, which checks them as it
 * checks a picked file (`attachFiles`) and says what it refused under its box. The composer finds
 * the area through a context and registers what it takes (`DropReceiver`), only while it takes
 * files at all: where the app allows attachments (`allowAttachments`) and the conversation is
 * live. So the app passes nothing twice, and a composer with no area around it takes a drop on
 * its own card, as before.
 *
 * - **Only files.** A drag counts when its `dataTransfer.types` holds `Files`; a text selection
 *   dragged over keeps its own way (into the message box, say), untouched.
 * - **Never the page's own way with a file.** The browser opens a file dropped where nothing takes
 *   it, in place of the app (Electron loads it into the window), so every drag of files over the
 *   area is cancelled (`preventDefault` on `dragover` and `drop`), shown as refused (`dropEffect`
 *   `none`) where nothing takes it now: no composer that takes files, or a message on its way.
 * - **No flicker.** Entering a child fires `dragenter` on it before `dragleave` on the one left, so
 *   a count of the elements entered (`depth`) keeps the state across them; a leave whose
 *   `relatedTarget` is still inside keeps it too, and one that names an element outside ends it at
 *   once. A drop, a `dragend` anywhere in the page, or no `dragover` for `DRAG_GONE_MS` (the drag
 *   left the window, or an element under it was removed and never said it was left) ends it too.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { DragEvent, HTMLAttributes, ReactNode } from 'react';

/** What the composer's pill says while files are dragged over a conversation that takes them. */
export const DROP_FILES_WORDS = 'Drop files to attach';

/**
 * How long a drag of files may go without a `dragover` before it counts as gone. A browser sends
 * one at least every few hundred milliseconds while a drag stays over the page, moving or not.
 */
export const DRAG_GONE_MS = 1000;

/** What a composer inside an area takes, while it takes files at all. */
export interface DropReceiver {
  /** A message is on its way: nothing is attached meanwhile, and a drop shows it is refused. */
  readonly busy: boolean;
  /** Attaches what was dropped, with the composer's own checks. */
  readonly receive: (files: readonly File[]) => void;
}

interface DropAreaValue {
  /** Files are being dragged over the area, and its composer takes them now. */
  readonly dragging: boolean;
  /** The composer says what it takes; the returned function takes it back. */
  readonly register: (receiver: DropReceiver) => () => void;
}

const DropAreaContext = createContext<DropAreaValue | null>(null);

/** The drop area around the composer, if any. */
export const useDropArea = (): DropAreaValue | null => useContext(DropAreaContext);

const carriesFiles = (event: DragEvent): boolean => event.dataTransfer.types.includes('Files');

/** A drag of files over an element: whether it is on, and the handlers that follow it. */
export function useFileDrag<T extends HTMLElement>(receiver: () => DropReceiver | null) {
  const [dragging, setDragging] = useState(false);
  const node = useRef<T>(null);
  // The elements inside entered and not yet left.
  const depth = useRef(0);
  const gone = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const end = useCallback(() => {
    depth.current = 0;
    clearTimeout(gone.current);
    gone.current = undefined;
    setDragging(false);
  }, []);

  useEffect(() => () => clearTimeout(gone.current), []);

  // While a drag is on, a drop or the drag's end anywhere in the page ends it here too.
  useEffect(() => {
    const page = node.current?.ownerDocument;
    if (!dragging || page === undefined) return undefined;
    page.addEventListener('drop', end, true);
    page.addEventListener('dragend', end, true);
    return () => {
      page.removeEventListener('drop', end, true);
      page.removeEventListener('dragend', end, true);
    };
  }, [dragging, end]);

  /** Whether a composer takes files now. */
  const takes = (): DropReceiver | null => {
    const taker = receiver();
    return taker === null || taker.busy ? null : taker;
  };

  const stillOn = () => {
    setDragging(true);
    clearTimeout(gone.current);
    gone.current = setTimeout(end, DRAG_GONE_MS);
  };

  const handlers = {
    onDragEnter: (event: DragEvent<T>) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      depth.current += 1;
      if (takes() !== null) stillOn();
    },
    onDragOver: (event: DragEvent<T>) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      const taker = takes();
      event.dataTransfer.dropEffect = taker === null ? 'none' : 'copy';
      if (taker !== null) stillOn();
      else if (dragging) end();
    },
    onDragLeave: (event: DragEvent<T>) => {
      if (!carriesFiles(event)) return;
      depth.current = Math.max(0, depth.current - 1);
      const into = event.relatedTarget;
      if (into instanceof Node && event.currentTarget.contains(into)) return;
      if (into instanceof Node || depth.current === 0) end();
    },
    onDrop: (event: DragEvent<T>) => {
      if (!carriesFiles(event)) return;
      event.preventDefault();
      end();
      takes()?.receive(Array.from(event.dataTransfer.files));
    },
  };

  return { dragging, handlers, node };
}

export interface ConversationDropAreaProps
  extends Omit<
    HTMLAttributes<HTMLDivElement>,
    'onDragEnter' | 'onDragOver' | 'onDragLeave' | 'onDrop'
  > {
  /** The timeline and the composer, and whatever the app draws beside them. */
  readonly children: ReactNode;
}

/**
 * The element a conversation is laid out in (a column: `className` adds the app's own), and where
 * files dropped on it go: to the composer inside it.
 */
export function ConversationDropArea({ children, className, ...props }: ConversationDropAreaProps) {
  const receiver = useRef<DropReceiver | null>(null);
  const { dragging, handlers, node } = useFileDrag<HTMLDivElement>(() => receiver.current);
  const register = useCallback((taker: DropReceiver) => {
    receiver.current = taker;
    return () => {
      if (receiver.current === taker) receiver.current = null;
    };
  }, []);
  const value = useMemo(() => ({ dragging, register }), [dragging, register]);
  return (
    <DropAreaContext.Provider value={value}>
      <div
        {...props}
        {...handlers}
        className={`consola-conversation cui-drop-area ${className ?? ''}`.trim()}
        data-dragging-files={dragging ? '' : undefined}
        ref={node}
      >
        {children}
        {dragging ? <div aria-hidden="true" className="cui-drop-outline" /> : null}
      </div>
    </DropAreaContext.Provider>
  );
}
