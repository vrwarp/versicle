import { describe, it, expect, beforeEach } from 'vitest';
import { setPostReloadNotice, takePostReloadNotice } from './postReloadNotice';

describe('postReloadNotice', () => {
  beforeEach(() => sessionStorage.clear());

  it('hands the message over exactly once', () => {
    setPostReloadNotice('Restore failed. Your previous library was put back.');
    expect(takePostReloadNotice()).toBe('Restore failed. Your previous library was put back.');
    expect(takePostReloadNotice()).toBeNull();
  });

  it('is empty when nothing was left', () => {
    expect(takePostReloadNotice()).toBeNull();
  });
});
