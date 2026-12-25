/**
 * wireGoogleDomain: the store-backed config the composition root hands the
 * Google clients, read through the installed holders.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { getEmbeddingClient } from '@domains/google';
import { useGenAIStore } from '@store/useGenAIStore';
import { wireGoogleDomain } from './wireGoogle';

describe('wireGoogleDomain', () => {
  beforeAll(() => {
    wireGoogleDomain();
  });

  afterEach(() => {
    useGenAIStore.setState({ isEnabled: false, apiKey: '' });
  });

  describe('regression: a saved key is not permission to send book text', () => {
    it('leaves the embedding client unconfigured while AI features are off', () => {
      useGenAIStore.setState({ isEnabled: false, apiKey: 'key' });
      expect(getEmbeddingClient().isConfigured()).toBe(false);
    });

    it('configures it as soon as they are on, and drops it when they go off', () => {
      useGenAIStore.setState({ isEnabled: true, apiKey: 'key' });
      expect(getEmbeddingClient().isConfigured()).toBe(true);
      useGenAIStore.getState().setEnabled(false);
      expect(getEmbeddingClient().isConfigured()).toBe(false);
    });
  });
});
