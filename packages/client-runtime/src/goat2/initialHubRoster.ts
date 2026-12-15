import { readyPoolOwner } from "@goat2/client";
import type { ChannelListBotsInput } from "@goat2/contracts";
import type { BotProfile, HostFrame, PoolOwner } from "@goat2/contracts-rs";
import { REMOTE_MACHINE_ID_PREFIX } from "./remoteThreadIdentity.ts";

type Expected = NonNullable<ChannelListBotsInput["expectedPoolOwner"]>;
const sameOwner = (a: Expected, b: Expected) =>
  a.clusterId === b.clusterId && a.nodeId === b.nodeId &&
  a.generation === b.generation && a.rosterRevision === b.rosterRevision;

// After full catch-up the host publishes membership deltas without replaying retained bots.
// Only an append or removal preserving every retained logical mapping can reuse those rows.
function membershipDelta(a: PoolOwner, b: PoolOwner) {
  if (a.clusterId !== b.clusterId || a.nodeId !== b.nodeId || a.generation !== b.generation ||
    BigInt(b.rosterRevision) <= BigInt(a.rosterRevision)) return false;
  const before = Object.keys(a.roster).length;
  const after = Object.keys(b.roster).length;
  if (before === after) return false;
  const [small, large] = before < after ? [a, b] : [b, a];
  return Object.entries(small.roster).every(([key, id]) => large.roster[key] === id);
}

const local = (id: string) =>
  typeof id === "string" && !!id.trim() && !id.startsWith(REMOTE_MACHINE_ID_PREFIX);

// Only provenance for the current shell answer. Profile data stays in the existing bot store.
export class HubRoster {
  private owner: PoolOwner | null | undefined;
  private ids: string[] = [];
  private fresh = new WeakSet<BotProfile>();
  private seen = new Set<string>();
  private pending = 0;
  private active = false;
  live = false;
  epoch = 0;
  readonly waiters = new Set<() => void>();

  private reset() {
    this.seen.clear();
    this.fresh = new WeakSet();
    this.pending = 0;
  }

  readonly status = (frame: HostFrame | null) => {
    const value = frame?.type === "host_status" && !("poolMain" in frame) && readyPoolOwner(frame);
    const next = value && value !== "waiting" ? value : null;
    const ids = next ? Object.values(next.roster) : [];
    const previous = this.owner;
    if (previous && next && sameOwner(previous, next) && this.ids.length === ids.length &&
      Object.entries(next.roster).every(([key, id]) => previous.roster[key] === id)) return;
    // The very first status may trail the initial cards on the same socket.
    const first = previous === undefined && next;
    const delta = this.live && previous && next && membershipDelta(previous, next);
    if (!first && !delta) this.reset();
    this.owner = next;
    this.ids = ids;
    this.notify();
  };

  begin() {
    this.reset();
    this.active = true;
    this.live = false;
  }

  end() {
    if (!this.active) return;
    this.epoch++;
    this.active = false;
    this.reset();
    this.live = false;
    this.notify();
  }

  // Observe on receipt. A later invalidation must beat profiles queued in the shell fiber.
  readonly cards = (frame: HostFrame | null) => {
    if (!frame || frame.type === "error") return this.end();
    if (!this.active) return;
    if (frame.type === "cards_reset" && !frame.machine) {
      this.live = false;
      this.reset();
    } else if (frame.type === "bot_removed") {
      this.seen.delete(frame.botId);
      this.notify();
    } else if (frame.type === "bot_changed") {
      const bot = frame.bot;
      if (!bot || typeof bot.botId !== "string" || bot.botId.length > 256 ||
        (!this.seen.has(bot.botId) && this.seen.size >= 1024)) return this.end();
      this.fresh.add(bot);
      this.pending++;
      if (bot.archivedAt !== undefined) this.seen.delete(bot.botId);
      else this.seen.add(bot.botId);
    }
  };

  applied(bot: BotProfile) {
    if (!this.fresh.has(bot)) return;
    this.pending--;
    this.notify();
  }

  caughtUp() {
    if (!this.active || this.live) return;
    this.live = true;
    for (const wake of this.waiters) wake();
  }

  private notify() {
    if (!this.active || (!this.pending && this.seen.size === this.ids.length)) {
      for (const wake of this.waiters) wake();
    }
  }

  read(expected: Expected, bots: ReadonlyMap<string, BotProfile>) {
    if (!this.active || !this.owner || !sameOwner(this.owner, expected) ||
      this.pending || this.seen.size !== this.ids.length) return;
    const result: BotProfile[] = [];
    const sessions = new Set<string>();
    let mains = 0;
    for (const id of this.ids) {
      const bot = bots.get(id);
      if (!bot || !this.seen.has(id) || !this.fresh.has(bot) || bot.archivedAt !== undefined ||
        !local(bot.sessionThreadId) || sessions.has(bot.sessionThreadId) ||
        (bot.chatTabs !== undefined && (!Array.isArray(bot.chatTabs) || bot.chatTabs.some(t => !t || !local(t.threadId))))) return;
      if (bot.role === "main") mains++;
      else if (bot.role !== "member") return;
      sessions.add(bot.sessionThreadId);
      result.push(bot);
    }
    return mains === 1 ? result : undefined;
  }
}
