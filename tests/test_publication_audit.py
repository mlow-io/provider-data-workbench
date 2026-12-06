"""Unit, FHIR extraction, SQLite immutability, and API tests for payer publication audits."""
from __future__ import annotations

import copy
import sqlite3

from fastapi.testclient import TestClient
import pytest

from provider_directory_truth_layer.demo_tennessee import seed_tennessee_demo
from provider_directory_truth_layer.intake_api import create_workbench
from provider_directory_truth_layer.intake_store import IntakeStore
from provider_directory_truth_layer.publication_audit import (
    compare,
    expected_from_approved,
    extract_published_from_fhir_bundle,
)


def row(clinician, office, street):
    return {
        "clinician_id": clinician,
        "location_id": office,
        "payer_id": "payer",
        "product_id": "product",
        "network_id": "network",
        "address": {
            "line1": street,
            "line2": "",
            "suite": "",
            "city": "Nashville",
            "state": "TN",
            "zip": "37201",
        },
    }


@pytest.fixture
def expected():
    return [row(str(i), "midtown", "80 Cedar Ave") for i in range(8)] + [
        row(str(i), "franklin", "40 Bridge Rd") for i in range(2)
    ]


def audit(expected, published, day="2026-07-02", coverage="full"):
    return compare(
        expected,
        published,
        effective_date="2026-07-01",
        publication_date=day,
        coverage=coverage,
    )


def counts(findings):
    return {
        status: sum(item["status"] == status for item in findings)
        for status in ("agrees", "differs", "inconclusive")
    }


def test_clinic_move_publications_and_franklin_isolation(expected):
    stale = copy.deepcopy(expected)
    stale[0]["address"]["line1"] = "10 Oak St"
    assert counts(audit(expected, stale)) == {"agrees": 9, "differs": 1, "inconclusive": 0}
    partial = audit(expected, expected[1:], "2026-07-05", "partial")
    assert counts(partial) == {"agrees": 9, "differs": 0, "inconclusive": 1}
    assert partial[0]["reason"] == "missing from partial or unknown snapshot"
    assert partial[8]["status"] == "agrees"
    assert counts(audit(expected, expected, "2026-07-08")) == {
        "agrees": 10,
        "differs": 0,
        "inconclusive": 0,
    }
    wrong_office = copy.deepcopy(expected)
    wrong_office[8]["address"]["line1"] = "80 Cedar Ave"
    findings = audit(expected, wrong_office, "2026-07-08")
    assert findings[0]["status"] == "agrees"
    assert findings[8]["status"] == "differs"


def test_ambiguous_and_incomplete_sources_are_inconclusive(expected):
    assert audit(expected, expected + [expected[0]])[0]["reason"] == "ambiguous published identity"
    assert audit(expected, expected[1:])[0]["reason"] == "missing from full snapshot"
    assert (
        audit(expected, expected, "2026-06-30")[0]["reason"]
        == "publication predates effective date"
    )
    incomplete = copy.deepcopy(expected)
    del incomplete[0]["address"]["suite"]
    assert audit(expected, incomplete)[0]["reason"] == "address component coverage unknown"
    other_product = copy.deepcopy(expected)
    other_product[0]["product_id"] = "other"
    assert audit(expected, other_product)[0]["status"] == "inconclusive"


def test_formatting_and_input_integrity(expected):
    published = copy.deepcopy(expected)
    published[0]["address"]["line1"] = "  80   CEDAR AVE "
    before = copy.deepcopy(published)
    assert audit(expected, published)[0]["status"] == "agrees"
    assert published == before
    with pytest.raises(ValueError):
        audit(expected, published, "20260702")


def test_projection_requires_approved_roster_and_scoped_rows(tmp_path):
    from test_managed_feed import approve, deliver, setup_feed
    from provider_directory_truth_layer.review_workbook import snapshot

    store, feeds, feed, inbox = setup_feed(tmp_path)
    deliver(inbox)
    version = feeds.run_once(feed["id"], "2026-10-06T10:00:00+00:00")["version_id"]
    with pytest.raises(ValueError, match="approved"):
        expected_from_approved(store.path, version, [])
    approve(feeds, version)
    approved = snapshot(store.path, version)
    selected = approved["directory"][0]
    scope = [
        {
            "directory_row_id": selected["directory_row_id"],
            "payer_id": "payer",
            "product_id": "product",
            "network_id": "network",
        }
    ]
    projected = expected_from_approved(store.path, version, scope)
    assert projected[0]["clinician_id"] == selected["npi"]
    assert projected[0]["location_id"] == selected["location_id"]
    assert projected[0]["source_ref"] == selected["source_ref"]
    with pytest.raises(ValueError, match="outside"):
        expected_from_approved(store.path, version, [{**scope[0], "directory_row_id": "wrong"}])
    with pytest.raises(ValueError, match="payer"):
        expected_from_approved(store.path, version, [{**scope[0], "network_id": ""}])


def test_extract_published_from_fhir_bundle_handles_complete_and_unknown_suite():
    bundle = {
        "resourceType": "Bundle",
        "type": "collection",
        "entry": [
            {
                "fullUrl": "urn:uuid:prac-1",
                "resource": {
                    "resourceType": "Practitioner",
                    "id": "prac-1",
                    "identifier": [
                        {
                            "system": "http://hl7.org/fhir/sid/us-npi",
                            "value": "1990001012",
                        }
                    ],
                },
            },
            {
                "fullUrl": "urn:uuid:loc-1",
                "resource": {
                    "resourceType": "Location",
                    "id": "loc-1",
                    "identifier": [{"value": "NASH-MAIN"}],
                    "address": {
                        "line": ["2100 West End Ave, Suite 400"],
                        "city": "Nashville",
                        "state": "TN",
                        "postalCode": "37203",
                    },
                },
            },
            {
                "fullUrl": "urn:uuid:loc-2",
                "resource": {
                    "resourceType": "Location",
                    "id": "loc-2",
                    "identifier": [{"value": "BRNT-PARK"}],
                    "address": {
                        "line": ["5120 Maryland Way"],
                        "suite_unknown": True,
                        "city": "Brentwood",
                        "state": "TN",
                        "postalCode": "37027",
                    },
                },
            },
            {
                "fullUrl": "urn:uuid:role-1",
                "resource": {
                    "resourceType": "PractitionerRole",
                    "id": "role-1",
                    "practitioner": {"reference": "urn:uuid:prac-1"},
                    "location": [{"reference": "urn:uuid:loc-1"}, {"reference": "urn:uuid:loc-2"}],
                },
            },
        ],
    }

    extracted = extract_published_from_fhir_bundle(
        bundle,
        payer_id="volunteer-ppo",
        product_id="commercial-ppo",
        network_id="tn-middle-ppo",
    )
    assert len(extracted) == 2
    assert extracted[0]["clinician_id"] == "1990001012"
    assert extracted[0]["location_id"] == "NASH-MAIN"
    assert extracted[0]["address"] == {
        "line1": "2100 West End Ave, Suite 400",
        "line2": "",
        "suite": "",
        "city": "Nashville",
        "state": "TN",
        "zip": "37203",
    }
    assert "suite" not in extracted[1]["address"]

    exp = [
        {
            "clinician_id": "1990001012",
            "location_id": "NASH-MAIN",
            "payer_id": "volunteer-ppo",
            "product_id": "commercial-ppo",
            "network_id": "tn-middle-ppo",
            "address": extracted[0]["address"],
        },
        {
            "clinician_id": "1990001012",
            "location_id": "BRNT-PARK",
            "payer_id": "volunteer-ppo",
            "product_id": "commercial-ppo",
            "network_id": "tn-middle-ppo",
            "address": {
                "line1": "5120 Maryland Way",
                "line2": "",
                "suite": "Suite 120",
                "city": "Brentwood",
                "state": "TN",
                "zip": "37027",
            },
        },
    ]
    findings = compare(
        exp,
        extracted,
        effective_date="2026-11-02",
        publication_date="2026-11-18",
        coverage="full",
    )
    assert findings[0]["status"] == "agrees"
    assert findings[1]["status"] == "inconclusive"
    assert findings[1]["reason"] == "address component coverage unknown"


def test_publication_audit_routes_persistence_triggers_and_case_lifecycle(tmp_path):
    db_path = tmp_path / "directory.sqlite3"
    store = IntakeStore(db_path, tmp_path)
    app = create_workbench(db_path, tmp_path, demo=True)
    seed_tennessee_demo(store, getattr(app.state, "source_catalog_store", None))
    client = TestClient(app)

    feeds = client.get("/api/feeds").json()["items"]
    approved_version_id = feeds[0]["current_version"]
    candidate_version_id = next(
        v["id"] for v in feeds[0]["versions"] if v["state"] != "approved"
    )

    refused_candidate = client.post(
        f"/api/feed-versions/{candidate_version_id}/publication-audits",
        json={
            "payer_id": "volunteer-ppo",
            "product_id": "commercial-ppo",
            "network_id": "tn-middle-ppo",
            "effective_date": "2026-11-02",
            "publication_date": "2026-11-18",
            "coverage": "full",
            "actor": "K. Patel",
            "reason": "Should fail on candidate",
            "published": [],
        },
    )
    assert refused_candidate.status_code == 422

    from provider_directory_truth_layer.review_workbook import snapshot

    approved = snapshot(db_path, approved_version_id)["directory"]
    stale_rows = [
        {
            "clinician_id": item["npi"],
            "location_id": item["location_id"],
            "payer_id": "volunteer-ppo",
            "product_id": "commercial-ppo",
            "network_id": "tn-middle-ppo",
            "address": {
                "line1": (
                    "1900 Church St, Suite 200"
                    if item["npi"] == "1990001012" and item["location_id"] == "NASH-MAIN"
                    else (item.get("address") or "")
                ),
                "line2": item.get("address_line2") or "",
                "suite": item.get("suite") or "",
                "city": item.get("city") or "",
                "state": item.get("state") or "",
                "zip": item.get("zip") or "",
            },
        }
        for item in approved
        if not (item["npi"] == "1990001046" and item["location_id"] == "MURF-EAST")
    ]

    stale_resp = client.post(
        f"/api/feed-versions/{approved_version_id}/publication-audits",
        json={
            "payer_id": "volunteer-ppo",
            "product_id": "commercial-ppo",
            "network_id": "tn-middle-ppo",
            "effective_date": "2026-11-02",
            "publication_date": "2026-11-18",
            "coverage": "full",
            "actor": "K. Patel",
            "reason": "Initial stale publication audit",
            "published": stale_rows,
        },
    )
    assert stale_resp.status_code == 200
    stale_run = stale_resp.json()
    assert stale_run["counts"]["differs"] == 1
    assert stale_run["counts"]["inconclusive"] == 1

    diff_finding = next(f for f in stale_run["findings"] if f["status"] == "differs")
    missing_finding = next(
        f for f in stale_run["findings"] if f["reason"] == "missing from full snapshot"
    )
    assert diff_finding["can_open_case"] is True
    assert missing_finding["can_open_case"] is True

    opened_first = client.post(
        f"/api/publication-audits/{stale_run['id']}/findings/{diff_finding['id']}/open-case",
        json={"actor": "K. Patel", "reason": "Track stale Midtown address"},
    )
    assert opened_first.status_code == 200
    opened_case = opened_first.json()["case"]
    assert opened_case["kind"] == "publication_drift"
    assert opened_case["status"] == "new"

    opened_repeat = client.post(
        f"/api/publication-audits/{stale_run['id']}/findings/{diff_finding['id']}/open-case",
        json={"actor": "K. Patel", "reason": "Idempotent check"},
    )
    assert opened_repeat.status_code == 200
    assert opened_repeat.json()["case"]["id"] == opened_case["id"]

    partial_resp = client.post(
        f"/api/feed-versions/{approved_version_id}/publication-audits",
        json={
            "payer_id": "midsouth-ma",
            "product_id": "medicare-advantage",
            "network_id": "tn-ma-hmo",
            "effective_date": "2026-11-02",
            "publication_date": "2026-11-22",
            "coverage": "partial",
            "actor": "K. Patel",
            "reason": "Partial portal snapshot",
            "published": stale_rows[:4],
        },
    )
    assert partial_resp.status_code == 200
    partial_run = partial_resp.json()
    partial_omission = next(
        f
        for f in partial_run["findings"]
        if f["reason"] == "missing from partial or unknown snapshot"
    )
    assert partial_omission["can_open_case"] is False
    refused_partial_open = client.post(
        f"/api/publication-audits/{partial_run['id']}/findings/{partial_omission['id']}/open-case",
        json={"actor": "K. Patel", "reason": "Should fail on partial omission"},
    )
    assert refused_partial_open.status_code == 422

    updated_rows = [
        {
            "clinician_id": item["npi"],
            "location_id": item["location_id"],
            "payer_id": "volunteer-ppo",
            "product_id": "commercial-ppo",
            "network_id": "tn-middle-ppo",
            "address": {
                "line1": item.get("address") or "",
                "line2": item.get("address_line2") or "",
                "suite": item.get("suite") or "",
                "city": item.get("city") or "",
                "state": item.get("state") or "",
                "zip": item.get("zip") or "",
            },
        }
        for item in approved
    ]
    updated_resp = client.post(
        f"/api/feed-versions/{approved_version_id}/publication-audits",
        json={
            "payer_id": "volunteer-ppo",
            "product_id": "commercial-ppo",
            "network_id": "tn-middle-ppo",
            "effective_date": "2026-11-02",
            "publication_date": "2026-11-28",
            "coverage": "full",
            "actor": "K. Patel",
            "reason": "Confirm directory update propagated",
            "published": updated_rows,
        },
    )
    assert updated_resp.status_code == 200
    updated_run = updated_resp.json()
    verifiable = next(
        f
        for f in updated_run["findings"]
        if f["clinician_id"] == "1990001012" and f["location_id"] == "NASH-MAIN"
    )
    assert verifiable["status"] == "agrees"
    assert verifiable["can_verify_case"] is True

    verified = client.post(
        f"/api/publication-audits/{updated_run['id']}/findings/{verifiable['id']}/verify-case",
        json={"actor": "K. Patel", "reason": "Verified against Nov 28 payer snapshot"},
    )
    assert verified.status_code == 200
    assert verified.json()["case"]["status"] == "verified"

    listed = client.get(f"/api/feed-versions/{approved_version_id}/publication-audits").json()
    assert len(listed["items"]) == 3
    fetched = client.get(f"/api/publication-audits/{updated_run['id']}").json()
    assert fetched["id"] == updated_run["id"]

    with store.db() as conn:
        for table in (
            "publication_audit_run",
            "publication_audit_finding",
            "publication_audit_case_link",
        ):
            with pytest.raises(sqlite3.DatabaseError, match="Immutable"):
                conn.execute(f"DELETE FROM {table}")
