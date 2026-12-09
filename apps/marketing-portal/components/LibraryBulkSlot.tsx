'use client';

import BulkBar from './BulkBar';
import { useApi } from './Shell';
import type { Asset } from '../lib/api';

/** Where the page mounts the selection bar (U3). It reads the selection from LibraryContext. */
export default function LibraryBulkSlot({ assets, canHide, hiddenView, onChanged }: { assets: Asset[]; canHide: boolean; hiddenView: boolean; onChanged: () => void }) {
  const api = useApi();
  return <BulkBar assets={assets} api={api} canHide={canHide} hiddenView={hiddenView} onChanged={onChanged} />;
}
