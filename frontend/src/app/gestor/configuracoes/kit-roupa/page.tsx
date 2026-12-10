"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { SoAdministrador } from "@/components/gestor/so-administrador";
import { useEhAdmin } from "@/lib/use-eh-admin";
import Link from "next/link";
import { AlertCircle, CheckCircle2, ChevronLeft, Info, Loader2, Minus, Plus, Save, Shirt, Trash2, Undo2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { adminGet, adminPut } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  TIPOS_LIMPEZA_KIT,
  calcularPreVisualizacao,
  type PecaRegraDTO,
  type RegraKitDTO,
} from "@/lib/kit-roupa";

/**
 * /gestor/configuracoes/kit-roupa — regra geral do kit de roupa limpa (opção A do @Designer).
 * Peças por quarto, por hóspede e por casa; tipologia desconhecida; opções (tipos de limpeza com kit, avisos,
 * congelar depois da entrega); pré-visualização ao vivo. Guardar usa a `versao` (409 se outro gestor guardou).
 * Os IDs das peças são do servidor: as novas vão sem `id`.
 */

type Seccao = PecaRegraDTO["por"];
const SECCOES: Array<{ por: Seccao; titulo: string; ajuda: string }> = [
  { por: "quarto", titulo: "Por quarto", ajuda: "Conta-se por quarto da casa. Um T0 conta como 1 quarto." },
  { por: "hospede", titulo: "Por hóspede", ajuda: "Conta-se pelos hóspedes da limpeza (ou pela capacidade da casa, se faltar)." },
  { por: "casa", titulo: "Por casa", ajuda: "Uma vez por limpeza, seja qual for o tamanho." },
];
const EXEMPLOS: Array<{ rotulo: string; tipologia: number | null; hospedes: number }> = [
  { rotulo: "T0 · 2 hóspedes", tipologia: 0, hospedes: 2 },
  { rotulo: "T1 · 2 hóspedes", tipologia: 1, hospedes: 2 },
  { rotulo: "T2 · 4 hóspedes", tipologia: 2, hospedes: 4 },
  { rotulo: "T3 · 6 hóspedes", tipologia: 3, hospedes: 6 },
  { rotulo: "Tipologia desconhecida · 4 hóspedes", tipologia: null, hospedes: 4 },
];

export default function KitRoupaConfigPage() {
  const admin = useEhAdmin();
  const [regra, setRegra] = useState<RegraKitDTO | null>(null);
  const [original, setOriginal] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [aGuardar, setAGuardar] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setLoading(true);
    setErro(null);
    try {
      const r = await adminGet<{ regra: RegraKitDTO }>("/api/gestor/kit-roupa");
      setRegra(r.regra);
      setOriginal(JSON.stringify(r.regra));
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao carregar o kit de roupa.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  const alterado = regra !== null && JSON.stringify(regra) !== original;

  function mudar(patch: Partial<RegraKitDTO>) {
    setOk(null);
    setRegra((r) => (r ? { ...r, ...patch } : r));
  }
  function mudarPeca(i: number, patch: Partial<PecaRegraDTO>) {
    setOk(null);
    setRegra((r) => (r ? { ...r, pecas: r.pecas.map((p, k) => (k === i ? { ...p, ...patch } : p)) } : r));
  }
  function adicionar(por: Seccao) {
    setOk(null);
    setRegra((r) => (r ? { ...r, pecas: [...r.pecas, { nome: "Nova peça", nome_plural: "Novas peças", por, qtd: 1, composicao: "" }] } : r));
  }
  function remover(i: number) {
    setOk(null);
    setRegra((r) => (r && r.pecas.length > 1 ? { ...r, pecas: r.pecas.filter((_, k) => k !== i) } : r));
  }
  function alternarTipo(valor: string, ligado: boolean) {
    if (!regra) return;
    mudar({ tipos_limpeza: ligado ? [...regra.tipos_limpeza, valor] : regra.tipos_limpeza.filter((t) => t !== valor) });
  }

  async function guardar() {
    if (!regra) return;
    setAGuardar(true);
    setErro(null);
    setOk(null);
    try {
      const r = await adminPut<{ regra: RegraKitDTO }>("/api/gestor/kit-roupa", regra);
      setRegra(r.regra);
      setOriginal(JSON.stringify(r.regra));
      setOk("Regra guardada. O kit das limpezas por entregar foi recalculado; o que já foi entregue não mudou.");
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Erro ao guardar.";
      setErro(msg);
      if (/atualiza a p[aá]gina/i.test(msg)) await carregar();
    } finally {
      setAGuardar(false);
    }
  }

  const pre = useMemo(() => (regra ? EXEMPLOS.map((e) => ({ ...e, ...calcularPreVisualizacao(regra, e.tipologia, e.hospedes) })) : []), [regra]);

  // A regra geral do kit só a muda o administrador; o ajuste por casa e a correção por limpeza continuam com o gestor.
  if (admin === false) return <SoAdministrador titulo="Kit de roupa" />;

  if (loading) {
    return (
      <div className="flex items-center justify-center p-12" role="status" aria-label="A carregar">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }
  if (!regra) {
    return (
      <div className="p-4 sm:p-6 lg:p-8">
        <Card className="border-destructive/50">
          <CardContent role="alert" className="flex items-center gap-2 p-4 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {erro ?? "Não foi possível carregar."}
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 p-4 pb-28 sm:p-6 sm:pb-28 lg:p-8 lg:pb-28">
      <div>
        <Link href="/gestor/configuracoes" className="inline-flex min-h-11 items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ChevronLeft className="h-4 w-4" aria-hidden="true" /> Configurações
        </Link>
        <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
          <Shirt className="h-6 w-6 shrink-0 text-brand-text" />
          Kit de roupa
        </h1>
      </div>

      {erro && (
        <Card className="border-destructive/50">
          <CardContent role="alert" className="flex items-center gap-2 p-4 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {erro}
          </CardContent>
        </Card>
      )}
      {ok && (
        <Card className="border-status-conc/50">
          <CardContent role="status" className="flex items-center gap-2 p-4 text-sm text-status-conc">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            {ok}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Kit de roupa limpa</CardTitle>
          <p className="text-sm text-muted-foreground">
            Calcula o que a lavandaria entrega em cada limpeza. A equipa e a lavandaria veem o resultado; podes ajustá-lo casa a casa em Propriedades. Só aparece nas casas com lavandaria associada.
          </p>
        </CardHeader>
        <CardContent className="space-y-6">
          {SECCOES.map((s) => {
            const pecas = regra.pecas.map((p, i) => ({ p, i })).filter(({ p }) => p.por === s.por);
            return (
              <section key={s.por} aria-label={s.titulo} className="space-y-3">
                <div>
                  <h2 className="text-sm font-semibold text-brand-text">{s.titulo}</h2>
                  <p className="text-xs text-muted-foreground">{s.ajuda}</p>
                </div>
                {pecas.length === 0 && <p className="text-sm text-muted-foreground">Sem peças nesta secção.</p>}
                {pecas.map(({ p, i }) => (
                  <div key={p.id ?? `novo-${i}`} className="grid gap-2 border-b border-border pb-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-start">
                    <div className="space-y-2">
                      <div className="grid gap-2 sm:grid-cols-2">
                        <div>
                          <label className="text-xs font-medium text-muted-foreground" htmlFor={`nome-${i}`}>Nome (singular)</label>
                          <Input id={`nome-${i}`} value={p.nome} maxLength={40} onChange={(e) => mudarPeca(i, { nome: e.target.value })} />
                        </div>
                        <div>
                          <label className="text-xs font-medium text-muted-foreground" htmlFor={`plural-${i}`}>Plural</label>
                          <Input id={`plural-${i}`} value={p.nome_plural} maxLength={40} onChange={(e) => mudarPeca(i, { nome_plural: e.target.value })} />
                        </div>
                      </div>
                      {(s.por === "quarto" || p.composicao) && (
                        <div>
                          <label className="text-xs font-medium text-muted-foreground" htmlFor={`comp-${i}`}>Composição (só informativa)</label>
                          <Input id={`comp-${i}`} value={p.composicao ?? ""} maxLength={120} onChange={(e) => mudarPeca(i, { composicao: e.target.value })} placeholder="Ex.: lençol de baixo, capa de edredão e 2 fronhas" />
                        </div>
                      )}
                    </div>
                    <div role="group" aria-label={`Quantidade de ${p.nome}`} className="inline-flex items-center self-start rounded-md border border-ctl">
                      <button type="button" className="flex h-11 w-11 items-center justify-center rounded-l-md hover:bg-muted disabled:opacity-40" disabled={p.qtd <= 0} onClick={() => mudarPeca(i, { qtd: Math.max(0, p.qtd - 1) })} aria-label={`Menos ${p.nome}`}>
                        <Minus className="h-4 w-4" />
                      </button>
                      <output className="min-w-8 text-center text-sm font-semibold tabular-nums">{p.qtd}</output>
                      <button type="button" className="flex h-11 w-11 items-center justify-center rounded-r-md hover:bg-muted disabled:opacity-40" disabled={p.qtd >= 10} onClick={() => mudarPeca(i, { qtd: Math.min(10, p.qtd + 1) })} aria-label={`Mais ${p.nome}`}>
                        <Plus className="h-4 w-4" />
                      </button>
                    </div>
                    <Button type="button" variant="outline" size="icon" className="h-11 w-11 self-start text-destructive" disabled={regra.pecas.length <= 1} onClick={() => remover(i)} aria-label={`Remover ${p.nome}`}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
                <Button type="button" variant="outline" className="h-11 gap-1.5" disabled={regra.pecas.length >= 20} onClick={() => adicionar(s.por)}>
                  <Plus className="h-4 w-4" /> Adicionar peça
                </Button>
              </section>
            );
          })}

          <section aria-label="Quando a tipologia é desconhecida" className="space-y-2">
            <h2 className="text-sm font-semibold text-brand-text">Quando a tipologia é desconhecida</h2>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span>Estimar 1 quarto por cada</span>
              <div role="group" aria-label="Hóspedes por quarto" className="inline-flex items-center rounded-md border border-ctl">
                <button type="button" className="flex h-11 w-11 items-center justify-center rounded-l-md hover:bg-muted disabled:opacity-40" disabled={regra.hospedes_por_quarto <= 1} onClick={() => mudar({ hospedes_por_quarto: regra.hospedes_por_quarto - 1 })} aria-label="Menos hóspedes por quarto">
                  <Minus className="h-4 w-4" />
                </button>
                <output className="min-w-8 text-center font-semibold tabular-nums">{regra.hospedes_por_quarto}</output>
                <button type="button" className="flex h-11 w-11 items-center justify-center rounded-r-md hover:bg-muted disabled:opacity-40" disabled={regra.hospedes_por_quarto >= 6} onClick={() => mudar({ hospedes_por_quarto: regra.hospedes_por_quarto + 1 })} aria-label="Mais hóspedes por quarto">
                  <Plus className="h-4 w-4" />
                </button>
              </div>
              <span>hóspedes (arredondado para cima, mínimo 1). As casas estimadas aparecem com a etiqueta «estimado».</span>
            </div>
            <Opcao id="op-tip" ligado={regra.avisar_tipologia_em_falta} aoMudar={(v) => mudar({ avisar_tipologia_em_falta: v })} titulo="Avisar-me quando faltam a tipologia e os hóspedes" texto="Sem nenhum dos dois, o kit é 1 quarto e 2 hóspedes (estimado). Recebes um aviso no sino para preencher a tipologia da casa." />
          </section>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Quando se aplica</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <fieldset className="space-y-1">
            <legend className="text-sm font-semibold">Tipos de limpeza com kit</legend>
            <p className="text-xs text-muted-foreground">As limpezas dos outros tipos não aparecem na lavandaria nem entram nos totais.</p>
            <div className="flex flex-wrap gap-x-5">
              {TIPOS_LIMPEZA_KIT.map((t) => (
                <label key={t.valor} className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
                  <Checkbox checked={regra.tipos_limpeza.includes(t.valor)} onCheckedChange={(v) => alternarTipo(t.valor, v)} />
                  {t.rotulo}
                </label>
              ))}
            </div>
          </fieldset>
          <Opcao id="op-congelar" ligado={regra.congelar_apos_entrega} aoMudar={(v) => mudar({ congelar_apos_entrega: v })} titulo="Congelar o kit depois da entrega" texto="Depois de a lavandaria registar a entrega, o kit dessa limpeza não muda quando mudam a regra, o ajuste da casa ou os hóspedes. Desligado, o previsto acompanha as mudanças e mostra o que passou a faltar." />
          <Opcao id="op-hosp" ligado={regra.avisar_mais_hospedes} aoMudar={(v) => mudar({ avisar_mais_hospedes: v })} titulo="Avisar quando os hóspedes aumentam depois da entrega" texto="O gestor e a lavandaria recebem um aviso no sino. O kit já entregue não muda." />
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">Pré-visualização</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[480px] text-sm">
              <thead>
                <tr className="bg-muted/40 text-left text-xs uppercase text-muted-foreground">
                  <th className="px-3 py-2 font-medium">Casa</th>
                  {regra.pecas.map((p, i) => (
                    <th key={p.id ?? `n${i}`} className="px-3 py-2 text-right font-medium">{p.nome}</th>
                  ))}
                  <th className="px-3 py-2 text-right font-medium">Total</th>
                </tr>
              </thead>
              <tbody>
                {pre.map((e) => (
                  <tr key={e.rotulo} className="border-t border-border">
                    <td className="px-3 py-2">{e.rotulo}</td>
                    {e.quantidades.map((q, i) => (
                      <td key={i} className="px-3 py-2 text-right tabular-nums">{q}</td>
                    ))}
                    <td className="px-3 py-2 text-right font-bold tabular-nums">{e.quantidades.reduce((a, b) => a + b, 0)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="flex items-start gap-2 text-sm text-muted-foreground">
            <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            Ao guardar, o kit previsto das limpezas ainda não entregues é recalculado. O que já foi entregue não muda (com «Congelar» ligado). Casas com ajuste próprio mantêm o ajuste, somado à nova regra.
          </p>
        </CardContent>
      </Card>

      <div className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 p-3 backdrop-blur" data-aviso-evitar>
        <div className="mx-auto flex max-w-3xl justify-end gap-2">
          <Button type="button" variant="outline" className="h-11 gap-1.5" disabled={!alterado || aGuardar} onClick={() => { setRegra(JSON.parse(original)); setOk(null); }}>
            <Undo2 className="h-4 w-4" /> Repor
          </Button>
          <Button type="button" className="h-11 gap-1.5" disabled={!alterado || aGuardar} onClick={guardar}>
            {aGuardar ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            Guardar regra
          </Button>
        </div>
      </div>
    </div>
  );
}

function Opcao({ id, ligado, aoMudar, titulo, texto }: { id: string; ligado: boolean; aoMudar: (v: boolean) => void; titulo: string; texto: string }) {
  return (
    <label htmlFor={id} className={cn("flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-border p-3", ligado && "border-primary/40")}>
      <span className="mt-0.5">
        <Checkbox id={id} checked={ligado} onCheckedChange={aoMudar} />
      </span>
      <span className="text-sm">
        <b className="font-semibold">{titulo}</b>
        <span className="mt-0.5 block text-xs text-muted-foreground">{texto}</span>
      </span>
    </label>
  );
}
