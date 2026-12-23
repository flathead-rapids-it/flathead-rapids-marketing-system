// "Scan this photo": staff ask for one scan of one Library photo. The request only checks, resets and QUEUES (SQS);
// the scan itself is the same scanPhoto the live path runs, in the face-scan Lambda (lease, reserve-then-settle, monthly cap).
// Nothing here calls Rekognition and nothing scans inline (the API Lambda has 29 s).
import { HeadObjectCommand } from '@aws-sdk/client-s3';
import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { LEASE_MINUTES, WORST_CASE_PHOTO_USD, monthlyCapUsd } from './face-config.js';
import { monthOf, monthSpend, ownerDecisionAccepted, scanEnabled } from './face-spend.js';
import { removeAssetFaces, type FaceDeps } from './faces.js';
import type { Sender } from './face-queue.js';

export type ScanRefusal = 'NOT_FOUND' | 'NO_ORIGINAL' | 'GATE_CLOSED' | 'SCAN_OFF' | 'HIDDEN_DUPLICATE' | 'CAP_REACHED' | 'IN_PROGRESS' | 'ALREADY_SCANNED' | 'HAS_NAMED' | 'NO_QUEUE' | 'QUEUE_DOWN';
export type ScanRequestResult = { ok: true; rescan: boolean } | { ok: false; code: ScanRefusal; message: string; named?: number };

let sqsClient: Sender | undefined;
const no = (code: ScanRefusal, message: string, named?: number): ScanRequestResult => ({ ok: false, code, message, ...(named === undefined ? {} : { named }) });

export async function requestManualScan(
  d: FaceDeps & { sqs?: Sender },
  assetId: string,
  opts: { rescan?: boolean; confirmNamed?: boolean } = {},
  env: Record<string, string | undefined> = process.env
): Promise<ScanRequestResult> {
  const url = env.FACE_SCAN_QUEUE_URL;
  if (!url) return no('NO_QUEUE', 'Scanning is not set up on this site yet.');
  const { rows: a } = await d.db.query("SELECT storage_key FROM media_assets WHERE id = $1 AND media_type = 'photo' AND status = 'active'", [assetId]);
  if (!a[0]) return no('NOT_FOUND', 'Photo not found.');
  if (!a[0].storage_key) return no('NO_ORIGINAL', 'This photo has no original file to scan.');
  try {
    await d.s3.send(new HeadObjectCommand({ Bucket: d.bucket, Key: a[0].storage_key }));
  } catch (e) {
    const n = (e as { name?: string })?.name;
    if (n === 'NotFound' || n === 'NoSuchKey') return no('NO_ORIGINAL', 'This photo has no original file to scan.');
  }
  if (!(await scanEnabled(d.db))) return no('SCAN_OFF', 'Face scanning is switched off.');
  if (!(await ownerDecisionAccepted(d.db))) return no('GATE_CLOSED', 'The owner has not recorded the decision that allows scanning yet.');
  const { rows: dup } = await d.db.query("SELECT 1 FROM asset_dup_links WHERE asset_id = $1 AND state = 'hidden' LIMIT 1", [assetId]);
  if (dup[0]) return no('HIDDEN_DUPLICATE', 'This photo is a hidden copy of another photo. Scan the kept photo instead.');
  if ((await monthSpend(d.db, monthOf())) + WORST_CASE_PHOTO_USD > monthlyCapUsd(env)) return no('CAP_REACHED', 'This month\'s face scan limit is reached.');

  const { rows: s } = await d.db.query(
    `SELECT status, reason, (claimed_at IS NULL OR claimed_at < NOW() - ($2::int * INTERVAL '1 minute')) AS stale FROM face_scans WHERE asset_id = $1`,
    [assetId, LEASE_MINUTES]
  );
  const scan = s[0];
  if (scan?.status === 'scanning' && !scan.stale) return no('IN_PROGRESS', 'A scan of this photo is running.');
  const done = !!scan && (scan.status === 'scanned' || scan.status === null);
  if (done && !opts.rescan) return no('ALREADY_SCANNED', 'This photo was already scanned.');
  const rescan = done || (await d.db.query('SELECT 1 FROM face_detections WHERE asset_id = $1 LIMIT 1', [assetId])).rows.length > 0;
  if (rescan) {
    // A face staff already put a person on is their work: not removed unless they said so.
    const { rows: named } = await d.db.query(
      `SELECT COUNT(DISTINCT x.face_id) AS n FROM face_detections x JOIN face_group_person p ON p.face_id = x.face_id AND p.valid_to IS NULL WHERE x.asset_id = $1`,
      [assetId]
    );
    const n = Number(named[0]?.n ?? 0);
    if (n > 0 && !opts.confirmNamed) return no('HAS_NAMED', `${n} face${n === 1 ? ' in this photo has' : 's in this photo have'} a person attached. Scanning again removes ${n === 1 ? 'it' : 'them'}.`, n);
    await removeAssetFaces(d, assetId);
  }
  // The row goes to 'queued' with the tries reset; the face-scan Lambda claims it like any other queued photo.
  await d.db.query(
    `INSERT INTO face_scans (asset_id, face_count, status, reason, attempts, claimed_at, last_error) VALUES ($1, 0, 'queued', 'manual', 0, NULL, NULL)
     ON CONFLICT (asset_id) DO UPDATE SET face_count = 0, status = 'queued', reason = 'manual', attempts = 0, claimed_at = NULL, last_error = NULL`,
    [assetId]
  );
  try {
    await (d.sqs ?? (sqsClient ??= new SQSClient({}))).send(new SendMessageCommand({ QueueUrl: url, MessageBody: JSON.stringify({ asset_id: assetId }) }));
  } catch (err) {
    console.error('studio faces: could not queue the manual scan, the sweep will', { assetId, err: (err as Error)?.name });
    return no('QUEUE_DOWN', 'Could not start the scan. It will be tried again tonight.');
  }
  return { ok: true, rescan };
}
