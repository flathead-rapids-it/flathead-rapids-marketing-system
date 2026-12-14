// Groups, segments and the audience preview (M3): three route files in ./audience, mounted here as one router so
// routes/index.ts needs one line (same pattern as season-roster.ts).
import { Router } from 'express';
import { router as groups } from './audience/groups.js';
import { router as segments } from './audience/segments.js';
import { router as preview } from './audience/preview.js';

export const router = Router();
router.use(groups, segments, preview);
