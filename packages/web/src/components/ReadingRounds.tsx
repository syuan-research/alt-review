import React, { useEffect, useRef, useState } from "react";
import type { ReadingRound, SourceListItemDto } from "@tracecraft/core";
import { api } from "../api.js";

const labels = { read: "已看", later: "暂缓", skip: "不看" };
type Status = keyof typeof labels | "clear";
export function useReadingRounds(slug: string | null) {
  const [rounds, setRounds] = useState<ReadingRound[]>([]);
  const [error, setError] = useState("");
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const current = useRef(slug);
  useEffect(() => {
    current.current = slug;
    setRounds([]);
    setId("");
    setError("");
    if (!slug) return;
    let cancelled = false;
    api.readingRounds(slug).then(data => {
      if (!cancelled) setRounds(data);
    }).catch(err => { if (!cancelled) setError(err.message); });
    return () => { cancelled = true; };
  }, [slug]);

  async function update(change: NonNullable<Parameters<typeof api.readingRounds>[1]>) {
    if (!slug || busy) return;
    setBusy(true);
    try {
      const data = await api.readingRounds(slug, change);
      if (slug !== current.current) return;
      setRounds(data);
      setError("");
      return data;
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }
  return { rounds, update, busy, error, id, setId };
}
type Model = ReturnType<typeof useReadingRounds>;

export function RoundCell({ model, round, file }: { model: Model; round: ReadingRound; file: string }) {
  return <select className="flat-select" aria-label={round.name} disabled={model.busy}
    value={round.files[file] ?? "clear"}
    onChange={e => void model.update({round_id:round.id, source_id:file, status:e.target.value as Status})}>
    <option value="clear">—</option>
    {Object.entries(labels).map(([key,name]) => <option key={key} value={key}>{name}</option>)}
  </select>;
}

export function RoundMenu({ model, file }: { model: Model; file: string | null }) {
  const [name, setName] = useState("");
  const {id, setId} = model;
  const active = model.rounds.find(r => r.id === id) ?? model.rounds[0];
  return <details className="reader-menu">
    <summary className="w-pill">轮次</summary>
    <div className="round-panel">
      {active && <div className="round-choice">
        <select aria-label="本轮" className="flat-select" value={active.id} onChange={e=>setId(e.target.value)}>
          {model.rounds.map(r=><option key={r.id} value={r.id}>{r.name}</option>)}
        </select>
        {file && <RoundCell model={model} round={active} file={file} />}
      </div>}
      <form onSubmit={async e=>{
        e.preventDefault();
        const data = await model.update({name});
        if (data) { setName(""); setId(data[0].id); }
      }}>
        <input className="flat-input" placeholder="这轮看什么？" value={name} onChange={e=>setName(e.target.value)} />
        <button className="flat-btn" disabled={!name.trim() || model.busy}>新建</button>
      </form>
      {model.error && <div role="alert">{model.error}</div>}
    </div>
  </details>;
}

export function exportRounds(rounds: ReadingRound[], sources: SourceListItemDto[]) {
  const rows = [["文件", ...rounds.map(r=>r.name)], ...sources.map(s=>[
    s.title, ...rounds.map(r=>labels[r.files[s.source_id]] ?? "")
  ])];
  const csv = rows.map(row => row.map(cell => '"' + cell.replaceAll('"','""') + '"').join(",")).join("\r\n");
  const a = document.createElement("a");
  a.download = "阅读轮次.csv";
  a.href = URL.createObjectURL(new Blob(["\uFEFF", csv], {type: "text/csv;charset=utf-8"}));
  a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href), 1000);
}
