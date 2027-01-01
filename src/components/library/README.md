# Library Components

This directory contains components used to render the Library view, where users manage their collection of books.

## Files

*   **`BookCard.tsx`**: Renders a card for a single book, displaying its cover, title, author, and reading progress. It handles click events to open the book.
    *   `BookCard.test.tsx`: Unit tests for `BookCard`.
*   **`EmptyLibrary.tsx`**: The "zero state" component displayed when the library has no books. It provides options to upload a file or load the demo book.
*   **`FileUploader.tsx`**: A utility component (often headless or hidden) handling file input interactions for importing EPUBs.
    *   `FileUploader.test.tsx`: Unit tests for `FileUploader`.
*   **`LibraryView.tsx`**: The main container for the library route. It manages the layout of the book grid (using virtualization for performance) and the ingestion process.
    *   `LibraryView.test.tsx`: Unit tests for `LibraryView`.
*   **`BookListItem.tsx`**, **`BookCover.tsx`**, **`BookActionMenu.tsx`**, **`RemoteSessionsSubMenu.tsx`**, **`ResumeBadge.tsx`**: The list-row counterpart of `BookCard` and the pieces the book items share.
*   **`LibrarySearchBar.tsx`**: The library search input.
*   **`ImportSourceDialog.tsx`**, **`ImportProgressUI.tsx`**, **`ReprocessingInterstitial.tsx`**: Import-flow surfaces.
*   **`ContentMissingDialog.tsx`**, **`DeleteBookDialog.tsx`**, **`OffloadBookDialog.tsx`**, **`ReplaceBookDialog.tsx`**, **`RestoreMismatchDialog.tsx`**: Per-book dialogs.
*   **`libraryOrder.ts`**, **`libraryPaging.ts`**, **`librarySearch.ts`**, **`readingTime.ts`**: Non-component helpers used by the view.

Tests are co-located (`Foo.test.tsx` beside `Foo.tsx`; `DeleteBookDialogUI.test.tsx` covers `DeleteBookDialog.tsx`, and `LibraryView_Performance.test.tsx` / `LibraryView_Search.test.tsx` cover `LibraryView.tsx`). There is no `index.ts` barrel — import each module directly.
