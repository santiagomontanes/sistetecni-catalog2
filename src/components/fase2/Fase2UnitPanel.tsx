"use client";

// FASE 2 dentro de la ficha del Taller: diagnóstico manual, herramientas de prueba, configuración temporal, averías,
// correctivos y cierre. Cada clic se guarda en el servidor (guardado automático); nada se aprueba en bloque.
import { useCallback, useEffect, useMemo, useState } from "react";
import { callAdminAction } from "@/lib/callAdminAction";
import { fase2Command, getUnitCost, listTools, planCommand, readFase2Unit, swapCommand } from "@/app/admin/fase2/actions";
import SwapParts from "./SwapParts";
import HardwareProfilePanel from "./HardwareProfilePanel";
import EvidencePhotos from "./EvidencePhotos";
import { cop, faultStatusLabels, powerLabels, resultLabels, severityLabels, swapKindForTest, swapKindLabels, type Fase2Unit, type Fault, type PowerResult, type Severity, type TestResult, type Tool, type UpdatedCost } from "@/lib/fase2/types";

type Part = { id: string; unit_code: string; asset_kind: string; component_attributes?: Record<string, unknown> | null };
type Place = { id: string; label: string; purposes?: string[] | null };

const field = "rounded-lg border border-border bg-white px-3 py-2 text-sm";
const btn = "rounded-lg border border-border bg-white px-3 py-1.5 text-sm font-medium hover:bg-surface disabled:opacity-50";
const primary = "rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-white disabled:opacity-50";
const card = "rounded-xl border border-border bg-white p-4 shadow-sm";
const resultTone: Record<TestResult, string> = { passed: "bg-emerald-600 text-white", failed: "bg-red-600 text-white", pending: "bg-slate-200", not_applicable: "bg-slate-500 text-white", unable: "bg-amber-500 text-white" };
const toolLabel = (t: { code: string; kind: string; attrs: Record<string, unknown> }) =>
  `${t.code} · ${t.kind === "ram" ? `RAM ${t.attrs.generation ?? ""} ${t.attrs.capacityGb ?? "?"} GB` : t.kind === "storage" ? `${t.attrs.technology ?? ""} ${t.attrs.interface ?? ""} ${t.attrs.capacityGb ?? "?"} GB` : t.kind}`;

// mode «diagnosis» (paso 2): diagnóstico inicial, ficha técnica y averías. mode «final» (paso 4): verificación final con las
// piezas definitivas puestas y cierre hacia el paso 5. Ambos usan el mismo diagnóstico de la base (kind diagnosis/final_verification).
export default function Fase2UnitPanel({ unitId, parts, places, isAdmin, onChanged, mode = "diagnosis", onGoTo }: { unitId: string; parts: Part[]; places: Place[]; isAdmin: boolean; onChanged?: () => void;
  mode?: "diagnosis" | "final"; onGoTo?: (paso: string) => void }) {
  const [data, setData] = useState<Fase2Unit | null>(null);
  const [tools, setTools] = useState<Tool[]>([]);
  const [cost, setCost] = useState<UpdatedCost | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [naNote, setNaNote] = useState<Record<string, string>>({});
  const [faultDraft, setFaultDraft] = useState<{ test?: string; category: string; description: string } | null>(null);

  const load = useCallback(async () => {
    const [r, t, c] = await Promise.all([callAdminAction(readFase2Unit, { unitId }), callAdminAction(listTools, {}), callAdminAction(getUnitCost, { unitId })]);
    if (r.ok) setData(r.data); else setMsg({ tone: "error", text: r.message });
    if (t.ok) setTools(t.data);
    setCost(c.ok ? c.data : null);
  }, [unitId]);
  useEffect(() => { void load(); }, [load]);

  const run = async (fn: typeof fase2Command | typeof planCommand, action: string, payload: Record<string, unknown>, ok?: string) => {
    setBusy(true); setMsg(null);
    const r = await callAdminAction(fn, { action, payload, key: crypto.randomUUID() });
    setBusy(false);
    if (!r.ok) { setMsg({ tone: "error", text: r.message }); return null; }
    if (ok) setMsg({ tone: "ok", text: ok });
    await load(); onChanged?.();
    return r.data;
  };
  const f2 = (action: string, payload: Record<string, unknown>, ok?: string) => run(fase2Command, action, payload, ok);
  const markSwap = (kind: string) => run(swapCommand, "swap_add", { unitId, kind }, "Marcada como pieza de cambio: no impide aprobar ni terminar el paso 4.");

  const open = data?.diagnosis?.status === "in_progress" ? data.diagnosis : null;
  const final = mode === "final";
  // Un diagnóstico abierto del otro tipo se continúa en su propio paso.
  const elsewhere = open && (open.kind === "final_verification") !== final ? open : null;
  const d = elsewhere ? null : open;
  const goBtn = (paso: string, label: string) => onGoTo && <button type="button" className={btn} onClick={() => onGoTo(paso)}>{label}</button>;
  const current = useMemo(() => Object.fromEntries((data?.results ?? []).map(r => [r.test_code, r])), [data]);
  const counts = useMemo(() => {
    const c = { passed: 0, failed: 0, pending: 0, not_applicable: 0, unable: 0 } as Record<TestResult, number>;
    for (const t of data?.tests ?? []) c[(current[t.code]?.result ?? "pending") as TestResult]++;
    return c;
  }, [data, current]);
  const categories = useMemo(() => {
    const m = new Map<string, Fase2Unit["tests"]>();
    for (const t of data?.tests ?? []) m.set(t.category, [...(m.get(t.category) ?? []), t]);
    return [...m.entries()];
  }, [data]);

  if (!data) return <section className={card}><p className="text-sm text-muted">Cargando FASE 2…</p>{msg && <p className="mt-2 text-sm text-red-700">{msg.text}</p>}</section>;
  const openTemp = data.temp;
  const freeTools = tools.filter(t => !t.inUse && t.condition !== "defective");
  const removable = parts.filter(p => ["ram", "storage", "battery"].includes(p.asset_kind) && !["soldered", "integrated"].includes(String(p.component_attributes?.installation ?? ""))
    && !openTemp.some(c => c.itemId === p.id));
  const total = data.tests.length, done = total - counts.pending;
  const save = (test: string, result: TestResult, extra: Record<string, unknown> = {}) => d && f2("results", { diagnosisId: d.id, results: [{ test, result, ...extra }] });

  return (
    <section className="space-y-4" aria-label="FASE 2">
      {data.alerts.openFaults > 0 && <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm text-red-900">
        <strong>{data.alerts.openFaults} avería(s) activa(s){data.alerts.criticalFaults ? ` · ${data.alerts.criticalFaults} bloqueante(s)` : ""}</strong>
        <ul className="mt-1 list-disc pl-5">{data.alerts.faults.map(f => <li key={f.id}>{f.description} — {faultStatusLabels[f.status]} ({severityLabels[f.severity]})</li>)}</ul></div>}
      {(data.alerts.swapParts?.length ?? 0) > 0 && <p role="status" aria-label="Piezas de cambio pendientes" className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
        <strong>Pieza(s) de cambio pendiente(s):</strong> {data.alerts.swapParts!.map(s => `${swapKindLabels[s.kind]} para ${s.forModel}`).join(" · ")}. No impiden el paso 4; instálela(s) cuando llegue(n).</p>}
      {data.alerts.toolsInstalled > 0 && <p role="alert" className="rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-900">Hay {data.alerts.toolsInstalled} herramienta(s) de prueba instalada(s) en este equipo. Devuélvala(s) antes de cerrar.</p>}
      {msg && <p role={msg.tone === "error" ? "alert" : "status"} className={`rounded-lg px-3 py-2 text-sm ${msg.tone === "error" ? "bg-red-50 text-red-800" : "bg-emerald-50 text-emerald-800"}`}>{msg.text}</p>}

      {!final && <HardwareProfilePanel unitId={unitId} isAdmin={isAdmin} />}

      <div className={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">{final ? "Verificación final (con las piezas definitivas)" : "Diagnóstico técnico"}</h3>
          {d && <span className="text-xs text-muted">Responsable: {d.holder}{d.station ? ` · ${d.station}` : ""} · desde {new Date(d.started_at).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })}</span>}
        </div>
        {elsewhere && <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
          {final ? "Hay un diagnóstico inicial abierto: termínelo en el paso 2 antes de la verificación final." : "Hay una verificación final abierta: continúela en el paso 4 · Configuración final."}
          {goBtn(final ? "2" : "4", final ? "Ir al paso 2" : "Ir al paso 4")}</div>}
        {!open && <div className="mt-3 flex flex-wrap gap-2">
          {final ? <button className={primary} disabled={busy} onClick={() => void f2("diagnosis_start", { unitId, kind: "final_verification" }, "Verificación final iniciada.")}>Iniciar verificación final</button>
            : <button className={primary} disabled={busy} onClick={() => void f2("diagnosis_start", { unitId }, "Diagnóstico iniciado.")}>Iniciar diagnóstico</button>}
          {data.diagnosis && <span className="self-center text-sm text-muted">Último{data.diagnosis.kind === "final_verification" ? " (verificación final)" : ""}: {data.diagnosis.status === "approved" ? "aprobado" : data.diagnosis.status === "rejected" ? "pendiente de correctivo" : "cancelado"} · {powerLabels[data.diagnosis.power_result]}</span>}
        </div>}
        {!final && !open && data.diagnosis?.status === "approved" && data.diagnosis.kind !== "final_verification" && (() => {
          const pending = data.faults.filter(f => f.status !== "solved"); const swaps = data.alerts.swapParts?.length ?? 0;
          return <div className="mt-3 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900" role="status">
            <p className="font-medium">Diagnóstico aprobado. Siguiente paso:</p>
            {pending.length === 0 ? <p>No hay averías pendientes: pase directo al <strong>paso 4 · Configuración final</strong>.</p>
              : <p>Hay {pending.length} avería(s) pendiente(s). Si necesita arreglo, vaya al <strong>paso 3 · Reparación</strong>. Si solo falta un repuesto de quitar y poner (batería, pantalla, teclado), puede seguir configurando en el paso 4 mientras llega.</p>}
            {swaps > 0 && <p>{swaps} pieza(s) de cambio pendiente(s): no impiden el paso 4.</p>}
            <div className="mt-2 flex flex-wrap gap-2">{pending.length > 0 && goBtn("3", "Ir al paso 3 · Reparación")}{goBtn("4", "Ir al paso 4 · Configuración final")}</div></div>;
        })()}
        {d && !d.mine && <form className="mt-3 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); void f2("diagnosis_start", { unitId, takeover: true, reason: new FormData(e.currentTarget).get("reason") }, "Ahora usted lleva este diagnóstico."); }}>
          <p className="basis-full text-sm text-amber-900">Este diagnóstico lo lleva {d.holder}. Para continuarlo, tómelo indicando el motivo.</p>
          <input name="reason" required minLength={3} placeholder="Motivo (ej.: terminó turno)" className={field} /><button className={btn} disabled={busy}>Tomar diagnóstico</button>
        </form>}

        {d && d.mine && <div className="mt-3 space-y-4">
          <div>
            <p className="text-sm font-medium">¿Enciende con una configuración de prueba adecuada?</p>
            <div className="mt-1 flex flex-wrap gap-2" role="group" aria-label="Encendido">{(Object.keys(powerLabels) as PowerResult[]).map(p =>
              <button key={p} type="button" aria-pressed={d.power_result === p} className={`${btn} ${d.power_result === p ? "ring-2 ring-primary" : ""}`} disabled={busy}
                onClick={() => void f2("power", { diagnosisId: d.id, result: p })}>{powerLabels[p]}</button>)}</div>
            {["no", "no_boot", "intermittent"].includes(d.power_result) && <p className="mt-1 text-sm text-amber-900">Registre la avería abajo (con lo que comprobó). Si sabe repararlo, registre el correctivo y repita la prueba; si no, déjelo pendiente de correctivo.</p>}
          </div>

          <details className="rounded-lg border border-border p-3" open={openTemp.length > 0}>
            <summary className="cursor-pointer text-sm font-medium">Herramientas de prueba y piezas propias ({openTemp.length} fuera de lugar)</summary>
            <ul className="mt-2 space-y-2">{openTemp.map(c => <li key={c.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className={`rounded px-2 py-0.5 text-xs ${c.kind === "tool_installed" ? "bg-amber-100" : "bg-sky-100"}`}>{c.kind === "tool_installed" ? "Herramienta instalada" : `Pieza propia retirada · custodia: ${c.custody ?? "—"}`}</span>
              <span>{toolLabel({ code: c.code, kind: c.itemKind, attrs: c.attrs })}</span>
              {c.kind === "tool_installed" ? <>
                <button className={btn} disabled={busy} onClick={() => void f2("temp_close", { changeId: c.id, condition: "functional" }, "Herramienta devuelta.")}>Devolver</button>
                <button className={btn} disabled={busy} onClick={() => { const note = window.prompt("¿Qué falla tiene la herramienta?"); if (note) void f2("temp_close", { changeId: c.id, condition: "defective", note }, "Herramienta devuelta como defectuosa."); }}>Devolver como defectuosa</button>
              </> : <button className={btn} disabled={busy} onClick={() => void f2("temp_close", { changeId: c.id }, "Pieza reinstalada en su equipo.")}>Reinstalar en este equipo</button>}
            </li>)}</ul>
            <form className="mt-3 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); const id = String(new FormData(e.currentTarget).get("tool") ?? ""); if (id) void f2("tool_install", { diagnosisId: d.id, toolId: id }, "Herramienta instalada temporalmente."); }}>
              <select name="tool" aria-label="Herramienta de prueba" className={field} defaultValue=""><option value="">Elegir herramienta disponible…</option>{freeTools.map(t => <option key={t.id} value={t.id}>{toolLabel(t)}</option>)}</select>
              <button className={btn} disabled={busy || freeTools.length === 0}>Instalar herramienta</button>
              {tools.filter(t => t.inUse && t.inUse.unitId !== unitId).length > 0 && <span className="self-center text-xs text-muted">{tools.filter(t => t.inUse && t.inUse.unitId !== unitId).map(t => `${t.code} en ${t.inUse?.unitCode}`).join(" · ")}</span>}
            </form>
            <form className="mt-2 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void f2("own_remove", { diagnosisId: d.id, componentId: fd.get("part"), custodyLocationId: fd.get("custody") || undefined, note: fd.get("note") || undefined }, "Pieza retirada temporalmente (no es despiece)."); }}>
              <select name="part" required aria-label="Pieza propia a retirar temporalmente" className={field} defaultValue=""><option value="">Retirar temporalmente una pieza propia…</option>{removable.map(p => <option key={p.id} value={p.id}>{p.unit_code} · {p.asset_kind}</option>)}</select>
              <select name="custody" required aria-label="Dónde queda custodiada" className={field} defaultValue=""><option value="">¿Dónde queda guardada?</option>{places.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
              <input name="note" placeholder="Observación (opcional)" className={field} /><button className={btn} disabled={busy || removable.length === 0}>Retirar temporalmente</button>
            </form>
            <p className="mt-2 text-xs text-muted">Esto no cambia la configuración permanente, no transfiere costos y no borra datos del disco original.</p>
          </details>

          <div>
            <div className="flex flex-wrap items-center gap-3 text-sm" aria-label="Progreso del diagnóstico">
              <div className="h-2 w-40 overflow-hidden rounded bg-slate-200"><div className="h-full bg-primary" style={{ width: `${total ? Math.round((done / total) * 100) : 0}%` }} /></div>
              <span>{done}/{total} registradas</span><span className="text-emerald-700">{counts.passed} aprobadas</span><span className="text-red-700">{counts.failed} con falla</span>
              <span>{counts.pending} pendientes</span><span>{counts.not_applicable} no aplican</span>{counts.unable > 0 && <span>{counts.unable} sin comprobar</span>}
            </div>
            {d.missingRequired.length > 0 && <p className="mt-1 text-xs text-amber-900">Obligatorias pendientes: {d.missingRequired.map(c => data.tests.find(t => t.code === c)?.label ?? c).join(", ")}</p>}
          </div>
          {categories.map(([cat, tests]) => <fieldset key={cat} className="rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-semibold">{cat}</legend>
            <ul className="divide-y divide-border">{tests.map(t => { const r = current[t.code]; const res = (r?.result ?? "pending") as TestResult; return <li key={t.code} className="flex flex-wrap items-center gap-2 py-2">
              <span className="min-w-44 flex-1 text-sm">{t.label}{t.required && <span className="ml-1 text-xs text-red-700" title="Obligatoria">*</span>}
                {r && r.result !== "pending" && <span className={`ml-2 rounded px-1.5 py-0.5 text-xs ${resultTone[res]}`}>{resultLabels[res]}{r.measured_value != null ? ` · ${r.measured_value} ${r.measured_unit ?? ""}` : ""}{r.source !== "manual" ? " · importado" : ""}</span>}
                {res === "failed" && swapKindForTest(t.code) && (data.alerts.swapParts?.some(s => s.kind === swapKindForTest(t.code))
                  ? <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">{swapKindLabels[swapKindForTest(t.code)!]} marcada para cambiar</span>
                  : <button type="button" disabled={busy} className="ml-2 rounded border border-amber-400 bg-amber-50 px-1.5 py-0.5 text-xs text-amber-900" onClick={() => void markSwap(swapKindForTest(t.code)!)}>
                      Es solo cambiar la {swapKindLabels[swapKindForTest(t.code)!].toLowerCase()}: marcarla</button>)}</span>
              <div className="flex flex-wrap gap-1" role="group" aria-label={`Resultado de ${t.label}`}>
                {(["passed", "failed", "unable", "pending"] as TestResult[]).map(v => <button key={v} type="button" aria-pressed={res === v} disabled={busy}
                  className={`rounded px-2 py-1 text-xs ${res === v ? resultTone[v] : "border border-border bg-white"}`}
                  onClick={() => { void save(t.code, v); if (v === "failed") setFaultDraft({ test: t.code, category: cat, description: t.label }); }}>{resultLabels[v]}</button>)}
                <input aria-label={`Justificación de No aplica en ${t.label}`} placeholder="No aplica porque…" value={naNote[t.code] ?? ""} onChange={e => setNaNote({ ...naNote, [t.code]: e.target.value })} className="w-36 rounded border border-border px-2 py-1 text-xs" />
                <button type="button" disabled={busy || (naNote[t.code] ?? "").trim().length < 3} className={`rounded px-2 py-1 text-xs ${res === "not_applicable" ? resultTone.not_applicable : "border border-border bg-white"}`}
                  onClick={() => void save(t.code, "not_applicable", { note: naNote[t.code] })}>No aplica</button>
              </div>
              <details className="basis-full text-xs"><summary className="cursor-pointer text-muted">Valor medido, método u observación</summary>
                <form className="mt-1 flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void save(t.code, res === "pending" ? "passed" : res, { value: fd.get("value") || undefined, unit: t.value_unit ?? fd.get("unit") ?? undefined, method: fd.get("method") || undefined, note: fd.get("note") || r?.note || undefined }); }}>
                  <input name="value" inputMode="decimal" placeholder={`Valor${t.value_unit ? ` (${t.value_unit})` : ""}`} className="w-28 rounded border border-border px-2 py-1" />
                  {!t.value_unit && <input name="unit" placeholder="Unidad" className="w-20 rounded border border-border px-2 py-1" />}
                  <input name="method" placeholder="Método o programa" className="w-40 rounded border border-border px-2 py-1" />
                  <input name="note" placeholder="Observación" defaultValue={r?.note ?? ""} className="min-w-40 flex-1 rounded border border-border px-2 py-1" />
                  <button className={btn} disabled={busy}>Guardar detalle</button>
                </form><div className="mt-1"><EvidencePhotos unitId={unitId} context="diagnosis_test" refId={t.code} label="Foto de la prueba (opcional)" /></div></details>
            </li>; })}</ul></fieldset>)}

          <div className="flex flex-wrap gap-2 border-t border-border pt-3">
            <button className={primary} disabled={busy} onClick={() => void f2("diagnosis_close", { diagnosisId: d.id, outcome: "approved" }, d.kind === "final_verification" ? "Hardware verificado." : "Diagnóstico aprobado.")}>{final ? "Aprobar verificación final" : "Aprobar diagnóstico"}</button>
            <button className={btn} disabled={busy} onClick={() => { const note = window.prompt("Nota (opcional): por qué queda pendiente de correctivo") ?? undefined; void f2("diagnosis_close", { diagnosisId: d.id, outcome: "rejected", note }, "Queda pendiente de correctivo. Puede seguir con otro equipo."); }}>Dejar pendiente de correctivo</button>
            <button className={btn} disabled={busy} onClick={() => { const note = window.prompt("Motivo para cancelar este diagnóstico"); if (note) void f2("diagnosis_close", { diagnosisId: d.id, outcome: "cancelled", note }, "Diagnóstico cancelado."); }}>Cancelar diagnóstico</button>
          </div>
        </div>}
      </div>

      <SwapParts unitId={unitId} refresh={data} pending={data.alerts.swapParts ?? []} places={places} onChanged={() => { void load(); onChanged?.(); }} />

      <FaultsSection unitId={unitId} faults={data.faults} busy={busy} diagnosisId={d?.id} tests={data.tests} draft={faultDraft} clearDraft={() => setFaultDraft(null)}
        onCreate={p => f2("fault_create", { unitId, ...p }, "Avería registrada.")} onAction={(a, p, ok) => f2(a, p, ok)} />

      {cost && <div className={card}><h3 className="font-semibold">Costo actualizado {cost.provisional && <span className="ml-1 rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-900">provisional</span>}</h3>
        <dl className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-5">
          <div><dt className="text-muted">Histórico</dt><dd>{cop(cost.historic)}</dd></div><div><dt className="text-muted">− Transferido a piezas</dt><dd>{cop(cost.transferredOut)}</dd></div>
          <div><dt className="text-muted">+ Piezas instaladas</dt><dd>{cop(cost.installedParts)}</dd></div><div><dt className="text-muted">+ Gastos directos</dt><dd>{cop(cost.directCosts)}</dd></div>
          <div><dt className="text-muted">= Actualizado</dt><dd className="font-semibold">{cost.updated == null ? "pendiente" : cop(cost.updated)}</dd></div></dl>
        <p className="mt-1 text-xs text-muted">Las herramientas de prueba no suman costo. El envío y la comisión de Interrapidísimo son de la venta, no del equipo.</p></div>}

      {final && <FinishSection unitId={unitId} places={places} isAdmin={isAdmin} busy={busy} onFinish={p => run(planCommand, "fase2_finish", p, "Configuración final completada — listo para el paso 5.")} />}
    </section>
  );
}

function FaultsSection({ unitId, faults, busy, diagnosisId, tests, draft, clearDraft, onCreate, onAction }: {
  unitId: string; faults: Fault[]; busy: boolean; diagnosisId?: string; tests: Fase2Unit["tests"]; draft: { test?: string; category: string; description: string } | null; clearDraft: () => void;
  onCreate: (p: Record<string, unknown>) => Promise<unknown>; onAction: (action: string, p: Record<string, unknown>, ok: string) => Promise<unknown> }) {
  const open = faults.filter(f => f.status !== "solved"), solved = faults.filter(f => f.status === "solved");
  return <div className={card}>
    <h3 className="font-semibold">Averías ({open.length} activas)</h3>
    <form key={draft?.test ?? "new"} className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={async e => { e.preventDefault(); const fd = new FormData(e.currentTarget);
      const r = await onCreate({ diagnosisId, test: fd.get("test") || undefined, category: fd.get("category"), description: fd.get("description"), severity: fd.get("severity"), blocking: fd.get("blocking") === "on",
        possibleSolution: fd.get("solution") || undefined, partsNeeded: fd.get("parts") || undefined }); if (r) { (e.target as HTMLFormElement).reset(); clearDraft(); } }}>
      <input name="description" required minLength={3} defaultValue={draft ? `${draft.description}: ` : ""} aria-label="Descripción de la avería" placeholder="¿Qué falla? (no hace falta saber la causa)" className={`${field} sm:col-span-2`} />
      <input name="category" defaultValue={draft?.category ?? ""} aria-label="Categoría de la avería" placeholder="Categoría (ej.: Teclado)" className={field} />
      <select name="test" aria-label="Prueba relacionada" defaultValue={draft?.test ?? ""} className={field}><option value="">Prueba relacionada (opcional)</option>{tests.map(t => <option key={t.code} value={t.code}>{t.label}</option>)}</select>
      <select name="severity" aria-label="Gravedad" defaultValue="medium" className={field}>{(Object.keys(severityLabels) as Severity[]).map(s => <option key={s} value={s}>Gravedad {severityLabels[s].toLowerCase()}</option>)}</select>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="blocking" defaultChecked /> Impide continuar</label>
      <input name="solution" placeholder="Posible solución (si la conoce)" className={field} /><input name="parts" placeholder="Repuesto necesario (si se conoce)" className={field} />
      <button className={btn} disabled={busy}>Reportar avería</button>
    </form>
    <ul className="mt-3 space-y-3">{[...open, ...solved].map(f => <li key={f.id} className={`rounded-lg border p-3 text-sm ${f.status === "solved" ? "border-border opacity-70" : f.blocking ? "border-red-300" : "border-amber-300"}`}>
      <div className="flex flex-wrap items-center gap-2"><strong>{f.description}</strong><span className="rounded bg-surface px-2 py-0.5 text-xs">{faultStatusLabels[f.status]}</span>
        <span className="text-xs text-muted">{f.category} · {severityLabels[f.severity]}{f.blocking ? " · bloqueante" : ""}</span></div>
      <div className="mt-1"><EvidencePhotos unitId={unitId} context="fault" refId={f.id} label="Foto de la avería (opcional)" /></div>
      {(f.cause || f.possible_solution || f.parts_needed) && <p className="mt-1 text-xs text-muted">{[f.cause && `Causa: ${f.cause}`, f.possible_solution && `Posible solución: ${f.possible_solution}`, f.parts_needed && `Repuesto: ${f.parts_needed}`].filter(Boolean).join(" · ")}</p>}
      {f.status !== "solved" && f.status !== "verification_pending" && <details className="mt-2"><summary className="cursor-pointer text-sm font-medium">Sé solucionarla: registrar correctivo</summary>
        <form className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void onAction("fault_corrective", { faultId: f.id, version: f.row_version, cause: fd.get("cause") || undefined, procedure: fd.get("procedure"),
          minutes: fd.get("minutes") ? Number(fd.get("minutes")) : undefined, costCop: fd.get("cost") || undefined, components: fd.get("components") ? [String(fd.get("components"))] : undefined }, "Correctivo registrado. Ahora repita la prueba y verifíquelo."); }}>
          <input name="cause" placeholder="Causa identificada" className={field} /><input name="procedure" required minLength={3} placeholder="Procedimiento realizado" className={field} />
          <input name="components" placeholder="Piezas intervenidas (códigos)" className={field} /><input name="minutes" inputMode="numeric" placeholder="Minutos (opcional)" className={field} />
          <input name="cost" inputMode="numeric" placeholder="Gasto directo COP (vacío = sin gasto)" className={field} /><button className={btn} disabled={busy}>Registrar correctivo</button>
          <div className="sm:col-span-2"><EvidencePhotos unitId={unitId} context="corrective" refId={f.id} label="Foto del correctivo (opcional)" /></div>
          <p className="text-xs text-muted sm:col-span-2">Si usó un repuesto del inventario, instálelo en «Reparación» o en «Componentes» del Taller: así se descuenta y transfiere su costo una sola vez.</p>
        </form></details>}
      {f.status === "verification_pending" && <form className="mt-2 flex flex-wrap gap-2" onSubmit={e => e.preventDefault()}>
        <EvidencePhotos unitId={unitId} context="verification" refId={f.id} label="Foto de la verificación (opcional)" />
        <input id={`v-${f.id}`} placeholder="Resultado de la nueva prueba" className={`${field} min-w-60 flex-1`} />
        <button type="button" className={btn} disabled={busy} onClick={() => { const note = (document.getElementById(`v-${f.id}`) as HTMLInputElement).value; void onAction("fault_verify", { faultId: f.id, version: f.row_version, passed: true, note }, "Avería solucionada y verificada."); }}>Verificada: funciona</button>
        <button type="button" className={btn} disabled={busy} onClick={() => { const note = (document.getElementById(`v-${f.id}`) as HTMLInputElement).value; void onAction("fault_verify", { faultId: f.id, version: f.row_version, passed: false, note }, "Sigue fallando: vuelve a pendiente de correctivo."); }}>Sigue fallando</button>
      </form>}
      {f.status !== "solved" && <details className="mt-2"><summary className="cursor-pointer text-sm">No puedo solucionarla: dejar para el encargado</summary>
        <form className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void onAction("fault_escalate", { faultId: f.id, version: f.row_version, reason: fd.get("reason"), checks: fd.get("checks") || undefined,
          possibleSolution: fd.get("solution") || undefined, partsNeeded: fd.get("parts") || undefined }, "Queda pendiente para el encargado. Asigne su ubicación (Bodega o correctivos) y siga con otro equipo."); }}>
          <input name="reason" required minLength={3} placeholder="Motivo por el que no puede continuar" className={field} /><input name="checks" placeholder="Comprobaciones realizadas" className={field} />
          <input name="solution" placeholder="Posible solución" className={field} /><input name="parts" placeholder="Repuesto necesario" className={field} /><button className={btn} disabled={busy}>Solicitar revisión</button>
        </form></details>}
      {f.status === "solved" && <button className={`${btn} mt-2`} disabled={busy} onClick={() => { const reason = window.prompt("¿Por qué se reabre?"); if (reason) void onAction("fault_reopen", { faultId: f.id, version: f.row_version, reason }, "Avería reabierta."); }}>Reabrir</button>}
      <details className="mt-2 text-xs"><summary className="cursor-pointer text-muted">Historial ({f.events.length})</summary><ul className="mt-1 space-y-1">{f.events.map((e, i) =>
        <li key={i}>{new Date(e.at).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })} · {e.by}{e.station ? ` (${e.station})` : ""} · {e.action}{e.to ? ` → ${faultStatusLabels[e.to as keyof typeof faultStatusLabels] ?? e.to}` : ""}{e.note ? ` · ${e.note}` : ""}</li>)}</ul></details>
    </li>)}</ul>
  </div>;
}

function FinishSection({ unitId, places, isAdmin, busy, onFinish }: { unitId: string; places: Place[]; isAdmin: boolean; busy: boolean; onFinish: (p: Record<string, unknown>) => Promise<unknown> }) {
  const sorted = [...places].sort((a, b) => Number(!!b.purposes?.includes("ready_for_prep")) - Number(!!a.purposes?.includes("ready_for_prep")));
  return <form className={card} onSubmit={e => { e.preventDefault(); const fd = new FormData(e.currentTarget); void onFinish({ unitId, locationId: fd.get("location") || undefined, reason: fd.get("note") || undefined, authorizePending: fd.get("authorize") === "on" }); }}>
    <h3 className="font-semibold">Terminar configuración final</h3>
    <p className="mt-1 text-sm text-muted">Exige diagnóstico aprobado, herramientas devueltas, sin averías bloqueantes, RAM y almacenamiento definitivos instalados y verificados, y destino. Las piezas de cambio pendientes (batería, pantalla, teclado) no lo impiden: quedan como alerta hasta instalarlas. No publica ni deja el equipo a la venta.</p>
    <div className="mt-2 flex flex-wrap gap-2">
      <select name="location" required aria-label="Ubicación de destino" className={field} defaultValue=""><option value="">Ubicación de destino…</option>{sorted.map(p => <option key={p.id} value={p.id}>{p.label}{p.purposes?.includes("ready_for_prep") ? " · listos para alistamiento" : ""}</option>)}</select>
      <input name="note" placeholder="Nota (obligatoria si quedan averías no bloqueantes)" className={`${field} min-w-60 flex-1`} />
      {isAdmin && <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="authorize" /> Autorizo otros componentes pendientes (con la nota como motivo)</label>}
      <button className={primary} disabled={busy}>Terminar configuración final</button>
    </div>
  </form>;
}
