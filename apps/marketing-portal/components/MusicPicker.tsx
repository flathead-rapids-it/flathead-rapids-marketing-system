'use client';

import dynamic from 'next/dynamic';
import Wait from './Wait';

/**
 * The picker is a separate chunk: it is only needed once someone opens it, so pages that can show it
 * (the planner, the Objective item screen) do not download it on first load. Same props as MusicPickerBody.
 */
const MusicPicker = dynamic(() => import('./MusicPickerBody'), {
  loading: () => <Wait active message="Loading songs" />,
});

export default MusicPicker;
