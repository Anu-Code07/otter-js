/** What Claude Code's hooks tell us, already boiled down by the Rust side. */
export interface ClaudeEvent {
  event: string;
  session: string;
  mode: string | null;
  tool: string | null;
  message: string | null;
  failed: boolean;
}

export interface Session {
  state: 'working' | 'needs_you' | 'idle';
  at: number;
  yolo: boolean;
  phoneAt: number;
}

export type Sessions = Record<string, Session>;
export type Mood = 'idle' | 'working' | 'needs_you' | 'phone';
export type Reaction = 'shipped' | 'panic' | 'needs_you' | 'approval' | 'phone' | 'yolo' | null;

/** A "working" session that goes silent this long was probably interrupted. */
export const STALE_MS = 5 * 60_000;
const PHONE_MS = 20_000;

export function isMobiusTool(tool: string | null): boolean {
  return !!tool && tool.startsWith('mcp__mobius__');
}

export function applyEvent(sessions: Sessions, ev: ClaudeEvent, now: number): Sessions {
  const next = { ...sessions };
  if (ev.event === 'SessionEnd') {
    delete next[ev.session];
    return next;
  }
  const prev = next[ev.session] ?? { state: 'idle', at: now, yolo: false, phoneAt: -Infinity };
  const state: Session['state'] =
    ev.event === 'Notification' ? 'needs_you' : ev.event === 'Stop' ? 'idle' : 'working';
  next[ev.session] = {
    state,
    at: now,
    yolo: ev.mode ? ev.mode === 'bypassPermissions' : prev.yolo,
    phoneAt: isMobiusTool(ev.tool) ? now : prev.phoneAt,
  };
  return next;
}

/** The one-off reaction an event deserves (celebrate, panic, ...). */
export function reactionFor(ev: ClaudeEvent, before: Session | undefined, now: number): Reaction {
  if (ev.event === 'Stop') return 'shipped';
  if (ev.failed) return 'panic';
  if (ev.event === 'Notification') {
    return /permission/i.test(ev.message ?? '') ? 'approval' : 'needs_you';
  }
  if (ev.mode === 'bypassPermissions' && !before?.yolo) return 'yolo';
  if (isMobiusTool(ev.tool) && (!before || now - before.phoneAt > PHONE_MS)) return 'phone';
  return null;
}

/** The most urgent thing across all open Claude Code sessions. */
export function moodOf(sessions: Sessions, now: number): Mood {
  const live = Object.values(sessions).filter((s) => now - s.at < STALE_MS);
  if (live.some((s) => s.state === 'needs_you')) return 'needs_you';
  if (live.some((s) => s.state === 'working' && now - s.phoneAt < PHONE_MS)) return 'phone';
  if (live.some((s) => s.state === 'working')) return 'working';
  return 'idle';
}

export function isYolo(sessions: Sessions, now: number): boolean {
  return Object.values(sessions).some((s) => s.yolo && now - s.at < 30 * 60_000);
}
