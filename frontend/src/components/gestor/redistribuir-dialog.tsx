"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Shuffle } from "lucide-react";

import { adminPost } from "@/lib/api";
import { plural } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";

interface Mudanca {
  id: string;
  dia: string;
  casa: string;
  de: string[];
  para: string[];
  hora_antes: string;
  hora_depois: string;
  estado_depois: string;
}
interface PorPessoa { id: string; nome: string; entra: number; sai: number; muda_hora: number }
interface Simulacao {
  token: string;
  desde: string;
  limite_ate: string;
  viagens_sem_cache?: number;
  resumo: {
    candidatas: number;
    mudam: number;
    mudam_de_pessoa: number;
    mudam_so_de_hora: number;
    ficam_sem_ninguem: number;
    pessoas_afetadas: number;
  };
  por_pessoa: PorPessoa[];
  mudancas: Mudanca[];
  mudancas_truncadas: boolean;
}

const fmtDia = (iso: string) => {
  const [a, m, d] = iso.split("-");
  return `${d}/${m}/${a}`;
};
const lista = (nomes: string[]) => (nomes.length ? nomes.join(" + ") : "ninguém");

/**
 * «Redistribuir limpezas futuras»: simula (nada é gravado), mostra quem muda e só aplica o MESMO plano
 * depois de o gestor confirmar. Se os dados mudaram entretanto, o servidor recusa (409) e pede nova simulação.
 */
export function RedistribuirDialog({
  open,
  onOpenChange,
  onFeito,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Depois de aplicar (para a lista recarregar); recebe a mensagem de sucesso. */
  onFeito: (mensagem: string) => void;
}) {
  const [ate, setAte] = useState("");
  const [limite, setLimite] = useState("");
  const [desde, setDesde] = useState("");
  const [sim, setSim] = useState<Simulacao | null>(null);
  const [aSimular, setASimular] = useState(false);
  const [aAplicar, setAAplicar] = useState(false);
  const [avisar, setAvisar] = useState(true);
  const [agrupar, setAgrupar] = useState<"pessoa" | "dia">("pessoa");
  const [erro, setErro] = useState<string | null>(null);
  const [desatualizado, setDesatualizado] = useState(false);

  const simular = useCallback(async (fim: string) => {
    setASimular(true);
    setErro(null);
    setDesatualizado(false);
    setSim(null);
    try {
      const r = await adminPost<Simulacao>("/api/gestor/tarefas/redistribuir/simular", fim ? { ate: fim } : {});
      setSim(r);
      setLimite(r.limite_ate);
      setDesde(r.desde);
      setAte((a) => a || r.limite_ate);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Não foi possível simular a redistribuição.");
    } finally {
      setASimular(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      setAvisar(true);
      setAgrupar("pessoa");
      setAte("");
      simular("");
    } else {
      setSim(null);
      setErro(null);
    }
  }, [open, simular]);

  async function aplicar() {
    if (!sim) return;
    setAAplicar(true);
    setErro(null);
    try {
      const r = await adminPost<{ mensagem: string }>("/api/gestor/tarefas/redistribuir/aplicar", { token: sim.token, avisar });
      onOpenChange(false);
      onFeito(r.mensagem);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Não foi possível aplicar a redistribuição.";
      setErro(msg);
      const codigo = (e as { codigo?: string } | null)?.codigo;
      if (codigo === "PLANO_DESATUALIZADO" || codigo === "SIMULACAO_EXPIRADA" || codigo === "PLANO_DEMASIADO_LONGO") {
        // A simulação já não vale (os dados mudaram, passou um dia ou não cabe): sai de cena, só se pode simular de novo.
        setSim(null);
        setDesatualizado(true);
      }
    } finally {
      setAAplicar(false);
    }
  }

  const porDia = useMemo(() => {
    const m = new Map<string, Mudanca[]>();
    for (const x of sim?.mudancas ?? []) m.set(x.dia, [...(m.get(x.dia) ?? []), x]);
    return [...m.entries()];
  }, [sim]);

  const ocupado = aSimular || aAplicar;
  const mudam = sim?.resumo.mudam ?? 0;

  const linha = (m: Mudanca, comDia = true) => {
    const pessoa = m.de.join() !== m.para.join();
    return (
      <li key={m.id} className="rounded-md border px-3 py-2 text-sm">
        <p className="font-medium">{m.casa}{comDia && <span className="font-normal text-muted-foreground"> · {fmtDia(m.dia)}</span>}</p>
        <p className="text-muted-foreground">
          {pessoa ? <>{lista(m.de)} <span aria-label="passa para">→</span> <span className="text-foreground">{lista(m.para)}</span></> : lista(m.para)}
          {" · "}
          {m.hora_antes !== m.hora_depois ? <>{m.hora_antes} <span aria-label="passa para">→</span> {m.hora_depois}</> : m.hora_depois}
        </p>
      </li>
    );
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !ocupado && onOpenChange(o)} ecraInteiroNoTelemovel>
      <DialogHeader>
        <div>
          <DialogTitle className="flex items-center gap-2">
            <Shuffle className="h-5 w-5 text-brand-text" aria-hidden="true" />
            Redistribuir limpezas futuras
          </DialogTitle>
          <DialogDescription>
            Refaz quem limpa e a que horas, de amanhã em diante. Não mexe em limpezas de hoje, em curso, concluídas, manutenções,
            nem nas que tu fixaste ou desatribuíste à mão. O dia nunca muda. Vai no máximo até 1 mês à frente.
          </DialogDescription>
        </div>
        <DialogClose onClick={() => !ocupado && onOpenChange(false)} />
      </DialogHeader>
      <DialogContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-2">
          <div className="space-y-1.5">
            <label htmlFor="redistribuir-ate" className="text-sm font-medium">
              Até
            </label>
            <Input id="redistribuir-ate" type="date" value={ate} min={desde || undefined} max={limite || undefined} onChange={(e) => setAte(e.target.value)} disabled={ocupado} className="w-44" />
          </div>
          <Button variant={desatualizado ? "default" : "outline"} onClick={() => simular(ate)} disabled={ocupado}>Simular de novo</Button>
        </div>

        {aSimular && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> A calcular a nova distribuição (nada é gravado)…
          </p>
        )}

        {erro && (
          <p role="alert" className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            {erro}
          </p>
        )}

        {sim && (
          <>
            <p role="status" className="rounded-md border bg-muted/40 p-3 text-sm">
              {mudam === 0 ? (
                <>Está tudo bem distribuído: nenhuma das {plural(sim.resumo.candidatas, "limpeza")} analisadas muda.</>
              ) : (
                <>
                  <strong>Mudam {plural(mudam, "limpeza")}</strong> (de {sim.resumo.candidatas}), {plural(sim.resumo.pessoas_afetadas, "pessoa afetada", "pessoas afetadas")}.
                  {" "}{sim.resumo.mudam_de_pessoa} mudam de pessoa, {sim.resumo.mudam_so_de_hora} só de hora.
                  {sim.resumo.ficam_sem_ninguem > 0 && (
                    <> <strong>{plural(sim.resumo.ficam_sem_ninguem, "limpeza fica", "limpezas ficam")} sem ninguém</strong> (sem pessoa disponível).</>
                  )}
                </>
              )}
            </p>

            {(sim.viagens_sem_cache ?? 0) > 0 && (
              <p className="text-xs text-muted-foreground">
                Tempos de viagem estimados em linha reta (sem consultar o Google Maps).
              </p>
            )}

            {mudam > 0 && (
              <>
                <div role="group" aria-label="Agrupar a lista" className="flex gap-2">
                  <Button size="sm" variant={agrupar === "pessoa" ? "default" : "outline"} aria-pressed={agrupar === "pessoa"} onClick={() => setAgrupar("pessoa")}>Por pessoa</Button>
                  <Button size="sm" variant={agrupar === "dia" ? "default" : "outline"} aria-pressed={agrupar === "dia"} onClick={() => setAgrupar("dia")}>Por dia</Button>
                </div>

                {agrupar === "pessoa" ? (
                  <ul className="space-y-1.5">
                    {sim.por_pessoa.map((p) => (
                      <li key={p.id} className="rounded-md border px-3 py-2 text-sm">
                        <span className="font-medium">{p.nome}</span>
                        <span className="text-muted-foreground">
                          : {[p.entra ? `recebe ${plural(p.entra, "limpeza")}` : "", p.sai ? `perde ${plural(p.sai, "limpeza")}` : "", p.muda_hora ? `${plural(p.muda_hora, "limpeza muda", "limpezas mudam")} de hora` : ""].filter(Boolean).join(", ")}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <div className="space-y-3">
                    {porDia.map(([dia, itens]) => (
                      <section key={dia} aria-label={fmtDia(dia)}>
                        <h3 className="mb-1.5 text-sm font-semibold">{fmtDia(dia)}</h3>
                        <ul className="space-y-1.5">{itens.map((x) => linha(x, false))}</ul>
                      </section>
                    ))}
                  </div>
                )}
                {agrupar === "pessoa" && (
                  <details className="text-sm">
                    <summary className="cursor-pointer font-medium">Ver as {plural(sim.mudancas.length, "mudança")} uma a uma</summary>
                    <ul className="mt-2 space-y-1.5">{sim.mudancas.map((x) => linha(x))}</ul>
                  </details>
                )}
                {sim.mudancas_truncadas && (
                  <p className="text-xs text-muted-foreground">A lista mostra só as primeiras 500; o resumo conta todas.</p>
                )}
              </>
            )}

            <label className="flex min-h-11 items-center gap-2 text-sm">
              <Checkbox checked={avisar} onCheckedChange={setAvisar} disabled={ocupado || mudam === 0} id="redistribuir-avisar" />
              Avisar as pessoas que mudam
            </label>
          </>
        )}
      </DialogContent>
      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)} disabled={ocupado}>Cancelar</Button>
        <Button onClick={aplicar} disabled={!sim || mudam === 0 || ocupado}>
          {aAplicar ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
          {aAplicar ? "A aplicar…" : "Aplicar"}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
