"""Compare reviewed listing identities against a dated directory publication and persist audit trails."""
from __future__ import annotations

from collections import Counter
from datetime import date
import json
import re
from typing import Any

from provider_data_workbench.feeds.intake_store import Conflict, digest, now, packed, uid

IDENTITY = ("clinician_id", "location_id", "payer_id", "product_id", "network_id")
ADDRESS = ("line1", "line2", "suite", "city", "state", "zip")
REQUIRED_ADDRESS = ("line1", "city", "state", "zip")

MIGRATION_14 = """
CREATE TABLE IF NOT EXISTS publication_audit_run (
    id TEXT PRIMARY KEY,
    version_id TEXT NOT NULL REFERENCES feed_version(id),
    feed_id TEXT NOT NULL REFERENCES feed(id),
    payer_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    network_id TEXT NOT NULL,
    effective_date TEXT NOT NULL,
    publication_date TEXT NOT NULL,
    coverage TEXT NOT NULL CHECK(coverage IN ('full', 'partial', 'unknown')),
    source_format TEXT NOT NULL,
    artifact_sha TEXT NOT NULL REFERENCES artifact(sha),
    actor TEXT NOT NULL,
    reason TEXT NOT NULL,
    summary_json TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS publication_audit_finding (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL REFERENCES publication_audit_run(id),
    clinician_id TEXT NOT NULL,
    location_id TEXT NOT NULL,
    payer_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    network_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('agrees', 'differs', 'inconclusive')),
    reason TEXT,
    expected_json TEXT NOT NULL,
    published_json TEXT
);
CREATE INDEX IF NOT EXISTS publication_audit_finding_run ON publication_audit_finding(run_id, status);
CREATE TABLE IF NOT EXISTS publication_audit_case_link (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    finding_id TEXT NOT NULL REFERENCES publication_audit_finding(id),
    run_id TEXT NOT NULL REFERENCES publication_audit_run(id),
    case_id TEXT NOT NULL REFERENCES work_case(id),
    action TEXT NOT NULL CHECK(action IN ('opened', 'verified')),
    actor TEXT NOT NULL,
    reason TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS publication_audit_case_link_finding ON publication_audit_case_link(finding_id, action);
"""
for _table in ("publication_audit_run", "publication_audit_finding", "publication_audit_case_link"):
    for _op in ("UPDATE", "DELETE"):
        MIGRATION_14 += (
            f"CREATE TRIGGER IF NOT EXISTS {_table}_no_{_op.lower()} "
            f"BEFORE {_op} ON {_table} "
            f"BEGIN SELECT RAISE(ABORT,'Immutable publication audit records'); END;\n"
        )


def _canonical_date(value):
    if not isinstance(value, str):
        raise ValueError("Dates must use YYYY-MM-DD")
    try:
        parsed = date.fromisoformat(value)
    except ValueError as exc:
        raise ValueError("Dates must use YYYY-MM-DD") from exc
    if parsed.isoformat() != value:
        raise ValueError("Dates must use YYYY-MM-DD")
    return parsed


def _address(value):
    return {key: " ".join(value[key].casefold().split()) for key in ADDRESS}


def _valid_identity(key):
    return all(isinstance(item, str) and item.strip() for item in key)


def _address_issue(value):
    if not isinstance(value, dict):
        return "address unavailable"
    if any(field not in value for field in ADDRESS):
        return "address component coverage unknown"
    if any(not isinstance(value[field], str) for field in ADDRESS):
        return "address component coverage unknown"
    if any(not value[field].strip() for field in REQUIRED_ADDRESS):
        return "incomplete address"
    return None


def compare(expected, published, *, effective_date, publication_date, coverage):
    """Return one finding for each expected listing, leaving inputs untouched."""
    if coverage not in {"full", "partial", "unknown"}:
        raise ValueError("Coverage must be full, partial, or unknown")
    start = _canonical_date(effective_date)
    observed = _canonical_date(publication_date)
    indexes = {}
    for row in published:
        key = tuple(row.get(field) for field in IDENTITY)
        if _valid_identity(key):
            indexes.setdefault(key, []).append(row)
    expected_keys = Counter(tuple(row.get(field) for field in IDENTITY) for row in expected)
    results = []
    for row in expected:
        key = tuple(row.get(field) for field in IDENTITY)
        candidates = indexes.get(key, [])
        reason = None
        if not _valid_identity(key) or expected_keys[key] != 1:
            reason = "ambiguous expected identity"
        elif observed < start:
            reason = "publication predates effective date"
        elif not candidates:
            reason = (
                "missing from full snapshot"
                if coverage == "full"
                else "missing from partial or unknown snapshot"
            )
        elif len(candidates) != 1:
            reason = "ambiguous published identity"
        else:
            reason = _address_issue(row.get("address")) or _address_issue(candidates[0].get("address"))
        if reason:
            status = "inconclusive"
        elif _address(row["address"]) == _address(candidates[0]["address"]):
            status = "agrees"
        else:
            status = "differs"
        results.append(
            {
                "identity": dict(zip(IDENTITY, key)),
                "status": status,
                "reason": reason,
                "expected": row,
                "published": candidates[0] if len(candidates) == 1 else None,
            }
        )
    return results


def expected_from_approved(path, version_id, scope):
    """Project explicit reviewed listing assignments from an approved roster.

    Scope entries identify an approved directory row and the reviewed payer,
    product and network association. They are supplied by the caller and must
    be retained as evidence by the audit workflow.
    """
    from provider_data_workbench.feeds.review_workbook import snapshot

    data = snapshot(path, version_id)
    by_id = {item["directory_row_id"]: item for item in data["directory"]}
    rows = []
    for entry in scope:
        row = by_id.get(entry.get("directory_row_id"))
        if row is None:
            raise ValueError("Scope references a row outside the approved roster")
        key = {
            "clinician_id": row.get("npi"),
            "location_id": row.get("location_id"),
            "payer_id": entry.get("payer_id"),
            "product_id": entry.get("product_id"),
            "network_id": entry.get("network_id"),
        }
        if not _valid_identity(tuple(key.values())):
            raise ValueError("Scope requires a clinician, office, payer, product and network")
        address = {
            "line1": row.get("address") or "",
            "line2": row.get("address_line2") or "",
            "suite": row.get("suite") or "",
            "city": row.get("city") or "",
            "state": row.get("state") or "",
            "zip": row.get("zip") or "",
        }
        rows.append(
            {
                **key,
                "address": address,
                "provider_name": row.get("provider_name") or "",
                "directory_row_id": row["directory_row_id"],
                "source_ref": row["source_ref"],
                "version_id": version_id,
            }
        )
    return rows


def format_address(address: dict[str, Any] | None) -> str:
    if not isinstance(address, dict):
        return "(not published)"
    line_parts = [
        str(address.get(k) or "").strip() for k in ("line1", "line2", "suite")
    ]
    street = ", ".join(p for p in line_parts if p)
    city = str(address.get("city") or "").strip()
    state = str(address.get("state") or "").strip()
    postal = str(address.get("zip") or "").strip()
    tail = ", ".join(p for p in (city, f"{state} {postal}".strip()) if p)
    joined = ", ".join(p for p in (street, tail) if p)
    return joined or "(incomplete address)"


def _extract_npi(practitioner: dict[str, Any]) -> str | None:
    identifiers = practitioner.get("identifier") or []
    for ident in identifiers:
        if not isinstance(ident, dict):
            continue
        system = str(ident.get("system") or "").lower()
        val = str(ident.get("value") or "").strip()
        if "us-npi" in system and re.fullmatch(r"\d{10}", val):
            return val
    for ident in identifiers:
        if not isinstance(ident, dict):
            continue
        val = str(ident.get("value") or "").strip()
        if re.fullmatch(r"\d{10}", val):
            return val
    return None


def _extract_location_id(location: dict[str, Any]) -> str | None:
    for ident in location.get("identifier") or []:
        if isinstance(ident, dict) and str(ident.get("value") or "").strip():
            return str(ident["value"]).strip()
    if str(location.get("id") or "").strip():
        return str(location["id"]).strip()
    return None


def _extract_fhir_address(location: dict[str, Any]) -> dict[str, Any] | None:
    addr = location.get("address")
    if not isinstance(addr, dict):
        return None
    lines = addr.get("line")
    if not isinstance(lines, list) or not lines:
        return None
    out: dict[str, Any] = {"line1": str(lines[0] or "")}
    if len(lines) > 1:
        out["suite"] = str(lines[1] or "")
    elif addr.get("suite_unknown") is True:
        # Preserve unknown suite component when explicitly flagged.
        pass
    else:
        out["suite"] = ""
    out["line2"] = str(addr.get("line2") or "")
    if "city" in addr and addr["city"] is not None:
        out["city"] = str(addr["city"])
    if "state" in addr and addr["state"] is not None:
        out["state"] = str(addr["state"])
    if "postalCode" in addr and addr["postalCode"] is not None:
        out["zip"] = str(addr["postalCode"])
    return out


def extract_published_from_fhir_bundle(
    raw_bundle: dict[str, Any] | bytes | str,
    *,
    payer_id: str,
    product_id: str,
    network_id: str,
) -> list[dict[str, Any]]:
    """Conservatively project published directory entries from a saved FHIR R4 / Plan-Net Bundle."""
    if isinstance(raw_bundle, (bytes, bytearray)):
        bundle = json.loads(raw_bundle.decode("utf-8"))
    elif isinstance(raw_bundle, str):
        bundle = json.loads(raw_bundle)
    else:
        bundle = raw_bundle
    if not isinstance(bundle, dict) or bundle.get("resourceType") != "Bundle":
        raise ValueError("FHIR payload must be a Bundle resource")
    entries = bundle.get("entry")
    if not isinstance(entries, list):
        raise ValueError("FHIR Bundle must contain an entry array")

    practitioners: dict[str, dict[str, Any]] = {}
    locations: dict[str, dict[str, Any]] = {}
    roles: list[dict[str, Any]] = []

    for entry in entries:
        if not isinstance(entry, dict):
            continue
        res = entry.get("resource")
        if not isinstance(res, dict):
            continue
        rtype = res.get("resourceType")
        full_url = str(entry.get("fullUrl") or "").strip()
        rid = str(res.get("id") or "").strip()
        keys = [k for k in (full_url, f"{rtype}/{rid}" if rid else "") if k]
        if rtype == "Practitioner":
            for k in keys:
                practitioners[k] = res
        elif rtype == "Location":
            for k in keys:
                locations[k] = res
        elif rtype == "PractitionerRole":
            roles.append(res)

    published: list[dict[str, Any]] = []
    for role in roles:
        prac_ref = str((role.get("practitioner") or {}).get("reference") or "").strip()
        prac = practitioners.get(prac_ref)
        npi = _extract_npi(prac) if prac else None
        if not npi:
            continue
        loc_refs = [
            str(item.get("reference") or "").strip()
            for item in (role.get("location") or [])
            if isinstance(item, dict) and item.get("reference")
        ]
        for lref in loc_refs:
            loc = locations.get(lref)
            if not loc:
                continue
            loc_id = _extract_location_id(loc)
            if not loc_id:
                continue
            published.append(
                {
                    "clinician_id": npi,
                    "location_id": loc_id,
                    "payer_id": payer_id,
                    "product_id": product_id,
                    "network_id": network_id,
                    "address": _extract_fhir_address(loc),
                }
            )
    return published


def _publication_identity_key(finding: dict[str, Any]) -> str:
    return (
        f"pub-audit:{finding['clinician_id']}:{finding['location_id']}:"
        f"{finding['payer_id']}:{finding['product_id']}:{finding['network_id']}"
    )


class PublicationAuditService:
    """Persist provider-to-payer publication audits and connect drift findings to Work Queue."""

    def __init__(self, store) -> None:
        self.store = store

    def run_audit(self, version_id: str, payload: dict[str, Any]) -> dict[str, Any]:
        if not isinstance(payload, dict):
            raise ValueError("Publication audit payload must be a JSON object")
        payer_id = self.store.required(payload, "payer_id")
        product_id = self.store.required(payload, "product_id")
        network_id = self.store.required(payload, "network_id")
        effective_date = self.store.required(payload, "effective_date")
        publication_date = self.store.required(payload, "publication_date")
        coverage = self.store.required(payload, "coverage")
        actor = self.store.required(payload, "actor")
        reason = self.store.required(payload, "reason")

        from provider_data_workbench.feeds.review_workbook import snapshot

        approved = snapshot(self.store.path, version_id)
        feed_id = approved["scope"]["feed_id"]
        scope = payload.get("scope")
        if scope is None:
            scope = [
                {
                    "directory_row_id": item["directory_row_id"],
                    "payer_id": payer_id,
                    "product_id": product_id,
                    "network_id": network_id,
                }
                for item in approved["directory"]
            ]
        expected = expected_from_approved(self.store.path, version_id, scope)

        if payload.get("fhir_bundle") is not None:
            raw_bundle = payload["fhir_bundle"]
            raw_bytes = (
                raw_bundle.encode("utf-8")
                if isinstance(raw_bundle, str)
                else packed(raw_bundle).encode("utf-8")
            )
            published_rows = extract_published_from_fhir_bundle(
                raw_bytes,
                payer_id=payer_id,
                product_id=product_id,
                network_id=network_id,
            )
            source_format = "fhir-plannet-r4"
        elif payload.get("published") is not None:
            pub = payload["published"]
            if not isinstance(pub, list):
                raise ValueError("published must be a JSON list of directory rows")
            raw_bytes = packed(pub).encode("utf-8")
            published_rows = pub
            source_format = "json"
        else:
            raise ValueError("Provide either published rows or a saved fhir_bundle")

        findings = compare(
            expected,
            published_rows,
            effective_date=effective_date,
            publication_date=publication_date,
            coverage=coverage,
        )
        counts = {
            status: sum(1 for item in findings if item["status"] == status)
            for status in ("agrees", "differs", "inconclusive")
        }
        summary = {"total": len(findings), **counts}
        artifact_sha = self.store.retain(raw_bytes)
        run_id = uid()
        created = now()

        with self.store.db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            conn.execute(
                """
                INSERT INTO publication_audit_run (
                    id, version_id, feed_id, payer_id, product_id, network_id,
                    effective_date, publication_date, coverage, source_format,
                    artifact_sha, actor, reason, summary_json, created_at
                ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """,
                (
                    run_id,
                    version_id,
                    feed_id,
                    payer_id,
                    product_id,
                    network_id,
                    effective_date,
                    publication_date,
                    coverage,
                    source_format,
                    artifact_sha,
                    actor,
                    reason,
                    packed(summary),
                    created,
                ),
            )
            for item in findings:
                ident = item["identity"]
                conn.execute(
                    """
                    INSERT INTO publication_audit_finding (
                        id, run_id, clinician_id, location_id, payer_id, product_id,
                        network_id, status, reason, expected_json, published_json
                    ) VALUES (?,?,?,?,?,?,?,?,?,?,?)
                    """,
                    (
                        uid(),
                        run_id,
                        ident["clinician_id"],
                        ident["location_id"],
                        ident["payer_id"],
                        ident["product_id"],
                        ident["network_id"],
                        item["status"],
                        item["reason"],
                        packed(item["expected"]),
                        packed(item["published"]) if item["published"] is not None else None,
                    ),
                )

        return self.get_run(run_id)

    def list_runs(self, version_id: str | None = None) -> list[dict[str, Any]]:
        with self.store.db() as conn:
            if version_id is not None:
                rows = conn.execute(
                    "SELECT * FROM publication_audit_run WHERE version_id=? ORDER BY created_at DESC, id DESC",
                    (version_id,),
                ).fetchall()
            else:
                rows = conn.execute(
                    "SELECT * FROM publication_audit_run ORDER BY created_at DESC, id DESC"
                ).fetchall()
        return [self.get_run(row["id"]) for row in rows]

    def get_run(self, run_id: str) -> dict[str, Any]:
        with self.store.db() as conn:
            run_row = conn.execute(
                "SELECT * FROM publication_audit_run WHERE id=?", (run_id,)
            ).fetchone()
            if run_row is None:
                raise KeyError("Publication audit run not found")
            finding_rows = conn.execute(
                "SELECT * FROM publication_audit_finding WHERE run_id=? ORDER BY id",
                (run_id,),
            ).fetchall()
            links = conn.execute(
                """
                SELECT l.finding_id, l.case_id, l.action, c.status AS case_status
                FROM publication_audit_case_link l
                JOIN work_case c ON c.id = l.case_id
                WHERE l.run_id=?
                ORDER BY l.id DESC
                """,
                (run_id,),
            ).fetchall()
            link_by_finding: dict[str, dict[str, Any]] = {}
            for lk in links:
                link_by_finding.setdefault(lk["finding_id"], dict(lk))

            case_by_key = {
                r["identity_key"]: dict(r)
                for r in conn.execute(
                    "SELECT id, identity_key, status FROM work_case WHERE kind='publication_drift'"
                ).fetchall()
            }

        findings: list[dict[str, Any]] = []
        for f in finding_rows:
            fd = dict(f)
            expected = json.loads(fd.pop("expected_json"))
            raw_pub = fd.pop("published_json")
            published = json.loads(raw_pub) if raw_pub is not None else None
            ikey = _publication_identity_key(fd)
            existing_case = case_by_key.get(ikey)
            linked = link_by_finding.get(fd["id"])
            can_open_case = fd["status"] == "differs" or fd["reason"] == "missing from full snapshot"
            can_verify_case = (
                fd["status"] == "agrees"
                and existing_case is not None
                and existing_case["status"] not in {"verified", "resolved"}
            )
            findings.append(
                {
                    **fd,
                    "provider_name": expected.get("provider_name") or f"NPI {fd['clinician_id']}",
                    "expected": expected,
                    "published": published,
                    "expected_address_display": format_address(expected.get("address")),
                    "published_address_display": format_address(
                        published.get("address") if isinstance(published, dict) else None
                    ),
                    "linked_case_id": (
                        linked["case_id"]
                        if linked
                        else (existing_case["id"] if existing_case else None)
                    ),
                    "linked_case_status": (
                        linked["case_status"]
                        if linked
                        else (existing_case["status"] if existing_case else None)
                    ),
                    "can_open_case": can_open_case,
                    "can_verify_case": can_verify_case,
                }
            )

        run_dict = dict(run_row)
        summary = json.loads(run_dict.pop("summary_json"))
        return {**run_dict, "counts": summary, "findings": findings}

    def open_work_case(
        self,
        run_id: str,
        finding_id: str,
        *,
        actor: str,
        reason: str,
    ) -> dict[str, Any]:
        actor = str(actor or "").strip()
        reason = str(reason or "").strip()
        if not actor or not reason:
            raise ValueError("actor and reason are required")

        with self.store.db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            run = conn.execute(
                "SELECT * FROM publication_audit_run WHERE id=?", (run_id,)
            ).fetchone()
            if run is None:
                raise KeyError("Publication audit run not found")
            finding = conn.execute(
                "SELECT * FROM publication_audit_finding WHERE id=? AND run_id=?",
                (finding_id, run_id),
            ).fetchone()
            if finding is None:
                raise KeyError("Publication audit finding not found")

            if finding["status"] != "differs" and finding["reason"] != "missing from full snapshot":
                raise ValueError(
                    "Only differs or missing-from-full-snapshot findings can open a Work Queue case"
                )

            expected = json.loads(finding["expected_json"])
            published = (
                json.loads(finding["published_json"]) if finding["published_json"] else None
            )
            expected_disp = format_address(expected.get("address"))
            published_disp = format_address(
                published.get("address") if isinstance(published, dict) else None
            )
            provider_name = expected.get("provider_name") or f"NPI {finding['clinician_id']}"
            identity_key = _publication_identity_key(dict(finding))
            issue = (
                f"Payer publication missing active listing ({run['payer_id']} · {run['network_id']})"
                if finding["reason"] == "missing from full snapshot"
                else f"Payer publication address differs from approved roster ({run['payer_id']} · {run['network_id']})"
            )
            evidence = {
                "designation": "public",
                "source": run["payer_id"],
                "provider_id": f"NPI:{finding['clinician_id']}",
                "location_id": f"{run['payer_id']}:{finding['location_id']}",
                "locator": f"pub-audit:{run_id}:{finding_id}",
                "listing_value": expected_disp,
                "reference_value": published_disp,
                "normalized": {
                    "npi": finding["clinician_id"],
                    "provider_name": provider_name,
                    "location_id": finding["location_id"],
                    "address": expected_disp,
                    "state": (expected.get("address") or {}).get("state", ""),
                    "network_label": run["network_id"],
                },
                "original": {"expected": expected, "published": published},
                "publication_audit": {
                    "run_id": run_id,
                    "finding_id": finding_id,
                    "version_id": run["version_id"],
                    "payer_id": run["payer_id"],
                    "product_id": run["product_id"],
                    "network_id": run["network_id"],
                    "effective_date": run["effective_date"],
                    "publication_date": run["publication_date"],
                    "coverage": run["coverage"],
                    "artifact_sha": run["artifact_sha"],
                    "reason": finding["reason"],
                },
            }

            existing = conn.execute(
                "SELECT * FROM work_case WHERE identity_key=?", (identity_key,)
            ).fetchone()
            ts = now()
            if existing is None:
                case_id = uid()
                conn.execute(
                    "INSERT INTO work_case VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
                    (
                        case_id,
                        "publication_drift",
                        identity_key,
                        provider_name,
                        f"{run['payer_id']}:{finding['location_id']}",
                        "address",
                        issue,
                        "high",
                        (
                            f"Approved roster ({expected_disp}) disagrees with {run['payer_id']} "
                            f"publication on {run['publication_date']} ({published_disp})."
                        ),
                        "new",
                        None,
                        None,
                        0,
                        packed(evidence),
                        expected_disp,
                        published_disp,
                        ts,
                        ts,
                    ),
                )
                conn.execute(
                    "INSERT INTO work_event (case_id,action,actor,reason,payload,from_status,to_status,occurred_at) VALUES (?,?,?,?,?,?,?,?)",
                    (
                        case_id,
                        "opened_from_audit",
                        actor,
                        reason,
                        packed({"run_id": run_id, "finding_id": finding_id, "artifact_sha": run["artifact_sha"]}),
                        "new",
                        "new",
                        ts,
                    ),
                )
            elif existing["status"] in {"verified", "resolved"}:
                case_id = existing["id"]
                conn.execute(
                    """
                    UPDATE work_case
                    SET status='reopened', issue=?, evidence=?, proposal=?, observed=?,
                        version=version+1, updated_at=?
                    WHERE id=? AND version=?
                    """,
                    (
                        issue,
                        packed(evidence),
                        expected_disp,
                        published_disp,
                        ts,
                        case_id,
                        existing["version"],
                    ),
                )
                conn.execute(
                    "INSERT INTO work_event (case_id,action,actor,reason,payload,from_status,to_status,occurred_at) VALUES (?,?,?,?,?,?,?,?)",
                    (
                        case_id,
                        "reopened_from_audit",
                        actor,
                        reason,
                        packed({"run_id": run_id, "finding_id": finding_id, "artifact_sha": run["artifact_sha"]}),
                        existing["status"],
                        "reopened",
                        ts,
                    ),
                )
            else:
                case_id = existing["id"]

            already_linked = conn.execute(
                "SELECT 1 FROM publication_audit_case_link WHERE finding_id=? AND action='opened'",
                (finding_id,),
            ).fetchone()
            if not already_linked:
                conn.execute(
                    "INSERT INTO publication_audit_case_link (finding_id, run_id, case_id, action, actor, reason, created_at) VALUES (?,?,?,?,?,?,?)",
                    (finding_id, run_id, case_id, "opened", actor, reason, ts),
                )

        return {"run_id": run_id, "finding_id": finding_id, "case": self.store.case(case_id)}

    def verify_from_audit(
        self,
        run_id: str,
        finding_id: str,
        *,
        actor: str,
        reason: str,
    ) -> dict[str, Any]:
        actor = str(actor or "").strip()
        reason = str(reason or "").strip()
        if not actor or not reason:
            raise ValueError("actor and reason are required")

        with self.store.db() as conn:
            conn.execute("BEGIN IMMEDIATE")
            run = conn.execute(
                "SELECT * FROM publication_audit_run WHERE id=?", (run_id,)
            ).fetchone()
            if run is None:
                raise KeyError("Publication audit run not found")
            finding = conn.execute(
                "SELECT * FROM publication_audit_finding WHERE id=? AND run_id=?",
                (finding_id, run_id),
            ).fetchone()
            if finding is None:
                raise KeyError("Publication audit finding not found")
            if finding["status"] != "agrees":
                raise ValueError("Only an agreeing publication audit finding can verify an open case")

            identity_key = _publication_identity_key(dict(finding))
            case = conn.execute(
                "SELECT * FROM work_case WHERE identity_key=?", (identity_key,)
            ).fetchone()
            if case is None:
                raise KeyError("No publication drift Work Queue case exists for this listing")
            if case["status"] in {"verified", "resolved"}:
                raise Conflict("Publication drift case is already verified")

            published = json.loads(finding["published_json"]) if finding["published_json"] else {}
            observed_disp = format_address(
                published.get("address") if isinstance(published, dict) else None
            )
            ts = now()
            conn.execute(
                "UPDATE work_case SET status='verified', observed=?, version=version+1, updated_at=? WHERE id=? AND version=?",
                (observed_disp, ts, case["id"], case["version"]),
            )
            conn.execute(
                "INSERT INTO work_event (case_id,action,actor,reason,payload,from_status,to_status,occurred_at) VALUES (?,?,?,?,?,?,?,?)",
                (
                    case["id"],
                    "publication_verified",
                    actor,
                    reason,
                    packed(
                        {
                            "run_id": run_id,
                            "finding_id": finding_id,
                            "artifact_sha": run["artifact_sha"],
                            "observed": observed_disp,
                            "publication_date": run["publication_date"],
                        }
                    ),
                    case["status"],
                    "verified",
                    ts,
                ),
            )
            conn.execute(
                "INSERT INTO publication_audit_case_link (finding_id, run_id, case_id, action, actor, reason, created_at) VALUES (?,?,?,?,?,?,?)",
                (finding_id, run_id, case["id"], "verified", actor, reason, ts),
            )
            case_id = case["id"]

        return {"run_id": run_id, "finding_id": finding_id, "case": self.store.case(case_id)}
