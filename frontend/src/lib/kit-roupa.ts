/**
 * Kit de roupa limpa: tipos do DTO (vindo do backend, utils/kitRoupa.js) e funções puras de apresentação.
 * O cálculo do kit vive no backend; aqui só se formata e se prepara o corpo dos pedidos.
 */

export type EstadoKit = "falta" | "entregue" | "parcial";

export interface KitLinhaDTO {
  peca_id: string;
  nome: string;
  nome_plural: string;
  previsto: number;
  entregue: number;
  falta: number;
  composicao?: string;
}

export interface KitDTO {
  estado: EstadoKit;
  /** Entrega antiga, sem quantidades registadas. */
  legado: boolean;
  linhas: KitLinhaDTO[] | null;
  rev: number;
  quartos: number | null;
  hospedes: number | null;
  estimado: boolean;
  ajustado: boolean;
  sem_dados: boolean;
  nota: string;
  total_previsto: number;
  total_entregue: number;
  total_falta: number;
  frase_falta: string;
  entregue_em: string | null;
  /** Entrega registada numa limpeza que passou a um tipo sem kit: visível, não conta por levar. */
  fora_do_kit?: boolean;
  limitado?: boolean;
}

export const ROTULO_ESTADO: Record<EstadoKit, string> = {
  falta: "Em falta",
  entregue: "Entregue",
  parcial: "Entregue em parte",
};

/** Quanto acima do previsto o ecrã deixa corrigir (o servidor aceita até +5). */
export const EXCESSO_NO_ECRA = 3;

const minuscula = (s: string) => (s ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const CURTOS: Record<string, string> = { banho: "banho", rosto: "rosto", tapete: "tapete" };

export function textoPecas(n: number): string {
  return `${n} ${n === 1 ? "peça" : "peças"}`;
}

/** Nome da peça para o número dado, em minúsculas («1 toalha de banho», «3 jogos de cama»). */
export function nomeDaPeca(l: Pick<KitLinhaDTO, "nome" | "nome_plural">, n: number): string {
  return minuscula(n === 1 ? l.nome : l.nome_plural);
}

/** Nome curto para as etiquetas (chips): as peças de série ficam «banho», «rosto», «tapete». */
export function nomeCurto(l: Pick<KitLinhaDTO, "peca_id" | "nome" | "nome_plural">, n: number): string {
  return CURTOS[l.peca_id] ?? nomeDaPeca(l, n);
}

function juntar(partes: string[]): string {
  if (partes.length <= 1) return partes.join("");
  return `${partes.slice(0, -1).join(", ")} e ${partes[partes.length - 1]}`;
}

/** «3 jogos de cama, 6 toalhas de banho e 1 tapete» a partir das quantidades `campo` de cada linha. */
export function listaDePecas(linhas: KitLinhaDTO[], campo: "previsto" | "entregue" | "falta"): string {
  return juntar(linhas.filter((l) => l[campo] > 0).map((l) => `${l[campo]} ${nomeDaPeca(l, l[campo])}`));
}

/** A frase da opção C (cartões curtos da equipa). */
export function fraseKit(kit: KitDTO): string {
  if (kit.legado || !kit.linhas) return "Entregue.";
  if (kit.estado === "entregue") return `Entregue: ${listaDePecas(kit.linhas, "previsto")}.`;
  if (kit.estado === "parcial") return `Entregue em parte: falta ${listaDePecas(kit.linhas, "falta")}.`;
  return `Em falta: serão entregues ${listaDePecas(kit.linhas, "previsto")}.`;
}

/** Limites da quantidade entregue de uma linha no ecrã de correção. */
export function ajustarQuantidade(atual: number, delta: number, previsto: number): number {
  return Math.max(0, Math.min(previsto + EXCESSO_NO_ECRA, atual + delta));
}

/** Quantidades iniciais do painel «Corrigir»: o que já foi entregue ou, se nada, o previsto. */
export function quantidadesIniciais(kit: KitDTO): Record<string, number> {
  const q: Record<string, number> = {};
  for (const l of kit.linhas ?? []) q[l.peca_id] = kit.estado === "falta" ? l.previsto : l.entregue;
  return q;
}

export type CorpoKit =
  | { acao: "entregar" | "corrigir"; rev: number; entregue: Array<{ peca_id: string; qtd: number }> }
  | { acao: "desfazer"; rev: number };

/** «Marcar entregue» manda as linhas que o ecrã mostrou, para o servidor gravar o que foi visto. */
export function corpoEntregar(kit: KitDTO): CorpoKit {
  return { acao: "entregar", rev: kit.rev, entregue: (kit.linhas ?? []).map((l) => ({ peca_id: l.peca_id, qtd: l.previsto })) };
}

export function corpoCorrigir(kit: KitDTO, quantidades: Record<string, number>): CorpoKit {
  return { acao: "corrigir", rev: kit.rev, entregue: (kit.linhas ?? []).map((l) => ({ peca_id: l.peca_id, qtd: quantidades[l.peca_id] ?? 0 })) };
}

export function corpoDesfazer(kit: KitDTO): CorpoKit {
  return { acao: "desfazer", rev: kit.rev };
}

export interface CarrinhaDTO {
  dia: string;
  casas: number;
  casas_entregues: number;
  pecas_previstas: number;
  pecas_por_levar: number;
  por_peca: Array<{ peca_id: string; nome: string; nome_plural: string; previsto: number; por_levar: number }>;
}

/** Dia de calendário de Lisboa («aaaa-mm-dd») de um instante ISO. */
export function diaLisboa(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

interface TarefaComKit {
  data: string;
  estado: string;
  kit?: KitDTO | null;
}

/** Totais da carrinha de um dia (mesma regra do servidor: ignora canceladas; concluídas não contam por levar). */
export function carrinhaDoDia(tarefas: TarefaComKit[], dia: string): CarrinhaDTO {
  const mapa = new Map<string, CarrinhaDTO["por_peca"][number]>();
  let casas = 0;
  let entregues = 0;
  let previstas = 0;
  let porLevar = 0;
  for (const t of tarefas) {
    if (!t.kit || t.estado === "cancelada" || diaLisboa(t.data) !== dia) continue;
    casas++;
    if (t.kit.estado === "entregue") entregues++;
    if (!t.kit.linhas) continue;
    const aberta = t.estado !== "concluida" && !t.kit.fora_do_kit;
    for (const l of t.kit.linhas) {
      const e = mapa.get(l.peca_id) ?? { peca_id: l.peca_id, nome: l.nome, nome_plural: l.nome_plural, previsto: 0, por_levar: 0 };
      e.previsto += l.previsto;
      if (aberta) e.por_levar += l.falta;
      mapa.set(l.peca_id, e);
      previstas += l.previsto;
      if (aberta) porLevar += l.falta;
    }
  }
  return { dia, casas, casas_entregues: entregues, pecas_previstas: previstas, pecas_por_levar: porLevar, por_peca: [...mapa.values()] };
}

/** Percentagem já levada (0 a 100) para a barra da carrinha. */
export function percentagemLevada(c: Pick<CarrinhaDTO, "pecas_previstas" | "pecas_por_levar">): number {
  if (c.pecas_previstas <= 0) return 100;
  return Math.round((100 * (c.pecas_previstas - c.pecas_por_levar)) / c.pecas_previstas);
}

// ---- Configurações do gestor ----

export interface PecaRegraDTO {
  id?: string;
  nome: string;
  nome_plural: string;
  por: "quarto" | "hospede" | "casa";
  qtd: number;
  composicao?: string;
}

export interface RegraKitDTO {
  versao: number;
  hospedes_por_quarto: number;
  tipos_limpeza: string[];
  avisar_tipologia_em_falta: boolean;
  congelar_apos_entrega: boolean;
  avisar_mais_hospedes: boolean;
  pecas: PecaRegraDTO[];
  gravada?: boolean;
}

export const TIPOS_LIMPEZA_KIT: Array<{ valor: string; rotulo: string }> = [
  { valor: "normal", rotulo: "Normal" },
  { valor: "preparacao", rotulo: "Preparação" },
  { valor: "profunda", rotulo: "Profunda" },
  { valor: "intermedia", rotulo: "Intermédia" },
];

/** Kit calculado com a regra (pré-visualização das Configurações e da casa): mesma conta do servidor. */
export function calcularPreVisualizacao(
  regra: Pick<RegraKitDTO, "pecas" | "hospedes_por_quarto">,
  tipologia: number | null,
  hospedes: number | null,
  deltas: Record<string, number> = {}
): { quartos: number; hospedes: number; estimado: boolean; quantidades: number[] } {
  const hpq = Math.max(1, regra.hospedes_por_quarto);
  let quartos: number;
  let h: number;
  let estimado = false;
  if (tipologia !== null) {
    quartos = Math.max(1, tipologia);
    h = hospedes && hospedes > 0 ? hospedes : quartos * hpq;
    estimado = !(hospedes && hospedes > 0);
  } else if (hospedes && hospedes > 0) {
    h = hospedes;
    quartos = Math.max(1, Math.ceil(h / hpq));
    estimado = true;
  } else {
    h = hpq;
    quartos = 1;
    estimado = true;
  }
  const quantidades = regra.pecas.map((p) => {
    const mult = p.por === "quarto" ? quartos : p.por === "hospede" ? h : 1;
    return Math.max(0, p.qtd * mult + (p.id ? deltas[p.id] ?? 0 : 0));
  });
  return { quartos, hospedes: h, estimado, quantidades };
}

export interface AjusteKitDTO {
  modo: "geral" | "ajustado";
  deltas: Array<{ peca_id: string; delta: number }>;
  nota?: string;
}
