"use client";

import { useEffect, useMemo, useState } from "react";
import { AlertCircle, Info, Loader2, Minus, Plus, Undo2 } from "lucide-react";

import { adminGet } from "@/lib/api";
import { cn } from "@/lib/utils";
import { calcularPreVisualizacao, textoPecas, type RegraKitDTO } from "@/lib/kit-roupa";

export interface KitCasaForm {
  kit_modo: "geral" | "ajustado";
  kit_deltas: Record<string, number>;
  kit_nota: string;
  /** O gestor mexeu no ajuste: só então ele vai no pedido (evita 400 por uma regra mudada entretanto). */
  kit_tocado: boolean;
}

const LIMITE = 20;

/** Corpo `kit_roupa_ajuste` para o PUT da propriedade (undefined = não mexer). */
export function ajusteParaPedido(f: KitCasaForm): { modo: "geral" | "ajustado"; deltas: Array<{ peca_id: string; delta: number }>; nota: string } | undefined {
  if (!f.kit_tocado) return undefined;
  return {
    modo: f.kit_modo,
    deltas: Object.entries(f.kit_deltas).filter(([, d]) => d !== 0).map(([peca_id, delta]) => ({ peca_id, delta })),
    nota: f.kit_nota.trim(),
  };
}

/** Separador Limpezas da propriedade: «Kit de roupa limpa» (regra geral ou ajuste desta casa). */
export function KitRoupaCasa({
  form,
  onChange,
  tipologia,
  capacidade,
  temLavandaria,
}: {
  form: KitCasaForm;
  onChange: (patch: Partial<KitCasaForm>) => void;
  tipologia: string;
  capacidade: string;
  temLavandaria: boolean;
}) {
  const [regra, setRegra] = useState<RegraKitDTO | null>(null);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let cancelado = false;
    adminGet<{ regra: RegraKitDTO }>("/api/gestor/kit-roupa")
      .then((r) => !cancelado && setRegra(r.regra))
      .catch((e) => !cancelado && setErro(e instanceof Error ? e.message : "Erro ao carregar a regra do kit."));
    return () => {
      cancelado = true;
    };
  }, []);

  // Deltas de peças que já não existem na regra: limpam-se (sem marcar como mexido).
  useEffect(() => {
    if (!regra) return;
    const ids = new Set(regra.pecas.map((p) => p.id));
    const orfaos = Object.keys(form.kit_deltas).filter((k) => !ids.has(k));
    if (orfaos.length > 0) onChange({ kit_deltas: Object.fromEntries(Object.entries(form.kit_deltas).filter(([k]) => ids.has(k))) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [regra]);

  const tip = tipologia === "" ? null : Number(tipologia);
  const hosp = capacidade.trim() === "" ? null : Number(capacidade);
  const base = useMemo(() => (regra ? calcularPreVisualizacao(regra, tip, hosp) : null), [regra, tip, hosp]);
  const ajustado = form.kit_modo === "ajustado";
  const final = useMemo(() => (regra ? calcularPreVisualizacao(regra, tip, hosp, ajustado ? form.kit_deltas : {}) : null), [regra, tip, hosp, ajustado, form.kit_deltas]);

  function mexer(id: string, d: number) {
    const atual = form.kit_deltas[id] ?? 0;
    onChange({ kit_deltas: { ...form.kit_deltas, [id]: Math.max(-LIMITE, Math.min(LIMITE, atual + d)) }, kit_tocado: true });
  }

  return (
    <section aria-label="Kit de roupa limpa" className="space-y-3 rounded-md border p-3">
      <h3 className="text-sm font-semibold">Kit de roupa limpa</h3>
      {!temLavandaria && (
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          O kit só aparece nas casas com lavandaria associada (separador Essencial).
        </p>
      )}
      {tip === null && (
        <p role="status" className="flex items-start gap-2 rounded-md bg-status-porat-bg px-3 py-2 text-sm text-status-porat">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>
            <b>Tipologia desconhecida.</b>{" "}
            {base && regra ? `A regra estima ${base.quartos} ${base.quartos === 1 ? "quarto" : "quartos"} a partir de ${base.hospedes} hóspedes (1 por ${regra.hospedes_por_quarto}).` : ""} Preenche a tipologia em Operação ou ajusta aqui.
          </span>
        </p>
      )}
      {erro && <p role="alert" className="text-sm text-destructive">{erro}</p>}
      {!regra && !erro && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
          <Loader2 className="h-4 w-4 animate-spin" /> A carregar a regra…
        </p>
      )}
      {regra && base && final && (
        <>
          {(["geral", "ajustado"] as const).map((m) => (
            <label key={m} className={cn("flex min-h-11 cursor-pointer items-start gap-3 rounded-md border p-3 text-sm", form.kit_modo === m && "border-primary/50 bg-primary/5")}>
              <input type="radio" name="kit-modo" className="mt-1 h-4 w-4" checked={form.kit_modo === m} onChange={() => onChange({ kit_modo: m, kit_tocado: true })} />
              <span>
                <b className="font-semibold">{m === "geral" ? "Usar a regra geral" : "Ajustar para esta casa"}</b>
                <span className="mt-0.5 block text-xs text-muted-foreground">
                  {m === "geral" ? `Calculada pelas Configurações: ${base.quartos} ${base.quartos === 1 ? "quarto" : "quartos"}, ${base.hospedes} hóspedes${base.estimado ? " (estimado)" : ""}.` : "Soma ou tira peças à regra geral (sofá-cama, 2 camas num quarto, tapete extra)."}
                </span>
              </span>
            </label>
          ))}
          {ajustado ? (
            <>
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full sm:min-w-[360px] text-sm">
                  <thead>
                    <tr className="bg-muted/40 text-left text-xs uppercase text-muted-foreground">
                      <th className="px-3 py-2 font-medium">Peça</th>
                      <th className="px-3 py-2 text-right font-medium">Regra geral</th>
                      <th className="px-3 py-2 text-center font-medium">Ajuste</th>
                      <th className="hidden px-3 py-2 text-right font-medium sm:table-cell">Fica</th>
                    </tr>
                  </thead>
                  <tbody>
                    {regra.pecas.map((p, i) => {
                      const d = p.id ? form.kit_deltas[p.id] ?? 0 : 0;
                      return (
                        <tr key={p.id} className="border-t">
                          <td className="px-3 py-1.5 break-words">{p.nome}<span className="block text-xs text-muted-foreground sm:hidden">Fica {final.quantidades[i]}</span></td>
                          <td className="px-3 py-1.5 text-right tabular-nums">{base.quantidades[i]}</td>
                          <td className="px-3 py-1.5">
                            <div role="group" aria-label={`Ajuste de ${p.nome}`} className="mx-auto inline-flex items-center rounded-md border border-ctl">
                              <button type="button" className="flex h-11 w-11 items-center justify-center rounded-l-md hover:bg-muted" onClick={() => p.id && mexer(p.id, -1)} aria-label={`Tirar ${p.nome}`}>
                                <Minus className="h-4 w-4" />
                              </button>
                              <output className="min-w-9 text-center font-semibold tabular-nums">{d > 0 ? `+${d}` : d}</output>
                              <button type="button" className="flex h-11 w-11 items-center justify-center rounded-r-md hover:bg-muted" onClick={() => p.id && mexer(p.id, 1)} aria-label={`Juntar ${p.nome}`}>
                                <Plus className="h-4 w-4" />
                              </button>
                            </div>
                          </td>
                          <td className={cn("hidden px-3 py-1.5 text-right font-bold tabular-nums sm:table-cell", d > 0 && "text-status-conc", d < 0 && "text-status-naoat")}>{final.quantidades[i]}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr className="border-t bg-muted/30 font-semibold">
                      <td className="px-3 py-2">Total<span className="block text-xs font-normal text-muted-foreground sm:hidden">Fica {final.quantidades.reduce((a, b) => a + b, 0)}</span></td>
                      <td className="px-3 py-2 text-right tabular-nums">{base.quantidades.reduce((a, b) => a + b, 0)}</td>
                      <td />
                      <td className="hidden px-3 py-2 text-right tabular-nums sm:table-cell">{final.quantidades.reduce((a, b) => a + b, 0)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
              <div className="space-y-1">
                <label htmlFor="kit-nota" className="text-xs font-medium text-muted-foreground">Nota para a lavandaria e para a equipa (opcional)</label>
                <input id="kit-nota" maxLength={300} value={form.kit_nota} onChange={(e) => onChange({ kit_nota: e.target.value, kit_tocado: true })} placeholder="Ex.: sofá-cama na sala" className="flex h-11 w-full rounded-md border border-input bg-background px-3 text-sm md:h-9" />
                <p className="text-xs text-muted-foreground">Não escrevas dados pessoais: a lavandaria e a equipa leem esta nota.</p>
              </div>
              <button type="button" className="inline-flex min-h-11 items-center gap-1.5 rounded-md border px-3 text-sm font-medium" onClick={() => onChange({ kit_modo: "geral", kit_deltas: {}, kit_nota: "", kit_tocado: true })}>
                <Undo2 className="h-4 w-4" aria-hidden="true" /> Repor regra geral
              </button>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">Kit previsto: {textoPecas(base.quantidades.reduce((a, b) => a + b, 0))}.</p>
          )}
        </>
      )}
    </section>
  );
}
