// Small workspace pieces that subscribe to the host on their own so the workspace does not re-render with the cards.
import { useSyncExternalStore, type CSSProperties, type ReactNode } from "react";
import { shallowEqual, useClient, useHostSelector } from "../host/HostProvider.tsx";
import { desktopHostEndpoint, subscribeDesktopHostEndpoint } from "../host/desktopHostEndpoint.ts";
import { type BotRowData, type HostState } from "../host/store.ts";
import { useUi } from "../ui-state/uiState.ts";
import { useReadBaselines } from "../threads/useReadBaselines.ts";
import { hasActiveLocalRunningThread, readGoat2DesktopBridge, useDesktopBridges, useLocalKeepAwakeSetting } from "../desktop/useDesktopBridges.ts";
import { useWebT } from "../i18n/index.ts";
import { isMacPlatform } from "../ui-state/shortcuts.ts";
import { useRemoteReadSync } from "../threads/useRemoteReadSync.ts";
import { hasRunningThread, idleReclaimViewOf, useDesktopIdleReclaimSignals } from "../host/desktopIdleReclaim.ts";
import { deriveStatusBanners, StatusBanners, useHostDiskCritical } from "../threads/StatusBanners.tsx";
import { useWebLocale } from "../i18n/index.ts";
import { useNavigate } from "~/npm-shims/tanstack-react-router.tsx";

/** Card-driven workspace effects subscribe to the host directly: thread read baselines (threads/readState.ts), remote threads' read marks sent to the machine that
 * owns them (threads/useRemoteReadSync.ts), and the desktop bridges (deep links, the power-save hold while a local run
 * is active). */
export function WorkspaceCardSync({ ui, setUi, rows }: { ui: ReturnType<typeof useUi>[0]; setUi: ReturnType<typeof useUi>[1]; rows: BotRowData[] }) {
  const client = useClient();
  useReadBaselines(ui, setUi);
  useRemoteReadSync(ui.readPositions);
  const tracksPower = Boolean(readGoat2DesktopBridge()?.setPowerSaveBlock);
  const hasRunningLocal = useHostSelector((s) => tracksPower && hasActiveLocalRunningThread(s.state.cards), Object.is);
  const cardsCaughtUp = useHostSelector((s) => s.state.cardsCaughtUp, Object.is);
  const keepAwakeWhileAgentsWork = useLocalKeepAwakeSetting(client, tracksPower);
  useDesktopBridges({
    readCards: () => client.getSnapshot().state.cards,
    readBots: () => client.getSnapshot().state.bots,
    hasRunningLocal, rows, activeThreadId: ui.mode === "threads" ? ui.threadId : null, setUi,
    ready: cardsCaughtUp, keepAwakeWhileAgentsWork,
  });
  // Perf-R1: view changes and stream state for the desktop app's idle memory reclaim; P14-6: and for the page's own
  // (lib/idleMemoryReclaim.ts), which keeps highlighters while a turn streams, in every browser.
  const streaming = useHostSelector((s) => hasRunningThread(s.state.cards), Object.is);
  useDesktopIdleReclaimSignals(idleReclaimViewOf(ui, streaming));
  return null;
}

/** The cards map for a screen that lists cards (usage, settings, the split pane and its picker): it re-renders with the
 * cards, the workspace around it does not. */
export function WithHostCards({ render }: { render: (cards: HostState["cards"]) => ReactNode }) {
  const cards = useHostSelector((s) => s.state.cards, Object.is);
  return <>{render(cards)}</>;
}

/** Bot rows are rebuilt for every new cards map; equal rows (same fields, same card objects) keep the previous array. */
export function botRowsEqual(a: BotRowData[], b: BotRowData[]): boolean {
  return a.length === b.length && a.every((row, i) => shallowEqual(row, b[i]));
}

function subscribeDesktopDownReason(cb: () => void): () => void {
  return subscribeDesktopHostEndpoint(cb);
}

function readDesktopDownReason(): string | null {
  const endpoint = desktopHostEndpoint();
  return endpoint?.status === "down" && endpoint.reason ? endpoint.reason : null;
}

/** #5725: Start Host is in the File menu on every platform (the app-name menu has none), and the Windows and Linux
 * windows hide their menu bar, so they are told to quit and reopen GOAT. */
function hostStartRetryHint(webT: ReturnType<typeof useWebT>): string {
  if (!isMacPlatform(typeof navigator === "undefined" ? "" : navigator.platform)) return webT("app.hostStartRelaunchHint");
  return webT("app.hostStartMenuHint", { menu: `${webT("desktop.file")} › ${webT("desktop.startHost")}` });
}

/** The port another server holds when the desktop says the host could not bind it (#5624). */
function readDesktopBusyPort(): number | null {
  const endpoint = desktopHostEndpoint();
  return endpoint?.status === "down" && endpoint.reasonKind === "port_busy" && endpoint.port !== undefined ? endpoint.port : null;
}

export interface DesktopHostDownDiagnostic {
  readonly reason: string;
  readonly busyPort: number | null;
}

/** The classified reason the local desktop host is down, while the page is disconnected from it. */
export function useDesktopHostDownDiagnostic(): DesktopHostDownDiagnostic | null {
  const connection = useHostSelector((s) => s.connection, Object.is);
  const refused = useHostSelector((s) => Boolean(s.accessRefused), Object.is);
  const downReason = useSyncExternalStore(subscribeDesktopDownReason, readDesktopDownReason, () => null);
  const busyPort = useSyncExternalStore(subscribeDesktopDownReason, readDesktopBusyPort, () => null);
  if (refused || connection === "open" || downReason === null) return null;
  return { reason: downReason, busyPort };
}

function hostPortBusyGuidance(webT: ReturnType<typeof useWebT>): string {
  return `${webT("app.hostPortBusy.conflict")} ${hostStartRetryHint(webT)} ${webT("app.hostPortBusy.portOverride")}`;
}

const DOWN_REASON_STYLE: CSSProperties = { maxWidth: 480, padding: "8px 12px", borderRadius: 8, border: "1px solid var(--goat2-border, #ECECEC)", background: "var(--goat2-surface-subtle, #FAFAFA)", color: "var(--goat2-ink, #111215)", fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12, lineHeight: "17px", overflowWrap: "anywhere" };
const DOWN_HINT_STYLE: CSSProperties = { maxWidth: 440, fontSize: 12, lineHeight: "17px", color: "var(--goat2-faint, #8F8F8F)" };

/** The desktop host-down cause in the thread/bot workspace, where the generic connectivity banner otherwise hides it. */
export function DesktopHostDownBanner({ down, maxWidth = 672, paddingInline = 24 }: { down: DesktopHostDownDiagnostic | null; maxWidth?: number; paddingInline?: number | string }) {
  const webT = useWebT();
  if (down === null) return null;
  return (
    <div data-desktop-host-down-banner="" style={{ boxSizing: "border-box", margin: "0 auto 6px", maxWidth, paddingInline, width: "100%" }}>
      <div role="alert" style={{ backgroundColor: "var(--goat2-surface-subtle, #F7F7F8)", border: "1px solid var(--goat2-border, #ECECEE)", borderRadius: 8, boxSizing: "border-box", color: "var(--goat2-ink, #111113)", display: "flex", flexDirection: "column", fontFamily: '"SF Pro", system-ui, sans-serif', fontSize: 12, gap: 4, lineHeight: "17px", padding: "7px 10px" }}>
        {down.busyPort !== null ? (
          <>
            <strong style={{ fontWeight: 600 }}>{webT("app.hostPortBusy.title", { port: down.busyPort })}</strong>
            <div style={{ color: "var(--goat2-muted, #5E5E64)" }}>{hostPortBusyGuidance(webT)}</div>
            <details data-host-down-reason="">
              <summary style={{ cursor: "pointer" }}>{webT("onboardingDiag.technicalDetails")}</summary>
              <div style={{ ...DOWN_REASON_STYLE, marginTop: 6, maxWidth: "none" }}>{down.reason}</div>
            </details>
          </>
        ) : (
          <>
            <div style={DOWN_REASON_STYLE}>{down.reason}</div>
            <div style={{ color: "var(--goat2-muted, #5E5E64)" }}>{hostStartRetryHint(webT)}</div>
          </>
        )}
      </div>
    </div>
  );
}

/** Shell-level H-41 reconnect & disk-full fallback banner for screens without ThreadColumn or BotChat. */
export function WorkspaceStatusBannerFallback({ showDiagnostic = true }: { showDiagnostic?: boolean }) {
  const client = useClient();
  const locale = useWebLocale();
  const navigate = useNavigate();
  const connection = useHostSelector((s) => s.connection, Object.is);
  const everConnected = useHostSelector((s) => s.everConnected, Object.is);
  const disconnectCount = useHostSelector((s) => s.disconnectCount, Object.is);
  const intentionallyClosed = useHostSelector((s) => s.intentionallyClosed, Object.is);
  const demo = useHostSelector((s) => s.demo, Object.is);
  const diskFull = useHostDiskCritical(client);
  const desktopHostDown = useDesktopHostDownDiagnostic();
  const visibleDesktopHostDown = showDiagnostic ? desktopHostDown : null;
  const items = deriveStatusBanners({
    connection,
    everConnected,
    disconnectCount,
    intentionallyClosed,
    demo,
    desktopHostDown: visibleDesktopHostDown !== null,
    diskFull,
    locale,
  });
  if (items.length === 0 && visibleDesktopHostDown === null) return null;
  return (
    <div
      data-workspace-status-banner-fallback=""
      style={{
        position: "fixed",
        top: 44,
        insetInline: 0,
        zIndex: 45,
        pointerEvents: "none",
      }}
    >
      <div style={{ pointerEvents: "auto" }}>
        <DesktopHostDownBanner down={visibleDesktopHostDown} maxWidth={720} paddingInline={20} />
        <StatusBanners
          items={items}
          maxWidth={720}
          paddingInline={20}
          onReconnect={() => client.reconnectNow()}
          onOpenStorage={() => void navigate({ to: "/settings/memory-storage", hash: "storage" })}
        />
      </div>
    </div>
  );
}

export function Disconnected() {
  const webT = useWebT();
  const connection = useHostSelector((s) => s.connection, Object.is);
  // P1-01.5: a host that refused this device shows nothing it sent and says why (v1 availability.ts:89).
  const refused = useHostSelector((s) => Boolean(s.accessRefused), Object.is);
  const down = useDesktopHostDownDiagnostic();
  const downReason = down?.reason ?? null;
  const busyPort = down?.busyPort ?? null;
  const showDown = !refused && connection !== "open" && downReason !== null;
  return (
    <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", gap: 8, padding: 24, textAlign: "center", color: "var(--goat2-muted, #5D5D5D)", fontFamily: '"SF Pro", system-ui, sans-serif', fontSize: 13 }}>
      <div>{refused ? webT("app.deviceRefused") : connection === "open" ? webT("app.loadingBots") : webT("app.disconnectedBots")}</div>
      {showDown && busyPort !== null ? (
        <>
          <div role="alert" data-host-port-busy="" style={{ display: "flex", flexDirection: "column", gap: 4, maxWidth: 480 }}>
            <div style={{ color: "var(--goat2-ink, #111215)", fontWeight: 600 }}>{webT("app.hostPortBusy.title", { port: busyPort })}</div>
            <div style={{ fontSize: 12, lineHeight: "17px" }}>{hostPortBusyGuidance(webT)}</div>
          </div>
          <details data-host-down-reason="" style={{ maxWidth: 480, fontSize: 12, lineHeight: "17px" }}>
            <summary style={{ cursor: "pointer" }}>{webT("onboardingDiag.technicalDetails")}</summary>
            <div style={{ ...DOWN_REASON_STYLE, marginTop: 6, textAlign: "start" }}>{downReason}</div>
          </details>
        </>
      ) : null}
      {showDown && busyPort === null ? (
        <>
          <div role="alert" data-host-down-reason="" style={DOWN_REASON_STYLE}>
            {downReason}
          </div>
          <div style={DOWN_HINT_STYLE}>{hostStartRetryHint(webT)}</div>
        </>
      ) : null}
    </div>
  );
}
