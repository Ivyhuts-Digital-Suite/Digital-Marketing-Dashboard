'use client';

import Link from 'next/link';
import { STAGES, STATE_LABEL, type StageId, type StageStatus } from '@/lib/workflow';

const STROKE: Record<StageStatus['state'], string> = {
  complete: 'var(--success)',
  active: 'var(--primary)',
  attention: 'var(--warning)',
  'not-started': 'var(--border-strong)',
  unavailable: 'var(--border)',
};
const FILL: Record<StageStatus['state'], string> = {
  complete: 'var(--success-soft)',
  active: 'var(--primary-soft)',
  attention: 'var(--warning-soft)',
  'not-started': 'var(--surface)',
  unavailable: 'var(--surface-muted)',
};

const CX = 160;
const CY = 150;
const RADIUS = 104;

/**
 * The marketing lifecycle as a loop, because the last stage feeds the first. Each stage is a link
 * coloured by its real state and numbered in order; the stage to work on next is ringed. The centre
 * shows how many stages are in use. A text list below repeats it for screen readers.
 */
export function WorkflowLoop({ stages, current, done, total }: { stages: Record<StageId, StageStatus> | undefined; current: StageId | null; done: number; total: number }) {
  const nodes = STAGES.map((stage, i) => {
    const angle = -Math.PI / 2 + (i / STAGES.length) * Math.PI * 2;
    return { stage, i, x: CX + RADIUS * Math.cos(angle), y: CY + RADIUS * Math.sin(angle), cos: Math.cos(angle), sin: Math.sin(angle) };
  });
  const track = 2 * Math.PI * RADIUS;
  return (
    <div>
      <svg viewBox="0 0 320 300" role="group" aria-label="The marketing lifecycle as a loop of nine stages" className="mx-auto w-full max-w-sm">
        <circle cx={CX} cy={CY} r={RADIUS} fill="none" stroke="var(--border)" strokeWidth="2" strokeDasharray="3 5" />
        <circle cx={CX} cy={CY} r={RADIUS} fill="none" stroke="var(--primary)" strokeWidth="2.5" strokeLinecap="round" strokeDasharray={track} strokeDashoffset={track * (1 - (total ? done / total : 0))} transform={`rotate(-90 ${CX} ${CY})`} className="pg-draw" opacity="0.55" />
        <text x={CX} y={CY - 4} textAnchor="middle" className="fill-foreground text-[26px] font-semibold tabular-nums">
          {done}
          <tspan className="fill-muted text-[13px] font-normal">/{total}</tspan>
        </text>
        <text x={CX} y={CY + 16} textAnchor="middle" className="fill-muted text-[10.5px]">stages in use</text>
        {nodes.map(({ stage, i, x, y, cos, sin }) => {
          const st = stages?.[stage.id];
          const state = st?.state ?? 'not-started';
          const isCurrent = current === stage.id;
          const lx = x + cos * 27;
          const ly = y + sin * 27 + 4;
          const anchor = Math.abs(cos) < 0.3 ? 'middle' : cos > 0 ? 'start' : 'end';
          return (
            <Link key={stage.id} href={`/workflow/${stage.id}`} aria-label={`${i + 1}. ${stage.title}: ${STATE_LABEL[state]}${st && st.pending > 0 ? `, ${st.pending} waiting for a decision` : ''}`} className="outline-none [&:focus-visible>circle:first-of-type]:stroke-[var(--ring)]">
              <title>{`${stage.title}: ${STATE_LABEL[state]}${st?.headline ? `. ${st.headline}` : ''}`}</title>
              {isCurrent && <circle cx={x} cy={y} r={23} fill="none" stroke="var(--accent)" strokeWidth="2" opacity="0.8" />}
              <circle cx={x} cy={y} r={17} fill={FILL[state]} stroke={STROKE[state]} strokeWidth={isCurrent ? 3 : 2} className="transition-all duration-200" />
              <text x={x} y={y + 4.5} textAnchor="middle" className="fill-foreground text-[12px] font-semibold tabular-nums">{i + 1}</text>
              {st && st.pending > 0 && (
                <g>
                  <circle cx={x + 13} cy={y - 13} r={7.5} fill="var(--warning)" />
                  <text x={x + 13} y={y - 9.8} textAnchor="middle" className="fill-primary-foreground text-[9px] font-bold">{st.pending > 9 ? '9+' : st.pending}</text>
                </g>
              )}
              <text x={lx} y={ly} textAnchor={anchor} className={`${isCurrent ? 'fill-foreground font-semibold' : 'fill-muted'} text-[10.5px]`}>{stage.short}</text>
            </Link>
          );
        })}
      </svg>
      <ul className="sr-only">
        {STAGES.map((stage, i) => (
          <li key={stage.id}>
            <Link href={`/workflow/${stage.id}`}>{`${i + 1}. ${stage.title}: ${STATE_LABEL[stages?.[stage.id]?.state ?? 'not-started']}`}</Link>
          </li>
        ))}
      </ul>
      <ul className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1 text-[11px] text-muted" aria-label="Legend">
        {(['complete', 'active', 'attention', 'not-started'] as const).map((s) => (
          <li key={s} className="flex items-center gap-1.5">
            <span aria-hidden className="size-2.5 rounded-full border-2" style={{ borderColor: STROKE[s], background: FILL[s] }} />
            {STATE_LABEL[s]}
          </li>
        ))}
      </ul>
    </div>
  );
}
