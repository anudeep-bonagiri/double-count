"use client";
// The loading dock. The belt carries one carton per row the query joined, the eye is SUM,
// and the counter is the answer. Every carton and every total comes from a real DuckDB run
// handed in by the page: this file only moves them.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { BeltBox } from "../lib/belt";
import { sound } from "../lib/sound";

const BLACK = "#14161A", KRAFT = "#C79A5E", TAPE = "#A9804A", INK = "#F3EFE4", ORANGE = "#FF5A1F", JOINT = "var(--joint)", FLOOR = "var(--floor-blue)";
const HOLD = { waiting: 0, ready: 1100, clean: 1100, broken: 1200, fixed: 1200 };
const NONE = [false, false, false, false];

export type DockStage = "waiting" | "ready" | "clean" | "broken" | "fixed";
export type DockProps = {
  runKey: string; // changes when the sample or the query changes, so the belt starts over
  stage: DockStage;
  boxes: BeltBox[] | null; // null: the rows cannot be listed, so no carton is drawn
  money: boolean;
  before: string; // the real answer as written, on the starting table ("" until DuckDB has it)
  written: string; // the real answer as written, on the table as it is now
  fixed: string; // the rewritten query's real answer on the same table ("" until it holds)
  measure: string;
  ms: number | null;
  note: string;
  cutId: string | null; // the carton the check can cut
  cutLabel: string;
  refuse: string;
  onCut: () => void;
  sayNow: boolean; // the sign has something to say that does not wait for the belt
  sign: ReactNode; // the front of the hanging sign
  signBack: ReactNode; // its back, shown once the fixed run has been counted
  wall: ReactNode;
  fixHint: string; // what the blank second window says while the rewrite has not run
  children: ReactNode; // the floor controls
};

function geo(W: number, H: number) {
  const phone = W < 720;
  const boxH = phone ? 72 : 110;
  const wheelH = phone ? 40 : 72;
  const wheelW = phone ? 28 : 46;
  const cw = wheelW * 4 + (phone ? 24 : 52);
  const ch = 2 * (wheelH + (phone ? 20 : 26)) + (phone ? 56 : 66);
  const eyeR = phone ? 14 : 20;
  const beltH = phone ? 20 : 28;
  const rollR = phone ? 7 : 9;
  const top = phone ? 150 : 28;
  const beltY = Math.max(top + ch + 6 + 2 * eyeR + 12 + boxH, Math.round(H * (phone ? 0.655 : 0.58)), phone ? H - 276 : 0);
  const eyeY = beltY - boxH - 12 - eyeR;
  const counterTop = eyeY - eyeR - 6 - ch;
  const postX = phone ? W - cw / 2 - 18 : Math.round(W * 0.8);
  const eyeX = postX - (phone ? 30 : 44);
  const floorY = phone ? beltY + beltH + 2 * rollR + (H < 720 ? 18 : 30) : Math.max(beltY + 150, Math.min(beltY + 250, H - 138));
  const exitX = phone ? W + 12 : postX + 30;
  const cageX = exitX + 12;
  return {
    W, H, phone, boxH, wheelH, wheelW, cw, ch, eyeR, beltH, rollR, beltY, eyeY, counterTop, postX, eyeX, floorY, exitX, cageX,
    cageW: W - cageX - 16,
    cageH: Math.min(230, floorY - beltY - 20),
    unit: phone ? 160 : Math.max(220, Math.min(300, W * 0.234)),
    gap: phone ? 22 : 64,
    sgap: phone ? 5 : 8,
    v: phone ? 125 : Math.max(170, Math.min(290, W * 0.21)),
  };
}
type Geo = ReturnType<typeof geo>;

const whole = (s: string) => (/^\d{1,4}$/.test(s) ? Number(s) : null);
const digits = (n: number) => String(Math.max(0, Math.min(9999, Math.round(n)))).padStart(4, "0").split("").map(Number);
const moved = (a: number, b: number) => digits(a).map((d, i) => d !== digits(b)[i]);
const short = (t: string) => {
  const p = t.trim().split(/\s+/);
  return p.length === 2 && /^\d+$/.test(p[1]) ? `${p[0][0]}${p[1]}` : t.slice(0, 5);
};

function Window({ name, cap, value, text, orange, money, wind, hint }: { name: string; cap: string; value: number | null; text: string; orange: boolean[]; money: boolean; wind: boolean; hint?: string }) {
  const ds = value === null ? null : digits(value);
  return (
    <div className="win" data-window={name} data-value={ds ? String(value) : text}>
      <span className="cap">{cap}{money && <i>$</i>}</span>
      <span className="sr">{ds ? `${money ? "$" : ""}${value}` : text || hint || "blank"}</span>
      {text && !ds ? (
        <div className="flat" aria-hidden="true">{text}</div>
      ) : (
        <div className={`wheels${wind ? " wind" : ""}`} aria-hidden="true">
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={`wheel${ds ? "" : " blank"}${orange[i] ? " hot" : ""}`}>
              <span className="strip" style={{ transform: `translateY(calc(var(--wh) * ${-(ds?.[i] ?? 0)}))` }}>
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((d) => <b key={d}>{d}</b>)}
              </span>
            </span>
          ))}
          {!ds && hint && <span className="unrun">{hint}</span>}
        </div>
      )}
    </div>
  );
}

export default function Dock(p: DockProps) {
  const { stage, boxes, money, cutId } = p;
  const dock = useRef<HTMLElement>(null);
  const [g, setG] = useState<Geo | null>(null);
  const [reduced, setReduced] = useState(false);
  const [beltOn, setBeltOn] = useState(true);
  const [soundOn, setSoundOn] = useState(false);
  const [count, setCount] = useState(0);
  const [orange, setOrange] = useState(NONE);
  const [wind, setWind] = useState(false);
  const [stuck, setStuck] = useState<string[]>([]);
  const [peel, setPeel] = useState(false);
  const [said, setSaid] = useState(0); // 0: the sign is up in the roof, 1: it hangs, 2: it has flipped to its back
  const [rock, setRock] = useState(false);
  const [nope, setNope] = useState("");
  const [saying, setSaying] = useState("");
  const [pending, setPending] = useState("");
  const [fly, setFly] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  const stepping = !!boxes && boxes.length > 0 && !reduced && boxes.every((b) => Number.isInteger(b.amount) && b.amount >= 0) && whole(p.written) !== null;
  const live = useRef({ stage, boxes, reduced, beltOn, stepping, total: 0, cutId: null as string | null });
  live.current = { stage, boxes, reduced, beltOn, stepping, total: whole(p.before) ?? 0, cutId: stage === "ready" ? cutId : null };
  const geoRef = useRef<Geo | null>(null);
  geoRef.current = g;
  const sim = useRef({
    head: 0, count: 0, counted: new Set<string>(), pauseUntil: 0, phase: "run" as "run" | "hold", until: 0,
    sgap: 0, rewindTo: null as number | null, seam: 0, first: true,
    falls: new Map<string, { t0: number; x0: number; slot: number }>(),
    pos: [] as { id: string; x: number; len: number }[],
  });
  const els = useRef(new Map<string, SVGGElement>());
  const eye = useRef<SVGGElement>(null);
  const pupil = useRef<SVGGElement>(null);
  const seam = useRef<SVGLineElement>(null);
  const knife = useRef<SVGLineElement>(null);
  const drag = useRef<{ x: number; y: number; done: boolean } | null>(null);
  const prev = useRef<DockStage>("waiting");
  const touched = useRef(false); // the visitor has used the page, so the knife never cuts by itself
  const auto = useRef<(x: number) => void>(() => {});
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = (fn: () => void, ms: number) => { timers.current.push(setTimeout(fn, ms)); };

  useLayoutEffect(() => {
    const el = dock.current!;
    const measure = () => setG(geo(el.clientWidth, el.clientHeight));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const motion = () => setReduced(mq.matches);
    motion();
    mq.addEventListener("change", motion);
    return () => { ro.disconnect(); mq.removeEventListener("change", motion); };
  }, []);

  useEffect(() => () => timers.current.forEach(clearTimeout), []);
  useEffect(() => {
    const hands = () => { touched.current = true; };
    const evs = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    evs.forEach((e) => window.addEventListener(e, hands, { passive: true }));
    return () => evs.forEach((e) => window.removeEventListener(e, hands));
  }, []);
  useEffect(() => { sound.hum(soundOn && beltOn && stage !== "waiting" && !reduced); }, [soundOn, beltOn, stage, reduced]);

  const flash = (cls: string, ms: number) => {
    const el = eye.current;
    if (!el) return;
    el.classList.add(cls);
    later(() => el.classList.remove(cls), ms);
  };

  // What the stage change does to the belt. The numbers are already real by the time this runs.
  useEffect(() => {
    const s = sim.current, was = prev.current, now = performance.now();
    prev.current = stage;
    const again = (delay: number) => {
      const gone = s.phase !== "run";
      s.pauseUntil = now + delay;
      s.phase = "run";
      s.counted.clear();
      s.falls.clear();
      s.count = 0;
      setWind(true);
      setCount(0);
      setOrange(NONE);
      later(() => setWind(false), 520);
      if (gone) s.head = -8;
      else s.rewindTo = Math.min(s.head, (geoRef.current?.eyeX ?? 0) - 30);
    };
    if (stage === "waiting" || stage === "ready" || stage === "clean") {
      setStuck([]); setPeel(false); setPending(""); setFly(null);
      setSaid(stage === "clean" ? 1 : 0);
      if (stage !== "waiting" && was !== "ready" && was !== "clean") {
        s.phase = "run"; s.counted.clear(); s.falls.clear(); s.count = 0; s.rewindTo = null; s.pauseUntil = 0;
        // The first lap starts with the whole train in view. The wheels open on the real answer and wind
        // back only when the first carton is about to be counted.
        const gg = geoRef.current, list = live.current.boxes ?? [];
        const train = gg ? list.reduce((a, b, i) => a + b.len * gg.unit + (i ? gg.gap : 0), 0) : 0;
        s.head = s.first && gg ? Math.min(gg.eyeX - 6, Math.max(gg.eyeX * 0.45, train + 4)) : -8;
        if (s.first) s.pauseUntil = now + 2400; // a beat to read the answer and the whole train before anything moves
        s.first = false;
        s.count = live.current.stepping ? live.current.total : 0;
        setCount(s.count); setOrange(NONE);
      }
    } else if (stage === "broken") {
      if (!live.current.stepping) { setSaid(1); return; }
      setSaid(0);
      s.sgap = 0;
      setRock(true);
      later(() => setRock(false), 460);
      sound.tear();
      const half = live.current.boxes!.find((b) => b.added && b.again);
      if (half) {
        setPending(half.id);
        later(() => {
          const at = sim.current.pos.find((x) => x.id === half.id), gg = geoRef.current;
          if (at && gg) setFly({ x0: gg.eyeX - 14, y0: gg.eyeY + gg.eyeR, x1: at.x + 3, y1: gg.beltY - gg.boxH * 0.8 });
        }, 170);
        later(() => { setFly(null); setPending(""); }, 620);
      }
      again(800);
    } else if (stage === "fixed") {
      if (!live.current.stepping) { setSaid(2); setStuck([]); return; }
      sound.thunk();
      setPeel(true);
      later(() => { setStuck([]); setPeel(false); }, 700);
      again(560);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stage, p.runKey]);

  // The belt. One loop moves the cartons, and the counter steps only when a carton breaks the beam.
  useEffect(() => {
    let raf = 0, last = performance.now();
    const pass = (b: BeltBox, all: number, now: number) => {
      const s = sim.current, st = live.current.stage;
      if (b.counted) {
        const from = s.count;
        s.count += b.amount;
        setCount(s.count);
        if (b.flagged) setOrange(moved(from, s.count));
        flash("blink", 170);
        sound.clack();
      } else if (!b.flagged) flash("squint", 420);
      if (b.flagged) {
        s.pauseUntil = now + 620; // the double take
        later(() => flash("wide", 440), 150);
        later(() => setStuck((x) => (x.includes(b.id) ? x : [...x, b.id])), 240);
      }
      if (s.counted.size === all) later(() => setSaid((x) => (st === "broken" ? Math.max(x, 1) : st === "fixed" ? 2 : x)), b.flagged ? 700 : 250);
    };
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const gg = geoRef.current, s = sim.current, L = live.current;
      if (!gg) return;
      const list = L.boxes ?? [];
      const moving = L.stage !== "waiting" && L.beltOn && !L.reduced && now >= s.pauseUntil;
      let step = 0;
      if (L.reduced) { s.head = gg.eyeX - 26; s.rewindTo = null; }
      else if (s.rewindTo !== null && now >= s.pauseUntil) {
        step = (s.rewindTo - s.head) * Math.min(1, dt * 9);
        s.head += step;
        if (Math.abs(s.rewindTo - s.head) < 1.5) { s.head = s.rewindTo; s.rewindTo = null; }
      } else if (moving) {
        step = gg.v * dt;
        if (s.phase === "run") s.head += step;
      }
      if (step) {
        s.seam = (s.seam - step) % 48;
        seam.current?.setAttribute("stroke-dashoffset", s.seam.toFixed(1));
      }
      s.sgap += ((L.stage === "fixed" ? 0 : gg.sgap) - s.sgap) * Math.min(1, dt * 12);

      let off = 0, gone = list.length > 0, near = Infinity, nearDx = -200;
      s.pos.length = 0;
      for (let i = 0; i < list.length; i++) {
        const b = list[i], len = b.len * gg.unit;
        if (i > 0) off += list[i - 1].key === b.key ? s.sgap : gg.gap;
        const front = s.head - off, x = front - len;
        off += len;
        // The last answer stays on the wheels until the next lap's first carton is about to be counted.
        if (i === 0 && moving && L.stepping && s.phase === "run" && s.rewindTo === null && s.count !== 0 && s.counted.size === 0 && front >= gg.eyeX - gg.v * 0.6 && front < gg.eyeX) {
          s.count = 0;
          setWind(true); setCount(0); setOrange(NONE);
          later(() => setWind(false), 520);
        }
        if (L.stepping && s.phase === "run" && s.rewindTo === null && front >= gg.eyeX && !s.counted.has(b.id)) {
          s.counted.add(b.id);
          pass(b, list.length, now);
        }
        let cx = x + len / 2, cy = gg.beltY - gg.boxH / 2, a = 0, out = x > gg.W + 4;
        if (!gg.phone && !L.reduced) {
          if (cx > gg.exitX && !s.falls.has(b.id)) s.falls.set(b.id, { t0: now, x0: cx, slot: s.falls.size });
          const f = s.falls.get(b.id);
          if (f) {
            const tf = (now - f.t0) / 1000, q = Math.min(1, tf / 0.5);
            const tx = gg.cageX + 10 + gg.boxH / 2 + (f.slot % 2) * Math.max(0, gg.cageW - gg.boxH - 20);
            const ty = gg.floorY - 8 - len / 2;
            cx = f.x0 + (tx - f.x0) * (1 - (1 - q) * (1 - q));
            cy += (ty - cy) * q * q;
            a = 90 * q;
            if (q >= 1) cy -= 12 * Math.sin(Math.PI * Math.min(1, (tf - 0.5) / 0.26));
            out = tf > 0.8;
          } else out = false;
        }
        if (!out) gone = false;
        els.current.get(b.id)?.classList.toggle("fell", s.falls.has(b.id));
        els.current.get(b.id)?.setAttribute("transform", `translate(${cx.toFixed(1)} ${cy.toFixed(1)}) rotate(${a.toFixed(1)}) translate(${(-len / 2).toFixed(1)} ${gg.boxH / 2})`);
        s.pos.push({ id: b.id, x, len });
        // Nobody has touched the page after the opening beat: the knife makes the same cut by itself, once.
        if (b.id === L.cutId && !touched.current && !L.reduced && moving && s.phase === "run" && x > 24 && front < gg.eyeX - 2 && !s.counted.has(b.id)) {
          touched.current = true;
          auto.current(cx);
        }
        const dx = cx - gg.eyeX;
        if (!s.falls.has(b.id) && Math.abs(dx) < near) { near = Math.abs(dx); nearDx = dx; }
      }
      const k = Math.max(-1, Math.min(1, nearDx / 150));
      pupil.current?.setAttribute("transform", `translate(${(k * gg.eyeR * 0.4).toFixed(1)} ${(gg.eyeR * (near < 260 ? 0.34 : 0.12)).toFixed(1)})`);

      if (L.stepping) {
        if (s.phase === "run" && gone) { s.phase = "hold"; s.until = now + HOLD[L.stage]; }
        else if (s.phase === "hold" && now >= s.until && moving) {
          s.phase = "run"; s.head = -8; s.counted.clear(); s.falls.clear();
        }
      }
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The cut: a swipe down across the carton, a tap on it, or Enter with the carton focused.
  const canCut = !!cutId && stage === "ready";
  const line = (x1: number, y1: number, x2: number, y2: number) => {
    const k = knife.current;
    if (!k) return;
    k.setAttribute("x1", String(x1)); k.setAttribute("y1", String(y1)); k.setAttribute("x2", String(x2)); k.setAttribute("y2", String(y2));
    k.style.visibility = "visible";
  };
  const sheath = (ms: number) => later(() => { if (knife.current && !drag.current) knife.current.style.visibility = "hidden"; }, ms);
  const cutAt = (x: number, drawn: boolean) => {
    if (!g) return;
    const hit = sim.current.pos.find((b) => x >= b.x - 8 && x <= b.x + b.len + 8);
    if (!hit) return;
    if (hit.id !== cutId) {
      setNope(hit.id);
      setSaying(p.refuse);
      later(() => setNope(""), 420);
      later(() => setSaying(""), 2600);
      return;
    }
    if (!drawn) line(hit.x + hit.len / 2, g.beltY - g.boxH - 14, hit.x + hit.len / 2, g.beltY + 4);
    setBeltOn(true);
    p.onCut();
    later(() => { drag.current = null; if (knife.current) knife.current.style.visibility = "hidden"; }, 320);
  };
  auto.current = (x) => {
    setSaying("no one cut it, so the knife did");
    later(() => setSaying(""), 4200);
    cutAt(x, false);
    sheath(320);
  };
  const at = (e: PointerEvent) => {
    const r = dock.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    drag.current = { ...at(e), done: false };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.done) return;
    const q = at(e);
    if (Math.hypot(q.x - d.x, q.y - d.y) > 6) line(d.x, d.y, q.x, q.y);
    if (q.y - d.y > 30) { d.done = true; cutAt((d.x + q.x) / 2, true); }
  };
  const up = (e: PointerEvent<HTMLDivElement>) => {
    const d = drag.current, q = at(e);
    drag.current = null;
    if (d && !d.done && Math.hypot(q.x - d.x, q.y - d.y) < 10) cutAt(q.x, false);
    sheath(280);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    const hit = sim.current.pos.find((b) => b.id === cutId);
    if (hit) { cutAt(hit.x + hit.len / 2, false); sheath(280); }
  };

  // What the two windows read.
  const after = whole(p.written), start = whole(p.before), held = whole(p.fixed);
  const top = stage === "waiting" ? null : stepping && stage !== "fixed" ? count : after;
  const bottom = stage !== "fixed" ? null : stepping ? count : held;
  const topHot = stepping ? (stage === "fixed" ? NONE : orange) : stage === "broken" && after !== null && start !== null ? moved(start, after) : NONE;
  const showSticker = (b: BeltBox) => b.flagged && (!stepping || stuck.includes(b.id));
  const shown = p.sayNow ? 1 : said;
  const plate = saying || p.note || (stage === "waiting" ? "starting DuckDB in this tab" : "DuckDB, this tab");
  const ran = `${p.ms === null ? "" : p.ms < 10 ? p.ms.toFixed(1) : Math.round(p.ms)} ms`;
  // The wheels are a running tally while cartons pass the eye. The plate always prints the query's whole answer.
  const tally = stepping && stage !== "waiting" && count !== (stage === "fixed" ? held : after);
  const took = p.ms === null ? "" : after === null ? `last run ${ran}` : `= ${money ? "$" : ""}${after} in ${ran}`;
  const fs = g?.phone ? 12 : 14;

  const vars = g ? ({
    "--belt": `${g.beltY}px`, "--floor": `${g.floorY}px`, "--post": `${g.postX}px`, "--ctop": `${g.counterTop}px`, "--cw": `${g.cw}px`,
    "--ch": `${g.ch}px`, "--wh": `${g.wheelH}px`, "--ww": `${g.wheelW}px`, "--boxh": `${g.boxH}px`, "--belth": `${g.beltH}px`,
  } as React.CSSProperties) : undefined;

  return (
    <section className={`dock${reduced ? " still" : ""}${shown ? " told" : ""}`} ref={dock} style={vars} data-stage={stage} aria-label="The loading dock">
      {g && (
        <svg className="art" width={g.W} height={g.H} viewBox={`0 0 ${g.W} ${g.H}`}>
          <defs>
            <pattern id="blocks" width="128" height="64" patternUnits="userSpaceOnUse">
              <path d="M0 1H128M0 33H128M32 1V33M96 33V64" stroke={JOINT} strokeWidth="2" fill="none" />
            </pattern>
            <clipPath id="lens"><circle r={g.eyeR} /></clipPath>
          </defs>
          <g aria-hidden="true">
            <rect width={g.W} height={g.floorY} fill="url(#blocks)" />
            <rect y={g.floorY} width={g.W} height={g.H - g.floorY} fill={FLOOR} />
            <rect x={g.postX - 8} y={g.counterTop + 10} width="16" height={g.floorY - g.counterTop - 10} fill={BLACK} />
            <rect x={g.postX - 26} y={g.floorY - 8} width="52" height="8" fill={BLACK} />
            {Array.from({ length: Math.ceil((Math.min(g.W, g.exitX) - (g.phone ? 60 : 130)) / (g.phone ? 150 : 260)) }, (_, i) => (
              <rect key={i} x={(g.phone ? 40 : 90) + i * (g.phone ? 150 : 260)} y={g.beltY + g.beltH} width="8" height={g.floorY - g.beltY - g.beltH} fill={BLACK} />
            ))}
            {Array.from({ length: Math.ceil(Math.min(g.W, g.exitX) / (g.rollR * 2 + 6)) }, (_, i) => (
              <circle key={i} cx={g.rollR + 2 + i * (g.rollR * 2 + 6)} cy={g.beltY + g.beltH + g.rollR - 2} r={g.rollR} fill={BLACK} stroke={JOINT} strokeWidth="2" />
            ))}
            <rect x="-4" y={g.beltY} width={Math.min(g.W, g.exitX) + 4} height={g.beltH} fill={BLACK} />
            <line ref={seam} x1="0" x2={Math.min(g.W, g.exitX)} y1={g.beltY + g.beltH / 2} y2={g.beltY + g.beltH / 2} stroke={INK} strokeOpacity="0.4" strokeWidth="2" strokeDasharray="10 38" />
            <line x1={g.eyeX} x2={g.eyeX} y1={g.eyeY + g.eyeR} y2={g.beltY} stroke={INK} strokeWidth="1.5" strokeDasharray="3 4" strokeOpacity="0.75" />
          </g>

          <g className={`boxes${rock ? " rocking" : ""}`}>
            {(boxes ?? []).map((b, i) => {
              const len = b.len * g.unit, wide = len >= 76;
              const amt = `${money ? "$" : ""}${b.amount}`;
              const rows = (wide ? [b.key, amt, b.detail] : [short(b.key), amt, b.detail && short(b.detail)]).filter(Boolean) as string[];
              const lw = Math.min(len - 6, wide ? (g.phone ? 78 : 108) : len - 6), lh = rows.length * (fs + 3) + 7;
              const lx = wide ? 5 : (len - lw) / 2, ly = -g.boxH + (g.boxH - lh) / 2 + 5;
              const cut = canCut && b.id === cutId;
              const banded = stage === "fixed" && (b.tied || boxes![i + 1]?.tied);
              const mark = b.ghost ? "–" : b.again ? "2×" : "+";
              return (
                <g
                  key={b.id}
                  ref={(el) => { if (el) els.current.set(b.id, el); else els.current.delete(b.id); }}
                  className={`box${b.ghost ? " ghost" : ""}${nope === b.id ? " nope" : ""}${cut ? " cuttable" : ""}`}
                  data-box={`${b.key}${b.detail ? `, ${b.detail}` : ""}`}
                  {...(cut ? { id: "run", role: "button", tabIndex: 0, "aria-label": p.cutLabel, onKeyDown: key } : { "aria-hidden": true })}
                >
                  <g className="tilt">
                    <rect className="body" x="0" y={-g.boxH} width={len} height={g.boxH} fill={b.ghost ? "none" : KRAFT} stroke={b.ghost ? INK : "none"} strokeWidth="2" strokeDasharray={b.ghost ? "6 5" : undefined} />
                    {!b.ghost && <rect x={len / 2 - (wide ? 9 : 5)} y={-g.boxH} width={wide ? 18 : 10} height={Math.max(6, (g.boxH - lh) / 2 - 2)} fill={TAPE} />}
                    {banded && <rect className="strap" x={b.tied ? -g.sgap - 1 : 0} y={-g.boxH * 0.24} width={len + (b.tied ? g.sgap + 1 : 0)} height="6" fill={BLACK} />}
                    {cut && (() => {
                      const say = g.phone ? "tap to cut" : "click to cut", tw = say.length * fs * 0.6 + 34;
                      return (
                        <g className="cut-tag" transform={`translate(${len / 2} ${g.beltH / 2 + 11})`}>
                          <rect x={-tw / 2} y="-21" width={tw} height="20" fill={BLACK} />
                          <g transform={`translate(${-tw / 2 + 11} -11)`} stroke={INK} strokeWidth="1.6" fill="none">
                            <circle cx="-3.5" cy="-3.6" r="2.6" /><circle cx="-3.5" cy="3.6" r="2.6" />
                            <path d="M-1.4 -2.2L10 4.2M-1.4 2.2L10 -4.2" />
                          </g>
                          <text x={-tw / 2 + 26} y={-11 + fs * 0.35} fontSize={fs} fontWeight="700" fill={INK}>{say}</text>
                        </g>
                      );
                    })()}
                    {cut && <line className="guide" x1={len / 2} x2={len / 2} y1={-g.boxH - 10} y2="0" stroke={INK} strokeWidth="3" strokeDasharray="5 4" />}
                    <g className={`label${pending === b.id ? " pending" : ""}`}>
                      <rect x={lx} y={ly} width={lw} height={lh} fill={b.ghost ? "none" : INK} />
                      {rows.map((t, j) => (
                        <text key={j} x={lx + (wide ? 4 : lw / 2)} y={ly + 4 + (j + 1) * (fs + 3) - 3} textAnchor={wide ? "start" : "middle"} fontSize={fs} fontWeight={j === 0 ? 700 : 400} fill={b.ghost ? INK : BLACK}>{t}</text>
                      ))}
                    </g>
                    {showSticker(b) && (
                      <g className={`sticker${peel ? " peel" : ""}`} transform={`translate(${len - (wide ? 16 : len / 2)} ${-g.boxH + 4})`}>
                        <circle r={g.phone ? 14 : 19} fill={ORANGE} />
                        <text y={g.phone ? 5 : 7} textAnchor="middle" fontSize={g.phone ? 14 : 19} className="stencil" fill={BLACK}>{mark}</text>
                      </g>
                    )}
                  </g>
                </g>
              );
            })}
          </g>

          <g aria-hidden="true">
            {fly && (
              <rect className="fly" width={g.phone ? 30 : 60} height={g.phone ? 22 : 34} fill={INK}
                style={{ ["--x0" as string]: `${fly.x0}px`, ["--y0" as string]: `${fly.y0}px`, ["--x1" as string]: `${fly.x1}px`, ["--y1" as string]: `${fly.y1}px` }} />
            )}
            {!g.phone && (
              <g className="cage" transform={`translate(${g.cageX} ${g.floorY})`} stroke={BLACK} fill="none">
                <rect x="0" y={-g.cageH - 14} width={g.cageW} height={g.cageH} strokeWidth="5" />
                {Array.from({ length: Math.floor(g.cageW / 26) }, (_, i) => <line key={i} x1={(i + 1) * 26} x2={(i + 1) * 26} y1={-g.cageH - 14} y2="-14" strokeWidth="2" />)}
                <line x1="0" x2={g.cageW} y1={-g.cageH / 2 - 14} y2={-g.cageH / 2 - 14} strokeWidth="2" />
                <circle cx="22" cy="-7" r="7" fill={BLACK} />
                <circle cx={g.cageW - 22} cy="-7" r="7" fill={BLACK} />
              </g>
            )}
            <g ref={eye} className={`eye${stage === "waiting" ? " shut" : ""}${stage === "fixed" ? " narrow" : ""}`} transform={`translate(${g.eyeX} ${g.eyeY})`}>
              <rect x={-g.eyeR - 5} y={-g.eyeR - 12} width={g.eyeR * 2 + 10} height={g.eyeR * 2 + 17} fill={BLACK} />
              <g className="lens">
                <circle r={g.eyeR} fill={INK} />
                <g ref={pupil}><circle r={g.eyeR * 0.44} fill={BLACK} /></g>
                <g clipPath="url(#lens)"><rect className="lid" x={-g.eyeR} y={-g.eyeR} width={g.eyeR * 2} height={g.eyeR * 2} fill={BLACK} /></g>
              </g>
            </g>
            <line ref={knife} className="knife-line" stroke={ORANGE} strokeWidth="4" strokeLinecap="square" style={{ visibility: "hidden" }} />
          </g>
        </svg>
      )}

      <div className="wall">{p.wall}</div>

      <div className="switches">
        <button className="rocker" aria-pressed={soundOn} onClick={() => { sound.set(!soundOn); setSoundOn(!soundOn); }}><i /><span>sound<b>{soundOn ? "on" : "off"}</b></span></button>
        <button className="rocker" aria-pressed={beltOn} onClick={() => setBeltOn(!beltOn)}><i /><span>belt<b>{beltOn ? "on" : "off"}</b></span></button>
      </div>

      {g && (
        <div className="counter">
          <Window name="written" cap={tally && stage !== "fixed" ? "counting" : "as written"} value={top} text={stage === "waiting" ? "" : after === null ? p.written : ""} orange={topHot} money={money} wind={wind} />
          <Window name="fixed" cap={tally && stage === "fixed" ? "counting" : "fixed"} value={bottom} text={stage === "fixed" && held === null ? p.fixed : ""} orange={NONE} money={money} wind={wind} hint={stage === "waiting" ? "" : p.fixHint} />
          <p className="plate"><b>{p.measure}</b>{took && <span className="took">{took}</span>}<span>{plate}</span></p>
          <i className={`knob${wind ? " turn" : ""}`} aria-hidden="true" />
        </div>
      )}

      {canCut && <div className="band" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null; sheath(0); }} />}

      <div className={`sign${shown ? " up" : ""}${shown === 2 && !p.sayNow ? " back" : ""}`}>
        <i className="chain" /><i className="chain" />
        <div className="says" role="status" key={shown === 2 && !p.sayNow ? "back" : "front"}>{shown === 2 && !p.sayNow ? p.signBack : shown ? p.sign : null}</div>
      </div>

      <div className="floor">{p.children}</div>
    </section>
  );
}
