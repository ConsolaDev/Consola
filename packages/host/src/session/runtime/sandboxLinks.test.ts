import { SANDBOX_LINK_TOOL } from '@consola/conversation/sandboxLink';
import { ThreadId } from '@consola/conversation';
import * as Effect from 'effect/Effect';
import { describe, expect, it } from 'vite-plus/test';
import { sandboxLinkTools } from './sandboxLinks.ts';

const CALLER = ThreadId.make('session-sprocket');

const recording = (hostPort: number | null = 7420) => {
  const asked: number[] = [];
  const tools = sandboxLinkTools({
    hostPort: () => hostPort,
    ask: (port) => Effect.sync(() => void asked.push(port)),
  });
  const call = (args: unknown, name = SANDBOX_LINK_TOOL) =>
    Effect.runPromise(tools.callTool(CALLER, name, args));
  return { asked, tools, call };
};

describe('sandboxLinkTools', () => {
  it('lists the tool, and asks the runner once per port', async () => {
    const { asked, tools, call } = recording();
    expect(tools.tools.map((tool) => tool.name)).toEqual([SANDBOX_LINK_TOOL]);
    expect(await call({ port: 5173 })).toMatchObject({
      isError: false,
      structured: { port: 5173 },
    });
    expect(await call({ port: 5173 })).toMatchObject({
      isError: false,
      text: expect.stringContaining('has its link already'),
    });
    expect(await call({ port: 3000 })).toMatchObject({ isError: false });
    expect(asked).toEqual([5173, 3000]);
  });

  it('asks nothing for a refused call', async () => {
    const { asked, call } = recording();
    expect(await call({ port: 7420 })).toMatchObject({ isError: true });
    expect(await call({ port: 0 })).toMatchObject({ isError: true });
    expect(await call({ port: 5173, scope: 'workspace' })).toMatchObject({ isError: true });
    expect(await call({ port: 5173 }, 'consola_share_with_workspace')).toMatchObject({
      isError: true,
      text: expect.stringContaining('no tool'),
    });
    expect(asked).toEqual([]);
  });

  it('asks nothing before the host listens', async () => {
    const { asked, call } = recording(null);
    expect(await call({ port: 5173 })).toMatchObject({ isError: true });
    expect(asked).toEqual([]);
  });

  it('holds a port as it asks, so a call meanwhile is answered as linked', async () => {
    const asked: number[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tools = sandboxLinkTools({
      hostPort: () => 7420,
      ask: (port) =>
        Effect.promise(() => gate).pipe(Effect.andThen(Effect.sync(() => void asked.push(port)))),
    });
    const first = Effect.runPromise(tools.callTool(CALLER, SANDBOX_LINK_TOOL, { port: 5173 }));
    const second = await Effect.runPromise(
      tools.callTool(CALLER, SANDBOX_LINK_TOOL, { port: 5173 }),
    );
    expect(second).toMatchObject({ text: expect.stringContaining('has its link already') });
    release();
    await first;
    expect(asked).toEqual([5173]);
  });
});
