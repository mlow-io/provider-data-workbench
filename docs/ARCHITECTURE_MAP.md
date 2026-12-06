# Architecture Map

A concise guide to the five logical contexts in Provider Data Workbench, how data flows from source files to downstream exports and payer publication audits, and where state lives in SQLite schema v14.

## End-to-End Data Flow

```mermaid
flowchart LR
    Intake["1. Intake & Adaptation<br/>(CSV / XLSX / FHIR R4 / NPPES)"] -->|Deterministic schema mapping +<br/>Luhn & exclusion checks| Store["2. Approved Roster & Versions<br/>(ManagedFeed + ReviewWorkbook)"]
    Store -->|Incomplete office drop /<br/>malformed rows| Held["Held Candidate Version<br/>(Baseline Protected)"]
    Store -->|Explicit approval & pin| Approved["Approved Baseline Version<br/>(Snapshot-Pinned)"]
    Approved -->|Conflicting phone / domain signals| Queue["3. Work Queue & Phone Corrections<br/>(Optimistic Lock + Derived Candidate)"]
    Queue -->|Office-scoped materialization| Store
    Approved -->|JSON listing array /<br/>FHIR Plan-Net Bundle| PubAudit["4. Payer Publication Audit<br/>(Differs / Agrees / Inconclusive)"]
    PubAudit -->|Differs or missing from full snapshot| Queue
    Approved --> Export["5. Approved Directory & Exports<br/>(Network or Single-Clinic XLSX / JSON)"]
```

## Five Logical Contexts

| Context | Primary Modules | Responsibility |
|---|---|---|
| **Intake & Schema Adaptation** | `intake_adapter.py`, `interpretation.py`, `fhir_intake.py`, `domain_signals.py`, `intake_api.py` | Normalizes CSV/XLSX/FHIR R4/NPPES feeds via [`provider-network-intake`](https://github.com/mlow-io/provider-network-intake), enforces CMS Luhn NPI checks, preserves `Dir_Exclude_Flag` semantics, and quarantines invalid rows before candidate creation. |
| **Feed Governance & Baselines** | `managed_feed.py`, `review_workbook.py`, `intake_store.py`, `export.py` | Holds deliveries that drop active clinic offices or breach row-count thresholds, requires explicit approval transitions, and pins reviewed exports to exact snapshot hashes. |
| **Work Queue & Phone Corrections** | `field_reconciliation.py`, `field_materialization.py`, `outreach.py`, `workbench_routes.py`, `work_export.py` | Isolates discrepancies to exact `(practitioner, location)` scopes under optimistic version locking and materializes approved phone decisions into a new candidate delivery without touching sibling offices. |
| **Payer Publication Audit** | `publication_audit.py` (`PublicationAuditService`, `compare`, `extract_published_from_fhir_bundle`) | Compares dated external payer snapshots or saved FHIR Plan-Net Bundles against an approved baseline, blocks false omission defects on `partial`/`unknown` coverage, opens `publication_drift` Work Queue cases, and verifies closed drift on later agreeing snapshots. |
| **Agent Evaluation & UI** | `agent_ops_tools.py`, `agent_ops_eval.py`, `web/src/pages/*`, `web/src/demo/tennesseeSeed.ts` | Runs the read/propose-only 7-case agent evaluation harness alongside the React + shadcn/ui workbench (backed by FastAPI live routes or the static `?demo=1` in-browser showcase). |

## SQLite Storage Summary (`VERSION = 14`)

- **Core receipts, quarantine & feed versions:** `artifact`, `receipt`, `feed`, `feed_version`, `feed_decision`, `feed_review` (`intake_store.py`).
- **Triage & field remediation:** `work_case`, `case_event`, `field_decision`, `derived_feed_candidate` (append-only `case_event` timeline with SQLite triggers preventing updates/deletes).
- **Payer publication audit (`MIGRATION_14`):** `publication_audit_run`, `publication_audit_finding`, and `publication_audit_case_link` (protected by `BEFORE UPDATE` and `BEFORE DELETE` immutability triggers).

## Further Reading

- [Architecture Boundaries](ARCHITECTURE.md)
- [Data Model](DATA_MODEL.md)
- [REST API Reference](API_REFERENCE.md)
- [3-Minute Demo Walkthrough](DEMO_WALKTHROUGH.md)
