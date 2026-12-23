import { describe, expect, it } from 'vitest';
import { servedFromDevice } from './appShell';

describe('servedFromDevice', () => {
  it.each([
    ['the Android app (https://localhost)', { hostname: 'localhost', port: '' }, true],
    ['the dev and E2E server (https://localhost:5173)', { hostname: 'localhost', port: '5173' }, false],
    ['the preview server (http://localhost:4173)', { hostname: 'localhost', port: '4173' }, false],
    ['the hosted site', { hostname: 'versicle-latest.vrwarp.com', port: '' }, false],
  ])('%s -> %s', (_label, location, expected) => {
    expect(servedFromDevice(location)).toBe(expected);
  });
});
