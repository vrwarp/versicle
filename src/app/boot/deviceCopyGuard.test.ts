import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkForCopiedDevice, DEVICE_MARKER_FILE, type DeviceCopyGuardPorts } from './deviceCopyGuard';

/** In-memory device: `marker` is the un-copied file, `flag` and `id` are copied storage. */
function device(state: { marker: string | null; flag: boolean; id: string }) {
  const ports: DeviceCopyGuardPorts = {
    readMarker: vi.fn(async () => state.marker),
    writeMarker: vi.fn(async (value: string) => {
      state.marker = value;
    }),
    hasMarkerFlag: () => state.flag,
    setMarkerFlag: () => {
      state.flag = true;
    },
    currentDeviceId: () => state.id,
    replaceDeviceId: vi.fn(() => {
      state.id = 'device-new';
      return state.id;
    }),
  };
  return { ports, state };
}

describe('regression: a phone set up from another phone gets its own device id', () => {
  it('takes a new id when the data has the flag but the marker did not come with it', async () => {
    // Backup/transfer copied the storage (flag + old id) and not the marker.
    const { ports, state } = device({ marker: null, flag: true, id: 'device-old' });

    await expect(checkForCopiedDevice(ports)).resolves.toBe('copied');

    expect(state.id).toBe('device-new');
    expect(state.marker).toBe('device-new');
    // …and the next boot on this phone is an ordinary one.
    await expect(checkForCopiedDevice(ports)).resolves.toBe('own-device');
    expect(ports.replaceDeviceId).toHaveBeenCalledTimes(1);
  });

  it('does NOT mistake an install from before the guard for a copy', async () => {
    const { ports, state } = device({ marker: null, flag: false, id: 'device-old' });

    await expect(checkForCopiedDevice(ports)).resolves.toBe('first-run');

    expect(state).toEqual({ marker: 'device-old', flag: true, id: 'device-old' });
    expect(ports.replaceDeviceId).not.toHaveBeenCalled();
  });

  it('leaves the old phone alone: it still has its marker', async () => {
    const { ports, state } = device({ marker: 'device-old', flag: true, id: 'device-old' });

    await expect(checkForCopiedDevice(ports)).resolves.toBe('own-device');

    expect(state.id).toBe('device-old');
    expect(ports.writeMarker).not.toHaveBeenCalled();
  });

  it('never replaces the id when the marker cannot be read', async () => {
    const { ports, state } = device({ marker: null, flag: true, id: 'device-old' });
    ports.readMarker = vi.fn(async () => {
      throw new Error('filesystem unavailable');
    });

    await expect(checkForCopiedDevice(ports)).resolves.toBe('unknown');
    expect(state.id).toBe('device-old');
  });

  it('never replaces the id when the new marker cannot be written', async () => {
    const { ports, state } = device({ marker: null, flag: true, id: 'device-old' });
    ports.writeMarker = vi.fn(async () => {
      throw new Error('disk full');
    });

    await expect(checkForCopiedDevice(ports)).resolves.toBe('unknown');
    expect(state.id).toBe('device-old');
    expect(ports.replaceDeviceId).not.toHaveBeenCalled();
  });

  it('does not set the flag when the first marker could not be written', async () => {
    const { ports, state } = device({ marker: null, flag: false, id: 'device-old' });
    ports.writeMarker = vi.fn(async () => {
      throw new Error('disk full');
    });

    await expect(checkForCopiedDevice(ports)).resolves.toBe('unknown');
    expect(state.flag).toBe(false); // or the next boot would read as a copy
  });
});

describe('Android backup rules exclude the device marker', () => {
  const xml = (name: string) =>
    readFileSync(join(process.cwd(), 'android/app/src/main/res/xml', name), 'utf8');

  it('for Auto Backup (Android 11 and lower)', () => {
    expect(xml('backup_rules.xml')).toContain(`<exclude domain="file" path="${DEVICE_MARKER_FILE}" />`);
  });

  it('for both cloud backup and device transfer (Android 12 and higher)', () => {
    const rules = xml('data_extraction_rules.xml');
    const exclude = `<exclude domain="file" path="${DEVICE_MARKER_FILE}" />`;
    expect(rules.split('<cloud-backup>')[1].split('</cloud-backup>')[0]).toContain(exclude);
    expect(rules.split('<device-transfer>')[1].split('</device-transfer>')[0]).toContain(exclude);
  });

  it('are wired into the manifest, with backup itself left on', () => {
    const manifest = readFileSync(join(process.cwd(), 'android/app/src/main/AndroidManifest.xml'), 'utf8');
    expect(manifest).toContain('android:allowBackup="true"');
    expect(manifest).toContain('android:fullBackupContent="@xml/backup_rules"');
    expect(manifest).toContain('android:dataExtractionRules="@xml/data_extraction_rules"');
  });
});
