"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Shirt,
  Loader2,
  AlertCircle,
  Building2,
  Users,
  RefreshCw,
  CheckCircle2,
  Undo2,
  Pencil,
  Minus,
  Plus,
  Home,
  ShoppingBag,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { KitEtiquetas, KitFaixa } from "@/components/kit-roupa/kit-faixa";
import { adminGet, adminPatch } from "@/lib/api";
import { dataPorExtenso, extrairHoraISO, parsearDataSegura, plural, cn } from "@/lib/utils";
import {
  ajustarQuantidade,
  carrinhaDoDia,
  corpoCorrigir,
  corpoDesfazer,
  corpoEntregar,
  diaLisboa,
  nomeCurto,
  percentagemLevada,
  quantidadesIniciais,
  textoPecas,
  type CarrinhaDTO,
  type CorpoKit,
  type KitDTO,
} from "@/lib/kit-roupa";

/**
 * /fornecedor/tarefas — Portal da Lavandaria.
 *
 * Mostra as limpezas dos próximos 7 dias (dia de Lisboa) das propriedades atribuídas à lavandaria que levam
 * kit de roupa. Cada casa traz o kit calculado pelo servidor: a lavandaria entrega o kit inteiro num toque,
 * corrige as quantidades (+ e −) ou desfaz. O cartão «Carrinha» soma o que falta levar hoje e amanhã.
 * Quem escreve é o servidor (controlo por `rev`): em conflito (409) o ecrã recarrega.
 */
interface TarefaFornecedorDTO {
  _id: string;
  data: string;
  estado: string;
  tipo: string;
  hospedes?: number | null;
  roupa_entregue?: boolean;
  sacos_roupa_suja?: number;
  kit?: KitDTO | null;
  propriedade_id: { nome: string; morada?: string; capacidade_hospedes?: number | null; tipologia?: number | null } | null;
}

interface RespostaLista {
  tarefas: TarefaFornecedorDTO[];
  carrinha: { hoje: CarrinhaDTO; amanha: CarrinhaDTO } | null;
}

/** A limpeza já recolheu sacos de roupa suja (a lavandaria tem de os levar). */
const temSacos = (t: TarefaFornecedorDTO) => (t.sacos_roupa_suja ?? 0) > 0 && t.estado !== "cancelada";

export default function FornecedorTarefasPage() {
  const [tarefas, setTarefas] = useState<TarefaFornecedorDTO[]>([]);
  const [dias, setDias] = useState<{ hoje: string; amanha: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupadaId, setOcupadaId] = useState<string | null>(null);
  const [editarId, setEditarId] = useState<string | null>(null);
  const [quantidades, setQuantidades] = useState<Record<string, number>>({});
  const [diaCarrinha, setDiaCarrinha] = useState<"hoje" | "amanha">("hoje");

  const carregar = useCallback(async () => {
    setLoading(true);
    setErro(null);
    try {
      const data = await adminGet<RespostaLista>("/api/fornecedor/tarefas");
      setTarefas(data.tarefas ?? []);
      setDias(data.carrinha ? { hoje: data.carrinha.hoje.dia, amanha: data.carrinha.amanha.dia } : null);
      setEditarId(null);
    } catch (e) {
      setErro(e instanceof Error ? e.message : "Erro ao carregar tarefas.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    carregar();
  }, [carregar]);

  /** Envia a ação ao servidor e mostra o resultado real (kit devolvido); em conflito, recarrega. */
  async function agir(t: TarefaFornecedorDTO, corpo: CorpoKit) {
    setOcupadaId(t._id);
    setErro(null);
    try {
      const r = await adminPatch<{ tarefa: { roupa_entregue: boolean; kit: KitDTO | null } }>(`/api/fornecedor/tarefas/${t._id}/kit`, corpo);
      setTarefas((prev) => prev.map((x) => (x._id === t._id ? { ...x, roupa_entregue: r.tarefa.roupa_entregue, kit: r.tarefa.kit } : x)));
      setEditarId(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Erro ao atualizar a roupa.";
      setErro(msg);
      if (/atualiza a p[aá]gina/i.test(msg)) await carregar();
    } finally {
      setOcupadaId(null);
    }
  }

  function abrirCorrecao(t: TarefaFornecedorDTO) {
    if (!t.kit) return;
    setQuantidades(quantidadesIniciais(t.kit));
    setEditarId(t._id);
  }

  const grupos = useMemo(() => {
    const out: Array<{ chave: string; rotulo: string; tarefas: TarefaFornecedorDTO[] }> = [];
    for (const t of tarefas) {
      const d = parsearDataSegura(t.data);
      if (!d) continue;
      const chave = diaLisboa(t.data);
      let g = out.find((x) => x.chave === chave);
      if (!g) {
        g = { chave, rotulo: dataPorExtenso(d), tarefas: [] };
        out.push(g);
      }
      g.tarefas.push(t);
    }
    return out;
  }, [tarefas]);

  const casasComSacos = useMemo(() => {
    const nomes = new Set<string>();
    for (const t of tarefas) if (temSacos(t)) nomes.add(t.propriedade_id?.nome ?? "—");
    return [...nomes];
  }, [tarefas]);

  const carrinha = useMemo(() => (dias ? carrinhaDoDia(tarefas, dias[diaCarrinha]) : null), [tarefas, dias, diaCarrinha]);

  return (
    <div className="flex min-h-screen flex-col gap-6 p-4 sm:p-6 lg:p-8">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <Shirt className="h-6 w-6 shrink-0 text-brand-text" />
            Entregas de roupa limpa
          </h1>
          <p className="text-sm text-muted-foreground">Limpezas dos próximos 7 dias. Marca o kit entregue em cada casa ou corrige as quantidades.</p>
        </div>
        <Button variant="outline" size="icon" className="h-11 w-11 shrink-0" onClick={carregar} disabled={loading} aria-label="Atualizar">
          <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
        </Button>
      </div>

      {erro && (
        <Card className="border-destructive/50">
          <CardContent role="alert" className="flex items-center gap-2 p-4 text-sm text-destructive">
            <AlertCircle className="h-4 w-4 shrink-0" />
            {erro}
          </CardContent>
        </Card>
      )}

      {!loading && casasComSacos.length > 0 && (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-amber-600 bg-amber-50 px-4 py-3 text-sm dark:bg-amber-950/20">
          <Shirt className="mt-0.5 h-4 w-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
          <span>
            <strong>{plural(casasComSacos.length, "casa")} com sacos recolhidos:</strong> {casasComSacos.join(", ")}.
          </span>
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12" role="status" aria-label="A carregar">
          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
        </div>
      ) : tarefas.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
          <Shirt className="h-8 w-8 text-muted-foreground/50" />
          <p className="text-sm text-muted-foreground">Sem limpezas com kit nos próximos 7 dias.</p>
        </div>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)]">
          {carrinha && dias && (
            <CartaoCarrinha carrinha={carrinha} dia={diaCarrinha} onDia={setDiaCarrinha} />
          )}
          <div className="flex min-w-0 flex-col gap-6">
            {grupos.map((g) => (
              <section key={g.chave} aria-label={g.rotulo} className="space-y-3">
                <h2 className="text-sm font-bold text-brand-text first-letter:uppercase">
                  {g.rotulo}
                  <span className="ml-2 text-xs font-normal text-muted-foreground">{plural(g.tarefas.length, "limpeza")}</span>
                </h2>
                {g.tarefas.map((t) => (
                  <CartaoCasa
                    key={t._id}
                    t={t}
                    ocupada={ocupadaId === t._id}
                    editar={editarId === t._id}
                    quantidades={quantidades}
                    onQuantidade={(id, d, previsto) => setQuantidades((q) => ({ ...q, [id]: ajustarQuantidade(q[id] ?? 0, d, previsto) }))}
                    onAbrir={() => abrirCorrecao(t)}
                    onFechar={() => setEditarId(null)}
                    onAgir={(corpo) => agir(t, corpo)}
                  />
                ))}
              </section>
            ))}
          </div>
        </div>
      )}

      <p className="mt-auto text-xs text-muted-foreground">© {new Date().getFullYear()} All2gether — Portal da Lavandaria</p>
    </div>
  );
}

/** Cartão «Carrinha»: o que falta levar (total e por peça) hoje ou amanhã, com barra de progresso. */
function CartaoCarrinha({ carrinha, dia, onDia }: { carrinha: CarrinhaDTO; dia: "hoje" | "amanha"; onDia: (d: "hoje" | "amanha") => void }) {
  const pct = percentagemLevada(carrinha);
  return (
    <Card className="lg:sticky lg:top-4">
      <CardContent className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-base font-semibold">Carrinha de {dia === "hoje" ? "hoje" : "amanhã"}</h2>
          <div role="group" aria-label="Dia da carrinha" className="inline-flex rounded-md border border-ctl p-0.5">
            {(["hoje", "amanha"] as const).map((d) => (
              <button
                key={d}
                type="button"
                aria-pressed={dia === d}
                onClick={() => onDia(d)}
                className={cn(
                  "min-h-11 min-w-[44px] rounded px-3 text-sm font-medium",
                  dia === d ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"
                )}
              >
                {d === "hoje" ? "Hoje" : "Amanhã"}
              </button>
            ))}
          </div>
        </div>
        {carrinha.casas === 0 ? (
          <p className="text-sm text-muted-foreground">Sem entregas neste dia.</p>
        ) : (
          <>
            <p className="flex flex-wrap items-baseline gap-x-2">
              <b className="text-3xl font-bold leading-none">{carrinha.pecas_por_levar}</b>
              <span className="text-sm text-muted-foreground">
                {carrinha.pecas_por_levar === 1 ? "peça por levar" : "peças por levar"}, de {carrinha.pecas_previstas} ({carrinha.casas_entregues} de {carrinha.casas}{" "}
                {carrinha.casas === 1 ? "casa entregue" : "casas entregues"})
              </span>
            </p>
            <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label="Peças já levadas">
              <div className="h-full rounded-full bg-status-conc" style={{ width: `${pct}%` }} />
            </div>
            <ul className="flex flex-wrap gap-1.5">
              {carrinha.por_peca.map((p) => (
                <li key={p.peca_id} className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1.5 text-sm">
                  <b className="font-semibold">{p.por_levar}</b>
                  <span>{nomeCurto(p, p.por_levar)}</span>
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">Total das casas ainda por entregar. Atualiza quando marcas ou corriges.</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function CartaoCasa({
  t,
  ocupada,
  editar,
  quantidades,
  onQuantidade,
  onAbrir,
  onFechar,
  onAgir,
}: {
  t: TarefaFornecedorDTO;
  ocupada: boolean;
  editar: boolean;
  quantidades: Record<string, number>;
  onQuantidade: (pecaId: string, delta: number, previsto: number) => void;
  onAbrir: () => void;
  onFechar: () => void;
  onAgir: (corpo: CorpoKit) => void;
}) {
  const kit = t.kit;
  const nome = t.propriedade_id?.nome ?? "—";
  const hora = extrairHoraISO(t.data);
  const tipologia = t.propriedade_id?.tipologia;
  const hospedes = kit?.hospedes ?? t.hospedes ?? t.propriedade_id?.capacidade_hospedes ?? null;
  return (
    <Card className={cn(temSacos(t) && "border-amber-600 bg-amber-50 dark:bg-amber-950/20", t.estado === "cancelada" && "opacity-60")}>
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <h3 className="flex min-w-0 items-start gap-1.5 text-base font-semibold">
            <Building2 className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="break-words" title={nome}>{nome}</span>
          </h3>
          {hora !== "—" && <span className="shrink-0 text-base font-semibold tabular-nums">{hora}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1">
            <Home className="h-3.5 w-3.5" aria-hidden="true" />
            {typeof tipologia === "number" ? `T${tipologia}` : "Tipologia n/d"}
          </span>
          {hospedes != null && hospedes > 0 && (
            <span className="inline-flex items-center gap-1">
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              {plural(hospedes, "hóspede")}
            </span>
          )}
          {kit && <KitEtiquetas kit={kit} />}
          {t.sacos_roupa_suja && t.sacos_roupa_suja > 0 ? (
            <span className="inline-flex items-center gap-1 font-semibold text-amber-800 dark:text-amber-200">
              <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
              {plural(t.sacos_roupa_suja, "saco")} de roupa suja a levar
            </span>
          ) : null}
        </div>
        {kit?.nota && <p className="text-sm text-muted-foreground">Nota: {kit.nota}</p>}
        {kit && <KitFaixa kit={kit} />}
        {kit && !editar && <Acoes kit={kit} nome={nome} ocupada={ocupada} onAbrir={onAbrir} onAgir={onAgir} />}
        {kit && editar && kit.linhas && (
          <Corrigir kit={kit} quantidades={quantidades} ocupada={ocupada} onQuantidade={onQuantidade} onFechar={onFechar} onAgir={onAgir} />
        )}
      </CardContent>
    </Card>
  );
}

function Acoes({ kit, nome, ocupada, onAbrir, onAgir }: { kit: KitDTO; nome: string; ocupada: boolean; onAbrir: () => void; onAgir: (c: CorpoKit) => void }) {
  const icone = (c: React.ReactNode) => (ocupada ? <Loader2 className="h-4 w-4 animate-spin" /> : c);
  const desfazer = (
    <Button type="button" variant="outline" disabled={ocupada} onClick={() => onAgir(corpoDesfazer(kit))} aria-label={`Desfazer a entrega de roupa em ${nome}`} className="h-11 gap-1.5">
      {icone(<Undo2 className="h-4 w-4" />)}
      Desfazer
    </Button>
  );
  if (kit.legado) return <div className="grid grid-cols-1">{desfazer}</div>;
  const corrigir = (
    <Button type="button" variant="outline" disabled={ocupada} onClick={onAbrir} aria-label={`Corrigir as quantidades em ${nome}`} className="h-11 gap-1.5">
      <Pencil className="h-4 w-4" />
      Corrigir
    </Button>
  );
  if (kit.estado === "entregue") {
    return (
      <div className="grid grid-cols-2 gap-2">
        {corrigir}
        {desfazer}
      </div>
    );
  }
  return (
    <div className="grid grid-cols-2 gap-2">
      <Button type="button" disabled={ocupada} onClick={() => onAgir(corpoEntregar(kit))} aria-label={`Marcar o kit entregue em ${nome}`} className="h-auto min-h-11 gap-1.5 whitespace-normal py-2 leading-tight max-sm:h-auto">
        {icone(<CheckCircle2 className="h-4 w-4 shrink-0" />)}
        {kit.estado === "parcial" ? "Marcar entregue (kit completo)" : "Marcar entregue"}
      </Button>
      {corrigir}
    </div>
  );
}

/** Painel «Corrigir»: + e − por peça (previsto indicado) e «Confirmar x/y». */
function Corrigir({
  kit,
  quantidades,
  ocupada,
  onQuantidade,
  onFechar,
  onAgir,
}: {
  kit: KitDTO;
  quantidades: Record<string, number>;
  ocupada: boolean;
  onQuantidade: (pecaId: string, delta: number, previsto: number) => void;
  onFechar: () => void;
  onAgir: (c: CorpoKit) => void;
}) {
  const linhas = kit.linhas ?? [];
  const total = linhas.reduce((a, l) => a + (quantidades[l.peca_id] ?? 0), 0);
  return (
    <div role="group" aria-label="Corrigir quantidades entregues" className="space-y-2 rounded-md border border-ctl p-3">
      <p className="text-xs text-muted-foreground">Quantidades entregues (previsto indicado em cada peça)</p>
      {linhas.map((l) => {
        const q = quantidades[l.peca_id] ?? 0;
        return (
          <div key={l.peca_id} className="flex items-center justify-between gap-2">
            <div className="min-w-0 text-sm font-medium">
              <span className="break-words first-letter:uppercase">{l.nome}</span>
              <small className="block text-xs font-normal text-muted-foreground">previsto {l.previsto}</small>
            </div>
            <div className="inline-flex shrink-0 items-center rounded-md border border-ctl">
              <button type="button" className="flex h-11 w-11 items-center justify-center rounded-l-md hover:bg-muted disabled:opacity-40" onClick={() => onQuantidade(l.peca_id, -1, l.previsto)} disabled={ocupada || q <= 0} aria-label={`Menos ${l.nome.toLowerCase()}`}>
                <Minus className="h-4 w-4" />
              </button>
              <output className="min-w-8 text-center text-sm font-semibold tabular-nums" aria-live="polite">{q}</output>
              <button type="button" className="flex h-11 w-11 items-center justify-center rounded-r-md hover:bg-muted disabled:opacity-40" onClick={() => onQuantidade(l.peca_id, 1, l.previsto)} disabled={ocupada} aria-label={`Mais ${l.nome.toLowerCase()}`}>
                <Plus className="h-4 w-4" />
              </button>
            </div>
          </div>
        );
      })}
      <div className="grid grid-cols-2 gap-2 pt-1">
        <Button type="button" disabled={ocupada} onClick={() => onAgir(corpoCorrigir(kit, quantidades))} className="h-11 gap-1.5">
          {ocupada ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
          Confirmar {total}/{kit.total_previsto}
        </Button>
        <Button type="button" variant="outline" disabled={ocupada} onClick={onFechar} className="h-11">
          Cancelar
        </Button>
      </div>
      <p className="sr-only">{textoPecas(total)} entregues</p>
    </div>
  );
}
