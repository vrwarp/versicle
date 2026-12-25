import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { EditReadingListEntryDialog } from './EditReadingListEntryDialog';
import type { ReadingListEntry } from '~types/user-data';

const entry: ReadingListEntry = {
    filename: 'a.epub',
    title: 'Emma',
    author: 'Austen',
    percentage: 1,
    lastUpdated: 1000,
    finishedAt: 900,
    status: 'read',
};

const setup = () => {
    const onSave = vi.fn();
    const onOpenChange = vi.fn();
    render(<EditReadingListEntryDialog open onOpenChange={onOpenChange} entry={entry} onSave={onSave} />);
    return { onSave, onOpenChange };
};

describe('EditReadingListEntryDialog', () => {
    describe('regression: correcting details is not reading', () => {
        it('keeps the last read date when only the title changes', () => {
            const { onSave, onOpenChange } = setup();
            fireEvent.change(screen.getByLabelText('Title'), { target: { value: ' Emma, revised ' } });
            fireEvent.click(screen.getByRole('button', { name: 'Save changes' }));

            expect(onSave).toHaveBeenCalledWith({ ...entry, title: 'Emma, revised' });
            expect(onOpenChange).toHaveBeenCalledWith(false);
        });
    });

    describe('regression: the form saves with Enter and refuses a blank title', () => {
        it('has the text fields inside a form with a submit button', () => {
            const { onSave } = setup();
            const form = (screen.getByLabelText('Author') as HTMLInputElement).form!;
            expect(screen.getByRole('button', { name: 'Save changes' })).toHaveAttribute('type', 'submit');
            fireEvent.submit(form);
            expect(onSave).toHaveBeenCalledTimes(1);
        });

        it('says why a blank title cannot be saved', () => {
            const { onSave } = setup();
            const title = screen.getByLabelText('Title');
            fireEvent.change(title, { target: { value: '  ' } });

            expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
            expect(title).toHaveAccessibleDescription('Enter a title to save.');
            fireEvent.submit((title as HTMLInputElement).form!);
            expect(onSave).not.toHaveBeenCalled();
        });
    });

    describe('regression: a stray tap outside does not discard typed changes', () => {
        const tapOutside = async () => {
            // The dismiss listener is attached on the next tick after opening.
            await new Promise(resolve => setTimeout(resolve, 0));
            fireEvent.pointerDown(document.body);
            fireEvent.click(document.body);
        };

        it('stays open once something was changed', async () => {
            const { onOpenChange } = setup();
            fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Persuasion' } });
            await tapOutside();
            expect(onOpenChange).not.toHaveBeenCalled();
        });

        it('still closes when nothing was changed', async () => {
            const { onOpenChange } = setup();
            await tapOutside();
            expect(onOpenChange).toHaveBeenCalledWith(false);
        });
    });
});
