// Every router of the service. Later PRs add ONE line here for their own route file.
// (A list and not a directory scan, because esbuild bundles the Lambda and cannot read this folder at run time.
// test/generic/routes-registered.test.ts fails when a file in this folder is missing from the list.)
import type { Router } from 'express';
import { router as people } from './people.js';
import { router as addresses } from './addresses.js';
import { router as relationships } from './relationships.js';
import { router as recipients } from './recipients.js';
import { router as seasonRoster } from './season-roster.js';
import { router as imports } from './imports.js';

/** Routers mounted at "/". Every route in them needs sign-in unless it is listed in PUBLIC_ROUTES. */
export const routers: Router[] = [people, addresses, relationships, recipients, seasonRoster, imports];

/** "METHOD /path" of routes that need no sign-in (the unsubscribe link, M5). Everything else is staff only. */
export const PUBLIC_ROUTES: string[] = [];
