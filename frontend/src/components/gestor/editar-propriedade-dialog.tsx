"use client";

import { KitRoupaCasa } from "@/components/gestor/kit-roupa-casa";
import { useEffect, useRef, useState } from "react";
import { AlertCircle, Check, ChevronRight, Loader2, Lock, MapPin, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { MoradaComSugestoes } from "@/components/gestor/morada-com-sugestoes";
import { MapaPino } from "@/components/gestor/mapa-pino";
import { googleMapsDisponivel } from "@/lib/google-maps";
import { formatarCoordenadas, lerCoordenadas, type EscolhaMorada } from "@/lib/sugestoes-morada";

/** Valores do formulário «Editar propriedade» (tudo em texto, como nos inputs). */
export interface EditarPropriedadeForm {
  nome: string;
  smoobu_id: string;
  morada: string;
  tempo_limpeza_minutos: string;
  checklist: string;
  tipos: Record<string, { tempo: string; checklist: string }>;
  modelo_checklist_id: string;
  observacoes: string;
  /** Coordenadas ou link do Google Maps colados pelo gestor (localização à mão). */
  coordenadas_manuais: string;
  /** Sugestão do Google escolhida ao escrever a morada (null = nenhuma / descartada). */
  escolha: EscolhaMorada | null;
  parceiro_id: string;
  fornecedor_id: string;
  equipa_preferencial: string[];
  staff_necessario: string;
  /** Tipologia: "" = desconhecida, "0" = T0, "2" = T2... */
  tipologia: string;
  cliente_particular: boolean;
  capacidade_hospedes: string;
  /** Dias fixos de limpeza (0 = domingo ... 6 = sábado). */
  dias_fixos_limpeza: number[];
  // Kit de roupa limpa: ajuste desta casa (ver kit-roupa-casa.tsx).
  kit_modo: "geral" | "ajustado";
  kit_deltas: Record<string, number>;
  kit_nota: string;
  kit_tocado: boolean;
}

interface Opcao { _id: string; nome: string; ativo?: boolean }

/** Só as opções ativas; a já associada mantém-se visível (marcada «(inativo)») para não a perder ao editar. */
function opcoesAtivas(lista: Opcao[], atual: string) {
  return lista.filter((o) => o.ativo !== false || o._id === atual);
}

const DIAS = [
  { dia: 1, label: "Seg" },
  { dia: 2, label: "Ter" },
  { dia: 3, label: "Qua" },
  { dia: 4, label: "Qui" },
  { dia: 5, label: "Sex" },
  { dia: 6, label: "Sáb" },
  { dia: 0, label: "Dom" },
];

const CAMPO = "flex h-11 md:h-9 w-full rounded-md border border-input bg-background px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const AREA = "flex w-full rounded-md border border-input bg-background px-3 py-2 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
/** Campo de texto de 1 linha que cresce até mostrar tudo (mín. 2 linhas): nomes e moradas compridos não ficam cortados. */
function CampoAuto({ className, onChange, value, ...rest }: React.TextareaHTMLAttributes<HTMLTextAreaElement> & { value: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [value]);
  return (
    <textarea
      ref={ref}
      rows={2}
      value={value}
      className={cn(AREA, "resize-none overflow-hidden break-words", className)}
      onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
      onChange={(e) => { e.target.value = e.target.value.replace(/\s*\n+\s*/g, " "); onChange?.(e); }}
      {...rest}
    />
  );
}

const SEPARADOR =
  "relative -mb-px rounded-none border-b-2 border-transparent bg-transparent px-3 py-2 text-sm font-medium text-muted-foreground shadow-none data-[state=active]:border-primary data-[state=active]:bg-transparent data-[state=active]:text-brand-text data-[state=active]:shadow-none";

/** Opções de tipologia (valor = nº de quartos). */
export const TIPOLOGIAS = [
  { v: "", label: "—" },
  ...[0, 1, 2, 3, 4, 5].map((n) => ({ v: String(n), label: `T${n}` })),
  { v: "6", label: "T6 ou mais" },
];

/** Pessoas por defeito: cliente particular ou T2 ou maior = 2; senão 1. */
export function pessoasPorDefeito(tipologia: string, particular: boolean): number {
  return particular || (tipologia !== "" && Number(tipologia) >= 2) ? 2 : 1;
}

/**
 * Muda tipologia/particular e, se as pessoas estavam no valor da regra antiga
 * (não foram postas à mão), acompanha a regra nova.
 */
export function comRegraPessoas<F extends { tipologia: string; cliente_particular: boolean; staff_necessario: string }>(
  f: F,
  patch: Partial<Pick<F, "tipologia" | "cliente_particular">>
): F {
  const novo = { ...f, ...patch };
  const antes = pessoasPorDefeito(f.tipologia, f.cliente_particular);
  if ((Number(f.staff_necessario) || 1) === antes) {
    novo.staff_necessario = String(pessoasPorDefeito(novo.tipologia, novo.cliente_particular));
  }
  return novo;
}

const itens = (s: string) => s.split("\n").map((x) => x.trim()).filter(Boolean).length;

/**
 * «Editar propriedade» (opção A): separadores Essencial / Operação / Limpezas, ID Smoobu como chip só de
 * leitura, morada com estado «Localizada», morada estruturada e notas internas recolhidas, tempo base,
 * pessoas e capacidade na mesma linha, equipa preferencial em chips («exclusiva»), dias fixos de limpeza
 * (também ao editar) e tabela de tipos com tempo e checklist que herdam da casa. Ecrã inteiro no telemóvel.
 * Nada é guardado antes de «Guardar alterações».
 */
export function EditarPropriedadeDialog({
  aberto,
  nomeAtual,
  ativa,
  localizada,
  form,
  setForm,
  parceiros,
  fornecedores,
  staff,
  modelos,
  modelosA,
  onModeloChange,
  tiposConfig,
  moradaAviso,
  moradaMudou,
  erroMorada,
  onLocalizarDeNovo,
  onVerPino,
  onMoradaMudou,
  erro,
  a,
  onSubmit,
  onClose,
}: {
  aberto: boolean;
  nomeAtual: string;
  ativa: boolean;
  /** Localização guardada (coordenadas, morada encontrada, precisão) ou null. */
  localizada: { lat: number; lng: number; moradaEncontrada?: string | null; aproximada?: boolean; manual?: boolean } | null;
  form: EditarPropriedadeForm;
  setForm: (fn: (f: EditarPropriedadeForm) => EditarPropriedadeForm) => void;
  parceiros: Opcao[];
  fornecedores: Opcao[];
  staff: { _id: string; nome: string; exclusivo_preferenciais?: boolean }[];
  modelos: Opcao[];
  modelosA: boolean;
  onModeloChange: (id: string) => void;
  tiposConfig: readonly { id: string; rotulo: string }[];
  moradaAviso: string | null;
  /** A morada foi alterada: ao guardar o servidor vai localizá-la no mapa (pode demorar uns segundos). */
  moradaMudou: boolean;
  onMoradaMudou: () => void;
  /** Erro do servidor sobre a morada (mostrado junto ao campo). */
  erroMorada: string | null;
  /** «Tentar localizar de novo»: grava e força nova tentativa (ignora a janela de 24 h). */
  onLocalizarDeNovo: () => void;
  /** Morada que existe no pino colado (reverse geocoding no servidor). */
  onVerPino: (texto: string) => Promise<{ morada: string | null; erro?: string }>;
  erro: string | null;
  a: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}) {
  const [separador, setSeparador] = useState("essencial");
  const [notasAbertas, setNotasAbertas] = useState(false);
  const [editarTipo, setEditarTipo] = useState<string | null>(null);
  const erroRef = useRef<HTMLParagraphElement>(null);
  const erroMoradaRef = useRef<HTMLParagraphElement>(null);
  const avisoMoradaRef = useRef<HTMLParagraphElement>(null);
  const [manualAberto, setManualAberto] = useState(false);
  // Morada sugerida para o pino colado («Usar esta morada»).
  const [pino, setPino] = useState<{ texto: string; a: boolean; morada: string | null; erro?: string } | null>(null);
  const [mapaAberto, setMapaAberto] = useState(false);
  const verPino = async (textoDado?: string) => {
    const texto = (textoDado ?? form.coordenadas_manuais).trim();
    if (!texto || pino?.texto === texto) return;
    setPino({ texto, a: true, morada: null });
    const r = await onVerPino(texto);
    setPino({ texto, a: false, morada: r.morada, erro: r.erro });
  };
  useEffect(() => { if (!aberto) { setManualAberto(false); setPino(null); setMapaAberto(false); } }, [aberto]);

  // Centro do mapa: pino colado/ajustado, depois a sugestão escolhida, depois o que está gravado.
  // Posição do pino escolhida/colada e ainda por guardar: substitui o estado «Localizada» antigo.
  const posicaoPendente = lerCoordenadas(form.coordenadas_manuais);
  const centroMapa = posicaoPendente ?? (form.escolha ? { lat: form.escolha.lat, lng: form.escolha.lng } : localizada ? { lat: localizada.lat, lng: localizada.lng } : null);
  useEffect(() => { if (erroMorada) setManualAberto(true); }, [erroMorada]);

  // O aviso âmbar (morada não localizada) é anunciado e recebe o foco ao aparecer.
  useEffect(() => {
    if (!aberto || !moradaAviso) return;
    setSeparador("essencial");
    const t = setTimeout(() => {
      avisoMoradaRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      avisoMoradaRef.current?.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [aberto, moradaAviso]);

  // Erros fora de vista (ecrã pequeno): levar o alerta à vista e dar-lhe o foco.
  useEffect(() => {
    if (!aberto || !erroMorada) return;
    setSeparador("essencial");
    const t = setTimeout(() => {
      erroMoradaRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      erroMoradaRef.current?.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [aberto, erroMorada]);
  useEffect(() => {
    if (!aberto || !erro) return;
    const t = setTimeout(() => {
      erroRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      erroRef.current?.focus();
    }, 0);
    return () => clearTimeout(t);
  }, [aberto, erro]);

  const linhasTipo = [{ id: "normal", rotulo: "Normal" }, ...tiposConfig];
  const upd = (patch: Partial<EditarPropriedadeForm>) => setForm((f) => ({ ...f, ...patch }));

  return (
    <Dialog open={aberto} onOpenChange={(o) => !o && onClose()} ecraInteiroNoTelemovel>
      <form onSubmit={onSubmit} className="flex max-h-full flex-1 flex-col">
        <div className="flex flex-col gap-1.5 px-5 pb-0 pt-4 pr-16">
          <DialogTitle className="line-clamp-2 break-words">{form.nome || nomeAtual}</DialogTitle>
          <div className="flex flex-wrap items-center gap-2">
            {form.smoobu_id && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-muted-foreground" title="O ID do Smoobu não é editável">
                <Lock className="h-3 w-3" aria-hidden="true" />
                Smoobu {form.smoobu_id}
              </span>
            )}
            <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold", ativa ? "bg-status-conc-bg text-status-conc" : "bg-status-canc-bg text-status-canc")}>
              {ativa ? "Ativa" : "Inativa"}
            </span>
          </div>
          <DialogClose onClick={onClose} />
        </div>

        <Tabs value={separador} onValueChange={setSeparador} className="flex min-h-0 flex-1 flex-col">
          <TabsList className="h-auto w-full justify-start gap-1 rounded-none border-b bg-transparent px-4 pt-2">
            <TabsTrigger value="essencial" className={SEPARADOR}>Essencial</TabsTrigger>
            <TabsTrigger value="operacao" className={SEPARADOR}>Operação</TabsTrigger>
            <TabsTrigger value="limpezas" className={SEPARADOR}>Limpezas</TabsTrigger>
          </TabsList>

          <DialogContent className="min-h-0 flex-1 overflow-y-auto">
            {/* ── Essencial ── */}
            <TabsContent value="essencial" className="mt-0 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="edit-nome" className="text-xs font-medium text-muted-foreground">Nome da propriedade</label>
                <CampoAuto id="edit-nome" value={form.nome} onChange={(e) => upd({ nome: e.target.value })} required />
              </div>
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <label htmlFor="edit-morada" className="text-xs font-medium text-muted-foreground">Morada</label>
                  {localizada && !moradaAviso && !moradaMudou && !posicaoPendente && (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-status-conc">
                      <Check className="h-3 w-3" aria-hidden="true" />
                      Localizada
                    </span>
                  )}
                </div>
                <div className="relative">
                  <MapPin className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                  <MoradaComSugestoes
                    id="edit-morada"
                    Campo={CampoAuto}
                    bloquearEnter
                    className="pl-9"
                    value={form.morada}
                    onChange={(texto) => {
                      upd({ morada: texto });
                      onMoradaMudou();
                    }}
                    onEscolher={(escolha) => upd({ escolha })}
                    required
                  />
                </div>
                {moradaAviso && (
                  <p ref={avisoMoradaRef} tabIndex={-1} role="alert" className="flex items-start gap-1.5 text-sm text-status-porat outline-none">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{moradaAviso}</span>
                  </p>
                )}
                {erroMorada && (
                  <p ref={erroMoradaRef} tabIndex={-1} role="alert" className="flex items-start gap-1.5 text-sm text-destructive outline-none">
                    <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{erroMorada}</span>
                  </p>
                )}
                {posicaoPendente && (
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted-foreground" role="status">
                    <span className="min-w-0 break-words">
                      Nova posição do pino: {posicaoPendente.lat.toFixed(5)}, {posicaoPendente.lng.toFixed(5)} <span className="font-medium text-status-porat">(por guardar)</span>
                    </span>
                    <a
                      href={`https://www.google.com/maps/search/?api=1&query=${posicaoPendente.lat},${posicaoPendente.lng}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center font-medium text-brand-text hover:underline sm:min-h-9"
                    >
                      Ver no mapa
                    </a>
                  </p>
                )}
                {localizada && !moradaAviso && !moradaMudou && !posicaoPendente && (
                  <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm text-muted-foreground">
                    <span className="min-w-0 break-words">
                      {localizada.manual
                        ? "Localização indicada à mão"
                        : <>Localizada como: {localizada.moradaEncontrada || `${localizada.lat.toFixed(4)}, ${localizada.lng.toFixed(4)}`}</>}
                      {localizada.aproximada && <span className="font-medium text-status-porat"> (aproximada: só encontrámos a rua ou o código postal; confirma em Ver no mapa)</span>}
                    </span>
                    <a
                      href={`https://www.google.com/maps/search/?api=1&query=${localizada.lat},${localizada.lng}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex min-h-11 items-center font-medium text-brand-text hover:underline sm:min-h-9"
                    >
                      Ver no mapa
                    </a>
                  </p>
                )}
                {/* Ajustar o pino no mapa (só com chave de browser do Google). */}
                {googleMapsDisponivel() && centroMapa && !mapaAberto && (
                  <button
                    type="button"
                    onClick={() => setMapaAberto(true)}
                    className="inline-flex min-h-11 items-center text-sm font-medium text-brand-text hover:underline sm:min-h-9"
                  >
                    Ajustar o pino
                  </button>
                )}
                {googleMapsDisponivel() && !centroMapa && !mapaAberto && (
                  <button
                    type="button"
                    onClick={() => setMapaAberto(true)}
                    className="inline-flex min-h-11 items-center text-sm font-medium text-brand-text hover:underline sm:min-h-9"
                  >
                    Marcar no mapa
                  </button>
                )}
                {mapaAberto && (
                  <MapaPino
                    centro={centroMapa}
                    onCancelar={() => setMapaAberto(false)}
                    onUsar={(lat, lng) => {
                      const texto = formatarCoordenadas(lat, lng);
                      upd({ coordenadas_manuais: texto });
                      setManualAberto(true);
                      setMapaAberto(false);
                      void verPino(texto);
                    }}
                  />
                )}
                {/* Sem localização ou só aproximada: tentar de novo ou indicar à mão. */}
                {(!localizada || localizada.aproximada || moradaAviso) && (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-x-4 gap-y-1">
                      {(!localizada || moradaAviso) && !moradaMudou && (
                        <button
                          type="button"
                          onClick={onLocalizarDeNovo}
                          disabled={a}
                          className="inline-flex min-h-11 items-center text-sm font-medium text-brand-text hover:underline disabled:opacity-50 sm:min-h-9"
                        >
                          Tentar localizar de novo
                        </button>
                      )}
                      <button
                        type="button"
                        aria-expanded={manualAberto || !!form.coordenadas_manuais}
                        onClick={() => setManualAberto((v) => !v)}
                        className="inline-flex min-h-11 items-center text-sm font-medium text-brand-text hover:underline sm:min-h-9"
                      >
                        Indicar a localização à mão
                      </button>
                    </div>
                    {(manualAberto || !!form.coordenadas_manuais) && (
                      <div className="space-y-1.5">
                        <label htmlFor="edit-coordenadas-manuais" className="text-sm font-medium">
                          Cola as coordenadas ou o link do Google Maps
                        </label>
                        <Input
                          id="edit-coordenadas-manuais"
                          value={form.coordenadas_manuais}
                          onChange={(e) => upd({ coordenadas_manuais: e.target.value })}
                          onBlur={() => void verPino()}
                          placeholder="38.7536, -9.2302"
                          autoComplete="off"
                        />
                        {pino && pino.texto === form.coordenadas_manuais.trim() && (
                          <p className="text-sm" role="status">
                            {pino.a ? (
                              <span className="text-muted-foreground">A procurar a morada neste pino…</span>
                            ) : pino.erro ? (
                              <span className="text-destructive">{pino.erro}</span>
                            ) : pino.morada ? (
                              <span className="flex flex-wrap items-center gap-x-2">
                                <span className="min-w-0 break-words text-muted-foreground">Morada neste pino: {pino.morada}</span>
                                {pino.morada !== form.morada.trim() && (
                                  <button
                                    type="button"
                                    onClick={() => { upd({ morada: pino.morada ?? "" }); onMoradaMudou(); }}
                                    className="inline-flex min-h-11 items-center font-medium text-brand-text hover:underline sm:min-h-9"
                                  >
                                    Usar esta morada
                                  </button>
                                )}
                              </span>
                            ) : (
                              <span className="text-muted-foreground">Não encontrámos uma morada para este pino; mantemos o teu texto.</span>
                            )}
                          </p>
                        )}
                        <p className="text-sm text-muted-foreground">
                          No Google Maps, carrega no pino com o botão direito e clica nas coordenadas para as copiar. Fica guardado ao carregar em Guardar.
                        </p>
                      </div>
                    )}
                  </div>
                )}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <label htmlFor="edit-parceiro" className="text-xs font-medium text-muted-foreground">Proprietário</label>
                  <select id="edit-parceiro" value={form.parceiro_id} onChange={(e) => upd({ parceiro_id: e.target.value })} className={CAMPO}>
                    <option value="">Nenhum (propriedade All2gether)</option>
                    {opcoesAtivas(parceiros, form.parceiro_id).map((p) => <option key={p._id} value={p._id}>{p.ativo === false ? `${p.nome} (inativo)` : p.nome}</option>)}
                  </select>
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="edit-fornecedor" className="text-xs font-medium text-muted-foreground">Lavandaria</label>
                  <select id="edit-fornecedor" value={form.fornecedor_id} onChange={(e) => upd({ fornecedor_id: e.target.value })} className={CAMPO}>
                    <option value="">Nenhuma (sem lavandaria)</option>
                    {opcoesAtivas(fornecedores, form.fornecedor_id).map((f) => <option key={f._id} value={f._id}>{f.ativo === false ? `${f.nome} (inativo)` : f.nome}</option>)}
                  </select>
                </div>
              </div>
              <div>
                <button type="button" className="flex min-h-9 items-center gap-1 text-sm font-medium text-brand-text" aria-expanded={notasAbertas || form.observacoes !== ""} onClick={() => setNotasAbertas((v) => !v)}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  Notas internas
                  <span className="hidden font-normal text-muted-foreground sm:inline">· só o gestor vê</span>
                </button>
                {(notasAbertas || form.observacoes !== "") && (
                  <textarea id="edit-observacoes" aria-label="Notas internas" value={form.observacoes} onChange={(e) => upd({ observacoes: e.target.value })} rows={3} placeholder="Notas internas (frequência, instruções especiais...)" className={cn(AREA, "mt-1")} />
                )}
              </div>
            </TabsContent>

            {/* ── Operação ── */}
            <TabsContent value="operacao" className="mt-0 space-y-4">
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <label htmlFor="edit-tipologia" className="text-xs font-medium text-muted-foreground">Tipologia</label>
                  <select id="edit-tipologia" value={form.tipologia} onChange={(e) => setForm((f) => comRegraPessoas(f, { tipologia: e.target.value }))} className={CAMPO}>
                    {TIPOLOGIAS.map((t) => <option key={t.v} value={t.v}>{t.label}</option>)}
                  </select>
                </div>
                <label className="flex min-h-11 cursor-pointer items-center gap-2 self-end text-sm sm:col-span-2 md:min-h-9">
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-[hsl(var(--primary))]"
                    checked={form.cliente_particular}
                    onChange={(e) => setForm((f) => comRegraPessoas(f, { cliente_particular: e.target.checked }))}
                  />
                  Cliente particular
                  <span className="hidden text-xs text-muted-foreground sm:inline">· não é alojamento local</span>
                </label>
              </div>
              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <label htmlFor="edit-tempo" className="text-xs font-medium text-muted-foreground">Tempo base (min)</label>
                  <Input id="edit-tempo" type="number" min={0} value={form.tempo_limpeza_minutos} onChange={(e) => upd({ tempo_limpeza_minutos: e.target.value })} required />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="edit-staff-necessario" className="text-xs font-medium text-muted-foreground">Pessoas necessárias</label>
                  <Input id="edit-staff-necessario" type="number" min={1} max={10} value={form.staff_necessario} onChange={(e) => upd({ staff_necessario: e.target.value })} placeholder="1" />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor="edit-capacidade" className="text-xs font-medium text-muted-foreground">Capacidade (hóspedes)</label>
                  <Input id="edit-capacidade" type="number" min={0} value={form.capacidade_hospedes} onChange={(e) => upd({ capacidade_hospedes: e.target.value })} placeholder="Ex.: 4" />
                </div>
              </div>
              <p className="-mt-2 text-xs text-muted-foreground">Cliente particular ou T2 ou maior: 2 pessoas por defeito (podes mudar). Com mais de 1 pessoa, o sistema atribui uma equipa. A capacidade serve de recurso quando o Smoobu não envia o nº de hóspedes.</p>

              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-muted-foreground">Equipa preferencial</legend>
                {staff.length === 0 ? (
                  <p className="text-xs italic text-muted-foreground">Sem equipa ativa disponível.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {staff.map((s) => {
                      const marcado = form.equipa_preferencial.includes(s._id);
                      return (
                        <label key={s._id} className={cn("flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors", marcado ? "border-primary bg-brand-soft text-brand-text" : "border-input text-muted-foreground hover:bg-muted/50")}>
                          <input
                            type="checkbox"
                            className="sr-only"
                            checked={marcado}
                            onChange={(e) => upd({ equipa_preferencial: e.target.checked ? [...form.equipa_preferencial, s._id] : form.equipa_preferencial.filter((id) => id !== s._id) })}
                          />
                          {marcado && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                          {s.nome}
                          {s.exclusivo_preferenciais && <span className="rounded-full bg-muted px-1.5 text-[11px] font-medium" title="Só recebe limpezas das casas onde consta como preferencial">exclusiva</span>}
                        </label>
                      );
                    })}
                  </div>
                )}
                <p className="text-xs text-muted-foreground">Quem é «exclusiva» só recebe limpezas das casas onde está nesta lista.</p>
              </fieldset>

              <fieldset className="space-y-2">
                <legend className="text-xs font-medium text-muted-foreground">Dias fixos de limpeza</legend>
                <div className="flex flex-wrap gap-2">
                  {DIAS.map(({ dia, label }) => {
                    const marcado = form.dias_fixos_limpeza.includes(dia);
                    return (
                      <label key={dia} className={cn("flex min-h-9 cursor-pointer items-center gap-1.5 rounded-md border px-3 py-1 text-sm transition-colors", marcado ? "border-primary bg-brand-soft text-brand-text" : "border-input text-muted-foreground hover:bg-muted/50")}>
                        <input
                          type="checkbox"
                          className="sr-only"
                          checked={marcado}
                          onChange={(e) => upd({ dias_fixos_limpeza: e.target.checked ? [...form.dias_fixos_limpeza, dia].sort() : form.dias_fixos_limpeza.filter((d) => d !== dia) })}
                        />
                        {marcado && <Check className="h-3.5 w-3.5" aria-hidden="true" />}
                        {label}
                      </label>
                    );
                  })}
                </div>
                <p className="text-xs text-muted-foreground">Em cada um destes dias o sistema cria a limpeza de madrugada (rotina fixa), além das reservas.</p>
              </fieldset>
            </TabsContent>

            {/* ── Limpezas ── */}
            <TabsContent value="limpezas" className="mt-0 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="edit-modelo-checklist" className="text-xs font-medium text-muted-foreground">Modelo de checklist</label>
                <select id="edit-modelo-checklist" value={form.modelo_checklist_id} onChange={(e) => onModeloChange(e.target.value)} disabled={modelosA} className={CAMPO}>
                  <option value="">Nenhum (usar a checklist simples da casa)</option>
                  {modelos.map((m) => <option key={m._id} value={m._id}>{m.nome}</option>)}
                </select>
                {modelosA && <p className="text-xs text-muted-foreground">A carregar modelos…</p>}
              </div>

              <div className="space-y-1.5">
                <p className="text-xs font-medium text-muted-foreground">Tempo e checklist por tipo de limpeza</p>
                <div className="space-y-2 sm:hidden">
                  {linhasTipo.map(({ id, rotulo }) => {
                    const normal = id === "normal";
                    const t = form.tipos[id];
                    const n = itens(normal ? form.checklist : t?.checklist ?? "");
                    const resumo = normal
                      ? n > 0 ? `Checklist da casa · ${n} itens` : form.modelo_checklist_id ? "Modelo da casa" : "Sem checklist"
                      : n > 0 ? `Personalizada · ${n} itens` : "Herda a da casa";
                    return (
                      <div key={id} className="rounded-md border p-3">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-2 font-medium">
                            <span className="tipo-marca" data-tipo={id} aria-hidden="true" />
                            {rotulo}
                          </span>
                          <button type="button" className="min-h-11 rounded-md border px-4 text-sm font-medium text-brand-text" aria-expanded={editarTipo === id} aria-label={`Editar a checklist ${rotulo.toLowerCase()}`} onClick={() => setEditarTipo((v) => (v === id ? null : id))}>
                            Editar
                          </button>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">{resumo}</p>
                        <div className="mt-2 flex items-center gap-2 text-sm">
                          <span className="text-xs font-medium text-muted-foreground">Tempo</span>
                          {normal ? (
                            <span className="text-muted-foreground">{form.tempo_limpeza_minutos || "—"} min</span>
                          ) : (
                            <>
                              <input
                                type="number"
                                inputMode="numeric"
                                min={1}
                                max={480}
                                aria-label={`Tempo da limpeza ${rotulo.toLowerCase()} (minutos)`}
                                value={t?.tempo ?? ""}
                                placeholder={`= base ${form.tempo_limpeza_minutos}`}
                                onChange={(e) => setForm((f) => ({ ...f, tipos: { ...f.tipos, [id]: { ...f.tipos[id], tempo: e.target.value } } }))}
                                className="h-11 w-32 rounded-md border border-input bg-background px-2 text-sm placeholder:italic"
                              />
                              <span className="text-xs text-muted-foreground">min</span>
                            </>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="hidden overflow-hidden rounded-md border sm:block">
                  <table className="w-full text-sm">
                    <thead>
                      <tr className="border-b bg-muted/40 text-left text-[11.5px] uppercase tracking-wide text-muted-foreground">
                        <th className="px-3 py-2 font-semibold">Tipo</th>
                        <th className="px-3 py-2 font-semibold">Tempo</th>
                        <th className="px-3 py-2 font-semibold">Checklist</th>
                        <th className="w-14 px-3 py-2"><span className="sr-only">Editar</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {linhasTipo.map(({ id, rotulo }) => {
                        const normal = id === "normal";
                        const t = form.tipos[id];
                        const lista = normal ? form.checklist : t?.checklist ?? "";
                        const n = itens(lista);
                        const resumo = normal
                          ? n > 0 ? `Checklist da casa · ${n} itens` : form.modelo_checklist_id ? "Modelo da casa" : "Sem checklist"
                          : n > 0 ? `Personalizada · ${n} itens` : "Herda a da casa";
                        return (
                          <tr key={id} className="border-b last:border-b-0 align-top">
                            <td className="px-3 py-2">
                              <span className="inline-flex items-center gap-2">
                                <span className="tipo-marca" data-tipo={id} aria-hidden="true" />
                                {rotulo}
                              </span>
                            </td>
                            <td className="px-3 py-2">
                              {normal ? (
                                <span className="text-muted-foreground">{form.tempo_limpeza_minutos || "—"} min</span>
                              ) : (
                                <span className="inline-flex items-center gap-1.5">
                                  <input
                                    type="number"
                                    inputMode="numeric"
                                    min={1}
                                    max={480}
                                    aria-label={`Tempo da limpeza ${rotulo.toLowerCase()} (minutos)`}
                                    value={t?.tempo ?? ""}
                                    placeholder={`= base ${form.tempo_limpeza_minutos}`}
                                    onChange={(e) => setForm((f) => ({ ...f, tipos: { ...f.tipos, [id]: { ...f.tipos[id], tempo: e.target.value } } }))}
                                    className="h-9 w-28 rounded-md border border-input bg-background px-2 text-sm placeholder:italic"
                                  />
                                  <span className="text-xs text-muted-foreground">min</span>
                                </span>
                              )}
                            </td>
                            <td className="px-3 py-2 text-muted-foreground">{resumo}</td>
                            <td className="px-3 py-2 text-right">
                              <button type="button" className="min-h-9 text-sm font-medium text-brand-text" aria-expanded={editarTipo === id} aria-label={`Editar a checklist ${rotulo.toLowerCase()}`} onClick={() => setEditarTipo((v) => (v === id ? null : id))}>
                                Editar
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {editarTipo && (
                  <div className="space-y-1">
                    <label htmlFor="edit-checklist-tipo" className="text-xs font-medium text-muted-foreground">
                      Checklist {editarTipo === "normal" ? "da casa" : `da limpeza ${linhasTipo.find((l) => l.id === editarTipo)?.rotulo.toLowerCase()}`} (um item por linha)
                    </label>
                    <textarea
                      id="edit-checklist-tipo"
                      rows={6}
                      className={AREA}
                      value={editarTipo === "normal" ? form.checklist : form.tipos[editarTipo]?.checklist ?? ""}
                      placeholder={editarTipo === "normal" ? "Verificar toalhas\nEsvaziar lixo\nTrocar roupa de cama" : "Checklist própria (um item por linha); vazio = a da casa"}
                      onChange={(e) => (editarTipo === "normal"
                        ? upd({ checklist: e.target.value })
                        : setForm((f) => ({ ...f, tipos: { ...f.tipos, [editarTipo]: { ...f.tipos[editarTipo], checklist: e.target.value } } })))}
                    />
                  </div>
                )}
                <p className="text-xs text-muted-foreground">Em branco, o tipo herda o tempo base e a checklist da casa. O tipo não muda preços.</p>
              </div>

              <KitRoupaCasa form={form} onChange={(patch) => setForm((f) => ({ ...f, ...patch }))} tipologia={form.tipologia} capacidade={form.capacidade_hospedes} temLavandaria={form.fornecedor_id !== ""} />
            </TabsContent>
            {erro && <p ref={erroRef} tabIndex={-1} role="alert" className="mt-3 text-sm text-destructive outline-none">{erro}</p>}
          </DialogContent>
        </Tabs>

        <DialogFooter>
          {!moradaAviso && <span className="mr-auto hidden text-xs text-muted-foreground sm:inline">Alterações guardadas só ao carregar em Guardar</span>}
          <Button type="button" variant="outline" onClick={onClose} disabled={a}>Cancelar</Button>
          <Button
            type="submit"
            disabled={a}
            variant={moradaAviso && !form.coordenadas_manuais.trim() ? "outline" : "default"}
            className={moradaAviso && !form.coordenadas_manuais.trim() ? "border-status-porat/50 text-status-porat hover:bg-status-porat-bg" : ""}
          >
            {a ? (<><Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />{moradaMudou ? "A localizar a morada…" : "A guardar…"}</>) : moradaAviso && !form.coordenadas_manuais.trim() ? "Guardar sem localização" : "Guardar alterações"}
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
}
