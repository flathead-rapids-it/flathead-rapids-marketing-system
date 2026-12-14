# Mail service tests

Run from `services/12-mail` (or add `-w @frys/mail` at the repo root). Tests use the real Express app, the real
`@frys/auth-middleware` (only the Microsoft key lookup is faked), and the real migrations on in-memory Postgres (PGlite).

| Command | Runs |
|---|---|
| `npm test` | everything (about 10 s) |
| `npm run test:unit` | `test/unit`: retry helper, validators, the fakes |
| `npm run test:routes` | `test/routes`: people, addresses, relationships, recipients |
| `npm run test:generic` | `test/generic`: preflight and roles over every registered route, fixture lint, route registration |
| `npm run test:fixtures` | only the fixture lint |
| `npm run lint` | type check of `src` and `test` |

One file: `npx jest test/routes/people.test.ts` (with `node --experimental-vm-modules ../../node_modules/jest/bin/jest.js`).

## Helpers (`test/helpers`)

| File | Use |
|---|---|
| `pg.ts` | `useTestDb()`: migrations applied once per file, tables emptied before each test |
| `auth.ts` | `manager()`, `as('admin')`, `token(...)`: real signed tokens |
| `api.ts` | `api()`, `mkPerson`, `mkAddress`, `mkRelationship`, `mkFamily` |
| `fixtures.ts` | the Joey Doe family, fake domains, allowed names. Test data may use nothing else (lint) |
| `routes.ts` | `listRoutes()`: every registered route, read from Express |
| `clock.ts` | `useFakeClock(iso)` for `now()` and `today()` |
| `fake-ses.ts` | `FakeSes`: records mail, fails on demand, refuses real addresses (used from M7a) |
| `fake-sns.ts` | SES event builders and SQS/SNS wrappers (used from M9) |

Not covered here: DSQL's own behavior (write conflicts, the 3,000-row limit). The retry helper is tested with a fake
store; the SQL runs on real DSQL with `npm run db:smoke` once a PR adds its queries there.
