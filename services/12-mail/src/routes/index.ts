// Every router of the service. Later PRs add ONE line here for their own route file.
// (A list and not a directory scan, because esbuild bundles the Lambda and cannot read this folder at run time.
// test/generic/routes-registered.test.ts fails when a file in this folder is missing from the list.)
import type { Router } from 'express';
import { router as peopleTable } from './people-table.js';
import { router as people } from './people.js';
import { router as addresses } from './addresses.js';
import { router as relationships } from './relationships.js';
import { router as recipients } from './recipients.js';
import { router as seasonRoster } from './season-roster.js';
import { router as imports } from './imports.js';
import { router as gotsport } from './gotsport.js';
import { router as suppressions } from './suppressions.js';
import { router as publicUnsubscribe } from './public-unsubscribe.js';
import { router as templates } from './templates.js';
import { router as contents } from './contents.js';
import { router as senders } from './senders.js';
import { router as audience } from './audience.js';
import { router as sends } from './sends.js';
import { router as phones } from './phones.js';
import { router as postalAddresses } from './postal-addresses.js';
import { router as reports } from './reports.js';
import { router as schedule } from './schedule.js';

/** Routers mounted at "/". Every route in them needs sign-in unless it is listed in PUBLIC_ROUTES. */
export const routers: Router[] = [peopleTable, people, addresses, relationships, recipients, seasonRoster, imports, gotsport, suppressions, publicUnsubscribe, templates, contents, senders, audience, sends, phones, postalAddresses, reports, schedule];

/** "METHOD /path" of routes that need no sign-in (the unsubscribe link, M5). Everything else is staff only. */
export const PUBLIC_ROUTES: string[] = [
  'GET /public/unsubscribe/:token',
  'POST /public/unsubscribe/:token',
  'POST /public/unsubscribe/:token/opt-out',
  'POST /public/unsubscribe/:token/undo',
];
