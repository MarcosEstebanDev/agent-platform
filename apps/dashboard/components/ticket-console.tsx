'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  narrateHistory,
  narrateRun,
  narrateRunEvent,
  sortLines,
  type ConsoleLine,
  type HistoryEvent,
  type RunEvent,
  type RunInfo,
} from '@/lib/narrate';

/**
 * Consola del ticket: la historia (estados, PR, CI) y la traza de TODAS sus
 * corridas en un solo flujo, narrado o crudo (ADR 0016).
 *
 * Trae solo lo nuevo en cada tick: la historia y cada traza son append-only y
 * se piden con su cursor (`after`). Mientras el ticket esta vivo pregunta
 * cada 1,5 s; terminado, cada 5 s (puede reintentarse desde el boton).
 */

const TERMINAL = new Set(['DONE', 'FAILED']);

export function TicketConsole({ ticketId, status }: { ticketId: string; status: string }) {
  const [history, setHistory] = useState<HistoryEvent[]>([]);
  const [runs, setRuns] = useState<RunInfo[]>([]);
  const [runEvents, setRunEvents] = useState<Record<string, RunEvent[]>>({});
  const [crudo, setCrudo] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [vivo, setVivo] = useState(!TERMINAL.has(status));
  const caja = useRef<HTMLDivElement>(null);
  const pegadoAbajo = useRef(true);
  // El loop lee el ritmo de un ref para no reiniciarse (y perder cursores)
  // cada vez que el ticket cambia de vivo a terminado.
  const vivoRef = useRef(vivo);
  vivoRef.current = vivo;

  useEffect(() => {
    let cancelado = false;
    let ultimoHist = 0;
    const ultimoSeq: Record<string, number> = {};

    async function json<T>(url: string): Promise<T> {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`${res.status}`);
      return (await res.json()) as T;
    }

    async function traer(): Promise<void> {
      try {
        const nuevos = await json<HistoryEvent[]>(
          `/api/tickets/${ticketId}/history${ultimoHist ? `?after=${ultimoHist}` : ''}`,
        );
        if (cancelado) return;
        if (nuevos.length > 0) {
          ultimoHist = nuevos[nuevos.length - 1]!.id;
          setHistory((prev) => [...prev, ...nuevos]);
          const ultimoEstado = [...nuevos].reverse().find((e) => e.type === 'status_changed');
          if (ultimoEstado) setVivo(!TERMINAL.has(String(ultimoEstado.payload.to)));
        }

        const corridas = await json<RunInfo[]>(`/api/tickets/${ticketId}/runs`);
        if (cancelado) return;
        setRuns(corridas);

        // Solo las corridas abiertas pueden sumar eventos, mas las que nunca
        // se leyeron (al abrir la pagina).
        for (const run of corridas) {
          const leida = ultimoSeq[run.id] !== undefined;
          if (leida && run.finishedAt && ultimoSeq[run.id] === -2) continue;
          const after = ultimoSeq[run.id] ?? -1;
          const evs = await json<RunEvent[]>(
            `/api/tickets/${ticketId}/runs/${run.id}/events${after >= 0 ? `?after=${after}` : ''}`,
          );
          if (cancelado) return;
          if (evs.length > 0) {
            ultimoSeq[run.id] = evs[evs.length - 1]!.seq;
            setRunEvents((prev) => ({ ...prev, [run.id]: [...(prev[run.id] ?? []), ...evs] }));
          } else if (run.finishedAt) {
            // Cerrada y sin nada nuevo: no se vuelve a preguntar.
            ultimoSeq[run.id] = -2;
          } else {
            ultimoSeq[run.id] = after;
          }
        }
        setError(null);
      } catch {
        if (!cancelado) setError('No se pudo leer la API. ¿Está levantada?');
      }
    }

    let timer: ReturnType<typeof setTimeout>;
    async function loop(): Promise<void> {
      await traer();
      if (!cancelado) timer = setTimeout(() => void loop(), vivoRef.current ? 1500 : 5000);
    }
    void loop();
    return () => {
      cancelado = true;
      clearTimeout(timer);
    };
  }, [ticketId]);

  const lineas = useMemo(() => {
    // Las corridas vienen de la mas nueva a la mas vieja: se numeran al reves.
    const ordenadas = [...runs].sort(
      (a, b) => new Date(a.startedAt).getTime() - new Date(b.startedAt).getTime(),
    );
    const todas: ConsoleLine[] = [...history.flatMap(narrateHistory)];
    ordenadas.forEach((run, i) => {
      todas.push(...narrateRun(run, i + 1));
      for (const ev of runEvents[run.id] ?? []) todas.push(...narrateRunEvent(run, i + 1, ev));
    });
    return sortLines(todas);
  }, [history, runs, runEvents]);

  useEffect(() => {
    const el = caja.current;
    if (el && pegadoAbajo.current) el.scrollTop = el.scrollHeight;
  }, [lineas, crudo]);

  function alScrollear(): void {
    const el = caja.current;
    if (!el) return;
    pegadoAbajo.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  }

  return (
    <div className="console">
      <div className="console-bar">
        <span className="console-title">🖥️ Consola</span>
        <span className={vivo ? 'console-live' : 'console-idle'}>
          {vivo ? '● en vivo' : '○ terminado'}
        </span>
        <div className="console-toggle" role="group" aria-label="Modo de la consola">
          <button type="button" data-active={!crudo} onClick={() => setCrudo(false)}>
            Narrado
          </button>
          <button type="button" data-active={crudo} onClick={() => setCrudo(true)}>
            Crudo
          </button>
        </div>
      </div>
      <div className="console-body" ref={caja} onScroll={alScrollear}>
        {lineas.length === 0 ? (
          <div className="console-empty">{error ?? 'Esperando eventos…'}</div>
        ) : (
          lineas.map((l) => <Linea key={l.key} linea={l} crudo={crudo} />)
        )}
        {error && lineas.length > 0 ? <div className="cl cl-fail">{error}</div> : null}
      </div>
    </div>
  );
}

function Linea({ linea, crudo }: { linea: ConsoleLine; crudo: boolean }) {
  const hora = linea.at.toLocaleTimeString('es', { hour12: false });
  if (crudo) {
    return (
      <div className="cl cl-raw">
        <span className="cl-time">{hora}</span>
        <span className="cl-src">[{linea.raw.source}]</span>
        <span>
          {linea.raw.type} {JSON.stringify(linea.raw.payload)}
        </span>
      </div>
    );
  }
  return (
    <div className={`cl cl-${linea.tone}`}>
      <span className="cl-time">{hora}</span>
      <span className="cl-icon">{linea.icon}</span>
      <span className="cl-text">
        {linea.text}
        {linea.href ? (
          <>
            {' '}
            <a href={linea.href} target="_blank" rel="noreferrer">
              ↗
            </a>
          </>
        ) : null}
      </span>
    </div>
  );
}
