# Ledger writer

The `ledger-entries` queue contains requests to append entries to the accounting ledger.
Set `LedgerEntryUrl` to the accounting service's append endpoint.

The ledger requires a single writer. The app must process strictly one entry at a time across all instances.
