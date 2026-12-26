import { test as base } from 'vitest';
import { Device } from './device.ts';
import { FakeDrive } from './fake-drive.ts';
import { RealDrive } from './real-drive.ts';

export const isReal = process.env.TEST_DRIVE === 'real';

/** Tests with a Drive and two devices. "npm run test:drive" runs them with a real one. */
export const test = base
  // biome-ignore lint/correctness/noEmptyPattern: Vitest insists on a pattern here
  .extend('drive', async ({}, { onCleanup }) => {
    if (!isReal) {
      const drive = new FakeDrive();
      // More than one sync sends, so that a test that does not wait gets to see it.
      drive.lag = () => 30;
      return drive;
    }
    const drive = await RealDrive.open();
    onCleanup(() => drive.close());
    return drive;
  })
  .extend('laptop', ({ drive }) => Device.create(drive))
  .extend('phone', ({ drive }) => Device.create(drive));
