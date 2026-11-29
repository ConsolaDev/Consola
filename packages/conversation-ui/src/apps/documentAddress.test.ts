import { describe, expect, it } from 'vite-plus/test';

import { appDocumentAddress } from './documentAddress.ts';

const page = 'http://localhost:5177';

describe('appDocumentAddress', () => {
  it.each([
    'http://127.0.0.1:4100/apps/a1-html',
    'https://s1-abc.apps.sprocket.test/a1-html',
    'consola-app://session-sprocket/a1-html',
  ])('draws %s', (address) => {
    expect(appDocumentAddress(address, page)?.href).toBe(new URL(address).href);
  });

  it.each([
    ['the page own origin', 'http://localhost:5177/apps/a1-html'],
    ['script', 'javascript:alert(1)'],
    ['a document made in the page', 'data:text/html,<script>parent.x</script>'],
    ['a blob of the page', 'blob:http://localhost:5177/0b8f'],
    ['the blank document', 'about:blank'],
    ['a file', 'file:///etc/passwd'],
    ['a credential in the address', 'https://user:secret@apps.sprocket.test/a1'],
    ['a relative address', '/apps/a1-html'],
    ['nothing', ''],
  ])('refuses %s', (_, address) => {
    expect(appDocumentAddress(address, page)).toBeUndefined();
  });
});
