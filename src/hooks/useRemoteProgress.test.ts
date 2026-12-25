import { describe, it, expect, beforeEach, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useReadingStateStore } from '@store/useReadingStateStore';
import type { UserProgress } from '~types/user-data';
import { useRemoteProgress } from './useRemoteProgress';

vi.mock('@lib/device-id', () => ({ getDeviceId: () => 'me' }));

const place = (percentage: number, lastRead: number, currentCfi = `epubcfi(/6/${lastRead})`): UserProgress => ({
    bookId: 'book',
    currentCfi,
    percentage,
    lastRead,
    completedRanges: [],
});

/** The device offered for these places, or null. */
const offered = (places: Record<string, UserProgress>) => {
    useReadingStateStore.setState({ progress: { book: places } });
    return renderHook(() => useRemoteProgress('book')).result.current?.deviceId ?? null;
};

describe('useRemoteProgress', () => {
    beforeEach(() => useReadingStateStore.getState().reset());

    it('offers a device that is further AND read more recently', () => {
        expect(offered({ me: place(0.2, 100), phone: place(0.5, 200) })).toBe('phone');
        expect(offered({ me: place(0.2, 200), phone: place(0.5, 100) })).toBeNull();
        expect(offered({ me: place(0.5, 100), phone: place(0.2, 200) })).toBeNull();
    });

    it('offers the furthest of several', () => {
        expect(offered({ me: place(0.2, 100), phone: place(0.5, 300), tablet: place(0.7, 200) })).toBe('tablet');
    });

    describe('regression: the place the book has just been opened at is not offered', () => {
        it('when this device never read the book', () => {
            expect(offered({ phone: place(0.5, 200) })).toBeNull();
            expect(offered({ phone: place(0.5, 200), tablet: place(0.7, 100) })).toBeNull();
        });

        it('when this device has an entry but no place in it yet', () => {
            expect(offered({ me: place(0, 100, ''), phone: place(0.5, 200) })).toBeNull();
        });

        it('but a reader at the first page is still offered a further place', () => {
            expect(offered({ me: place(0, 100), phone: place(0.5, 200) })).toBe('phone');
        });

        it('and a percentage imported without a CFI is measured like any other place', () => {
            expect(offered({ me: place(0.7, 100, ''), phone: place(0.9, 200) })).toBe('phone');
            expect(offered({ me: place(0.7, 100, ''), phone: place(0.3, 200) })).toBeNull();
        });
    });
});
