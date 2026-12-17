# Ledger writer

The `ledger-entries` queue contains requests to append entries to the accounting ledger.
Set `LedgerEntryUrl` to the accounting service's append endpoint.

Each instance must process one entry at a time. Parallel processing across instances is allowed.
