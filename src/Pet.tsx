import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu } from '@tauri-apps/api/menu';
import { AnimationEngine } from './animations/AnimationEngine';
import { getAvailablePets, getPetDefinition } from './pets/registry';
import { applyEvent, isYolo, moodOf, reactionFor, type ClaudeEvent, type Mood, type Sessions } from './claude';
import { emptyStats, loadStats, midnightMs, saveStats, today, weightScale, type DayStats } from './stats';
import { renderCard, shareCard } from './card';
import type { PetAnimation } from './types/pet';

const SIZES = { S: 96, M: 128, L: 160 } as const;
type Size = keyof typeof SIZES;
const TOSS_MS = 900;
const SLEEP_AFTER_MS = 10 * 60_000;
const pick = <T,>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)];

const LINES = {
  shipped: ['shipped it! 🚢', 'another one', 'claude cooked 🔥', 'ez', 'merge it. MERGE IT'],
  panic: ['tests on fire 🔥', 'uh oh', "that's red. very red", '😱', 'not my fault'],
  working: ['claude is cooking 🍳', '*watches tokens*', 'typing typing', 'fish while we wait?', 'big brain time'],
  perfect: ['PERFECT 🐟', 'clean catch', 'nom!!'],
  nice: ['nom', 'got it', 'mmm fish'],
  miss: ['splash...', 'my fish 😭', 'butterfingers'],
};

function stored<T extends string>(key: string, fallback: T): T {
  try {
    return (localStorage.getItem(key) as T) ?? fallback;
  } catch {
    return fallback;
  }
}

function store(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

interface Fish {
  start: number;
  fromLeft: boolean;
  caught: boolean;
}

export function Pet() {
  const [petId, setPetId] = useState(() => stored<string>('pixelpaw.pet', 'otter'));
  const [sizeKey, setSizeKey] = useState<Size>(() => stored<Size>('pixelpaw.size', 'M'));
  const size = SIZES[sizeKey] ?? SIZES.M;
  const def = useMemo(() => getPetDefinition(petId), [petId]);

  const [sessions, setSessions] = useState<Sessions>({});
  const [now, setNow] = useState(Date.now());
  const [tokens, setTokens] = useState(0);
  const [stats, setStats] = useState<DayStats>(loadStats);
  const [bubble, setBubble] = useState<{ text: string; until: number } | null>(null);
  const [oneShot, setOneShot] = useState<{ anim: PetAnimation; until: number } | null>(null);
  const [lastActive, setLastActive] = useState(Date.now());
  const [needsText, setNeedsText] = useState('Claude needs you 👀');
  const [fish, setFish] = useState<Fish | null>(null);
  const [combo, setCombo] = useState(0);
  const [frameSrc, setFrameSrc] = useState('');

  const imgRef = useRef<HTMLImageElement>(null);
  const sessionsRef = useRef(sessions);
  sessionsRef.current = sessions;

  const mood: Mood = moodOf(sessions, now);
  const yolo = isYolo(sessions, now);
  const asleep = mood === 'idle' && now - lastActive > SLEEP_AFTER_MS;
  const scale = weightScale(tokens);

  const say = useCallback((text: string, ms = 2500) => setBubble({ text, until: Date.now() + ms }), []);
  const play = useCallback((anim: PetAnimation, ms = 2000) => setOneShot({ anim, until: Date.now() + ms }), []);
  const bump = useCallback((patch: (s: DayStats) => Partial<DayStats>) => {
    setStats((s) => {
      const base = s.day === today() ? s : emptyStats();
      const next = { ...base, ...patch(base) };
      saveStats(next);
      return next;
    });
  }, []);
  const wake = useCallback(() => setLastActive(Date.now()), []);

  // Clock: drives timeouts, stale sessions, sleep, and the fish.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(id);
  }, []);

  // Smooth frames while a fish is in the air.
  useEffect(() => {
    if (!fish) return;
    let raf = requestAnimationFrame(function tick() {
      setNow(Date.now());
      raf = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(raf);
  }, [fish]);

  // Token appetite, refreshed every 30s.
  const refreshTokens = useCallback(() => {
    void invoke<number>('tokens_since', { sinceMs: midnightMs() }).then(setTokens).catch(() => undefined);
  }, []);
  useEffect(() => {
    refreshTokens();
    const id = setInterval(refreshTokens, 30_000);
    return () => clearInterval(id);
  }, [refreshTokens]);

  // Sprite animation.
  const moodAnim: PetAnimation = asleep
    ? 'sleep'
    : mood === 'needs_you' ? 'alert'
    : mood === 'working' ? 'thinking'
    : mood === 'phone' ? 'curious'
    : 'idle';
  const anim = oneShot && oneShot.until > now ? oneShot.anim : moodAnim;
  const engine = useMemo(() => new AnimationEngine(def.animations), [def]);
  useEffect(() => {
    engine.setOnFrameChange((src) => setFrameSrc(src));
    const id = setInterval(() => engine.update(50), 50);
    return () => clearInterval(id);
  }, [engine]);
  useEffect(() => engine.play(anim), [engine, anim]);

  // Claude Code events from the hook server.
  useEffect(() => {
    const un = listen<ClaudeEvent>('claude', ({ payload: ev }) => {
      const t = Date.now();
      const before = sessionsRef.current[ev.session];
      const wasNeeding = moodOf(sessionsRef.current, t) === 'needs_you';
      const next = applyEvent(sessionsRef.current, ev, t);
      sessionsRef.current = next;
      setSessions(next);
      setLastActive(t);

      switch (reactionFor(ev, before, t)) {
        case 'shipped':
          bump((s) => ({ shipped: s.shipped + 1 }));
          play('celebrate', 2500);
          say(pick(LINES.shipped));
          refreshTokens();
          break;
        case 'panic':
          bump((s) => ({ panics: s.panics + 1 }));
          play('annoyed', 3000);
          say(pick(LINES.panic), 3000);
          break;
        case 'approval': {
          bump((s) => ({ approvals: s.approvals + 1 }));
          const tool = /use (\S+)/.exec(ev.message ?? '')?.[1];
          setNeedsText(tool ? `approve ${tool}? 👀` : 'Claude needs you 👀');
          break;
        }
        case 'needs_you':
          setNeedsText('Claude is waiting 👀');
          break;
        case 'yolo':
          say('no permissions?? 😰', 3500);
          break;
        case 'phone':
          say("agent's on your phone 📱", 3000);
          break;
        default:
          if (wasNeeding && moodOf(next, t) === 'working') say('👍', 1200);
      }
    });
    return () => void un.then((f) => f());
  }, [bump, play, say, refreshTokens]);

  // Idle life: blinks, chatter.
  useEffect(() => {
    const id = setInterval(() => {
      if (asleep || fish) return;
      const r = Math.random();
      if (mood === 'working' && r < 0.25) say(pick(LINES.working));
      else if (mood === 'idle' && r < 0.15) say(pick(def.personality.idleMessages));
      else if (mood === 'idle' && r < 0.5) play('blink', 500);
    }, 8000);
    return () => clearInterval(id);
  }, [asleep, fish, mood, def, say, play]);

  // --- Fish game: click to toss, click again right as it reaches the mouth to catch.
  const toss = useCallback(() => {
    wake();
    setFish({ start: Date.now(), fromLeft: Math.random() < 0.5, caught: false });
  }, [wake]);

  const miss = useCallback((text: string) => {
    setCombo(0);
    say(text, 1500);
    play('annoyed', 900);
  }, [say, play]);

  const tryCatch = useCallback(() => {
    if (!fish || fish.caught) return;
    const dt = Date.now() - fish.start - TOSS_MS;
    if (dt < -320) {
      miss('too early!');
      setFish({ ...fish, caught: true, start: fish.start - 10_000 });
      return;
    }
    const perfect = Math.abs(dt) <= 130;
    const c = combo + 1;
    setCombo(c);
    setFish({ ...fish, caught: true });
    bump((s) => ({ fish: s.fish + 1, bestCombo: Math.max(s.bestCombo, c) }));
    play(perfect ? 'celebrate' : 'happy', 900);
    say(c >= 3 ? `COMBO x${c}! 🐟` : pick(perfect ? LINES.perfect : LINES.nice), 1200);
  }, [fish, combo, bump, play, say, miss]);

  useEffect(() => {
    if (!fish) return;
    const age = now - fish.start;
    if (fish.caught && age > TOSS_MS + 200) setFish(null);
    if (!fish.caught && age > TOSS_MS + 200) {
      miss(pick(LINES.miss));
      setFish(null);
    }
  }, [now, fish, miss]);

  // --- Pointer: click = toss/catch, drag = move the window, right-click = menu.
  const press = useRef<{ x: number; y: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    press.current = { x: e.screenX, y: e.screenY };
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current;
    if (p && Math.hypot(e.screenX - p.x, e.screenY - p.y) > 4) {
      press.current = null;
      wake();
      void getCurrentWindow().startDragging();
    }
  };
  const onPointerUp = () => {
    if (!press.current) return;
    press.current = null;
    if (asleep) {
      wake();
      say(pick(['huh? 👀', 'zz... hi', "i'm up i'm up"]));
    } else if (fish && !fish.caught) tryCatch();
    else if (!fish) toss();
  };

  const connect = useCallback(async (enabled: boolean) => {
    try {
      await invoke('set_claude_hooks', { enabled });
      say(enabled ? 'connected! new Claude Code sessions will ping me 🔌' : 'disconnected 🔌', 4000);
    } catch (e) {
      say(`couldn't connect: ${String(e).slice(0, 60)}`, 5000);
    }
  }, [say]);

  const share = useCallback(async () => {
    try {
      const url = await renderCard(petId, `My ${def.name.toLowerCase()}`, tokens, stats);
      await shareCard(url);
      say('card saved to Downloads 📸', 3500);
      play('wave', 1500);
    } catch (e) {
      say(`card failed: ${String(e).slice(0, 60)}`, 4000);
    }
  }, [petId, def, tokens, stats, say, play]);

  const openMenu = async (e: React.MouseEvent) => {
    e.preventDefault();
    const [hooked, autostart] = await Promise.all([
      invoke<boolean>('claude_hooks_status'),
      invoke<boolean>('autostart_status'),
    ]);
    const choosePet = (id: string) => {
      setPetId(id);
      store('pixelpaw.pet', id);
    };
    const chooseSize = (s: Size) => {
      setSizeKey(s);
      store('pixelpaw.size', s);
    };
    const menu = await Menu.new({
      items: [
        await MenuItem.new({ text: 'Toss a fish 🐟', action: toss }),
        await MenuItem.new({ text: "Share today's card 📸", action: () => void share() }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await Submenu.new({
          text: 'Pet',
          items: await Promise.all(
            getAvailablePets().map((p) =>
              CheckMenuItem.new({ text: `${p.emoji} ${p.name}`, checked: p.id === petId, action: () => choosePet(p.id) }),
            ),
          ),
        }),
        await Submenu.new({
          text: 'Size',
          items: await Promise.all(
            (Object.keys(SIZES) as Size[]).map((s) =>
              CheckMenuItem.new({ text: s, checked: s === sizeKey, action: () => chooseSize(s) }),
            ),
          ),
        }),
        await CheckMenuItem.new({ text: 'Connected to Claude Code', checked: hooked, action: () => void connect(!hooked) }),
        await CheckMenuItem.new({
          text: 'Launch at login',
          checked: autostart,
          action: () => void invoke('set_autostart', { enabled: !autostart }),
        }),
        await PredefinedMenuItem.new({ item: 'Separator' }),
        await MenuItem.new({ text: 'Quit', action: () => void invoke('quit') }),
      ],
    });
    await menu.popup();
  };

  // Tray menu actions + first-run nudge + remember position after drags.
  useEffect(() => {
    const un = listen<string>('menu', ({ payload }) => {
      if (payload === 'fish') toss();
      if (payload === 'card') void share();
      if (payload === 'hooks') void connect(true);
    });
    return () => void un.then((f) => f());
  }, [toss, share, connect]);

  useEffect(() => {
    void invoke<boolean>('claude_hooks_status').then((ok) => {
      if (!ok) say('right-click me → Connect to Claude Code 🔌', 9000);
      else say(pick(['hi! 👋', 'back to work?', 'feed me tokens']), 2500);
    });
    let timer: ReturnType<typeof setTimeout>;
    const un = getCurrentWindow().onMoved(() => {
      clearTimeout(timer);
      timer = setTimeout(() => void invoke('save_position'), 600);
    });
    return () => void un.then((f) => f());
  }, [say]);

  // Tell Rust which pixels are "solid" so clicks elsewhere pass through to apps below.
  useLayoutEffect(() => {
    const send = () => {
      const r = imgRef.current?.getBoundingClientRect();
      if (r) void invoke('set_hit_rects', { rects: [{ x: r.x + 6, y: r.y + 6, w: r.width - 12, h: r.height - 8 }] });
    };
    send();
    const id = setTimeout(send, 300); // after the width transition settles
    return () => clearTimeout(id);
  }, [size, scale]);

  const showNeeds = mood === 'needs_you' && !asleep;
  const bubbleText = bubble && bubble.until > now ? bubble.text : showNeeds ? needsText : null;

  return (
    <div className="stage">
      {fish && <FishSprite fish={fish} now={now} size={size} />}
      <div className="pet" style={{ width: size * scale }}>
        {bubbleText && <div className={`bubble${showNeeds && !bubble ? ' urgent' : ''}`}>{bubbleText}</div>}
        {asleep && <div className="zzz">z<span>z</span><span>z</span></div>}
        {yolo && <div className="helmet" style={{ fontSize: size * 0.28 }}>⛑️</div>}
        {mood === 'phone' && <div className="phone" style={{ fontSize: size * 0.22 }}>📱</div>}
        <img
          ref={imgRef}
          src={frameSrc}
          alt=""
          draggable={false}
          className={showNeeds ? 'shake' : ''}
          style={{ width: size * scale, height: size }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onContextMenu={(e) => void openMenu(e)}
        />
      </div>
    </div>
  );
}

/** A fish on a parabola from the side of the window to the pet's mouth, then falling if missed. */
function FishSprite({ fish, now, size }: { fish: Fish; now: number; size: number }) {
  const t = (now - fish.start) / TOSS_MS;
  if (fish.caught && t >= 1) return null;
  const sx = fish.fromLeft ? 8 : 252;
  const ex = 140;
  const sy = 270;
  const ey = 300 - size * 0.55;
  const k = Math.min(t, 1);
  const x = sx + (ex - sx) * k;
  const y = sy + (ey - sy) * k - 150 * 4 * k * (1 - k) + (t > 1 ? (t - 1) * 400 : 0);
  return (
    <div className="fish" style={{ left: x, top: y, transform: `translate(-50%,-50%) scaleX(${fish.fromLeft ? -1 : 1}) rotate(${(k - 0.5) * 50}deg)` }}>
      🐟
    </div>
  );
}
