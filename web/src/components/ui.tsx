import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useParams } from 'react-router-dom';

// ---- 18px line icons, 1.5 stroke
const paths: Record<string, ReactNode> = {
  projects: <><rect x="4" y="4" width="6.5" height="8" rx="1" /><rect x="13.5" y="4" width="6.5" height="5" rx="1" /><rect x="4" y="15" width="6.5" height="5" rx="1" /><rect x="13.5" y="12" width="6.5" height="8" rx="1" /></>,
  rates: <><path d="M6 4h12M6 9h12M6 14h7" /><path d="M15 17.5l2 2 3.5-4" /></>,
  drawings: <><path d="M4 5h16v14H4z" /><path d="M4 12h7v7M11 5v4M15 12h5" /></>,
  review: <><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4 4M8.5 11l2 2 3.5-4" /></>,
  boq: <><path d="M5 7h14M5 12h14M5 17h14" /></>,
  setup: <><circle cx="12" cy="12" r="3" /><path d="M12 3.5v3M12 17.5v3M3.5 12h3M17.5 12h3M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2" /></>,
  tick: <path d="M5.5 12.5l4 4L18.5 7.5" />,
  alert: <><path d="M12 7v6" /><path d="M12 16.5v.5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  fit: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  trace: <><path d="M4 20l4-1L19 8l-3-3L5 16z" /><path d="M14 7l3 3" /></>,
  ruler: <><path d="M3 17L17 3l4 4L7 21z" /><path d="M7 13l2 2M10 10l2 2M13 7l2 2" /></>,
  chevron: <path d="M7 10l5 5 5-5" />,
  back: <path d="M15 6l-6 6 6 6" />,
};
export function Icon({ name, size = 18, color = 'currentColor', stroke = 1.5 }: { name: keyof typeof paths | string; size?: number; color?: string; stroke?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

/** Top app nav: app name, up to four sections, the view's one CTA on the right. */
export function AppNav({ right }: { right?: ReactNode }) {
  const { id } = useParams();
  const sections = id
    ? [['drawings', 'Drawings'], ['review', 'Review'], ['boq', 'BOQ'], ['setup', 'Setup']].map(([k, l]) => ({ to: `/projects/${id}/${k}`, icon: k, label: l }))
    : [{ to: '/', icon: 'projects', label: 'Projects' }, { to: '/rates', icon: 'rates', label: 'Rates' }];
  return (
    <header className="appnav">
      <Link to="/" className="name">BOQ Generator</Link>
      <nav aria-label="BOQ Generator">
        {sections.map((s) => (
          <NavLink key={s.to} to={s.to} end={s.to === '/'}>
            <Icon name={s.icon} />{s.label}
          </NavLink>
        ))}
      </nav>
      <div className="right">{right}</div>
    </header>
  );
}

/** Page title with the orange north point. */
export const Title = ({ children, as: As = 'h1' }: { children: string; as?: 'h1' | 'h2' }) => (
  <As className="title">{children}<span className="dot">.</span></As>
);

/** Ghost lines where content will land; shown only after 400ms, held at least 600ms. */
export function Ghost({ lines = 4, heading = true, label = 'Loading' }: { lines?: number; heading?: boolean; label?: string }) {
  const [show, setShow] = useState(false);
  useEffect(() => { const t = setTimeout(() => setShow(true), 400); return () => clearTimeout(t); }, []);
  if (!show) return <div role="status" aria-label={label} />;
  const widths = [85, 70, 78, 60, 82, 66];
  return (
    <div role="status" aria-label={label} className="stack-2" style={{ maxWidth: 640 }}>
      {heading && <div className="ghost h" />}
      {Array.from({ length: Math.min(lines, 6) }, (_, i) => <div key={i} className="ghost" style={{ width: `${widths[i]}%` }} />)}
    </div>
  );
}

/** Load data; reload() refetches without blanking the screen. */
export function useLoad<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const n = ++seq.current;
    try {
      const d = await fn();
      if (n === seq.current) { setData(d); setError(null); }
    } catch (e) {
      if (n === seq.current) setError((e as Error).message);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { setData(null); reload(); }, [reload]);
  return { data, error, reload, setData };
}

/** A button that says what it is doing: "Saving…", then "✓ Saved". */
export function useAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (key: string, fn: () => Promise<unknown>) => {
    setBusy(key); setError(null);
    try { await fn(); return true; } catch (e) { setError((e as Error).message); return false; } finally { setBusy(null); }
  }, []);
  return { busy, error, run, setError };
}

export function Status({ ok, children }: { ok: boolean; children: ReactNode }) {
  return (
    <span className="status">
      {ok ? <Icon name="tick" size={14} color="var(--status-good)" stroke={2.2} /> : <i style={{ background: 'var(--text-faint)' }} />}
      {children}
    </span>
  );
}

export function Toast({ text, onDone }: { text: string | null; onDone: () => void }) {
  useEffect(() => { if (!text) return; const t = setTimeout(onDone, 2400); return () => clearTimeout(t); }, [text, onDone]);
  return text ? <div className="toast" role="status">{text}</div> : null;
}
