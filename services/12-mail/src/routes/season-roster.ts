// Seasons, teams, roster and settings (M2b): four route files in ./season-roster, mounted here as one router so
// routes/index.ts needs one line. (A folder, because test/generic/routes-registered.test.ts wants every file here in the index.)
import { Router } from 'express';
import { router as seasons } from './season-roster/seasons.js';
import { router as teams } from './season-roster/teams.js';
import { router as roster } from './season-roster/roster.js';
import { router as settings } from './season-roster/settings.js';

export const router = Router();
router.use(seasons, teams, roster, settings);
