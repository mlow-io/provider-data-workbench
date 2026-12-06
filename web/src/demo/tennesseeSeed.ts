import { isValidNpi } from "@/lib/format";
import type {
  CaseActionInput,
  DirectoryRecord,
  ExportPreviewResult,
  FeedVersionDetail,
  IntakeSampleOption,
  IntakeSession,
  ManagedFeedSummary,
  PhoneCorrectionState,
  PhoneMaterialization,
  PhoneReviewScope,
  PhoneSourceOption,
  PhoneValue,
  PublicationAuditAddress,
  PublicationAuditFinding,
  PublicationAuditRun,
  RunPublicationAuditInput,
  SchemaCatalogStatus,
  SchemaVariantSummary,
  SourceSchemaInspection,
  SourceSchemaPreview,
  WorkCaseDetail,
  WorkCaseSummary,
  WorkbenchOverview,
} from "@/lib/types";

import {
  buildFourGateEvidence,
  classifyPhoneConflict,
  classifyRegulatoryRegime,
  classifyRegulatoryRegimes,
  isHospitalBasedTaxonomy,
  isAcceptingPanel,
} from "../lib/domainSignals";

export const SAMPLE_OPTIONS: IntakeSampleOption[] = [
  {
    id: "cumberland-monthly-known",
    title: "Cumberland Monthly Roster",
    subtitle: "Matches reviewed variant cumberland-ehr-roster offline (0 LLM calls).",
    filename: "cumberland-roster-nov-2026.csv",
    source: "cumberland-clinic",
    payer: "volunteer-ppo",
    sourceVersion: "2026-q4",
    profile: "flat",
    badge: "Known Variant · Model Off",
    payloadText: [
      "record_id,npi,provider_name,specialty,location_id,location_name,address,city,state,zip,phone,reference_phone,network_label,Dir_Exclude_Flag,source_updated_at",
      "CVMG-01,1990001012,Dr. Elena Morales MD,207Q00000X Family Medicine,NASH-MAIN,Nashville Midtown Clinic,2100 West End Ave Suite 400,Nashville,TN,37203,6155550142,6155550142,Volunteer Commercial PPO; MidSouth Medicare Advantage,N,2026-11-18",
      "CVMG-06,1990001061,Dr. Rachel Alvarez MD,207V00000X Obstetrics & Gynecology,NASH-MAIN,Nashville Midtown Clinic,2100 West End Ave Suite 400,Nashville,TN,37203,6155550106,,Volunteer Commercial PPO,Y,2026-11-18",
      "CVMG-08,1990001079,Dr. Priya Nair MD,207R00000X Internal Medicine,FRNK-WEST,Franklin Cool Springs Clinic,1550 Mallory Ln Suite 210,Franklin,TN,37067,6155550107,6155550107,Volunteer Commercial PPO,N,2026-11-18",
    ].join("\n"),
  },
  {
    id: "payer-delta-exclusion-trap",
    title: "Renamed Payer Delta (Exclusion Trap)",
    subtitle: "Renamed headers + inverted Dir_Exclude_Flag=Y + 1 invalid Luhn NPI.",
    filename: "midsouth-payer-delta.csv",
    source: "midsouth-payer",
    payer: "midsouth-ma",
    sourceVersion: "2026-11",
    profile: "flat",
    badge: "New Schema · Luhn + Flag Check",
    payloadText: [
      "Member_Record_ID,Clinician_NPI,Full_Name,NUCC_Taxonomy,Clinic_Code,Street_Addr,City,State,Postal_Code,Scheduling_Phone,Dir_Exclude_Flag,Updated_Date",
      "MS-101,1990001012,Dr. Elena Morales MD,207Q00000X Family Medicine,NASH-MAIN,2100 West End Ave Suite 400,Nashville,TN,37203,615-555-0142,N,2026-11-20",
      "MS-102,1990001061,Dr. Rachel Alvarez MD,207V00000X Obstetrics & Gynecology,NASH-MAIN,2100 West End Ave Suite 400,Nashville,TN,37203,615-555-0106,Y,2026-11-20",
      "MS-103,1234567890,Dr. Bad Checksum Example,207R00000X Internal Medicine,FRNK-WEST,1550 Mallory Ln Suite 210,Franklin,TN,37067,615-555-0199,N,2026-11-20",
    ].join("\n"),
  },
  {
    id: "fhir-plannet-bundle",
    title: "Saved FHIR R4 / Plan-Net Bundle",
    subtitle: "Conservative Practitioner, Location, Organization & PractitionerRole graph.",
    filename: "cumberland-plannet-bundle.json",
    source: "midsouth-fhir",
    profile: "fhir-plannet-r4",
    badge: "FHIR R4 · Plan-Net 1.2",
    payloadText: JSON.stringify(
      {
        resourceType: "Bundle",
        type: "searchset",
        entry: [
          {
            fullUrl: "https://example.invalid/fhir/Practitioner/elena-morales",
            resource: {
              resourceType: "Practitioner",
              id: "elena-morales",
              identifier: [{ system: "http://hl7.org/fhir/sid/us-npi", value: "1990001012" }],
              name: [{ text: "Dr. Elena Morales, MD" }],
            },
          },
          {
            fullUrl: "https://example.invalid/fhir/Location/nash-main",
            resource: {
              resourceType: "Location",
              id: "nash-main",
              name: "Nashville Midtown Clinic",
              address: {
                line: ["2100 West End Ave, Suite 400"],
                city: "Nashville",
                state: "TN",
                postalCode: "37203",
              },
              telecom: [{ system: "phone", value: "615-555-0142" }],
            },
          },
          {
            fullUrl: "https://example.invalid/fhir/Organization/volunteer-ppo",
            resource: {
              resourceType: "Organization",
              id: "volunteer-ppo",
              meta: {
                profile: [
                  "http://hl7.org/fhir/us/davinci-pdex-plan-net/StructureDefinition/plannet-Network|1.2.0",
                ],
              },
              name: "Volunteer Commercial PPO",
            },
          },
          {
            fullUrl: "https://example.invalid/fhir/PractitionerRole/morales-nash",
            resource: {
              resourceType: "PractitionerRole",
              id: "morales-nash",
              practitioner: { reference: "Practitioner/elena-morales" },
              location: [{ reference: "Location/nash-main" }],
              extension: [
                {
                  url: "http://hl7.org/fhir/us/davinci-pdex-plan-net/StructureDefinition/network-reference",
                  valueReference: { reference: "Organization/volunteer-ppo" },
                },
              ],
            },
          },
        ],
      },
      null,
      2
    ),
  },
];

interface DemoPhoneScope {
  clinician_id: string;
  clinician_label: string;
  location_id: string;
  location_code: string;
  location_label: string;
  options: PhoneSourceOption[];
  decision: PhoneReviewScope["decision"];
  revision: number;
}

interface DemoState {
  directory: DirectoryRecord[];
  cases: WorkCaseDetail[];
  variants: SchemaVariantSummary[];
  catalogRevision: number;
  feeds: ManagedFeedSummary[];
  versions: Record<string, FeedVersionDetail>;
  intakes: Record<string, { session: IntakeSession; rawText: string }>;
  phoneScopes: DemoPhoneScope[];
  /** Request key → result, so a retried request returns its original outcome. */
  phoneRequests: Record<string, { hash: string; versionId?: string }>;
  publicationAudits: PublicationAuditRun[];
}

const OKAFOR_NPI = "1990001038";
// Payer directory assertions for the two offices Dr. Okafor shares with the clinic roster.
const PAYER_DIRECTORY_PHONES: Array<{ code: string; label: string; phone: string }> = [
  { code: "BRNT-PARK", label: "Brentwood Maryland Farms", phone: "6155550139" },
  { code: "NASH-MAIN", label: "Nashville Midtown Clinic", phone: "6155550101" },
];

function buildPhoneScopes(rows: FeedVersionDetail["rows"]): DemoPhoneScope[] {
  return PAYER_DIRECTORY_PHONES.map((office, index) => {
    const roster = rows.find(
      (r) => r.normalized.npi === OKAFOR_NPI && r.normalized.location_id === office.code
    );
    if (!roster) throw new Error(`Demo roster lacks Dr. Okafor at ${office.code}`);
    return {
      clinician_id: "clin-okafor",
      clinician_label: "Dr. Samuel Okafor, MD",
      location_id: `loc-${office.code.toLowerCase()}`,
      location_code: office.code,
      location_label: office.label,
      decision: null,
      revision: 0,
      options: [
        {
          ref: `ref-volunteer-${office.code.toLowerCase()}`,
          source: "volunteer-directory",
          number: office.phone,
          extension: null,
          locator: `$[${index}]`,
          selectable: true,
          findings: [],
          from_approved_roster: false,
        },
        {
          ref: `ref-roster-${office.code.toLowerCase()}`,
          source: "cumberland-clinic",
          number: String(roster.normalized.phone ?? ""),
          extension: null,
          locator: roster.locator,
          selectable: true,
          findings: [],
          from_approved_roster: true,
        },
      ],
    };
  });
}

function phoneSnapshot(scope: DemoPhoneScope): string {
  return `demo-snap-${scope.location_code}-${scope.revision}`;
}

function samePhone(a: PhoneValue, b: PhoneValue): boolean {
  return a.number === b.number && (a.extension ?? null) === (b.extension ?? null);
}

function phoneScopeView(scope: DemoPhoneScope): PhoneReviewScope {
  const feed = state.feeds[0];
  const base = feed?.current_version ? state.versions[feed.current_version] : undefined;
  const values = new Set(scope.options.filter((o) => o.selectable).map((o) => `${o.number}|${o.extension}`));
  const candidates = Object.values(state.versions)
    .filter(
      (v) =>
        v.manifest?.materialization?.clinician_id === scope.clinician_id &&
        v.manifest.materialization.location_id === scope.location_id
    )
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map((v) => ({
      version_id: v.id,
      state: v.state,
      decision_id: v.manifest!.materialization!.decision_id,
      old_value: v.manifest!.materialization!.old_value,
      new_value: v.manifest!.materialization!.new_value,
    }));
  let correction: PhoneCorrectionState = { status: "not_selected" };
  if (!base) {
    correction = { status: "no_roster" };
  } else if (scope.decision) {
    const option = scope.options.find((o) => o.ref === scope.decision!.selected_ref);
    const row = base.rows.find(
      (r) =>
        r.problems.length === 0 &&
        r.normalized.npi === OKAFOR_NPI &&
        r.normalized.location_id === scope.location_code
    );
    if (!option || !row) {
      correction = { status: "ineligible", reason: "Reviewed identity must link exactly one eligible row in this dataset version" };
    } else {
      const old_value = { number: String(row.normalized.phone ?? ""), extension: (row.normalized.phone_extension as string | undefined) ?? null };
      const new_value = { number: option.number, extension: option.extension };
      correction = samePhone(old_value, new_value)
        ? { status: "no_change", reason: "Selected phone does not change this row" }
        : { status: "eligible", row_locator: row.locator, old_value, new_value };
    }
  }
  return {
    clinician_id: scope.clinician_id,
    clinician_label: scope.clinician_label,
    location_id: scope.location_id,
    location_label: scope.location_label,
    snapshot: phoneSnapshot(scope),
    inputs_fresh: true,
    status: scope.decision ? "selected" : "unreviewed",
    sources_agree: values.size <= 1,
    options: structuredClone(scope.options),
    decision: structuredClone(scope.decision),
    base_version: base?.id ?? null,
    correction,
    candidates,
  };
}

function buildInitialDirectory(): DirectoryRecord[] {
  return [
    {
      id: "1990001012:NASH-MAIN",
      provider_name: "Dr. Elena Morales, MD",
      npi: "1990001012",
      npi_luhn_valid: true,
      specialty: "207Q00000X · Family Medicine",
      location_code: "NASH-MAIN",
      location_name: "Nashville Midtown Clinic",
      address: "2100 West End Ave, Suite 400",
      city: "Nashville",
      state: "TN",
      zip: "37203",
      phone: "6155550101",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO", "MidSouth Medicare Advantage"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 1,
      primary_case_id: "case-cvmg-01",
      source: "cumberland-clinic",
    },
    {
      id: "1990001020:FRNK-WEST",
      provider_name: "Dr. Marcus Vance, DO",
      npi: "1990001020",
      npi_luhn_valid: true,
      specialty: "207R00000X · Internal Medicine",
      location_code: "FRNK-WEST",
      location_name: "Franklin Cool Springs Clinic",
      address: "1550 Mallory Ln, Suite 210",
      city: "Franklin",
      state: "TN",
      zip: "37067",
      phone: "6155550102",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 1,
      primary_case_id: "case-cvmg-02",
      source: "cumberland-clinic",
    },
    {
      id: "1990001046:MURF-EAST",
      provider_name: "Dr. Hannah Brooks, MD",
      npi: "1990001046",
      npi_luhn_valid: true,
      specialty: "208000000X · Pediatrics",
      location_code: "MURF-EAST",
      location_name: "Murfreesboro Medical Plaza",
      address: "1725 Medical Center Pkwy, Suite 300",
      city: "Murfreesboro",
      state: "TN",
      zip: "37129",
      phone: "8005550104",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 1,
      primary_case_id: "case-cvmg-04",
      source: "cumberland-clinic",
    },
    {
      id: "1990001053:HEND-LAKE",
      provider_name: "Dr. David Chen, MD",
      npi: "1990001053",
      npi_luhn_valid: true,
      specialty: "207X00000X · Orthopedic Surgery",
      location_code: "HEND-LAKE",
      location_name: "Hendersonville Indian Lake",
      address: "300 Indian Lake Blvd, Suite 150",
      city: "Hendersonville",
      state: "TN",
      zip: "37075",
      phone: "6155550105",
      phone_extension: null,
      networks: ["MidSouth Medicare Advantage"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 1,
      primary_case_id: "case-cvmg-05",
      source: "cumberland-clinic",
    },
    {
      id: "1990001061:NASH-MAIN",
      provider_name: "Dr. Rachel Alvarez, MD",
      npi: "1990001061",
      npi_luhn_valid: true,
      specialty: "207V00000X · Obstetrics & Gynecology",
      location_code: "NASH-MAIN",
      location_name: "Nashville Midtown Clinic",
      address: "2100 West End Ave, Suite 400",
      city: "Nashville",
      state: "TN",
      zip: "37203",
      phone: "6155550106",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO"],
      directory_visible: false,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 1,
      primary_case_id: "case-cvmg-06",
      source: "cumberland-clinic",
    },
    {
      id: "1990001038:BRNT-PARK",
      provider_name: "Dr. Samuel Okafor, MD",
      npi: "1990001038",
      npi_luhn_valid: true,
      specialty: "207RC0000X · Cardiovascular Disease",
      location_code: "BRNT-PARK",
      location_name: "Brentwood Maryland Farms",
      address: "5120 Maryland Way, Suite 120",
      city: "Brentwood",
      state: "TN",
      zip: "37027",
      phone: "6155550139",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO", "MidSouth Medicare Advantage"],
      directory_visible: true,
      verified_at: "2026-11-14T16:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
    {
      id: "1990001038:NASH-MAIN",
      provider_name: "Dr. Samuel Okafor, MD",
      npi: "1990001038",
      npi_luhn_valid: true,
      specialty: "207RC0000X · Cardiovascular Disease",
      location_code: "NASH-MAIN",
      location_name: "Nashville Midtown Clinic",
      address: "2100 West End Ave, Suite 400",
      city: "Nashville",
      state: "TN",
      zip: "37203",
      phone: "6155550101",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO", "MidSouth Medicare Advantage"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
    {
      id: "1990001079:FRNK-WEST",
      provider_name: "Dr. Priya Nair, MD",
      npi: "1990001079",
      npi_luhn_valid: true,
      specialty: "207R00000X · Internal Medicine",
      location_code: "FRNK-WEST",
      location_name: "Franklin Cool Springs Clinic",
      address: "1550 Mallory Ln, Suite 210",
      city: "Franklin",
      state: "TN",
      zip: "37067",
      phone: "6155550107",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
    {
      id: "1990001079:BRNT-PARK",
      provider_name: "Dr. Priya Nair, MD",
      npi: "1990001079",
      npi_luhn_valid: true,
      specialty: "207R00000X · Internal Medicine",
      location_code: "BRNT-PARK",
      location_name: "Brentwood Maryland Farms",
      address: "5120 Maryland Way, Suite 120",
      city: "Brentwood",
      state: "TN",
      zip: "37027",
      phone: "6155550103",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
    {
      id: "1990001087:MURF-EAST",
      provider_name: "Dr. Caleb Wright, MD",
      npi: "1990001087",
      npi_luhn_valid: true,
      specialty: "207Q00000X · Family Medicine",
      location_code: "MURF-EAST",
      location_name: "Murfreesboro Medical Plaza",
      address: "1725 Medical Center Pkwy, Suite 300",
      city: "Murfreesboro",
      state: "TN",
      zip: "37129",
      phone: "6155550108",
      phone_extension: null,
      networks: ["MidSouth Medicare Advantage"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
    {
      id: "1990001095:HEND-LAKE",
      license_state: "KY",
      provider_name: "Naomi Foster, APRN",
      npi: "1990001095",
      npi_luhn_valid: true,
      specialty: "363LF0000X · Family Nurse Practitioner",
      location_code: "HEND-LAKE",
      location_name: "Hendersonville Indian Lake",
      address: "300 Indian Lake Blvd, Suite 150",
      city: "Hendersonville",
      state: "TN",
      zip: "37075",
      phone: "6155550109",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO", "MidSouth Medicare Advantage"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
    {
      id: "1990001103:NASH-MAIN",
      provider_name: "Dr. Jordan Patel, MD",
      npi: "1990001103",
      npi_luhn_valid: true,
      specialty: "207RC0000X · Cardiovascular Disease",
      location_code: "NASH-MAIN",
      location_name: "Nashville Midtown Clinic",
      address: "2100 West End Ave, Suite 400",
      city: "Nashville",
      state: "TN",
      zip: "37203",
      phone: "6155550110",
      phone_extension: null,
      networks: ["MidSouth Medicare Advantage"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
    {
      id: "1990001111:MURF-EAST",
      provider_name: "Tessa Gallagher, PA-C",
      npi: "1990001111",
      npi_luhn_valid: true,
      specialty: "363A00000X · Physician Assistant",
      location_code: "MURF-EAST",
      location_name: "Murfreesboro Medical Plaza",
      address: "1725 Medical Center Pkwy, Suite 300",
      city: "Murfreesboro",
      state: "TN",
      zip: "37129",
      phone: "6155550111",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
    {
      id: "1990001111:FRNK-WEST",
      provider_name: "Tessa Gallagher, PA-C",
      npi: "1990001111",
      npi_luhn_valid: true,
      specialty: "363A00000X · Physician Assistant",
      location_code: "FRNK-WEST",
      location_name: "Franklin Cool Springs Clinic",
      address: "1550 Mallory Ln, Suite 210",
      city: "Franklin",
      state: "TN",
      zip: "37067",
      phone: "6155550114",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
    {
      id: "1990001129:BRNT-PARK",
      provider_name: "Dr. Owen Reynolds, MD",
      npi: "1990001129",
      npi_luhn_valid: true,
      panel_status: "newpt",
      specialty: "2085R0202X · Diagnostic Radiology",
      location_code: "BRNT-PARK",
      location_name: "Brentwood Maryland Farms",
      address: "5120 Maryland Way, Suite 120",
      city: "Brentwood",
      state: "TN",
      zip: "37027",
      phone: "6155550112",
      phone_extension: null,
      networks: ["Volunteer Commercial PPO", "MidSouth Medicare Advantage"],
      directory_visible: true,
      verified_at: "2026-11-02T14:00:00+00:00",
      open_issues: 0,
      primary_case_id: null,
      source: "cumberland-clinic",
    },
  ];
}

function buildInitialCases(): WorkCaseDetail[] {
  return [
    {
      id: "case-cvmg-01",
      kind: "correction",
      provider_name: "Dr. Elena Morales, MD",
      npi: "1990001012",
      location_id: "cumberland-clinic:NASH-MAIN",
      location_code: "NASH-MAIN",
      location_label: "Nashville Midtown Clinic",
      clinic_name: "Nashville Midtown Clinic",
      field_name: "phone",
      issue: "Location phone differs from submitted clinic reference",
      risk_level: "high",
      risk_reason: "Patients dialing published number reach legacy routing; confirm commercial line of business before applying NSA 2-business-day update timeline",
      status: "new",
      owner: null,
      follow_up: "2026-11-23",
      version: 0,
      proposal: null,
      observed: null,
      listing_value: "6155550101",
      reference_value: "6155550142",
      source: "cumberland-clinic",
      created_at: "2026-11-16T14:00:00+00:00",
      updated_at: "2026-11-20T09:15:00+00:00",
      evidence: {
        designation: "synthetic",
        listing_value: "6155550101",
        reference_value: "6155550142",
        location_id: "cumberland-clinic:NASH-MAIN",
        locator: "row:2",
        source: "cumberland-clinic",
        provider_id: "NPI:1990001012",
        receipt_id: "rcpt-v1",
        observation_id: "obs-cvmg-01",
        retrieved_at: "2026-11-16T14:00:00+00:00",
        normalized: {
          record_id: "CVMG-01",
          npi: "1990001012",
          provider_name: "Dr. Elena Morales, MD",
          specialty: "207Q00000X · Family Medicine",
          location_id: "NASH-MAIN",
          address: "2100 West End Ave, Suite 400",
          city: "Nashville",
          state: "TN",
          zip: "37203",
          phone: "6155550101",
          reference_phone: "6155550142",
        },
        original: {
          record_id: "CVMG-01",
          npi: "1990001012",
          provider_name: "Dr. Elena Morales, MD",
          location_id: "NASH-MAIN",
          phone: "6155550101",
          reference_phone: "6155550142",
          Dir_Exclude_Flag: "N",
        },
      },
      history: [],
    },
    {
      id: "case-cvmg-02",
      kind: "correction",
      provider_name: "Dr. Marcus Vance, DO",
      npi: "1990001020",
      location_id: "cumberland-clinic:FRNK-WEST",
      location_code: "FRNK-WEST",
      location_label: "Franklin Cool Springs Clinic",
      clinic_name: "Franklin Cool Springs Clinic",
      field_name: "phone",
      issue: "Location phone differs from submitted clinic reference",
      risk_level: "high",
      risk_reason: "Patients may be unable to reach Cool Springs Internal Medicine scheduling",
      status: "triaged",
      owner: "K. Patel",
      follow_up: "2026-11-24",
      version: 3,
      proposal: null,
      observed: null,
      listing_value: "6155550102",
      reference_value: "6155550188",
      source: "cumberland-clinic",
      created_at: "2026-11-12T10:00:00+00:00",
      updated_at: "2026-11-18T15:35:00+00:00",
      evidence: {
        designation: "synthetic",
        listing_value: "6155550102",
        reference_value: "6155550188",
        location_id: "cumberland-clinic:FRNK-WEST",
        locator: "row:3",
        source: "cumberland-clinic",
        provider_id: "NPI:1990001020",
        receipt_id: "rcpt-v1",
        observation_id: "obs-cvmg-02",
        normalized: {
          record_id: "CVMG-02",
          npi: "1990001020",
          provider_name: "Dr. Marcus Vance, DO",
          specialty: "207R00000X · Internal Medicine",
          location_id: "FRNK-WEST",
          address: "1550 Mallory Ln, Suite 210",
          city: "Franklin",
          state: "TN",
          zip: "37067",
          phone: "6155550102",
          reference_phone: "6155550188",
        },
        original: {
          record_id: "CVMG-02",
          npi: "1990001020",
          provider_name: "Dr. Marcus Vance, DO",
          location_id: "FRNK-WEST",
          phone: "6155550102",
          reference_phone: "6155550188",
        },
      },
      history: [
        {
          id: 1,
          case_id: "case-cvmg-02",
          action: "assign",
          actor: "K. Patel",
          reason: "Assign Cool Springs clinic outreach",
          payload: { owner: "K. Patel", follow_up: "2026-11-24" },
          from_status: "new",
          to_status: "new",
          occurred_at: "2026-11-17T13:00:00+00:00",
        },
        {
          id: 2,
          case_id: "case-cvmg-02",
          action: "outreach",
          actor: "K. Patel",
          reason: "Called Franklin front desk; line went to voicemail",
          payload: { method: "phone", outcome: "no_answer", contact_target: "Franklin Cool Springs Desk" },
          from_status: "new",
          to_status: "new",
          occurred_at: "2026-11-18T15:30:00+00:00",
        },
        {
          id: 3,
          case_id: "case-cvmg-02",
          action: "triage",
          actor: "K. Patel",
          reason: "Confirmed mismatch against EHR intake; awaiting callback",
          payload: {},
          from_status: "new",
          to_status: "triaged",
          occurred_at: "2026-11-18T15:35:00+00:00",
        },
      ],
    },
    {
      id: "case-cvmg-04",
      kind: "correction",
      provider_name: "Dr. Hannah Brooks, MD",
      npi: "1990001046",
      location_id: "cumberland-clinic:MURF-EAST",
      location_code: "MURF-EAST",
      location_label: "Murfreesboro Medical Plaza",
      clinic_name: "Murfreesboro Medical Plaza",
      field_name: "phone",
      issue: "Location phone differs from submitted clinic reference",
      risk_level: "high",
      risk_reason: "Submitted to payer directory team; awaiting payer directory confirmation",
      status: "pending_verification",
      owner: "J. Carter",
      follow_up: "2026-11-24",
      version: 4,
      proposal: "6155550144",
      observed: null,
      listing_value: "8005550104",
      reference_value: "6155550144",
      source: "cumberland-clinic",
      created_at: "2026-11-14T09:00:00+00:00",
      updated_at: "2026-11-19T17:10:00+00:00",
      evidence: {
        designation: "synthetic",
        listing_value: "8005550104",
        reference_value: "6155550144",
        location_id: "cumberland-clinic:MURF-EAST",
        locator: "row:5",
        source: "cumberland-clinic",
        provider_id: "NPI:1990001046",
        receipt_id: "rcpt-v1",
        observation_id: "obs-cvmg-04",
        normalized: {
          record_id: "CVMG-04",
          npi: "1990001046",
          provider_name: "Dr. Hannah Brooks, MD",
          specialty: "208000000X · Pediatrics",
          location_id: "MURF-EAST",
          address: "1725 Medical Center Pkwy, Suite 300",
          city: "Murfreesboro",
          state: "TN",
          zip: "37129",
          phone: "8005550104",
          reference_phone: "6155550144",
        },
        original: {
          record_id: "CVMG-04",
          npi: "1990001046",
          provider_name: "Dr. Hannah Brooks, MD",
          location_id: "MURF-EAST",
          phone: "8005550104",
          reference_phone: "6155550144",
        },
      },
      history: [
        {
          id: 1,
          case_id: "case-cvmg-04",
          action: "assign",
          actor: "J. Carter",
          reason: "Assign Murfreesboro pediatrics correction",
          payload: { owner: "J. Carter" },
          from_status: "new",
          to_status: "new",
          occurred_at: "2026-11-17T10:00:00+00:00",
        },
        {
          id: 2,
          case_id: "case-cvmg-04",
          action: "triage",
          actor: "J. Carter",
          reason: "Validated direct scheduling number with clinic desk",
          payload: {},
          from_status: "new",
          to_status: "triaged",
          occurred_at: "2026-11-18T11:00:00+00:00",
        },
        {
          id: 3,
          case_id: "case-cvmg-04",
          action: "approve",
          actor: "Operations Lead",
          reason: "Approve Murfreesboro phone update",
          payload: { proposal: "6155550144" },
          from_status: "triaged",
          to_status: "approved",
          occurred_at: "2026-11-19T14:20:00+00:00",
        },
        {
          id: 4,
          case_id: "case-cvmg-04",
          action: "submit",
          actor: "Operations Lead",
          reason: "Submitted update to Volunteer Commercial PPO directory queue",
          payload: { submission_reference: "VOL-2026-1119-MURF" },
          from_status: "approved",
          to_status: "pending_verification",
          occurred_at: "2026-11-19T17:10:00+00:00",
        },
      ],
    },
    {
      id: "case-cvmg-05",
      kind: "qa",
      provider_name: "Dr. David Chen, MD",
      npi: "1990001053",
      location_id: "cumberland-clinic:HEND-LAKE",
      location_code: "HEND-LAKE",
      location_label: "Hendersonville Indian Lake",
      clinic_name: "Hendersonville Indian Lake",
      field_name: "address",
      issue: "Suite mismatch between clinic EHR (Suite 150) and NPPES (Suite 155)",
      risk_level: "medium",
      risk_reason: "Address discrepancy affects patient wayfinding and mail delivery",
      status: "needs_information",
      owner: "Directory Ops",
      follow_up: "2026-11-25",
      version: 1,
      proposal: null,
      observed: null,
      listing_value: "300 Indian Lake Blvd, Suite 150",
      reference_value: "300 Indian Lake Blvd, Suite 155",
      source: "cumberland-clinic",
      created_at: "2026-11-15T11:00:00+00:00",
      updated_at: "2026-11-19T09:40:00+00:00",
      evidence: {
        designation: "synthetic",
        listing_value: "300 Indian Lake Blvd, Suite 150",
        reference_value: "300 Indian Lake Blvd, Suite 155",
        location_id: "cumberland-clinic:HEND-LAKE",
        locator: "row:6",
        source: "cumberland-clinic",
        provider_id: "NPI:1990001053",
        receipt_id: "rcpt-v1",
        observation_id: "obs-cvmg-05",
        normalized: {
          record_id: "CVMG-05",
          npi: "1990001053",
          provider_name: "Dr. David Chen, MD",
          specialty: "207X00000X · Orthopedic Surgery",
          location_id: "HEND-LAKE",
          address: "300 Indian Lake Blvd, Suite 150",
          city: "Hendersonville",
          state: "TN",
          zip: "37075",
          phone: "6155550105",
        },
        original: {
          record_id: "CVMG-05",
          npi: "1990001053",
          provider_name: "Dr. David Chen, MD",
          location_id: "HEND-LAKE",
          address: "300 Indian Lake Blvd, Suite 150",
        },
      },
      history: [
        {
          id: 1,
          case_id: "case-cvmg-05",
          action: "needs_information",
          actor: "Directory Ops",
          reason: "NPPES shows Suite 155 while clinic EHR lists Suite 150; requested lease confirmation",
          payload: {},
          from_status: "new",
          to_status: "needs_information",
          occurred_at: "2026-11-19T09:40:00+00:00",
        },
      ],
    },
    {
      id: "case-cvmg-06",
      kind: "qa",
      provider_name: "Dr. Rachel Alvarez, MD",
      npi: "1990001061",
      location_id: "cumberland-clinic:NASH-MAIN",
      location_code: "NASH-MAIN",
      location_label: "Nashville Midtown Clinic",
      clinic_name: "Nashville Midtown Clinic",
      field_name: "directory_visible",
      issue: "Confirm directory suppression flag (Dir_Exclude_Flag = Y)",
      risk_level: "medium",
      risk_reason: "Suppression hides clinician from public search without terminating participation",
      status: "new",
      owner: null,
      follow_up: null,
      version: 0,
      proposal: null,
      observed: null,
      listing_value: "Listed (true)",
      reference_value: "Excluded (false · Dir_Exclude_Flag=Y)",
      source: "cumberland-clinic",
      created_at: "2026-11-16T14:00:00+00:00",
      updated_at: "2026-11-16T14:00:00+00:00",
      evidence: {
        designation: "synthetic",
        listing_value: "Listed (true)",
        reference_value: "Excluded (false)",
        location_id: "cumberland-clinic:NASH-MAIN",
        locator: "row:7",
        source: "cumberland-clinic",
        provider_id: "NPI:1990001061",
        receipt_id: "rcpt-v1",
        observation_id: "obs-cvmg-06",
        normalized: {
          record_id: "CVMG-06",
          npi: "1990001061",
          provider_name: "Dr. Rachel Alvarez, MD",
          specialty: "207V00000X · Obstetrics & Gynecology",
          location_id: "NASH-MAIN",
          directory_visible: false,
          phone: "6155550106",
        },
        original: {
          record_id: "CVMG-06",
          npi: "1990001061",
          provider_name: "Dr. Rachel Alvarez, MD",
          location_id: "NASH-MAIN",
          Dir_Exclude_Flag: "Y",
        },
      },
      history: [],
    },
    {
      id: "case-cvmg-03",
      kind: "correction",
      provider_name: "Dr. Samuel Okafor, MD",
      npi: "1990001038",
      location_id: "cumberland-clinic:BRNT-PARK",
      location_code: "BRNT-PARK",
      location_label: "Brentwood Maryland Farms",
      clinic_name: "Brentwood Maryland Farms",
      field_name: "phone",
      issue: "Location phone differs from submitted clinic reference",
      risk_level: "high",
      risk_reason: "Verified updated cardiology scheduling line in payer directory",
      status: "verified",
      owner: "J. Carter",
      follow_up: null,
      version: 6,
      proposal: "6155550139",
      observed: "6155550139",
      listing_value: "6155550103",
      reference_value: "6155550139",
      source: "cumberland-clinic",
      created_at: "2026-11-05T10:00:00+00:00",
      updated_at: "2026-11-14T16:00:00+00:00",
      evidence: {
        designation: "synthetic",
        listing_value: "6155550103",
        reference_value: "6155550139",
        location_id: "cumberland-clinic:BRNT-PARK",
        locator: "row:4",
        source: "cumberland-clinic",
        provider_id: "NPI:1990001038",
        receipt_id: "rcpt-v1",
        observation_id: "obs-cvmg-03",
        retrieved_at: "2026-11-05T10:00:00+00:00",
        normalized: {
          record_id: "CVMG-03",
          npi: "1990001038",
          provider_name: "Dr. Samuel Okafor, MD",
          specialty: "207RC0000X · Cardiovascular Disease",
          location_id: "BRNT-PARK",
          address: "5120 Maryland Way, Suite 120",
          city: "Brentwood",
          state: "TN",
          zip: "37027",
          phone: "6155550103",
          reference_phone: "6155550139",
        },
        original: {
          record_id: "CVMG-03",
          npi: "1990001038",
          provider_name: "Dr. Samuel Okafor, MD",
          location_id: "BRNT-PARK",
          phone: "6155550103",
          reference_phone: "6155550139",
        },
      },
      history: [
        {
          id: 1,
          case_id: "case-cvmg-03",
          action: "assign",
          actor: "J. Carter",
          reason: "Assign Brentwood cardiology verification",
          payload: { owner: "J. Carter" },
          from_status: "new",
          to_status: "new",
          occurred_at: "2026-11-08T10:00:00+00:00",
        },
        {
          id: 2,
          case_id: "case-cvmg-03",
          action: "outreach",
          actor: "J. Carter",
          reason: "Practice manager confirmed updated scheduling line",
          payload: {
            method: "phone",
            outcome: "response_received",
            reported_phone: "6155550139",
            contact_target: "Brentwood Practice Manager",
          },
          from_status: "new",
          to_status: "new",
          occurred_at: "2026-11-10T16:15:00+00:00",
        },
        {
          id: 3,
          case_id: "case-cvmg-03",
          action: "triage",
          actor: "J. Carter",
          reason: "Evidence complete from office manager",
          payload: {},
          from_status: "new",
          to_status: "triaged",
          occurred_at: "2026-11-10T16:20:00+00:00",
        },
        {
          id: 4,
          case_id: "case-cvmg-03",
          action: "approve",
          actor: "Operations Lead",
          reason: "Approve verified Brentwood phone correction",
          payload: { proposal: "6155550139" },
          from_status: "triaged",
          to_status: "approved",
          occurred_at: "2026-11-11T09:00:00+00:00",
        },
        {
          id: 5,
          case_id: "case-cvmg-03",
          action: "submit",
          actor: "Operations Lead",
          reason: "Submitted to Volunteer PPO roster portal",
          payload: { submission_reference: "VOL-2026-1111-BRNT" },
          from_status: "approved",
          to_status: "pending_verification",
          occurred_at: "2026-11-11T09:15:00+00:00",
        },
        {
          id: 6,
          case_id: "case-cvmg-03",
          action: "verify",
          actor: "Operations Lead",
          reason: "Observed updated phone in payer directory extract",
          payload: { observed: "6155550139", verification_note: "Verified on Nov 14 payer extract" },
          from_status: "pending_verification",
          to_status: "verified",
          occurred_at: "2026-11-14T16:00:00+00:00",
        },
      ],
    },
  ];
}

function enrichDirectoryRow(row: DirectoryRecord): DirectoryRecord {
  const networks = [...row.networks];
  if (
    (row.npi === "1990001046" || row.npi === "1990001095") &&
    !networks.includes("TennCare Community Plan")
  ) {
    networks.push("TennCare Community Plan");
  }
  const accepting = isAcceptingPanel(row.panel_status);
  const hbLeak = isHospitalBasedTaxonomy(row.specialty) && row.directory_visible && accepting === true;
  const licenseState = row.license_state;
  const fourGate = buildFourGateEvidence({
    npi: row.npi,
    npiLuhnValid: row.npi_luhn_valid,
    practiceState: row.state,
    licenseState,
    psvVerified: false,
    acceptingNewPatients: accepting,
    hospitalBasedNewptLeak: hbLeak,
  });
  return {
    ...row,
    networks,
    regulatory_regimes: classifyRegulatoryRegimes(networks, row.source),
    hospital_based_newpt_risk: hbLeak,
    licensure_psv_status: fourGate.gate2_licensure.status,
    four_gate_evidence: fourGate,
  };
}

function enrichWorkCase(c: WorkCaseDetail, directory: DirectoryRecord[]): WorkCaseDetail {
  const matchingDir = directory.find(
    (d) => d.npi === c.npi && d.location_code === c.location_code
  );
  const netHint = matchingDir?.networks[0] ?? c.source;
  const regime = classifyRegulatoryRegime(netHint);
  const phoneConflict =
    c.field_name === "phone" ? classifyPhoneConflict(c.listing_value, c.reference_value) : null;
  const norm = (c.evidence?.normalized ?? {}) as Record<string, unknown>;
  const specialty = String(norm.specialty ?? matchingDir?.specialty ?? "");
  const visible = norm.directory_visible === undefined ? true : Boolean(norm.directory_visible);
  const accepting = isAcceptingPanel(norm.panel_status ?? norm.accepting_new_patients ?? matchingDir?.panel_status);
  const hbRisk = isHospitalBasedTaxonomy(specialty) && visible && accepting === true;
  const practiceState = String(norm.state ?? matchingDir?.state ?? "");
  const licenseState = String(norm.license_state ?? matchingDir?.license_state ?? "");
  const fourGate = buildFourGateEvidence({
    npi: c.npi,
    npiLuhnValid: Boolean(c.npi && isValidNpi(c.npi)),
    practiceState,
    licenseState,
    psvVerified: false,
    acceptingNewPatients: accepting,
    hospitalBasedNewptLeak: hbRisk,
  });
  return {
    ...c,
    regulatory_regime: regime,
    phone_conflict: phoneConflict,
    hospital_based_newpt_risk: hbRisk,
    four_gate_evidence: fourGate,
  };
}

function buildInitialState(): DemoState {
  const directory = buildInitialDirectory().map(enrichDirectoryRow);
  const initialVariant: SchemaVariantSummary = {
    id: "var-cumberland-ehr-2026q4",
    source: "cumberland-clinic",
    payer: "volunteer-ppo",
    network: null,
    source_version: "2026-q4",
    contract: "payer-network-roster/1",
    grain: "practitioner_office",
    headers: [
      "record_id",
      "npi",
      "provider_name",
      "specialty",
      "location_id",
      "location_name",
      "address",
      "city",
      "state",
      "zip",
      "phone",
      "reference_phone",
      "network_label",
      "Dir_Exclude_Flag",
      "source_updated_at",
    ],
    mapping: {
      record_id: "record_id",
      practitioner_npi: "npi",
      provider_name: "provider_name",
      specialty: "specialty",
      location_id: "location_id",
      address: "address",
      city: "city",
      state: "state",
      zip: "zip",
      phone: "phone",
      directory_visible: "Dir_Exclude_Flag",
      source_updated_at: "source_updated_at",
    },
    transforms: {
      phone: [{ op: "phone_us" }],
      zip: [{ op: "zip_us" }],
      state: [{ op: "state_us" }],
      directory_visible: [{ op: "value_map", values: { Y: false, N: true } }],
      source_updated_at: [{ op: "date", format: "%Y-%m-%d" }],
    },
    source_notes: {
      "cumberland-ehr-guide-2026q4":
        "Cumberland EHR export guide 2026-q4: Dir_Exclude_Flag=Y suppresses public directory visibility without ending network participation.",
    },
  };

  // The directory shows Okafor's payer-verified Brentwood phone; the approved roster
  // file still carries the clinic's original value until a reviewed correction lands.
  const rosterPhone = (item: DirectoryRecord) =>
    item.id === `${OKAFOR_NPI}:BRNT-PARK` ? "6155550103" : item.phone;
  const v1Rows = directory.map((item, idx) => ({
    locator: `row:${idx + 2}`,
    original: {
      record_id: `CVMG-${String(idx + 1).padStart(2, "0")}`,
      npi: item.npi,
      provider_name: item.provider_name,
      location_id: item.location_code,
      location_name: item.location_name,
      phone: rosterPhone(item),
      Dir_Exclude_Flag: item.directory_visible ? "N" : "Y",
    },
    normalized: {
      record_id: `CVMG-${String(idx + 1).padStart(2, "0")}`,
      npi: item.npi,
      provider_name: item.provider_name,
      location_id: item.location_code,
      address: item.address,
      city: item.city,
      state: item.state,
      zip: item.zip,
      phone: rosterPhone(item),
    },
    problems: [],
    comparison: "new",
  }));

  const v2Rows = directory
    .filter((item) => item.location_code !== "FRNK-WEST")
    .map((item, idx) => ({
      locator: `row:${idx + 2}`,
      original: {
        record_id: `CVMG-${String(idx + 1).padStart(2, "0")}`,
        npi: item.npi,
        provider_name: item.provider_name,
        location_id: item.location_code,
        phone: item.npi === "1990001012" ? "6155550142" : item.phone,
      },
      normalized: {
        record_id: `CVMG-${String(idx + 1).padStart(2, "0")}`,
        npi: item.npi,
        provider_name: item.provider_name,
        location_id: item.location_code,
        address: item.address,
        city: item.city,
        state: item.state,
        zip: item.zip,
        phone: item.npi === "1990001012" ? "6155550142" : item.phone,
      },
      problems: [] as string[],
      comparison: item.npi === "1990001012" ? "changed" : "unchanged",
    }));

  v2Rows.push({
    locator: "row:14",
    original: {
      record_id: "CVMG-ERR-99",
      npi: "199000199",
      provider_name: "Dr. Malformed Roster Entry",
      location_id: "NASH-MAIN",
      phone: "615-55",
    },
    normalized: {
      record_id: "CVMG-ERR-99",
      npi: "199000199",
      provider_name: "Dr. Malformed Roster Entry",
      location_id: "NASH-MAIN",
      address: "2100 West End Ave, Suite 400",
      city: "Nashville",
      state: "TN",
      zip: "37203",
      phone: "61555",
    },
    problems: ["NPI must contain ten digits", "Phone must contain ten digits"],
    comparison: "new",
  });

  const feedId = "feed-cumberland-monthly";
  const v1Id = "ver-2026-11-02";
  const v2Id = "ver-2026-11-16";

  return {
    directory,
    cases: buildInitialCases().map((c) => enrichWorkCase(c, directory)),
    variants: [initialVariant],
    catalogRevision: 1,
    feeds: [
      {
        id: feedId,
        name: "Cumberland Valley Monthly Roster",
        source: "cumberland-clinic",
        scope: "weekly-tn-roster",
        current_version: v1Id,
        config: {
          owner: "Directory Ops (TN)",
          enabled: true,
          start_date: "2026-11-02",
        },
        versions: [
          {
            id: v2Id,
            created_at: "2026-11-16T14:00:00+00:00",
            state: "candidate",
            delivery_id: "cumberland-2026-11-16",
            period: "2026-11-16",
            kind: "source_delivery",
          },
          {
            id: v1Id,
            created_at: "2026-11-02T14:00:00+00:00",
            state: "approved",
            delivery_id: "cumberland-2026-11-02",
            period: "2026-11-02",
            kind: "source_delivery",
          },
        ],
      },
    ],
    versions: {
      [v1Id]: {
        id: v1Id,
        feed_id: feedId,
        state: "approved",
        current_version: v1Id,
        created_at: "2026-11-02T14:00:00+00:00",
        row_count: v1Rows.length,
        delivery: {
          delivery_id: "cumberland-2026-11-02",
          period: "2026-11-02",
          as_of: "2026-11-02",
          filename: "cumberland-2026-11-02.csv",
        },
        decision: {
          decision: "approved",
          actor: "Operations Lead",
          reason: "All 15 baseline Cumberland listings verified across 5 Middle TN clinics",
          created_at: "2026-11-02T14:15:00+00:00",
        },
        review: [],
        report_hash: "hash-v1-baseline",
        report: {
          counts: { raw: 15, valid: 15, quarantined: 0, unique: 15 },
          findings: [
            {
              code: "first_version",
              severity: "warning",
              message: "Initial approved baseline; subsequent deliveries compare against this snapshot.",
            },
          ],
          comparison: {
            counts: { new: 15, changed: 0, unchanged: 0, unresolved: 0 },
            missing_from_this_delivery: 0,
          },
        },
        rows: v1Rows,
      },
      [v2Id]: {
        id: v2Id,
        feed_id: feedId,
        state: "candidate",
        current_version: v1Id,
        created_at: "2026-11-16T14:00:00+00:00",
        row_count: v2Rows.length,
        delivery: {
          delivery_id: "cumberland-2026-11-16",
          period: "2026-11-16",
          as_of: "2026-11-16",
          filename: "cumberland-2026-11-16.csv",
        },
        decision: null,
        review: [],
        report_hash: "hash-v2-candidate",
        report: {
          counts: { raw: 13, valid: 12, quarantined: 1, unique: 12 },
          findings: [
            {
              code: "missing_keys",
              severity: "hold",
              message:
                "3 listings from Franklin Cool Springs Clinic (FRNK-WEST) are missing from this delivery; held so active clinic offices are not silently dropped.",
            },
            {
              code: "row_count_drift",
              severity: "hold",
              message: "Raw row count changed by 13.3% relative to approved baseline v1.",
            },
            {
              code: "quarantine",
              severity: "hold",
              message: "1 malformed row (CVMG-ERR-99 at row:14) quarantined with invalid NPI and phone.",
            },
          ],
          comparison: {
            counts: { new: 0, changed: 1, unchanged: 11, unresolved: 0 },
            missing_from_this_delivery: 3,
          },
        },
        rows: v2Rows,
      },
    },
    intakes: {},
    phoneScopes: buildPhoneScopes(v1Rows),
    phoneRequests: {},
    publicationAudits: [],
  };
}

let state: DemoState = buildInitialState();

export function resetDemoState(): void {
  state = buildInitialState();
}

function parseCsvLines(text: string): { headers: string[]; rows: Array<Record<string, string>> } {
  const lines = text
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => line.trim().length > 0);
  if (!lines.length) return { headers: [], rows: [] };
  const splitCsv = (line: string): string[] => {
    const out: string[] = [];
    let current = "";
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        quoted = !quoted;
      } else if (ch === "," && !quoted) {
        out.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    out.push(current.trim());
    return out;
  };
  const headers = splitCsv(lines[0]);
  const rows = lines.slice(1).map((line) => {
    const cells = splitCsv(line);
    const obj: Record<string, string> = {};
    headers.forEach((h, i) => {
      obj[h] = cells[i] ?? "";
    });
    return obj;
  });
  return { headers, rows };
}

function inferDraftMapping(headers: string[]): Record<string, string> {
  const aliases: Record<string, string[]> = {
    record_id: ["record_id", "member_record_id", "roster_key"],
    practitioner_npi: ["npi", "practitioner_npi", "clinician_npi", "clinician npi"],
    provider_name: ["provider_name", "full_name", "clinician_name", "provider name"],
    specialty: ["specialty", "nucc_taxonomy", "taxonomy"],
    license_state: ["license_state", "lic_state", "board_state"],
    panel_status: ["panel_status", "accepting_new_patients", "new_patient_flag"],
    location_id: ["location_id", "clinic_code", "office_id", "site_key"],
    address: ["address", "street_addr", "street", "office_address"],
    city: ["city", "town"],
    state: ["state", "region"],
    zip: ["zip", "postal_code", "postal"],
    phone: ["phone", "scheduling_phone", "office_phone", "listed_phone"],
    directory_visible: ["dir_exclude_flag", "directory_flag", "exclude_flag", "directory_visible"],
    source_updated_at: ["source_updated_at", "updated_date", "as_of"],
  };
  const mapping: Record<string, string> = {};
  for (const [target, candidates] of Object.entries(aliases)) {
    const match = headers.find((h) => candidates.includes(h.toLowerCase()));
    if (match) mapping[target] = match;
  }
  return mapping;
}

export const demoClient = {
  async overview(): Promise<WorkbenchOverview> {
    const openCases = state.cases.filter(
      (c) => !["verified", "resolved", "deferred"].includes(c.status)
    );
    const highRisk = openCases.filter((c) => c.risk_level === "high");
    const clean = state.directory.filter((d) => d.open_issues === 0).length;
    const heldCount = state.feeds.reduce(
      (acc, f) =>
        acc + f.versions.filter((v) => v.state === "candidate" && v.kind !== "derived_field_candidate").length,
      0
    );
    const quarantined = Object.values(state.versions)
      .filter((v) => v.state === "candidate" && v.kind !== "derived_field_candidate")
      .reduce((acc, v) => acc + Number(v.report.counts.quarantined ?? 0), 0);
    return {
      total_providers: new Set(state.directory.map((d) => d.npi)).size,
      total_locations: new Set(state.directory.map((d) => d.location_code)).size,
      total_directory_listings: state.directory.length,
      listings_without_open_issues: clean,
      clean_rate_pct: state.directory.length
        ? Math.round((1000 * clean) / state.directory.length) / 10
        : 100,
      open_discrepancies: openCases.length,
      high_risk_discrepancies: highRisk.length,
      held_deliveries: heldCount,
      approved_feeds: state.feeds.filter((f) => f.current_version).length,
      sla_at_risk: highRisk.length,
      quarantined_rows: quarantined,
      schema_variants_count: state.variants.length,
      mode: "demo",
      generated_at: new Date().toISOString(),
    };
  },

  async directory(filters?: {
    search?: string;
    location?: string;
    network?: string;
  }): Promise<DirectoryRecord[]> {
    const q = (filters?.search ?? "").trim().toLowerCase();
    return state.directory
      .filter((item) => {
        if (
          q &&
          !(
            item.provider_name.toLowerCase().includes(q) ||
            item.npi.includes(q) ||
            item.specialty.toLowerCase().includes(q) ||
            item.location_name.toLowerCase().includes(q) ||
            item.city.toLowerCase().includes(q)
          )
        ) {
          return false;
        }
        if (filters?.location && item.location_code !== filters.location) return false;
        if (filters?.network && !item.networks.includes(filters.network)) return false;
        return true;
      })
      .sort((a, b) => Number(b.open_issues > 0) - Number(a.open_issues > 0));
  },

  async schemaCatalog(): Promise<SchemaCatalogStatus> {
    return {
      enabled: true,
      catalog_revision: state.catalogRevision,
      variants: [...state.variants],
    };
  },

  async workQueue(): Promise<WorkCaseSummary[]> {
    return state.cases.map(({ evidence: _e, history: _h, ...summary }) => summary);
  },

  async caseDetail(caseId: string): Promise<WorkCaseDetail> {
    const found = state.cases.find((c) => c.id === caseId);
    if (!found) throw new Error("Work case not found");
    return structuredClone(found);
  },

  async recordCaseEvent(caseId: string, payload: CaseActionInput): Promise<WorkCaseDetail> {
    const idx = state.cases.findIndex((c) => c.id === caseId);
    if (idx < 0) throw new Error("Work case not found");
    const current = state.cases[idx];
    if (payload.expected_version !== current.version) {
      throw new Error("Case changed since opened. Refresh and retry.");
    }
    const nextStatusMap: Record<string, string> = {
      triage: "triaged",
      approve: "approved",
      submit: "pending_verification",
      verify: "verified",
      needs_information: "needs_information",
      defer: "deferred",
      resolve: "resolved",
    };
    const observed = payload.observed?.replace(/\D/g, "");
    if (payload.action === "verify" && (current.status !== "pending_verification" ||
      observed?.length !== 10 || !payload.verification_note?.trim())) {
      throw new Error("Verification requires a submitted correction, an observed phone and a note.");
    }
    const mismatch = payload.action === "verify" && observed !== current.proposal?.replace(/\D/g, "");
    const nextStatus = mismatch ? "reopened" : nextStatusMap[payload.action] ?? current.status;
    const nowIso = new Date().toISOString();
    const updated: WorkCaseDetail = {
      ...current,
      status: nextStatus,
      owner: payload.owner ?? current.owner,
      follow_up: payload.follow_up ?? current.follow_up,
      proposal: payload.proposal ?? current.proposal,
      observed: payload.observed ?? current.observed,
      version: current.version + 1,
      updated_at: nowIso,
      history: [
        ...current.history,
        {
          id: current.history.length + 1,
          case_id: caseId,
          action: payload.action,
          actor: payload.actor,
          reason: payload.reason,
          payload: { ...payload },
          from_status: current.status,
          to_status: nextStatus,
          occurred_at: nowIso,
        },
      ],
    };
    state.cases[idx] = enrichWorkCase(updated, state.directory);
    if (["verified", "resolved", "deferred"].includes(nextStatus)) {
      state.directory = state.directory.map((d) =>
        d.primary_case_id === caseId
          ? enrichDirectoryRow({
              ...d,
              open_issues: 0,
              primary_case_id: null,
              phone: payload.observed ? payload.observed.replace(/\D/g, "") : d.phone,
              verified_at: nextStatus === "verified" ? nowIso : d.verified_at,
            })
          : d
      );
      state.cases[idx] = enrichWorkCase(state.cases[idx], state.directory);
    }
    return structuredClone(state.cases[idx]);
  },

  async uploadAndInspectIntake(params: {
    filename: string;
    payloadText: string;
    source: string;
    profile: "flat" | "fhir-plannet-r4";
    payer?: string;
    sourceVersion?: string;
  }): Promise<IntakeSession> {
    const receiptId = `demo-rcpt-${Date.now()}`;
    const attemptId = `demo-att-${Date.now()}`;

    if (params.profile === "fhir-plannet-r4") {
      const bundle = JSON.parse(params.payloadText) as {
        entry?: Array<{ resource?: Record<string, unknown> }>;
      };
      const entries = bundle.entry ?? [];
      const rows = entries.map((entry, idx) => ({
        locator: `$.entry[${idx}].resource`,
        original: entry.resource ?? {},
        normalized: {
          resourceType: entry.resource?.resourceType ?? "Unknown",
          id: entry.resource?.id ?? "",
        },
        problems: [],
      }));
      const session: IntakeSession = {
        receipt_id: receiptId,
        attempt_id: attemptId,
        filename: params.filename,
        source: params.source,
        profile: "fhir-plannet-r4",
        state: "preview_ready",
        payer: params.payer ?? null,
        source_version: params.sourceVersion ?? null,
        schema_inspection: null,
        schema_preview: null,
        host_preview: {
          headers: ["resourceType", "id"],
          total: rows.length,
          valid_count: rows.length,
          quarantined_count: 0,
          rows,
        },
      };
      state.intakes[receiptId] = { session, rawText: params.payloadText };
      return structuredClone(session);
    }

    const { headers, rows } = parseCsvLines(params.payloadText);
    const matchingVariant = state.variants.find(
      (v) =>
        v.source === params.source &&
        (v.payer ?? null) === (params.payer ?? null) &&
        (v.source_version ?? null) === (params.sourceVersion ?? null) &&
        headers.every((h) => v.headers.includes(h))
    );

    const mapping = matchingVariant ? matchingVariant.mapping : inferDraftMapping(headers);
    const exclusionCol = Object.entries(mapping).find(([k]) => k === "directory_visible")?.[1];
    const hasExclusionCol = Boolean(exclusionCol && /exclud|flag/i.test(exclusionCol));
    const transforms: Record<string, unknown[]> = matchingVariant
      ? matchingVariant.transforms
      : {
          ...(mapping.phone ? { phone: [{ op: "phone_us" }] } : {}),
          ...(mapping.zip ? { zip: [{ op: "zip_us" }] } : {}),
          ...(mapping.state ? { state: [{ op: "state_us" }] } : {}),
          ...(mapping.directory_visible && hasExclusionCol
            ? { directory_visible: [{ op: "value_map", values: { Y: false, N: true } }] }
            : {}),
        };

    const draft: Record<string, unknown> = matchingVariant
      ? { ...matchingVariant }
      : {
          version: 1,
          source: params.source,
          payer: params.payer ?? null,
          network: null,
          source_version: params.sourceVersion ?? null,
          contract: "payer-network-roster/1",
          grain: "practitioner_office",
          headers,
          mapping,
          transforms,
          ignored_fields: headers.filter((h) => !Object.values(mapping).includes(h)),
          evidence_refs: ["operator-review-note"],
          source_notes: {
            "operator-review-note": hasExclusionCol
              ? `${exclusionCol}=Y suppresses public directory visibility without ending network participation.`
              : "Operator-reviewed header mapping.",
          },
        };

    const schemaInspection: SourceSchemaInspection = {
      inspection: {
        context: {
          source: params.source,
          delivery_id: receiptId,
          payer: params.payer ?? null,
          network: null,
          completeness: "unknown",
          source_version: params.sourceVersion ?? null,
        },
        artifact_sha256: `demo-${receiptId}`,
        format: "csv",
        fields: headers,
        row_count: rows.length,
        signature: `sig-${headers.join("|")}`,
      },
      recognition: {
        status: matchingVariant ? "exact" : "unknown",
        selected_id: matchingVariant ? matchingVariant.id : null,
        candidates: matchingVariant
          ? [{ variant_id: matchingVariant.id, match: "exact" }]
          : [],
        catalog_revision: state.catalogRevision,
      },
      draft,
      variants: matchingVariant ? [{ id: matchingVariant.id, definition: matchingVariant }] : [],
      catalog_revision: state.catalogRevision,
      fields: Object.keys(mapping),
      host_attempt: attemptId,
      notice: "Reviewing a source format does not accept this delivery or change an approved dataset.",
    };

    const session: IntakeSession = {
      receipt_id: receiptId,
      attempt_id: attemptId,
      filename: params.filename,
      source: params.source,
      profile: "flat",
      state: matchingVariant ? "preview_ready" : "needs_mapping",
      payer: params.payer ?? null,
      source_version: params.sourceVersion ?? null,
      schema_inspection: schemaInspection,
      schema_preview: null,
      host_preview: {
        headers,
        total: rows.length,
        valid_count: 0,
        quarantined_count: 0,
        rows: [],
      },
    };

    state.intakes[receiptId] = { session, rawText: params.payloadText };
    const preview = await this.previewSourceSchema(receiptId, draft);
    session.schema_preview = preview;
    return structuredClone(session);
  },

  async previewSourceSchema(
    receiptId: string,
    definition: Record<string, unknown>
  ): Promise<SourceSchemaPreview> {
    const entry = state.intakes[receiptId];
    if (!entry) throw new Error("Receipt not found");
    const { rows } = parseCsvLines(entry.rawText);
    const mapping = (definition.mapping ?? {}) as Record<string, string>;
    const transforms = (definition.transforms ?? {}) as Record<string, Array<{ op: string; values?: Record<string, boolean> }>>;
    const findings: SourceSchemaPreview["report"]["findings"]["items"] = [];
    const counts: Record<string, number> = {};
    const hostRows: IntakeSession["host_preview"]["rows"] = [];

    const normalizedRows = rows.map((raw, idx) => {
      const locator = `$.records[${idx}]`;
      const normalized: Record<string, unknown> = {};
      const problems: string[] = [];
      for (const [target, sourceCol] of Object.entries(mapping)) {
        let val: unknown = raw[sourceCol] ?? "";
        if (target === "phone" && typeof val === "string") {
          const digits = val.replace(/\D/g, "");
          val = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
        }
        if (target === "directory_visible" && typeof val === "string") {
          const vm = transforms.directory_visible?.find((t) => t.op === "value_map")?.values;
          if (vm && val in vm) {
            val = vm[val];
          }
        }
        normalized[target] = val;
      }
      const npi = String(normalized.practitioner_npi ?? normalized.npi ?? "");
      if (npi && !isValidNpi(npi)) {
        const msg = `practitioner_npi ${npi} fails CMS Luhn check-digit validation`;
        problems.push(msg);
        counts.invalid_npi_checksum = (counts.invalid_npi_checksum ?? 0) + 1;
        findings.push({
          code: "invalid_npi_checksum",
          layer: "structure",
          locator,
          message: msg,
          severity: "error",
        });
      }
      const phone = String(normalized.phone ?? "");
      if (phone && phone.replace(/\D/g, "").length !== 10) {
        const msg = "Phone must contain ten digits";
        problems.push(msg);
        counts.invalid_phone = (counts.invalid_phone ?? 0) + 1;
        findings.push({ code: "invalid_phone", layer: "structure", locator, message: msg, severity: "error" });
      }
      const spec = String(normalized.specialty ?? raw.specialty ?? raw.taxonomy ?? "");
      const panelVal = String(
        normalized.panel_status ?? raw.accepting_new_patients ?? raw.panel_status ?? ""
      ).trim().toLowerCase();
      if (
        isHospitalBasedTaxonomy(spec) &&
        normalized.directory_visible !== false &&
        isAcceptingPanel(panelVal) === true
      ) {
        counts.hospital_based_accepting_new_patients =
          (counts.hospital_based_accepting_new_patients ?? 0) + 1;
        findings.push({
          code: "hospital_based_accepting_new_patients",
          layer: "domain_signal",
          locator,
          message: `Hospital-based specialty (${spec}) marked visible/accepting new patients; verify outpatient scheduling.`,
          severity: "warning",
        });
      }
      const pracSt = String(normalized.state ?? raw.state ?? "").trim().toUpperCase();
      const licSt = String(normalized.license_state ?? raw.license_state ?? "").trim().toUpperCase();
      if (pracSt && licSt && pracSt !== licSt) {
        counts.license_state_mismatch_unverified_psv =
          (counts.license_state_mismatch_unverified_psv ?? 0) + 1;
        findings.push({
          code: "license_state_mismatch_unverified_psv",
          layer: "domain_signal",
          locator,
          message: `Self-reported license state (${licSt}) differs from practice state (${pracSt}); primary-source board verification required.`,
          severity: "warning",
        });
      }
      hostRows.push({
        locator: `row:${idx + 2}`,
        original: raw,
        normalized: {
          ...normalized,
          npi,
        },
        problems,
      });
      return { locator, normalized };
    });

    entry.session.host_preview = {
      headers: entry.session.host_preview.headers,
      total: hostRows.length,
      valid_count: hostRows.filter((r) => r.problems.length === 0).length,
      quarantined_count: hostRows.filter((r) => r.problems.length > 0).length,
      rows: hostRows,
    };

    const preview: SourceSchemaPreview = {
      preview_token: `tok-${Date.now()}`,
      host_attempt: entry.session.attempt_id,
      catalog_revision: state.catalogRevision,
      report: {
        variant_id:
          entry.session.schema_inspection?.recognition.selected_id ?? "draft-unreviewed",
        row_count: rows.length,
        coverage: "complete_for_declared_scope",
        uninterpreted_fields: [],
        eligibility: {
          policy: "participation_export/1",
          state: findings.length > 0 ? "held" : "eligible_for_host_review",
          reasons: findings.length > 0 ? Object.keys(counts) : [],
          approved: false,
        },
        findings: {
          total: findings.length,
          counts,
          items: findings,
        },
        rows: normalizedRows,
      },
    };
    entry.session.schema_preview = preview;
    return structuredClone(preview);
  },

  async saveAndReviewVariant(params: {
    receiptId: string;
    definition: Record<string, unknown>;
    actor: string;
    reason: string;
  }): Promise<SchemaVariantSummary> {
    const entry = state.intakes[params.receiptId];
    if (!entry) throw new Error("Receipt not found");
    const variantId = `var-${entry.session.source}-${state.variants.length + 1}`;
    const saved: SchemaVariantSummary = {
      id: variantId,
      source: String(params.definition.source ?? entry.session.source),
      payer: (params.definition.payer as string | null) ?? entry.session.payer,
      network: (params.definition.network as string | null) ?? null,
      source_version:
        (params.definition.source_version as string | null) ?? entry.session.source_version,
      contract: "payer-network-roster/1",
      grain: String(params.definition.grain ?? "practitioner_office"),
      headers: (params.definition.headers as string[]) ?? [],
      mapping: (params.definition.mapping as Record<string, string>) ?? {},
      transforms: (params.definition.transforms as Record<string, unknown[]>) ?? {},
      source_notes: (params.definition.source_notes as Record<string, string>) ?? {
        review: params.reason,
      },
    };
    state.variants = [saved, ...state.variants.filter((v) => v.id !== saved.id)];
    state.catalogRevision += 1;
    if (entry.session.schema_inspection) {
      entry.session.schema_inspection.recognition.status = "exact";
      entry.session.schema_inspection.recognition.selected_id = saved.id;
      entry.session.schema_inspection.catalog_revision = state.catalogRevision;
    }
    return structuredClone(saved);
  },

  async acceptIntake(params: {
    receiptId: string;
    actor: string;
    reason: string;
  }): Promise<{ committed: number; quarantined: number }> {
    const entry = state.intakes[params.receiptId];
    if (!entry) throw new Error("Receipt not found");
    entry.session.state = "committed";
    const valid = entry.session.host_preview.valid_count;
    const quarantined = entry.session.host_preview.quarantined_count;
    return { committed: valid, quarantined };
  },

  async phoneReviews(): Promise<PhoneReviewScope[]> {
    return state.phoneScopes.map((scope) => {
      const view = phoneScopeView(scope);
      const nums = Array.from(
        new Set(view.options.filter((o) => o.selectable && o.number).map((o) => String(o.number)))
      );
      return {
        ...view,
        phone_conflict:
          !view.sources_agree && nums.length >= 1
            ? classifyPhoneConflict(nums[0], nums[1] ?? nums[0])
            : null,
      };
    });
  },

  async decidePhone(params: {
    scope: PhoneReviewScope;
    selectedRef: string;
    requestId: string;
    actor: string;
    reason: string;
  }): Promise<void> {
    const hash = JSON.stringify([params.scope.location_id, params.scope.snapshot, params.selectedRef, params.actor, params.reason]);
    const prior = state.phoneRequests[params.requestId];
    if (prior) {
      if (prior.hash !== hash) throw new Error("Request ID already used with different field decision content");
      return;
    }
    const scope = state.phoneScopes.find((s) => s.location_id === params.scope.location_id && s.clinician_id === params.scope.clinician_id);
    if (!scope) throw new Error("Reviewed clinician not found");
    if (phoneSnapshot(scope) !== params.scope.snapshot) throw new Error("Source/link/field snapshot changed; inspect and review again");
    if ((scope.decision?.id ?? null) !== (params.scope.decision?.id ?? null)) throw new Error("Field decision changed; review again");
    if (!scope.options.some((o) => o.ref === params.selectedRef && o.selectable)) {
      throw new Error("Select a valid source assertion in this exact reviewed scope");
    }
    scope.decision = {
      id: `dec-${scope.location_code.toLowerCase()}-${scope.revision + 1}`,
      decision: "select",
      selected_ref: params.selectedRef,
      actor: params.actor,
      reason: params.reason,
      created_at: new Date().toISOString(),
    };
    scope.revision += 1;
    state.phoneRequests[params.requestId] = { hash };
  },

  async createPhoneCandidate(params: {
    scope: PhoneReviewScope;
    idempotencyKey: string;
    actor: string;
    reason: string;
  }): Promise<FeedVersionDetail> {
    const { scope: requested } = params;
    const key = `materialize:${params.idempotencyKey}`;
    const hash = JSON.stringify([requested.base_version, requested.location_id, requested.snapshot, requested.decision?.id, params.actor, params.reason]);
    const prior = state.phoneRequests[key];
    if (prior) {
      if (prior.hash !== hash) throw new Error("Request key already used with different inputs");
      return structuredClone(state.versions[prior.versionId!]);
    }
    const scope = state.phoneScopes.find((s) => s.location_id === requested.location_id && s.clinician_id === requested.clinician_id);
    const feed = state.feeds[0];
    const base = requested.base_version ? state.versions[requested.base_version] : undefined;
    if (!scope || !feed || !base || base.state !== "approved" || feed.current_version !== base.id) {
      throw new Error("Base must be the current approved version");
    }
    if (phoneSnapshot(scope) !== requested.snapshot) throw new Error("Reviewed source, link or field snapshot changed; inspect again");
    const view = phoneScopeView(scope);
    if (!scope.decision || scope.decision.id !== requested.decision?.id) throw new Error("A current selected phone decision is required");
    if (view.correction.status !== "eligible") {
      throw new Error("reason" in view.correction ? view.correction.reason : "Selected phone is not eligible for a candidate");
    }
    if (view.candidates.some((c) => c.decision_id === scope.decision!.id && state.versions[c.version_id]?.manifest?.materialization?.base_version === base.id)) {
      throw new Error("This reviewed decision already has a candidate for this base; reuse its original request key");
    }
    const correction = view.correction;
    const option = scope.options.find((o) => o.ref === scope.decision!.selected_ref)!;
    const lineage: PhoneMaterialization = {
      base_version: base.id,
      clinician_id: scope.clinician_id,
      location_id: scope.location_id,
      decision_id: scope.decision.id,
      decision_reason: scope.decision.reason,
      row_locator: correction.row_locator,
      old_value: correction.old_value,
      new_value: correction.new_value,
      selected_evidence: { source: option.source, locator: option.locator },
      actor: params.actor,
      reason: params.reason,
    };
    const id = `ver-correction-${Object.keys(state.versions).length + 1}`;
    const created_at = new Date().toISOString();
    const rows = structuredClone(base.rows).map((row) =>
      row.locator === correction.row_locator
        ? { ...row, normalized: { ...row.normalized, phone: correction.new_value.number, phone_extension: correction.new_value.extension }, materialization: lineage }
        : row
    );
    state.versions[id] = {
      ...structuredClone(base),
      id,
      state: "candidate",
      kind: "derived_field_candidate",
      manifest: { materialization: lineage },
      current_version: base.id,
      created_at,
      decision: null,
      report_hash: `hash-${id}`,
      rows,
    };
    state.feeds = state.feeds.map((f) =>
      f.id === base.feed_id
        ? {
            ...f,
            versions: [
              { id, created_at, state: "candidate", delivery_id: base.delivery.delivery_id, period: base.delivery.period, kind: "derived_field_candidate" },
              ...f.versions,
            ],
          }
        : f
    );
    state.phoneRequests[key] = { hash, versionId: id };
    return structuredClone(state.versions[id]);
  },

  async feeds(): Promise<ManagedFeedSummary[]> {
    return structuredClone(state.feeds);
  },

  async feedVersion(versionId: string): Promise<FeedVersionDetail> {
    const found = state.versions[versionId];
    if (!found) throw new Error("Dataset version not found");
    return structuredClone(found);
  },

  async acknowledgeHold(params: {
    versionId: string;
    code: string;
    expectedReport: string;
    actor: string;
    reason: string;
  }): Promise<FeedVersionDetail> {
    const version = state.versions[params.versionId];
    if (!version) throw new Error("Dataset version not found");
    version.review.push({
      code: params.code,
      disposition: "acknowledged",
      actor: params.actor,
      reason: params.reason,
      created_at: new Date().toISOString(),
    });
    return structuredClone(version);
  },

  async decideFeedVersion(params: {
    versionId: string;
    decision: "approved" | "rejected";
    expectedReport: string;
    expectedCurrent: string | null;
    actor: string;
    reason: string;
  }): Promise<FeedVersionDetail> {
    const version = state.versions[params.versionId];
    if (!version) throw new Error("Dataset version not found");
    const holds = version.report.findings.filter((f) => f.severity === "hold").map((f) => f.code);
    const acked = new Set(version.review.filter((r) => r.disposition === "acknowledged").map((r) => r.code));
    if (params.decision === "approved" && holds.some((code) => !acked.has(code))) {
      throw new Error("Acknowledge all soft quality holds before approving this version");
    }
    const feed = state.feeds.find((f) => f.id === version.feed_id);
    if (params.decision === "approved" && feed?.current_version !== version.current_version) {
      throw new Error("Baseline or feed configuration changed; reprocess before approval");
    }
    const lineage = version.manifest?.materialization;
    if (params.decision === "approved" && lineage) {
      const scope = state.phoneScopes.find((s) => s.location_id === lineage.location_id && s.clinician_id === lineage.clinician_id);
      if (feed?.current_version !== lineage.base_version || scope?.decision?.id !== lineage.decision_id) {
        throw new Error("Pinned field materialization evidence changed; create a new candidate");
      }
    }
    version.state = params.decision;
    version.decision = {
      decision: params.decision,
      actor: params.actor,
      reason: params.reason,
      created_at: new Date().toISOString(),
    };
    if (params.decision === "approved") {
      state.feeds = state.feeds.map((f) =>
        f.id === version.feed_id
          ? {
              ...f,
              current_version: version.id,
              versions: f.versions.map((v) =>
                v.id === version.id ? { ...v, state: "approved" } : v
              ),
            }
          : f
      );
      version.current_version = version.id;
    } else {
      state.feeds = state.feeds.map((f) =>
        f.id === version.feed_id
          ? {
              ...f,
              versions: f.versions.map((v) =>
                v.id === version.id ? { ...v, state: "rejected" } : v
              ),
            }
          : f
      );
    }
    return structuredClone(version);
  },

  async previewFeedExport(
    versionId: string,
    locationId?: string | null
  ): Promise<ExportPreviewResult> {
    const version = state.versions[versionId];
    if (!version) throw new Error("Dataset version not found");
    const valid = version.rows.filter((r) => r.problems.length === 0);
    const scoped = locationId
      ? valid.filter((r) => r.normalized.location_id === locationId)
      : valid;
    if (locationId && scoped.length === 0) {
      throw new Error(`No approved directory listings found for office ${locationId}`);
    }
    return {
      version_id: versionId,
      location_id: locationId ?? null,
      snapshot_token: `snap-${versionId}-${locationId ?? "ALL"}`,
      directory_count: scoped.length,
      unresolved_issues_count: state.cases.filter(
        (c) => !["verified", "resolved", "deferred"].includes(c.status)
      ).length,
      quarantined_count: version.rows.filter((r) => r.problems.length > 0).length,
      reviewed_corrections_count: valid.filter((r) => r.materialization).length,
      directory_sample: scoped.slice(0, 5).map((r) => r.normalized),
    };
  },

  async buildExportPayload(
    versionId: string,
    format: "json" | "csv",
    locationId?: string | null
  ): Promise<{ filename: string; content: string; mimeType: string }> {
    const version = state.versions[versionId];
    if (!version) throw new Error("Dataset version not found");
    const valid = version.rows
      .filter((r) => r.problems.length === 0)
      .map((r) => r.normalized)
      .filter((r) => !locationId || r.location_id === locationId);
    const scopeSuffix = locationId ? `-${locationId.toLowerCase()}` : "-all";
    if (format === "json") {
      return {
        filename: `approved-directory-${version.delivery.period}${scopeSuffix}.json`,
        content: JSON.stringify(
          {
            version_id: versionId,
            period: version.delivery.period,
            location_scope: locationId ?? "ALL",
            row_count: valid.length,
            records: valid,
            corrections: version.rows
              .filter((r) => r.materialization && (!locationId || r.normalized.location_id === locationId))
              .map((r) => ({ locator: r.locator, ...r.materialization })),
          },
          null,
          2
        ),
        mimeType: "application/json",
      };
    }
    const headers = ["record_id", "npi", "provider_name", "location_id", "address", "city", "state", "zip", "phone"];
    const lines = [
      headers.join(","),
      ...valid.map((r) => headers.map((h) => JSON.stringify(String(r[h] ?? ""))).join(",")),
    ];
    return {
      filename: `approved-directory-${version.delivery.period}${scopeSuffix}.csv`,
      content: lines.join("\n"),
      mimeType: "text/csv",
    };
  },

  async publicationAudits(versionId: string): Promise<{ items: PublicationAuditRun[] }> {
    const runs = state.publicationAudits
      .filter((r) => r.version_id === versionId)
      .map((r) => enrichDemoPublicationRun(r, state.cases));
    return { items: structuredClone(runs) };
  },

  async runPublicationAudit(
    versionId: string,
    payload: RunPublicationAuditInput
  ): Promise<PublicationAuditRun> {
    const version = state.versions[versionId];
    if (!version) throw new Error("Dataset version not found");
    if (version.state !== "approved") {
      throw new Error("Only explicitly approved dataset versions can run a publication audit");
    }
    const payerId = String(payload.payer_id ?? "").trim();
    const productId = String(payload.product_id ?? "").trim();
    const networkId = String(payload.network_id ?? "").trim();
    if (!payerId || !productId || !networkId) {
      throw new Error("payer_id, product_id, and network_id are required");
    }
    if (!["full", "partial", "unknown"].includes(payload.coverage)) {
      throw new Error("Coverage must be full, partial, or unknown");
    }
    const startMs = canonicalUtcDateMs(payload.effective_date);
    const pubMs = canonicalUtcDateMs(payload.publication_date);

    let publishedRows: Array<Record<string, unknown>>;
    let sourceFormat = "json_listing_array";
    if (payload.fhir_bundle) {
      publishedRows = extractDemoFhirPublished(payload.fhir_bundle, payerId, productId, networkId);
      sourceFormat = "fhir_r4_bundle";
    } else if (Array.isArray(payload.published)) {
      publishedRows = payload.published;
    } else {
      throw new Error("Provide either a published JSON array or a fhir_bundle object");
    }

    const expectedRows = version.rows
      .filter((r) => r.problems.length === 0)
      .map((r) => {
        const line1 = String(r.normalized.address ?? "");
        const address: PublicationAuditAddress = {
          line1,
          line2: "",
          suite: "",
          city: String(r.normalized.city ?? ""),
          state: String(r.normalized.state ?? ""),
          zip: String(r.normalized.zip ?? ""),
        };
        return {
          clinician_id: String(r.normalized.npi ?? ""),
          location_id: String(r.normalized.location_id ?? ""),
          payer_id: payerId,
          product_id: productId,
          network_id: networkId,
          provider_name: String(r.normalized.provider_name ?? ""),
          address,
        };
      });

    const runId = `pub-${Date.now()}-${state.publicationAudits.length + 1}`;
    const byKey = new Map<string, Array<Record<string, unknown>>>();
    for (const row of publishedRows) {
      const keyParts = [
        row.clinician_id,
        row.location_id,
        row.payer_id,
        row.product_id,
        row.network_id,
      ];
      if (keyParts.every((p) => typeof p === "string" && p.trim().length > 0)) {
        const key = keyParts.map((p) => String(p)).join("|");
        const bucket = byKey.get(key) ?? [];
        bucket.push(row);
        byKey.set(key, bucket);
      }
    }

    const expectedCounts = new Map<string, number>();
    for (const row of expectedRows) {
      const k = `${row.clinician_id}|${row.location_id}|${row.payer_id}|${row.product_id}|${row.network_id}`;
      expectedCounts.set(k, (expectedCounts.get(k) ?? 0) + 1);
    }

    const findings: PublicationAuditFinding[] = expectedRows.map((exp, idx) => {
      const key = `${exp.clinician_id}|${exp.location_id}|${exp.payer_id}|${exp.product_id}|${exp.network_id}`;
      const candidates = byKey.get(key) ?? [];
      let reason: string | null = null;
      if (!exp.clinician_id || !exp.location_id || expectedCounts.get(key) !== 1) {
        reason = "ambiguous expected identity";
      } else if (pubMs < startMs) {
        reason = "publication predates effective date";
      } else if (candidates.length === 0) {
        reason =
          payload.coverage === "full"
            ? "missing from full snapshot"
            : "missing from partial or unknown snapshot";
      } else if (candidates.length !== 1) {
        reason = "ambiguous published identity";
      } else {
        reason = addressCoverageIssue(exp.address) ?? addressCoverageIssue(candidates[0].address);
      }

      const publishedMatch =
        candidates.length === 1
          ? (candidates[0] as PublicationAuditFinding["published"])
          : null;
      let status: PublicationAuditFinding["status"];
      if (reason) {
        status = "inconclusive";
      } else if (
        normalizeAuditAddress(exp.address) ===
        normalizeAuditAddress((publishedMatch?.address ?? null) as Record<string, unknown> | null)
      ) {
        status = "agrees";
      } else {
        status = "differs";
      }

      const publishedAddr =
        publishedMatch && typeof publishedMatch.address === "object"
          ? publishedMatch.address
          : null;

      return {
        id: `${runId}-f-${idx + 1}`,
        run_id: runId,
        clinician_id: exp.clinician_id,
        location_id: exp.location_id,
        payer_id: exp.payer_id,
        product_id: exp.product_id,
        network_id: exp.network_id,
        status,
        reason,
        provider_name: exp.provider_name || `NPI ${exp.clinician_id}`,
        expected: {
          clinician_id: exp.clinician_id,
          location_id: exp.location_id,
          payer_id: exp.payer_id,
          product_id: exp.product_id,
          network_id: exp.network_id,
          address: exp.address,
        },
        published: publishedMatch,
        expected_address_display: formatAuditAddress(exp.address),
        published_address_display: formatAuditAddress(publishedAddr),
        linked_case_id: null,
        linked_case_status: null,
        can_open_case: status === "differs" || reason === "missing from full snapshot",
        can_verify_case: false,
      };
    });

    const run: PublicationAuditRun = {
      id: runId,
      version_id: versionId,
      feed_id: version.feed_id,
      payer_id: payerId,
      product_id: productId,
      network_id: networkId,
      effective_date: payload.effective_date,
      publication_date: payload.publication_date,
      coverage: payload.coverage,
      source_format: sourceFormat,
      artifact_sha: `sha256:demo-${runId}`,
      actor: String(payload.actor || "Directory Ops"),
      reason: String(payload.reason || "Compare approved roster against payer publication"),
      created_at: new Date().toISOString(),
      counts: {
        total: findings.length,
        agrees: findings.filter((f) => f.status === "agrees").length,
        differs: findings.filter((f) => f.status === "differs").length,
        inconclusive: findings.filter((f) => f.status === "inconclusive").length,
      },
      findings,
    };
    state.publicationAudits = [run, ...state.publicationAudits];
    return structuredClone(enrichDemoPublicationRun(run, state.cases));
  },

  async openPublicationAuditCase(
    runId: string,
    findingId: string,
    payload: { actor: string; reason: string }
  ): Promise<{ run_id: string; finding_id: string; case: WorkCaseDetail }> {
    const run = state.publicationAudits.find((r) => r.id === runId);
    if (!run) throw new Error("Publication audit run not found");
    const finding = run.findings.find((f) => f.id === findingId);
    if (!finding) throw new Error("Publication audit finding not found");
    if (finding.status !== "differs" && finding.reason !== "missing from full snapshot") {
      throw new Error(
        "Only differs or missing-from-full-snapshot findings can open a Work Queue case"
      );
    }
    const identityKey = publicationIdentityKey(finding);
    let workCase = state.cases.find(
      (c) => c.kind === "publication_drift" && c.evidence?.publication_identity_key === identityKey
    );
    const nowIso = new Date().toISOString();
    if (!workCase) {
      const clinicName =
        state.directory.find((d) => d.location_code === finding.location_id)?.location_name ??
        finding.location_id;
      const newId = `case-pub-${state.cases.length + 1}`;
      const issue =
        finding.reason === "missing from full snapshot"
          ? "Listing omitted from full payer directory snapshot"
          : "Published payer directory address differs from approved roster";
      const created: WorkCaseDetail = {
        id: newId,
        kind: "publication_drift",
        provider_name: finding.provider_name ?? `NPI ${finding.clinician_id}`,
        npi: finding.clinician_id,
        location_id: `${run.feed_id}:${finding.location_id}`,
        location_code: finding.location_id,
        location_label: clinicName,
        clinic_name: clinicName,
        field_name: "address",
        issue,
        risk_level: finding.reason === "missing from full snapshot" ? "high" : "medium",
        risk_reason: `Payer ${finding.payer_id} (${finding.network_id}) snapshot dated ${run.publication_date} diverges from approved version ${run.version_id}.`,
        status: "new",
        owner: payload.actor || "Directory Ops",
        follow_up: run.publication_date,
        version: 1,
        proposal: finding.expected_address_display,
        observed: finding.published_address_display,
        listing_value: finding.published_address_display,
        reference_value: finding.expected_address_display,
        source: finding.payer_id,
        created_at: nowIso,
        updated_at: nowIso,
        evidence: {
          designation: "synthetic",
          publication_identity_key: identityKey,
          listing_value: finding.published_address_display,
          reference_value: finding.expected_address_display,
          location_id: `${run.feed_id}:${finding.location_id}`,
          locator: "publication-audit",
          source: finding.payer_id,
          provider_id: `NPI:${finding.clinician_id}`,
          receipt_id: run.id,
          observation_id: finding.id,
          run_id: run.id,
          finding_id: finding.id,
          normalized: {
            npi: finding.clinician_id,
            provider_name: finding.provider_name ?? `NPI ${finding.clinician_id}`,
            location_id: finding.location_id,
            network_label: finding.network_id,
            address: finding.expected.address?.line1 ?? "",
            city: finding.expected.address?.city ?? "",
            state: finding.expected.address?.state ?? "",
            zip: finding.expected.address?.zip ?? "",
          },
          original: (finding.published ?? {}) as Record<string, unknown>,
        },
        history: [
          {
            id: 1,
            case_id: newId,
            action: "open",
            actor: payload.actor || "Directory Ops",
            reason: payload.reason || "Opened from publication audit",
            payload: { run_id: run.id, finding_id: finding.id },
            from_status: "new",
            to_status: "new",
            occurred_at: nowIso,
          },
        ],
      };
      workCase = enrichWorkCase(created, state.directory);
      state.cases = [...state.cases, workCase];
    }
    return {
      run_id: run.id,
      finding_id: finding.id,
      case: structuredClone(workCase),
    };
  },

  async verifyPublicationAuditCase(
    runId: string,
    findingId: string,
    payload: { actor: string; reason: string }
  ): Promise<{ run_id: string; finding_id: string; case: WorkCaseDetail }> {
    const run = state.publicationAudits.find((r) => r.id === runId);
    if (!run) throw new Error("Publication audit run not found");
    const finding = run.findings.find((f) => f.id === findingId);
    if (!finding) throw new Error("Publication audit finding not found");
    if (finding.status !== "agrees") {
      throw new Error("Only an agreeing publication finding can verify an open drift case");
    }
    const identityKey = publicationIdentityKey(finding);
    const idx = state.cases.findIndex(
      (c) => c.kind === "publication_drift" && c.evidence?.publication_identity_key === identityKey
    );
    if (idx === -1) {
      throw new Error("No open publication drift case found for this listing");
    }
    const existing = state.cases[idx];
    const nowIso = new Date().toISOString();
    const updated: WorkCaseDetail = enrichWorkCase(
      {
        ...existing,
        status: "verified",
        observed: finding.published_address_display,
        version: existing.version + 1,
        updated_at: nowIso,
        history: [
          ...existing.history,
          {
            id: existing.history.length + 1,
            case_id: existing.id,
            action: "publication_verified",
            actor: payload.actor || "Directory Ops",
            reason: payload.reason || `Verified against agreeing snapshot ${run.publication_date}`,
            payload: { run_id: run.id, finding_id: finding.id },
            from_status: existing.status,
            to_status: "verified",
            occurred_at: nowIso,
          },
        ],
      },
      state.directory
    );
    state.cases[idx] = updated;
    return {
      run_id: run.id,
      finding_id: finding.id,
      case: structuredClone(updated),
    };
  },
};

function publicationIdentityKey(finding: {
  clinician_id: string;
  location_id: string;
  payer_id: string;
  product_id: string;
  network_id: string;
}): string {
  return `pub-audit:${finding.clinician_id}:${finding.location_id}:${finding.payer_id}:${finding.product_id}:${finding.network_id}`;
}

function enrichDemoPublicationRun(
  run: PublicationAuditRun,
  cases: WorkCaseDetail[]
): PublicationAuditRun {
  const caseByKey = new Map<string, WorkCaseDetail>();
  for (const c of cases) {
    if (c.kind === "publication_drift" && typeof c.evidence?.publication_identity_key === "string") {
      caseByKey.set(c.evidence.publication_identity_key, c);
    }
  }
  return {
    ...run,
    findings: run.findings.map((f) => {
      const existing = caseByKey.get(publicationIdentityKey(f));
      return {
        ...f,
        linked_case_id: existing ? existing.id : null,
        linked_case_status: existing ? existing.status : null,
        can_open_case: f.status === "differs" || f.reason === "missing from full snapshot",
        can_verify_case:
          f.status === "agrees" &&
          existing !== undefined &&
          existing.status !== "verified" &&
          existing.status !== "resolved",
      };
    }),
  };
}

function canonicalUtcDateMs(value: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new Error("Dates must use YYYY-MM-DD");
  }
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    throw new Error("Dates must use YYYY-MM-DD");
  }
  return dt.getTime();
}

function addressCoverageIssue(addr: unknown): string | null {
  if (!addr || typeof addr !== "object") return "address unavailable";
  const rec = addr as Record<string, unknown>;
  const fields = ["line1", "line2", "suite", "city", "state", "zip"];
  for (const f of fields) {
    if (!(f in rec) || typeof rec[f] !== "string") {
      return "address component coverage unknown";
    }
  }
  for (const req of ["line1", "city", "state", "zip"]) {
    if (!String(rec[req]).trim()) return "incomplete address";
  }
  return null;
}

function normalizeAuditAddress(
  addr: PublicationAuditAddress | Record<string, unknown> | null | undefined
): string {
  if (!addr) return "";
  const rec = addr as Record<string, unknown>;
  return ["line1", "line2", "suite", "city", "state", "zip"]
    .map((f) =>
      String(rec[f] ?? "")
        .toLowerCase()
        .trim()
        .replace(/\s+/g, " ")
    )
    .join("|");
}

function formatAuditAddress(
  addr: PublicationAuditAddress | Record<string, unknown> | null | undefined
): string {
  if (!addr || typeof addr !== "object") return "(not published)";
  const rec = addr as Record<string, unknown>;
  const street = ["line1", "line2", "suite"]
    .map((k) => String(rec[k] ?? "").trim())
    .filter(Boolean)
    .join(", ");
  const city = String(rec.city ?? "").trim();
  const state = String(rec.state ?? "").trim();
  const zip = String(rec.zip ?? "").trim();
  const stateZip = [state, zip].filter(Boolean).join(" ");
  const tail = [city, stateZip].filter(Boolean).join(", ");
  return [street, tail].filter(Boolean).join(", ") || "(incomplete address)";
}

function extractDemoFhirPublished(
  bundle: Record<string, unknown>,
  payerId: string,
  productId: string,
  networkId: string
): Array<Record<string, unknown>> {
  if (bundle.resourceType !== "Bundle" || !Array.isArray(bundle.entry)) {
    throw new Error("FHIR payload must be a Bundle resource with an entry array");
  }
  const practitioners = new Map<string, Record<string, unknown>>();
  const locations = new Map<string, Record<string, unknown>>();
  const roles: Array<Record<string, unknown>> = [];
  for (const entry of bundle.entry) {
    if (!entry || typeof entry !== "object") continue;
    const res = (entry as Record<string, unknown>).resource as Record<string, unknown> | undefined;
    if (!res || typeof res !== "object") continue;
    const rtype = String(res.resourceType ?? "");
    const fullUrl = String((entry as Record<string, unknown>).fullUrl ?? "").trim();
    const id = String(res.id ?? "").trim();
    const keys = [fullUrl, id ? `${rtype}/${id}` : ""].filter(Boolean);
    if (rtype === "Practitioner") {
      keys.forEach((k) => practitioners.set(k, res));
    } else if (rtype === "Location") {
      keys.forEach((k) => locations.set(k, res));
    } else if (rtype === "PractitionerRole") {
      roles.push(res);
    }
  }
  const out: Array<Record<string, unknown>> = [];
  for (const role of roles) {
    const pracRef = String(
      ((role.practitioner as Record<string, unknown> | undefined)?.reference as string | undefined) ?? ""
    ).trim();
    const prac = practitioners.get(pracRef);
    const idents = (prac?.identifier as Array<Record<string, unknown>> | undefined) ?? [];
    const npiObj =
      idents.find((i) => String(i.system ?? "").toLowerCase().includes("us-npi") && /^\d{10}$/.test(String(i.value ?? "").trim())) ??
      idents.find((i) => /^\d{10}$/.test(String(i.value ?? "").trim()));
    const npi = npiObj ? String(npiObj.value).trim() : null;
    if (!npi) continue;
    const locRefs = ((role.location as Array<Record<string, unknown>> | undefined) ?? [])
      .map((l) => String(l.reference ?? "").trim())
      .filter(Boolean);
    for (const lref of locRefs) {
      const loc = locations.get(lref);
      if (!loc) continue;
      const locIdent = ((loc.identifier as Array<Record<string, unknown>> | undefined) ?? []).find((i) =>
        String(i.value ?? "").trim()
      );
      const locId = locIdent ? String(locIdent.value).trim() : String(loc.id ?? "").trim();
      if (!locId) continue;
      const rawAddr = loc.address as Record<string, unknown> | undefined;
      let address: Record<string, unknown> | null = null;
      if (rawAddr && Array.isArray(rawAddr.line) && rawAddr.line.length > 0) {
        address = {
          line1: String(rawAddr.line[0] ?? ""),
          line2: String(rawAddr.line2 ?? ""),
        };
        if (rawAddr.line.length > 1) {
          address.suite = String(rawAddr.line[1] ?? "");
        } else if (rawAddr.suite_unknown !== true) {
          address.suite = "";
        }
        if (rawAddr.city !== undefined && rawAddr.city !== null) address.city = String(rawAddr.city);
        if (rawAddr.state !== undefined && rawAddr.state !== null) address.state = String(rawAddr.state);
        if (rawAddr.postalCode !== undefined && rawAddr.postalCode !== null) {
          address.zip = String(rawAddr.postalCode);
        }
      }
      out.push({
        clinician_id: npi,
        location_id: locId,
        payer_id: payerId,
        product_id: productId,
        network_id: networkId,
        address,
      });
    }
  }
  return out;
}
