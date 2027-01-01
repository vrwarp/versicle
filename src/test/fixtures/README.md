# Test Fixtures

This directory contains static files used as test data for unit tests.

*   **`alice.epub`**: A sample EPUB file used to verify the functionality of the ingestion service and parsing logic in a controlled environment.
*   **`dict/cedict.mock.json`**: A small mock CC-CEDICT dictionary (referenced by `scripts/compile-dict.cjs`).
*   **`ydoc/`**: Captured Y.Doc snapshots of the historical CRDT schema eras, with a hash manifest — see `ydoc/README.md`.
