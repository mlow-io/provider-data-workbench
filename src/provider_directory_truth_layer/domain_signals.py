"""Operational domain signal evaluators for Provider Data Workbench.

Integrates patterns validated across public Tennessee provider & payer reconciliations:
- 4-Gate Provider Truth Card (Identity -> Licensure PSV -> Enrollment/LEIE -> Directory/Panel)
- Heuristic regulatory regime suggestions (Commercial NSA vs. CMS MA vs. Medicaid MCO vs. Delegated Dental/Vision; confirm line of business)
- Hospital-based accepting-new-patients (`newpt`) visibility leak detection
- Phone conflict triage (`toll_free_centralized_line` toll-free number present vs. `same_npa_nxx_clinic_pbx` shared 6-digit prefix, relationship unverified, vs. different exchange)
"""
from __future__ import annotations

import re
from typing import Any

try:
    from provider_network_intake.domain_rules import (
        assess_licensure_state_consistency as _intake_licensure,
        classify_phone_conflict as _intake_phone_conflict,
        classify_regulatory_regime as _intake_regime,
        is_hospital_based_taxonomy as _intake_hospital_based,
    )
except ImportError:  # pragma: no cover - self-contained fallback when intake pkg isn't installed
    _intake_licensure = None  # type: ignore[assignment]
    _intake_phone_conflict = None  # type: ignore[assignment]
    _intake_regime = None  # type: ignore[assignment]
    _intake_hospital_based = None  # type: ignore[assignment]

HOSPITAL_BASED_PREFIXES = ("2085R", "207L", "207P", "207Z", "208M", "367500")
HOSPITAL_BASED_KEYWORDS = (
    "radiology",
    "anesthesiology",
    "emergency medicine",
    "pathology",
    "hospitalist",
    "crna",
    "nurse anesthetist",
)
SHARED_PREFIX_GUIDANCE = "First six digits match; shared prefixes do not prove a shared clinic or PBX. Verify the scheduling destination for this office."
TOLL_FREE_PREFIXES = {"800", "888", "877", "866", "855", "844", "833"}
ACCEPTING_TOKENS = {"newpt", "accepting", "open", "true", "yes", "y", "accepting_new_patients", "accepting new patients"}


def is_hospital_based_taxonomy(specialty: str | None) -> bool:
    if _intake_hospital_based is not None:
        return bool(_intake_hospital_based(specialty))
    if not specialty or not specialty.strip():
        return False
    token = specialty.strip().split()[0].upper()
    if any(token.startswith(p) for p in HOSPITAL_BASED_PREFIXES):
        return True
    low = specialty.lower()
    return any(k in low for k in HOSPITAL_BASED_KEYWORDS)


def is_accepting_panel(panel_status: str | None) -> bool | None:
    if panel_status is None:
        return None
    token = " ".join(str(panel_status).strip().lower().split())
    if token in ACCEPTING_TOKENS:
        return True
    if token in {"closed", "existptonly", "existing_only", "false", "no", "n", "not_accepting"}:
        return False
    return None


def classify_regulatory_regime(network_or_source: str | None) -> dict[str, str]:
    if _intake_regime is not None:
        return dict(_intake_regime(network_or_source))
    text = (network_or_source or "").strip().lower()
    if any(k in text for k in ("tenncare", "medicaid", "community plan", "chip")):
        return {
            "regime": "medicaid_mco",
            "label": "Medicaid / TennCare MCO",
            "sla_note": "Heuristic match from source/network label; confirm line of business before applying state Medicaid MCO and CMS Medicaid managed-care directory rules.",
        }
    if any(k in text for k in ("medicare advantage", "midsouth", "d-snp", "c-snp", "dual complete", "ma ", "ma-", "-ma")):
        return {
            "regime": "medicare_advantage",
            "label": "CMS Medicare Advantage",
            "sla_note": "Heuristic match from source/network label; confirm line of business before applying CMS Medicare Advantage directory accuracy oversight and cadence.",
        }
    if any(k in text for k in ("dental", "vision", "fedvip", "optometry", "spectera", "healthplex")):
        return {
            "regime": "delegated_dental_vision",
            "label": "Delegated Dental / Vision",
            "sla_note": "Heuristic match from source/network label; confirm line of business and check for multi-site corporate hub routing.",
        }
    if any(k in text for k in ("commercial", "ppo", "epo", "hmo", "erisa", "volunteer", "choice", "options")):
        return {
            "regime": "commercial_nsa",
            "label": "Commercial / NSA ERISA",
            "sla_note": "Heuristic match from source/network label; confirm line of business before applying No Surprises Act >=90-day verification and 2-business-day update deadlines.",
        }
    return {
        "regime": "unclassified_regime",
        "label": "Unclassified Payer Regime",
        "sla_note": "Heuristic match found no known payer/network keyword; confirm line of business before applying statutory directory deadlines.",
    }


def classify_regulatory_regimes(networks: list[str], source: str | None = None) -> list[dict[str, str]]:
    candidates = [n for n in networks if n] or ([source] if source else [])
    seen: set[str] = set()
    regimes: list[dict[str, str]] = []
    for item in candidates:
        r = classify_regulatory_regime(item)
        if r["regime"] not in seen:
            seen.add(r["regime"])
            regimes.append(r)
    return regimes or [classify_regulatory_regime(source)]


def _digits10(value: str | None) -> str | None:
    if not value:
        return None
    raw = re.sub(r"\D", "", str(value).split("x")[0].split("X")[0])
    if len(raw) == 11 and raw.startswith("1"):
        raw = raw[1:]
    return raw if len(raw) == 10 else None


def classify_phone_conflict(phone_a: str | None, phone_b: str | None) -> dict[str, str]:
    if _intake_phone_conflict is not None:
        result = dict(_intake_phone_conflict(phone_a, phone_b))
        if result["category"] == "same_npa_nxx_clinic_pbx":
            result["label"] = "Shared Number Prefix (NPA-NXX)"
            result["guidance"] = SHARED_PREFIX_GUIDANCE
        return result
    pa = _digits10(phone_a)
    pb = _digits10(phone_b)
    if not pa or not pb:
        return {
            "category": "missing_phone",
            "label": "Missing Phone Comparison",
            "guidance": "One or both sources lack a valid 10-digit US telephone number.",
        }
    if pa == pb:
        return {
            "category": "exact_match",
            "label": "Exact Match",
            "guidance": "Normalized 10-digit numbers agree.",
        }
    if pa[:3] in TOLL_FREE_PREFIXES or pb[:3] in TOLL_FREE_PREFIXES:
        return {
            "category": "toll_free_centralized_line",
            "label": "Toll-Free Number Present",
            "guidance": "One source lists an 800/8xx toll-free number while the other lists a local number; verify which scheduling line belongs to this office before overwriting.",
        }
    if pa[:6] == pb[:6]:
        return {
            "category": "same_npa_nxx_clinic_pbx",
            "label": "Shared Number Prefix (NPA-NXX)",
            "guidance": SHARED_PREFIX_GUIDANCE,
        }
    if pa[:3] == pb[:3]:
        return {
            "category": "same_area_code_different_exchange",
            "label": "Same Area Code (Different Exchange)",
            "guidance": "Same metro area code with different exchange; confirm whether clinic moved or uses an off-site scheduling hub.",
        }
    return {
        "category": "different_area_code_or_state",
        "label": "Different Area Code / State",
        "guidance": "Different area code or out-of-state number; high priority for stale billing-office or corporate hub routing check.",
    }


def _assess_licensure(practice_state: str | None, license_state: str | None, psv_verified: bool = False) -> dict[str, Any]:
    if license_state and not practice_state and not psv_verified:
        return {"status": "self_reported_state_unverified_psv", "label": "Self-reported license state",
                "psv_required": True, "note": "Practice state unavailable for comparison."}
    if _intake_licensure is not None:
        raw = _intake_licensure(practice_state, license_state, psv_verified=psv_verified)
        return {
            "status": raw["status"],
            "label": raw["label"],
            "psv_required": raw["psv_required"] == "true",
            "note": raw["note"],
        }
    prac = (practice_state or "").strip().upper()
    lic = (license_state or "").strip().upper()
    if psv_verified:
        return {
            "status": "primary_source_verified",
            "label": "Primary-Source Verified (TN Board)",
            "psv_required": False,
            "note": "Confirmed directly against state licensing board primary-source verification record.",
        }
    if lic and prac and lic != prac:
        return {
            "status": "out_of_state_license_only_unverified_psv",
            "label": f"Out-of-State License ({lic} Only — PSV Required)",
            "psv_required": True,
            "note": f"Self-reported {lic} license does not match {prac} practice site; verify compact privilege (e.g., eNLC) or active {prac} license via primary source.",
        }
    if lic:
        return {
            "status": "self_reported_state_match_unverified_psv",
            "label": f"Self-Reported {lic} License (PSV Required)",
            "psv_required": True,
            "note": "Self-reported NPPES/roster license matches clinic state, but never replaces primary-source board verification.",
        }
    return {
        "status": "no_license_state_recorded_unverified_psv",
        "label": "No License Recorded (PSV Required)",
        "psv_required": True,
        "note": "No license state recorded in intake/NPPES; manual primary-source verification required.",
    }


def build_four_gate_evidence(
    *,
    npi: str | None,
    npi_luhn_valid: bool,
    practice_state: str | None = None,
    license_state: str | None = None,
    psv_status: str | None = None,
    pecos_status: str | None = None,
    leie_status: str | None = None,
    address_confirmed: bool | None = None,
    accepting_new_patients: bool | None = None,
    hospital_based_newpt_leak: bool = False,
    claims_activity_note: str | None = None,
) -> dict[str, Any]:
    """Assemble the 4-Gate Provider Truth Card while strictly separating unverified gates."""
    gate1 = (
        {
            "status": "checksum_valid",
            "label": "Valid Luhn NPI" if npi else "NPI Unlinked",
            "source": "CMS ISO 7812",
        }
        if (npi and npi_luhn_valid)
        else {
            "status": "invalid_checksum" if npi else "unlinked",
            "label": "Invalid NPI Checksum" if npi else "Unlinked Identity",
            "source": "CMS ISO 7812",
        }
    )

    psv_verified = bool(psv_status and str(psv_status).strip().lower() in {"primary_source_verified", "psv_verified_active"})
    gate2 = _assess_licensure(practice_state, license_state, psv_verified=psv_verified)

    pecos_norm = (pecos_status or "unverified").strip().lower()
    if pecos_norm in {"pecos_ffs_enrolled", "enrolled", "ffs"}:
        g3_status, g3_label = "pecos_ffs_enrolled", "PECOS FFS Enrolled"
        g3_note = "Individual or reassigned Medicare Part B FFS enrollment confirmed."
    elif pecos_norm in {"order_referring_only", "order_only"}:
        g3_status, g3_label = "order_referring_only", "Order & Referring Only"
        g3_note = "Order/Referring eligible (DME/HHA/Hospice) without full PECOS Part B billing enrollment."
    elif pecos_norm in {"not_in_medicare_ffs"}:
        g3_status, g3_label = "not_in_medicare_ffs", "Not in Medicare PECOS"
        g3_note = "Zero Medicare enrollment; verify whether Medicaid/pediatric/dental/OB-GYN scope explains absence."
    else:
        g3_status, g3_label = "unverified", "PECOS Unchecked (Manual Check)"
        g3_note = "Medicare PECOS enrollment requires reconciliation."

    gate3 = {
        "status": g3_status,
        "leie_clear": {"clear": True, "alert": False}.get((leie_status or "").strip().lower()),
        "label": g3_label,
        "note": g3_note,
    }

    g4_parts = []
    if address_confirmed is None:
        g4_parts.append("Address unchecked")
    elif not address_confirmed:
        g4_parts.append("Address unconfirmed in NPD/NPPES")
    if hospital_based_newpt_leak:
        g4_parts.append("Hospital-based specialty marked accepting new patients")
    if claims_activity_note:
        g4_parts.append(claims_activity_note)
    gate4 = {
        "address_confirmed": address_confirmed,
        "accepting_new_patients": accepting_new_patients,
        "hospital_based_newpt_leak": bool(hospital_based_newpt_leak),
        "label": "; ".join(g4_parts) if g4_parts else "Address confirmed",
        "note": claims_activity_note or ("Flagged for outpatient scheduling confirmation." if hospital_based_newpt_leak else "Panel availability requires separate evidence."),
    }
    return {
        "gate1_identity": gate1,
        "gate2_licensure": gate2,
        "gate3_enrollment": gate3,
        "gate4_directory": gate4,
    }
