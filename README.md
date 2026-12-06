# Provider Data Workbench

**A healthcare provider-directory operations console for reviewing roster deliveries against source evidence, correcting offices one at a time, and exporting traceable directory snapshots.**

**[Launch Live Interactive Browser Demo](https://mlow-io.github.io/provider-data-workbench/)** *(runs 100% client-side in your browser using the synthetic Middle Tennessee showcase—no Python or database setup required)*

## Core workflow: one office correction through approval

When a clinician practices at two offices and a payer directory disagrees on one office's phone number:

1. **Conflicting phone evidence:** Inspect the clinician's linked office (`NORTH` vs. `SOUTH`) side by side against retained roster and payer/reference artifacts.
2. **Scope-safe decision:** Record a phone selection on `NORTH` under optimistic snapshot locking—`SOUTH` stays untouched.
3. **Complete candidate & separate approval:** Build a derived candidate roster (`field_materialization.py`) that updates only that office's row, then review and approve it in a separate transition (`SOUTH` unchanged, stale snapshots rejected, exports pinned to the approved snapshot).

See [`field_materialization.py`](src/provider_data_workbench/work_queue/field_materialization.py), [`tests/test_field_materialization.py`](tests/test_field_materialization.py), and the [3-Minute Demo Walkthrough](docs/DEMO_WALKTHROUGH.md).

Payers and medical groups face strict **No Surprises Act** directory timelines (90-day verification, 2-business-day updates), yet routine roster spreadsheets frequently drop active clinics, invert directory exclusion flags (`Dir_Exclude_Flag = Y`), or disagree with NPPES/payer records on scheduling phone numbers.

Provider Data Workbench combines a deterministic Python/FastAPI/SQLite operations backend, the [`provider-network-intake`](https://github.com/mlow-io/provider-network-intake) schema-adaptation library, and a clean React + shadcn/ui workstation.

![Work queue KPI strip and discrepancy table](docs/images/workbench-overview.png)

## Local interface review

The [UI specification](docs/UI_SPEC.md) defines the shared typography, cards, spacing and evidence/action layout. In the Work Queue, inspect a case and choose **Open focused workspace** to view evidence and the existing decision form side by side. Switching layouts preserves the draft; a stale decision requires refreshing the case before retrying.

For a local synthetic preview, run `npm run dev --prefix web -- --host 127.0.0.1 --port 5181` and open `http://127.0.0.1:5181/?demo=1`. This mode stores demo state in the browser. API-backed mode uses the Python service described below. On a Mac with Google Chrome installed, browser checks can use `PDTL_BROWSER_CHANNEL=chrome npm run test:e2e --prefix web` without downloading another browser.

## Why it matters in healthcare operations

- **Holds incomplete deliveries before publication:** Recurring deliveries that omit an active office (such as Franklin Cool Springs Clinic in a partial EHR extract) are held automatically so they cannot silently replace the last approved directory.
- **Separates schema review from operational approval:** Powered by [`provider-network-intake`](https://github.com/mlow-io/provider-network-intake), analysts (or proposal-only AI/MCP tools) review renamed headers and inverted boolean flags once, then replay every future delivery deterministically with zero LLM calls.
- **Reviewed corrections become approved data, not just notes:** When the clinic roster and a payer directory disagree on an office phone, an operator picks the value, the workbench builds a complete candidate roster that changes only that office's row, and a separate approval promotes it with pinned lineage. A clinician's other offices are never touched, and NPI alone never selects an office.
- **Visual field-level triage & append-only audit trail:** Operators inspect exact before/after diffs (`Clinic Roster` vs `NPPES` / `Payer`), record outreach and corrections under optimistic concurrency, and export snapshot-pinned XLSX/JSON rosters scoped to an entire network or a single clinic.
- **NPI validation & bounded FHIR/NPPES support:** `provider-network-intake` and the directory read model validate 10-digit NPIs with the CMS ISO 7812 Luhn algorithm (`80840` prefix), while native workbench row interpretation (`interpretation.py`) enforces 10-digit numeric format; both paths conservatively interpret saved NPPES API 2.1 and FHIR R4 / Plan-Net 1.2.0 Bundles.
- **Provider evidence and review signals:** Displays checksum, licensure, enrollment, and directory evidence independently. An absent exclusion screen or address check stays unchecked. Suggests Commercial No Surprises Act, CMS Medicare Advantage, and Medicaid / TennCare MCO regimes heuristically from source/payer labels (confirm line of business); flags hospital-based taxonomies (`207P`, `2085R`, etc.) marked accepting new patients; classifies phone conflicts (`Toll-Free Number Present` vs. `Shared Number Prefix (NPA-NXX)` — relationship unverified); and isolates self-reported licensure from primary-source board verification (`PSV Required`).
- **Operations agent evaluation harness (synthetic):** Includes a read/propose-only investigation toolbox (`agent_ops_tools.py`) and 7-case evaluation runner (`provider-workbench evaluate-ops-agent --root .runtime/ops-eval-1`) testing office-scope isolation, prompt-injection resistance, held partial feeds, stale-snapshot conflicts, and idempotent timeout recovery. See [Operations Agent Evaluation](docs/OPS_AGENT_EVAL.md).
- **Payer publication audit (closed-loop drift tracking):** Compares dated external payer directory extracts or saved FHIR Plan-Net Bundles against explicitly approved roster baselines (`publication_audit.py`). Address mismatches or omissions on `full` snapshots can open `publication_drift` cases in the Work Queue, while `partial` or `unknown` snapshots remain `inconclusive` so missing rows are never falsely flagged as defects; subsequent agreeing snapshots verify and close the open drift case.

| Discrepancy Diff Inspector | Import & Schema Adaptation | Payer Publication Audit |
|---|---|---|
| ![Slide-over discrepancy inspector](docs/images/discrepancy-inspector.png) | ![Import and schema adaptation flow](docs/images/import-adapt.png) | ![Payer publication audit comparing approved rows to a stale snapshot](docs/images/publication-audit.png) |

## Architecture

```mermaid
flowchart LR
    Src[Clinic CSV / XLSX / FHIR Plan-Net / NPPES] --> Engine[provider-network-intake]
    Engine -->|Variant match + Luhn NPI check| API[FastAPI + SQLite Store]
    API -->|Missing clinics / bad rows| Held[Held Candidate Version]
    API -->|Reviewed approval| Export[Office or Network XLSX / JSON]
    UI[React · TypeScript · shadcn/ui] <--> API
```

## Quickstart

### 1. Run the full local workbench (Python 3.11+ & Node 22+)

```sh
git clone https://github.com/mlow-io/provider-data-workbench.git
cd provider-data-workbench
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -e '.[dev,intake]'
npm ci --prefix web
make workbench
```

*(Note: `[intake]` installs [`provider-network-intake`](https://github.com/mlow-io/provider-network-intake) directly from GitHub `main`—no separate local clone path required.)*

Open the printed local URL (`http://127.0.0.1:5173/`). Fresh demo workspaces launch pre-loaded with the synthetic **Cumberland Valley Medical Group** Middle Tennessee dataset (12 clinicians, 5 clinics, 5 active discrepancies, 1 verified correction, and 1 held partial feed).

### 2. Run the standalone interactive browser demo (no Python backend)

```sh
npm ci --prefix web
npm run build:demo --prefix web
npx --prefix web vite preview --outDir dist-demo
```

The static build runs an interactive in-memory replica of the Middle Tennessee showcase suitable for GitHub Pages or Vercel previews.

### 3. Headless pipeline validation & rehearsal

```sh
make validate
mkdir -p .runtime
provider-workbench rehearse-operations --root .runtime/rehearsal-1
```

## Documentation

- [Architecture Map](docs/ARCHITECTURE_MAP.md) — 1-page flow diagram, five logical contexts, and SQLite v14 table map
- [Architecture](docs/ARCHITECTURE.md) — System boundaries and `provider-network-intake` integration
- [Data Model](docs/DATA_MODEL.md) — Clinician/office/network separation, SQLite triggers, and quarantine rules
- [Healthcare Standards](docs/FHIR_AND_STANDARDS.md) — No Surprises Act SLAs, FHIR R4 / Plan-Net 1.2 subset, CMS NPI Luhn checks, and AI boundaries
- [API Reference](docs/API_REFERENCE.md) — REST endpoints and concurrency guards
- [3-Minute Demo Walkthrough](docs/DEMO_WALKTHROUGH.md) — Guided click-through of all five operator views

## Scope & non-goals

This is a single-user local engineering showcase using strictly synthetic records (`1990001xxx` Luhn-valid synthetic NPIs, `(615) 555-01xx` reserved numbers). It does not connect to live payer clearinghouses, certify state licensure/CAQH credentialing, or execute full HL7 FHIR terminology servers without external validation attachments.
