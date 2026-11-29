import { describe, expect, it } from 'vitest';
import { applyEvent, isYolo, moodOf, reactionFor, STALE_MS, type ClaudeEvent } from '../src/claude';
import { formatTokens, weightLabel, weightScale } from '../src/stats';

const ev = (event: string, extra: Partial<ClaudeEvent> = {}): ClaudeEvent => ({
  event, session: 's1', mode: 'default', tool: null, message: null, failed: false, ...extra,
});

describe('claude moods', () => {
  it('walks a session through working → needs you → working → done', () => {
    let s = applyEvent({}, ev('UserPromptSubmit'), 0);
    expect(moodOf(s, 1)).toBe('working');
    s = applyEvent(s, ev('Notification', { message: 'Claude needs your permission to use Bash' }), 2);
    expect(moodOf(s, 3)).toBe('needs_you');
    s = applyEvent(s, ev('PostToolUse', { tool: 'Bash' }), 4);
    expect(moodOf(s, 5)).toBe('working');
    s = applyEvent(s, ev('Stop'), 6);
    expect(moodOf(s, 7)).toBe('idle');
  });

  it('needs_you in any session wins over another working session', () => {
    let s = applyEvent({}, ev('PreToolUse', { session: 'a' }), 0);
    s = applyEvent(s, ev('Notification', { session: 'b' }), 0);
    expect(moodOf(s, 1)).toBe('needs_you');
  });

  it('forgets interrupted sessions and ended ones', () => {
    const s = applyEvent({}, ev('PreToolUse'), 0);
    expect(moodOf(s, STALE_MS + 1)).toBe('idle');
    expect(applyEvent(s, ev('SessionEnd'), 1)).toEqual({});
  });

  it('spots Mobius driving a phone and YOLO mode', () => {
    const s = applyEvent({}, ev('PreToolUse', { tool: 'mcp__mobius__tap', mode: 'bypassPermissions' }), 1000);
    expect(moodOf(s, 1001)).toBe('phone');
    expect(isYolo(s, 1001)).toBe(true);
  });

  it('picks one-off reactions', () => {
    expect(reactionFor(ev('Stop'), undefined, 0)).toBe('shipped');
    expect(reactionFor(ev('PostToolUse', { failed: true }), undefined, 0)).toBe('panic');
    expect(reactionFor(ev('Notification', { message: 'needs your permission to use Edit' }), undefined, 0)).toBe('approval');
    expect(reactionFor(ev('Notification', { message: 'Claude is waiting for your input' }), undefined, 0)).toBe('needs_you');
    expect(reactionFor(ev('PreToolUse', { mode: 'bypassPermissions' }), undefined, 0)).toBe('yolo');
    expect(reactionFor(ev('PreToolUse'), undefined, 0)).toBeNull();
  });
});

describe('otter weight', () => {
  it('grows monotonically and caps', () => {
    expect(weightScale(0)).toBe(1);
    expect(weightScale(1e6)).toBeGreaterThan(weightScale(1e5));
    expect(weightScale(1e9)).toBeCloseTo(1.45);
  });

  it('names the tiers', () => {
    expect(weightLabel(0)).toBe('snack-sized');
    expect(weightLabel(3e6)).toBe('chonky');
    expect(weightLabel(5e7)).toBe('OH LAWD HE COMIN');
    expect(formatTokens(3_140_000)).toBe('3.1M');
    expect(formatTokens(42_000)).toBe('42k');
  });
});
