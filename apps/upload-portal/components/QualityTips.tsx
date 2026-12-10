'use client';

import { useEffect, useState } from 'react';
import { isPhoneUserAgent } from '../lib/files';

/** Short tips for sending full-quality originals. Open on iPhone and Android, collapsed elsewhere. */
export default function QualityTips() {
  const [phone, setPhone] = useState(false);
  useEffect(() => setPhone(isPhoneUserAgent(navigator.userAgent)), []);
  return (
    <details open={phone} key={phone ? 'phone' : 'other'} className="rounded-xl border border-neutral-200 px-4 py-3 text-sm dark:border-neutral-800">
      <summary className="min-h-12 cursor-pointer py-3 text-base font-semibold">Send your best photos</summary>
      <ul className="mt-1 flex list-disc flex-col gap-2 pl-5 text-neutral-700 dark:text-neutral-300">
        <li>
          Use <strong>Choose from library</strong> when the photo is already saved on your phone.
        </li>
        <li>
          <strong>iPhone:</strong> in the picker tap <strong>Options</strong>, set <strong>Format</strong> to <strong>Current</strong>, then tap Done.
        </li>
        <li>Send the original from your Photos app. Do not use a copy that came from WhatsApp, Messages or Instagram. Those are smaller.</li>
        <li>
          <strong>WhatsApp:</strong> attach it as a <strong>Document</strong> to keep the full size.
        </li>
        <li>Long videos: use Wi-Fi and keep this page open with the screen on.</li>
        <li>Photos can be up to 50 MB. Videos can be up to 2 GB.</li>
      </ul>
    </details>
  );
}
