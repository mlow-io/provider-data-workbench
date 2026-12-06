import { useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  FileSearch,
  Info,
  ShieldAlert,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { dataClient } from "@/lib/dataClient";
import { clinicDisplayName, formatShortDate } from "@/lib/format";
import type {
  FeedVersionDetail,
  PublicationAuditFinding,
  PublicationAuditRun,
} from "@/lib/types";
import { navigateWorkspace, useWorkspaceActionGuard } from "@/workspaceNavigation";

type PresetKind = "stale" | "partial" | "updated" | "fhir";

function formatSourceFormat(raw: string): string {
  const lowered = raw.trim().toLowerCase();
  if (lowered === "json" || lowered === "json_listing_array") return "JSON Extract";
  if (lowered.includes("fhir")) return "FHIR R4 Bundle";
  return raw;
}

function buildFhirBundlePreset(version: FeedVersionDetail): Record<string, unknown> {
  const validRows = version.rows.filter((r) => r.problems.length === 0);
  const practitionersSeen = new Set<string>();
  const entries: Array<Record<string, unknown>> = [];

  for (const row of validRows) {
    const npi = String(row.normalized.npi ?? "");
    const loc = String(row.normalized.location_id ?? "");
    const name = String(row.normalized.provider_name ?? `NPI ${npi}`);
    if (!practitionersSeen.has(npi)) {
      practitionersSeen.add(npi);
      entries.push({
        fullUrl: `urn:uuid:prac-${npi}`,
        resource: {
          resourceType: "Practitioner",
          id: `prac-${npi}`,
          name: [{ text: name }],
          identifier: [
            {
              system: "http://hl7.org/fhir/sid/us-npi",
              value: npi,
            },
          ],
        },
      });
    }

    const isMoralesMidtown = npi === "1990001012" && loc === "NASH-MAIN";
    const isOkaforBrentwood = npi === "1990001038" && loc === "BRNT-PARK";
    const locKey = `loc-${npi.toLowerCase()}-${loc.toLowerCase()}`;

    entries.push({
      fullUrl: `urn:uuid:${locKey}`,
      resource: {
        resourceType: "Location",
        id: locKey,
        identifier: [{ value: loc }],
        address: {
          line: [isMoralesMidtown ? "1900 Church St, Suite 200" : String(row.normalized.address ?? "")],
          ...(isOkaforBrentwood ? { suite_unknown: true } : {}),
          city: String(row.normalized.city ?? ""),
          state: String(row.normalized.state ?? ""),
          postalCode: String(row.normalized.zip ?? ""),
        },
      },
    });

    entries.push({
      fullUrl: `urn:uuid:role-${npi.toLowerCase()}-${loc.toLowerCase()}`,
      resource: {
        resourceType: "PractitionerRole",
        id: `role-${npi.toLowerCase()}-${loc.toLowerCase()}`,
        practitioner: { reference: `urn:uuid:prac-${npi}` },
        location: [{ reference: `urn:uuid:${locKey}` }],
      },
    });
  }

  return {
    resourceType: "Bundle",
    type: "collection",
    entry: entries,
  };
}

function buildPresetPayload(
  version: FeedVersionDetail,
  preset: PresetKind,
  payerId: string,
  productId: string,
  networkId: string
): Array<Record<string, unknown>> | Record<string, unknown> {
  if (preset === "fhir") {
    return buildFhirBundlePreset(version);
  }
  const validRows = version.rows.filter((r) => r.problems.length === 0);
  const toRow = (
    row: FeedVersionDetail["rows"][number],
    line1Override?: string
  ): Record<string, unknown> => ({
    clinician_id: String(row.normalized.npi ?? ""),
    location_id: String(row.normalized.location_id ?? ""),
    payer_id: payerId,
    product_id: productId,
    network_id: networkId,
    address: {
      line1: line1Override ?? String(row.normalized.address ?? ""),
      line2: "",
      suite: "",
      city: String(row.normalized.city ?? ""),
      state: String(row.normalized.state ?? ""),
      zip: String(row.normalized.zip ?? ""),
    },
  });

  if (preset === "partial") {
    return validRows.slice(0, 5).map((r) => toRow(r));
  }
  if (preset === "updated") {
    return validRows.map((r) => toRow(r));
  }

  return validRows
    .filter((r) => !(String(r.normalized.npi ?? "") === "1990001046" && String(r.normalized.location_id ?? "") === "MURF-EAST"))
    .map((r) => {
      const npi = String(r.normalized.npi ?? "");
      const loc = String(r.normalized.location_id ?? "");
      if (npi === "1990001012" && loc === "NASH-MAIN") {
        return toRow(r, "1900 Church St, Suite 200");
      }
      if (npi === "1990001038" && loc === "BRNT-PARK") {
        return toRow(r, "5000 Maryland Way, Suite 100");
      }
      return toRow(r);
    });
}

function findingPriority(finding: PublicationAuditFinding): number {
  if (finding.status === "differs") return 0;
  if (finding.reason === "missing from full snapshot") return 1;
  if (finding.status === "inconclusive") return 2;
  return 3;
}

export function PublicationAuditPanel({ version }: { version: FeedVersionDetail }) {
  const queryClient = useQueryClient();
  const actionGuard = useWorkspaceActionGuard();
  const isApproved = version.state === "approved";
  const baselineDate = /^\d{4}-\d{2}-\d{2}$/.test(version.delivery.period)
    ? version.delivery.period
    : "2026-11-02";

  const [payerId, setPayerId] = useState("volunteer-ppo");
  const [productId, setProductId] = useState("commercial-ppo");
  const [networkId, setNetworkId] = useState("tn-middle-ppo");
  const [effectiveDate, setEffectiveDate] = useState(baselineDate);
  const [publicationDate, setPublicationDate] = useState("2026-11-18");
  const [coverage, setCoverage] = useState<"full" | "partial" | "unknown">("full");
  const [snapshotJson, setSnapshotJson] = useState(() =>
    JSON.stringify(
      buildPresetPayload(version, "stale", "volunteer-ppo", "commercial-ppo", "tn-middle-ppo"),
      null,
      2
    )
  );
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setEffectiveDate(baselineDate);
    setSelectedRunId(null);
    setSnapshotJson(
      JSON.stringify(
        buildPresetPayload(version, "stale", payerId, productId, networkId),
        null,
        2
      )
    );
    // Reset default preset payload when switching to another feed version.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version.id]);

  const auditsQuery = useQuery({
    queryKey: ["publication-audits", version.id],
    queryFn: () => dataClient.publicationAudits(version.id),
    enabled: isApproved,
  });

  const runs = auditsQuery.data?.items ?? [];
  const activeRun: PublicationAuditRun | null = useMemo(() => {
    if (runs.length === 0) return null;
    if (selectedRunId) {
      const found = runs.find((r) => r.id === selectedRunId);
      if (found) return found;
    }
    return runs[0];
  }, [runs, selectedRunId]);

  const payerScorecard = useMemo(() => {
    const latestByScope = new Map<string, PublicationAuditRun>();
    for (const run of runs) {
      const key = `${run.payer_id}::${run.network_id}`;
      if (!latestByScope.has(key)) {
        latestByScope.set(key, run);
      }
    }
    return Array.from(latestByScope.values());
  }, [runs]);

  const sortedFindings = useMemo(() => {
    if (!activeRun) return [];
    const list = [...activeRun.findings].sort((a, b) => findingPriority(a) - findingPriority(b));
    if (statusFilter === "all") return list;
    if (statusFilter === "actionable") return list.filter((f) => f.can_open_case || f.can_verify_case);
    return list.filter((f) => f.status === statusFilter);
  }, [activeRun, statusFilter]);

  if (!isApproved) {
    return (
      <Alert className="mt-4">
        <ShieldAlert />
        <AlertTitle>Publication audits require an approved baseline</AlertTitle>
        <AlertDescription>
          This version is currently{" "}
          <span className="font-medium capitalize">{version.state}</span>. Approve and promote a
          baseline delivery before comparing external payer directories against it.
        </AlertDescription>
      </Alert>
    );
  }

  function applyPreset(preset: PresetKind) {
    if (preset === "fhir") {
      const nextPayer = "volunteer-ppo";
      const nextProduct = "commercial-ppo";
      const nextNetwork = "tn-middle-ppo";
      setPayerId(nextPayer);
      setProductId(nextProduct);
      setNetworkId(nextNetwork);
      setEffectiveDate(baselineDate);
      setPublicationDate("2026-11-20");
      setCoverage("full");
      setSnapshotJson(
        JSON.stringify(
          buildPresetPayload(version, "fhir", nextPayer, nextProduct, nextNetwork),
          null,
          2
        )
      );
      toast.info(
        "Loaded Volunteer PPO FHIR R4 Plan-Net Bundle preset (1 address drift, 1 unknown suite component)."
      );
      return;
    }
    if (preset === "stale") {
      const nextPayer = "volunteer-ppo";
      const nextProduct = "commercial-ppo";
      const nextNetwork = "tn-middle-ppo";
      setPayerId(nextPayer);
      setProductId(nextProduct);
      setNetworkId(nextNetwork);
      setEffectiveDate(baselineDate);
      setPublicationDate("2026-11-18");
      setCoverage("full");
      setSnapshotJson(
        JSON.stringify(
          buildPresetPayload(version, "stale", nextPayer, nextProduct, nextNetwork),
          null,
          2
        )
      );
      toast.info("Loaded Volunteer Commercial PPO stale snapshot preset (2 address drifts, 1 full-snapshot omission).");
      return;
    }
    if (preset === "partial") {
      const nextPayer = "midsouth-ma";
      const nextProduct = "medicare-advantage";
      const nextNetwork = "tn-ma-hmo";
      setPayerId(nextPayer);
      setProductId(nextProduct);
      setNetworkId(nextNetwork);
      setEffectiveDate(baselineDate);
      setPublicationDate("2026-11-22");
      setCoverage("partial");
      setSnapshotJson(
        JSON.stringify(
          buildPresetPayload(version, "partial", nextPayer, nextProduct, nextNetwork),
          null,
          2
        )
      );
      toast.info("Loaded MidSouth MA partial snapshot preset (omitted listings remain inconclusive).");
      return;
    }
    const nextPayer = "volunteer-ppo";
    const nextProduct = "commercial-ppo";
    const nextNetwork = "tn-middle-ppo";
    setPayerId(nextPayer);
    setProductId(nextProduct);
    setNetworkId(nextNetwork);
    setEffectiveDate(baselineDate);
    setPublicationDate("2026-11-28");
    setCoverage("full");
    setSnapshotJson(
      JSON.stringify(
        buildPresetPayload(version, "updated", nextPayer, nextProduct, nextNetwork),
        null,
        2
      )
    );
    toast.info("Loaded updated Volunteer Commercial PPO snapshot preset (all listings match approved baseline).");
  }

  async function handleFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      JSON.parse(text);
      setSnapshotJson(text);
      toast.success(`Loaded ${file.name} into snapshot payload.`);
    } catch {
      toast.error(`${file.name} is not valid JSON.`);
    }
  }

  async function refreshAuditQueries() {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["publication-audits", version.id] }),
      queryClient.invalidateQueries({ queryKey: ["work-queue"] }),
      queryClient.invalidateQueries({ queryKey: ["workbench-overview"] }),
      queryClient.invalidateQueries({ queryKey: ["work-case-detail"] }),
      queryClient.invalidateQueries({ queryKey: ["directory-records"] }),
    ]);
  }

  async function handleRunAudit() {
    let parsed: unknown;
    try {
      parsed = JSON.parse(snapshotJson);
    } catch {
      toast.error("Snapshot payload must be valid JSON (either a listing array or a FHIR R4 Bundle).");
      return;
    }
    const isBundle =
      Boolean(parsed) &&
      typeof parsed === "object" &&
      !Array.isArray(parsed) &&
      (parsed as Record<string, unknown>).resourceType === "Bundle";
    if (!isBundle && !Array.isArray(parsed)) {
      toast.error("Provide a JSON array of published listings or a FHIR R4 Bundle object.");
      return;
    }

    const origin = actionGuard.capture();
    setBusyAction("run");
    try {
      const created = await dataClient.runPublicationAudit(version.id, {
        payer_id: payerId.trim(),
        product_id: productId.trim(),
        network_id: networkId.trim(),
        effective_date: effectiveDate.trim(),
        publication_date: publicationDate.trim(),
        coverage,
        actor: "K. Patel",
        reason: `Compare ${payerId.trim()} publication dated ${publicationDate.trim()} (${coverage})`,
        ...(isBundle
          ? { fhir_bundle: parsed as Record<string, unknown> }
          : { published: parsed as Array<Record<string, unknown>> }),
      });
      if (!actionGuard.isCurrent(origin)) return;
      setSelectedRunId(created.id);
      await refreshAuditQueries();
      toast.success(
        `Publication audit recorded: ${created.counts.agrees} agree, ${created.counts.differs} differ, ${created.counts.inconclusive} inconclusive.`
      );
    } catch (err) {
      if (actionGuard.isCurrent(origin)) {
        toast.error(err instanceof Error ? err.message : "Could not run publication audit");
      }
    } finally {
      if (actionGuard.isCurrent(origin)) setBusyAction(null);
    }
  }

  async function handleOpenCase(finding: PublicationAuditFinding) {
    if (!activeRun) return;
    const origin = actionGuard.capture();
    setBusyAction(finding.id);
    try {
      const res = await dataClient.openPublicationAuditCase(activeRun.id, finding.id, {
        actor: "K. Patel",
        reason: `Open publication drift follow-up for ${finding.payer_id} (${activeRun.publication_date})`,
      });
      await refreshAuditQueries();
      if (!actionGuard.isCurrent(origin)) return;
      toast.success(`Opened Work Queue case ${res.case.id} for ${finding.provider_name ?? finding.clinician_id}.`);
    } catch (err) {
      if (actionGuard.isCurrent(origin)) {
        toast.error(err instanceof Error ? err.message : "Could not open Work Queue case");
      }
    } finally {
      if (actionGuard.isCurrent(origin)) setBusyAction(null);
    }
  }

  async function handleVerifyCase(finding: PublicationAuditFinding) {
    if (!activeRun) return;
    const origin = actionGuard.capture();
    setBusyAction(finding.id);
    try {
      const res = await dataClient.verifyPublicationAuditCase(activeRun.id, finding.id, {
        actor: "K. Patel",
        reason: `Confirmed published directory matches approved roster in ${activeRun.publication_date} snapshot`,
      });
      await refreshAuditQueries();
      if (!actionGuard.isCurrent(origin)) return;
      toast.success(`Verified Work Queue case ${res.case.id}.`);
    } catch (err) {
      if (actionGuard.isCurrent(origin)) {
        toast.error(err instanceof Error ? err.message : "Could not verify Work Queue case");
      }
    } finally {
      if (actionGuard.isCurrent(origin)) setBusyAction(null);
    }
  }

  return (
    <div className="flex flex-col gap-5 pt-4">
      <div className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-medium">Compare Approved Roster Against Payer Publication</h3>
            <p className="text-xs text-muted-foreground">
              Audit a dated payer directory extract or saved FHIR Plan-Net Bundle against{" "}
              <span className="font-mono">{version.id}</span> without auto-editing approved source truth.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => applyPreset("stale")}
            >
              Volunteer PPO — Stale Snapshot
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => applyPreset("partial")}
            >
              MidSouth MA — Partial Snapshot
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => applyPreset("updated")}
            >
              Volunteer PPO — Updated Snapshot
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => applyPreset("fhir")}
            >
              FHIR R4 Plan-Net Bundle
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="flex flex-col gap-1">
            <Label htmlFor="pub-payer-id" className="text-xs">
              Payer ID
            </Label>
            <Input
              id="pub-payer-id"
              value={payerId}
              onChange={(e) => setPayerId(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="pub-product-id" className="text-xs">
              Product ID
            </Label>
            <Input
              id="pub-product-id"
              value={productId}
              onChange={(e) => setProductId(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="pub-network-id" className="text-xs">
              Network ID
            </Label>
            <Input
              id="pub-network-id"
              value={networkId}
              onChange={(e) => setNetworkId(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="pub-effective-date" className="text-xs">
              Effective Date
            </Label>
            <Input
              id="pub-effective-date"
              value={effectiveDate}
              onChange={(e) => setEffectiveDate(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="pub-publication-date" className="text-xs">
              Publication Date
            </Label>
            <Input
              id="pub-publication-date"
              value={publicationDate}
              onChange={(e) => setPublicationDate(e.target.value)}
              className="h-8 font-mono text-xs"
            />
          </div>
          <div className="flex flex-col gap-1">
            <Label htmlFor="pub-coverage" className="text-xs">
              Snapshot Coverage
            </Label>
            <Select
              value={coverage}
              onValueChange={(v) => setCoverage(v as "full" | "partial" | "unknown")}
            >
              <SelectTrigger id="pub-coverage" aria-label="Snapshot Coverage" className="h-8 w-full text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="full">Full snapshot</SelectItem>
                  <SelectItem value="partial">Partial extract</SelectItem>
                  <SelectItem value="unknown">Unknown coverage</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="pub-snapshot-json" className="text-xs">
              Published Snapshot JSON (Directory Array or FHIR R4 Bundle)
            </Label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="Upload Snapshot JSON File"
              className="hidden"
              onChange={(e) => void handleFileUpload(e)}
            />
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 px-2.5 text-xs"
              onClick={() => fileInputRef.current?.click()}
            >
              <Upload className="size-3.5" />
              Upload .json
            </Button>
          </div>
          <Textarea
            id="pub-snapshot-json"
            value={snapshotJson}
            onChange={(e) => setSnapshotJson(e.target.value)}
            rows={4}
            className="h-24 max-h-28 overflow-y-auto font-mono text-xs [field-sizing:fixed]"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs text-muted-foreground">
            Partial or unknown snapshots never raise omission defects; only differs or missing-from-full findings open Work Queue drift cases.
          </span>
          <Button
            type="button"
            disabled={busyAction === "run"}
            onClick={() => void handleRunAudit()}
          >
            <FileSearch className="size-4" />
            {busyAction === "run" ? "Running Audit…" : "Run Publication Audit"}
          </Button>
        </div>
      </div>

      {auditsQuery.isError && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>Could not load publication audits</AlertTitle>
          <AlertDescription>
            {auditsQuery.error instanceof Error
              ? auditsQuery.error.message
              : "Check backend API availability and refresh."}
          </AlertDescription>
        </Alert>
      )}

      {runs.length > 0 && activeRun ? (
        <div className="flex flex-col gap-4">
          {payerScorecard.length > 0 && (
            <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-foreground">
                  Multi-Payer Reconciliation Scorecard ({payerScorecard.length}{" "}
                  {payerScorecard.length === 1 ? "network" : "networks"} audited)
                </span>
                <span className="text-[11px] text-muted-foreground">
                  Click any network row to inspect its findings
                </span>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {payerScorecard.map((run) => {
                  const selected = run.id === activeRun.id;
                  return (
                    <button
                      key={run.id}
                      type="button"
                      onClick={() => setSelectedRunId(run.id)}
                      className={`flex items-center justify-between gap-4 rounded-md border px-3.5 py-2.5 text-left text-xs transition-colors ${
                        selected ? "border-primary bg-accent/50" : "hover:bg-muted/40"
                      }`}
                    >
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="truncate font-mono font-medium text-foreground">
                          {run.payer_id} · {run.network_id}
                        </span>
                        <span className="truncate text-[11px] text-muted-foreground">
                          {formatShortDate(run.publication_date)} · {run.coverage} ·{" "}
                          {formatSourceFormat(run.source_format)}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-2.5 whitespace-nowrap font-mono tabular-nums">
                        <span className="text-status-success">{run.counts.agrees} ok</span>
                        <span className="text-status-danger">{run.counts.differs} diff</span>
                        <span className="text-muted-foreground">{run.counts.inconclusive} inc</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-muted-foreground">Audit Run:</span>
              <Select value={activeRun.id} onValueChange={setSelectedRunId}>
                <SelectTrigger aria-label="Select publication audit run" className="h-8 w-full sm:w-[400px] text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {runs.map((run) => (
                      <SelectItem key={run.id} value={run.id}>
                        {run.payer_id} · {run.publication_date} ({run.coverage}) — {run.counts.differs} differ, {run.counts.inconclusive} inconclusive
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger aria-label="Filter publication audit findings" className="h-8 w-[190px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectGroup>
                  <SelectItem value="all">All Listings ({activeRun.findings.length})</SelectItem>
                  <SelectItem value="actionable">Actionable Only</SelectItem>
                  <SelectItem value="differs">Differs ({activeRun.counts.differs})</SelectItem>
                  <SelectItem value="inconclusive">Inconclusive ({activeRun.counts.inconclusive})</SelectItem>
                  <SelectItem value="agrees">Agrees ({activeRun.counts.agrees})</SelectItem>
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.8fr_1fr_1fr_1fr]">
            <div className="flex flex-col justify-between rounded-lg border bg-card p-3.5 text-xs">
              <div className="text-muted-foreground">Published Snapshot</div>
              <div className="mt-1 font-medium">
                {activeRun.payer_id} · {formatShortDate(activeRun.publication_date)}
              </div>
              <div className="mt-0.5 text-muted-foreground">
                <span className="capitalize">{activeRun.coverage}</span> coverage ·{" "}
                {formatSourceFormat(activeRun.source_format)}
              </div>
            </div>
            <div className="flex flex-col justify-between rounded-lg border bg-card p-3.5 text-xs">
              <div className="text-muted-foreground">Agrees</div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-status-success">
                {activeRun.counts.agrees}
              </div>
            </div>
            <div className="flex flex-col justify-between rounded-lg border bg-card p-3.5 text-xs">
              <div className="text-muted-foreground">Differs</div>
              <div className="mt-1 text-lg font-semibold tabular-nums text-status-danger">
                {activeRun.counts.differs}
              </div>
            </div>
            <div className="flex flex-col justify-between rounded-lg border bg-card p-3.5 text-xs">
              <div className="text-muted-foreground">Inconclusive</div>
              <div className="mt-1 text-lg font-semibold tabular-nums">
                {activeRun.counts.inconclusive}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="px-4 py-2.5">Clinician & Clinic</TableHead>
                  <TableHead className="px-4 py-2.5">Approved vs Published Address</TableHead>
                  <TableHead className="px-4 py-2.5">Result</TableHead>
                  <TableHead className="px-4 py-2.5 text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sortedFindings.map((finding) => {
                  const isPartialOmission =
                    finding.reason === "missing from partial or unknown snapshot";
                  const isFullOmission = finding.reason === "missing from full snapshot";
                  return (
                    <TableRow key={finding.id}>
                      <TableCell className="px-4 py-3 align-top whitespace-normal">
                        <div className="flex flex-col">
                          <span className="font-medium">
                            {finding.provider_name ?? `NPI ${finding.clinician_id}`}
                          </span>
                          <span className="text-xs text-muted-foreground">
                            {clinicDisplayName(finding.location_id)} ·{" "}
                            <span className="font-mono">{finding.clinician_id}</span>
                          </span>
                        </div>
                      </TableCell>
                      <TableCell className="min-w-[300px] max-w-[460px] px-4 py-3 align-top whitespace-normal text-xs">
                        <div className="flex flex-col gap-1">
                          <div>
                            <span className="text-muted-foreground">Approved: </span>
                            <span className="text-foreground">{finding.expected_address_display}</span>
                          </div>
                          {finding.status !== "agrees" && (
                            <div>
                              <span className="text-muted-foreground">Published: </span>
                              <span className="font-medium text-foreground">
                                {finding.published_address_display}
                              </span>
                            </div>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="px-4 py-3 align-top whitespace-normal">
                        <div className="flex flex-col gap-1">
                          {finding.status === "agrees" ? (
                            <Badge
                              variant="outline"
                              className="w-fit border-transparent bg-status-success-bg text-status-success"
                            >
                              Agrees
                            </Badge>
                          ) : finding.status === "differs" ? (
                            <Badge
                              variant="outline"
                              className="w-fit border-transparent bg-status-danger-bg text-status-danger"
                            >
                              Differs
                            </Badge>
                          ) : isFullOmission ? (
                            <Badge
                              variant="outline"
                              className="w-fit border-transparent bg-status-danger-bg text-status-danger"
                            >
                              Missing (Full)
                            </Badge>
                          ) : (
                            <Badge variant="secondary" className="w-fit">
                              Inconclusive
                            </Badge>
                          )}
                          {finding.reason && (
                            <span className="max-w-[220px] text-[11px] leading-snug text-muted-foreground">
                              {isPartialOmission
                                ? "Partial snapshot — omitted listing not flagged as defect"
                                : finding.reason}
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="px-4 py-3 align-top text-right whitespace-nowrap">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {finding.can_open_case && !finding.linked_case_id && (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busyAction === finding.id}
                              onClick={() => void handleOpenCase(finding)}
                            >
                              <AlertTriangle className="size-3.5" />
                              Open Work Queue Case
                            </Button>
                          )}
                          {finding.can_verify_case && (
                            <Button
                              type="button"
                              size="sm"
                              disabled={busyAction === finding.id}
                              onClick={() => void handleVerifyCase(finding)}
                            >
                              <CheckCircle2 className="size-3.5" />
                              Verify Open Case
                            </Button>
                          )}
                          {finding.linked_case_id && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() =>
                                navigateWorkspace("work", { case: finding.linked_case_id })
                              }
                            >
                              {finding.linked_case_status === "verified" ? (
                                <>
                                  <ClipboardCheck className="size-3.5 text-status-success" />
                                  Verified ({finding.linked_case_id})
                                </>
                              ) : (
                                <>
                                  View Case
                                  <ArrowRight className="size-3.5" />
                                </>
                              )}
                            </Button>
                          )}
                          {!finding.can_open_case &&
                            !finding.can_verify_case &&
                            !finding.linked_case_id &&
                            isPartialOmission && (
                              <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
                                <Info className="size-3" />
                                Protected
                              </span>
                            )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
          No publication audits recorded for <span className="font-mono">{version.id}</span> yet. Load a preset or paste a dated payer snapshot above and click <span className="font-medium text-foreground">Run Publication Audit</span>.
        </div>
      )}
    </div>
  );
}
