import { createElement } from 'react';
import { SendRows } from '../components/mail/SendsPage';
import { html, ID, SEND } from './helpers/mail';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

describe('route files', () => {
  const pages: [string, string, string][] = [
    ['sends', '../app/mail/sends/page', 'Loading sends'],
  ];
  it.each(pages)('%s renders a heading, a Copy link button and a wait notice', (_n, path, text) => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Page = require(path).default as () => React.ReactElement;
    const out = html(createElement(Page));
    expect(out).toMatch(/<h1[^>]*>/);
    expect(out).toContain('Copy link');
    expect(out).toContain(text);
  });
});

describe('emails list', () => {
  it('lists sends with an ID, a status and a link', () => {
    const out = html(createElement(SendRows, { rows: [SEND] }));
    expect(out).toContain('Draft');
    expect(out).toContain('Copy Send ID');
    expect(out).toContain('/mail/sends/view/?id=');
  });
});
