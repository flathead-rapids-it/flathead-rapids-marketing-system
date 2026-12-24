// The executor: the ONLY code that makes or changes platform objects. Public surface for the Lambda entry (src/executor.ts),
// the API slice (requestGoLive, approvePlan, enqueueJob, onPlanEdited) and the kill Lambda (../core/killswitch-logic.ts).
export * from './deps.js';
export * from './guard.js';
export * from './state.js';
export { loadPlan, planHash, hardStopPlan, note } from './plans.js';
export { assertPreconditions } from './preconditions.js';
export { uploadCreatives, checkCreativesUploadable } from './creatives.js';
export { runCreate, verifyUnits, type JobResult } from './create.js';
export { requestGoLive, runGoLive, runPause, onPlanEdited, type GoLiveRequest } from './golive.js';
export { enqueueJob, runJob, runSettle, handleSqs, runScheduled, JOB_TYPES, type JobType, type SweepReport } from './jobs.js';
export { platformTruthCheck, checkAccountTruth, type TruthFinding, type TruthAccountReport } from './truth.js';
export { enforceCaps, type CapsReport } from './caps.js';
