# Healthcare Standards & Regulatory Alignment

Provider Data Workbench models real operational workflows shaped by US healthcare directory mandates while explicitly scoping what this local prototype verifies versus what remains external.

## No Surprises Act (NSA) directory accuracy workflows

Under the federal No Surprises Act, health plans must verify provider directory listings at least every **90 days**, process provider-submitted directory updates within **2 business days**, and prevent patients from facing out-of-network balance billing caused by inaccurate in-network listings.

How the workbench models these controls:

- **SLA & freshness visibility:** Work Queue cases surface high-priority patient-facing contact discrepancies (`phone`, `directory_visible`) and overdue follow-up deadlines; the Provider Directory view tracks last-verified dates per clinician-location. (Note: the **High-Priority or Overdue** metric counts high-risk open cases and past-due follow-up dates, not an automated two-business-day statutory clock.)
- **Incomplete-delivery quality holds:** A partial clinic roster missing an entire site (such as `FRNK-WEST`) triggers `missing_keys` and `row_count_drift` holds so it cannot silently replace the last approved directory.
- **Accountable outreach & verification:** Phone corrections follow an explicit state machine (`new` → `triaged` → `approved` → `pending_verification` → `verified`), keeping local office outreach distinct from observed payer directory confirmation.

## CMS National Directory (NDH), FHIR R4 & Plan-Net 1.2.0

The workbench supports a documented **FHIR R4 (4.0.1) / Da Vinci PDEX Plan-Net (1.2.0) subset** for saved searchset Bundles alongside **CMS NPPES Registry API 2.1** lookups:

- **Supported resources:** `Practitioner`, `Organization`, `Location`, and `PractitionerRole`, preserving resource paths (`$.entry[i].resource`) and network extensions.
- **Conservative graph interpretation:** Unresolved references, unsupported extensions/modifiers (`modifierExtension`, `implicitRules`), and ambiguous multi-location or multi-network `PractitionerRole` bindings are retained as explicit findings rather than guessed.
- **Explicit non-conformance scope:** Built-in parsing checks structure and relationship cardinality; full HL7 FHIR validator / terminology server conformance requires attaching external `OperationOutcome` validation evidence.

## CMS NPI check-digit validation

Two distinct NPI validation paths operate in the workbench:

- **`provider-network-intake` & directory read model (`workbench_routes.py`):** Compute CMS ISO 7812 Luhn check-digit validation (`80840` prefix) via `is_valid_npi`.
- **Native workbench row interpretation (`interpretation.py`):** Validates 10-digit numeric format (`\d{10}`) without Luhn quarantine, so malformed non-10-digit NPIs are quarantined on intake while checksum validity is surfaced separately in the directory read model and intake engine.

Check-digit validity verifies numeric structure only, not live NPPES enumeration, state licensure, or CAQH credentialing.

## AI data boundaries and review authority

When optional AI mapping assistance (`provider-network-intake` MCP server or OpenAI-compatible / local Ollama endpoint) is enabled:

1. **Direct API prompts (`ResponsesProvider` / `OpenAICompatibleProvider`):** Include headers, field counts, and caller-curated guide excerpts only — never row-level values. Note that curated excerpts and reviewed definitions can still contain sensitive text if supplied by the caller.
2. **MCP previews (`provider-network-intake` MCP / `mcp_server.py`):** Expose bounded source row values to the connected client on a host-controlled interactive evidence surface; register only authorized data.
3. **Human review authority:** External agents can inspect deliveries and submit mapping proposals, **but have no review or dataset-approval authority**.
4. **Deterministic replay:** Once a human analyst reviews a variant, repeat deliveries execute deterministically in Python with zero model invocations.
