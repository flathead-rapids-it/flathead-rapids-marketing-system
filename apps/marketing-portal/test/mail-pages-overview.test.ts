// Owner: PR 3 (Overview). PR 1 moved the Mail hub test here from people-pages.test.ts.
import { HUB_LINKS } from '../components/people/MailHub';

jest.mock('../components/Shell', () => ({
  __esModule: true,
  default: ({ children }: { children: React.ReactNode }) => children,
  useApi: () => ({ request: () => new Promise(() => {}) }),
}));
jest.mock('../components/AuthProvider', () => ({ API_URL: 'https://api.test', useAuth: () => ({ getToken: async () => 'tok', account: null }) }));

describe('overview', () => {
  it('has a Mail hub that leads to every People page', () => {
    expect(HUB_LINKS.map((l) => l.href)).toEqual(['/people/', '/people/teams/', '/people/seasons/', '/people/groups/', '/people/import/']);
  });
});
