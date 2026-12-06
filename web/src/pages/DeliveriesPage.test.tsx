import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { resetDemoState } from "@/demo/tennesseeSeed";
import { DeliveriesPage } from "./DeliveriesPage";

function renderDeliveries() {
  window.history.replaceState(null, "", "/?view=deliveries&demo=1");
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <DeliveriesPage />
    </QueryClientProvider>
  );
}

describe("DeliveriesPage", () => {
  beforeEach(() => {
    resetDemoState();
  });

  it("shows held v2 checks, unlocks promotion once holds are acknowledged, and previews v1 exports", async () => {
    renderDeliveries();

    expect(
      await screen.findByText(/Candidate Held Automatically — Active Approved Baseline Protected/i)
    ).toBeInTheDocument();

    const ackButtons = screen.getAllByRole("button", { name: /Acknowledge Hold/i });
    expect(ackButtons.length).toBe(3);

    const promoteBtn = screen.getByRole("button", { name: /Approve & Promote Version/i });
    expect(promoteBtn).toBeDisabled();

    for (const btn of ackButtons) {
      fireEvent.click(btn);
      await waitFor(() => {
        expect(btn).toBeDisabled();
      });
    }

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Approve & Promote Version/i })
      ).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole("button", { name: /Nov 2, 2026 Delivery/i }));
    const exportBtn = await screen.findByRole("button", { name: /Export Approved Roster/i });
    await waitFor(() => expect(exportBtn).not.toBeDisabled());
    fireEvent.click(exportBtn);

    expect(await screen.findByText("Export Approved Directory Snapshot")).toBeInTheDocument();
    expect(await screen.findByText(/Snapshot pin:/i)).toBeInTheDocument();
  });

  it("runs payer publication audits on approved versions, guards partial snapshots, and verifies closed drift", async () => {
    renderDeliveries();

    expect(
      await screen.findByText(/Candidate Held Automatically — Active Approved Baseline Protected/i)
    ).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("tab", { name: /Payer Publication Audit/i }), {
      button: 0,
      ctrlKey: false,
    });
    expect(
      await screen.findByText(/Publication audits require an approved baseline/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Nov 2, 2026 Delivery/i }));
    const pubTab = await screen.findByRole("tab", { name: /Payer Publication Audit/i });
    fireEvent.mouseDown(pubTab, { button: 0, ctrlKey: false });

    fireEvent.click(await screen.findByRole("button", { name: /Run Publication Audit/i }));
    const openButtons = await screen.findAllByRole("button", { name: /Open Work Queue Case/i });
    expect(openButtons.length).toBe(3);

    fireEvent.click(openButtons[0]);
    expect(await screen.findByRole("button", { name: /View Case/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /MidSouth MA — Partial Snapshot/i }));
    fireEvent.click(screen.getByRole("button", { name: /Run Publication Audit/i }));
    expect(
      (await screen.findAllByText(/Partial snapshot — omitted listing not flagged as defect/i)).length
    ).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: /Open Work Queue Case/i })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Volunteer PPO — Updated Snapshot/i }));
    fireEvent.click(screen.getByRole("button", { name: /Run Publication Audit/i }));
    const verifyBtn = await screen.findByRole("button", { name: /Verify Open Case/i });
    fireEvent.click(verifyBtn);
    expect(await screen.findByRole("button", { name: /Verified \(/i })).toBeInTheDocument();

    expect(
      await screen.findByText(/Multi-Payer Reconciliation Scorecard \(2 networks audited\)/i)
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /FHIR R4 Plan-Net Bundle/i }));
    fireEvent.click(screen.getByRole("button", { name: /Run Publication Audit/i }));
    expect(await screen.findByText(/address component coverage unknown/i)).toBeInTheDocument();
  });
});
