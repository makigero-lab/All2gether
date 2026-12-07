/**
 * Ajudas puras da lista «Reservas por confirmar» (períodos vindos de calendários externos), partilhadas pelo gestor
 * e pelo proprietário: datas com ano, ordem por chegada, filtro rápido por data e frases dos avisos.
 * Sem imports, para poderem ser testadas sozinhas.
 */

export interface PeriodoExterno { check_in: string; check_out: string; noites: number; motivo?: string | null; canal_texto?: string }

/** Filtro rápido por data de chegada. «todas» é o valor por defeito: nada fica escondido sem o gestor escolher. */
export type FiltroChegada = "todas" | "7dias";

export const OPCOES_CHEGADA: { valor: FiltroChegada; texto: string; dica: string }[] = [
  { valor: "todas", texto: "Todas", dica: "Todos os períodos por confirmar" },
  { valor: "7dias", texto: "Próximos 7 dias", dica: "Chegadas nos próximos 7 dias (e períodos já em curso)" },
];

/** Dia de hoje em Lisboa (aaaa-mm-dd), seja qual for o fuso do computador. */
export function hojeLisboaISO(agora: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(agora);
}

/** Soma dias a uma data aaaa-mm-dd (em UTC, sem saltos de hora de verão). */
export function somarDiasISO(iso: string, dias: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}

/** Último dia a incluir no filtro (aaaa-mm-dd), ou null para «todas». */
export function ultimoDiaDoFiltro(f: FiltroChegada, hoje: string): string | null {
  return f === "7dias" ? somarDiasISO(hoje, 7) : null;
}

/** O período já começou (chegou antes de hoje) e ainda não acabou: a lista traz-lo mesmo com o filtro por chegada. */
export const emCurso = (x: Pick<PeriodoExterno, "check_in" | "check_out">, hoje: string): boolean => x.check_in < hoje && x.check_out >= hoje;

/** Aplica o filtro no ecrã (o gestor filtra no servidor; o proprietário tem listas curtas e filtra aqui). */
export function passaFiltroChegada(x: Pick<PeriodoExterno, "check_in">, f: FiltroChegada, hoje: string): boolean {
  const ate = ultimoDiaDoFiltro(f, hoje);
  return ate === null || x.check_in <= ate;
}

/** Datas mais cedo primeiro (chegada e, a seguir, saída). Devolve uma cópia. */
export function ordenarPorChegada<T extends Pick<PeriodoExterno, "check_in" | "check_out">>(lista: T[]): T[] {
  return [...lista].sort((a, b) => (a.check_in < b.check_in ? -1 : a.check_in > b.check_in ? 1 : a.check_out < b.check_out ? -1 : a.check_out > b.check_out ? 1 : 0));
}

/** «14/11/2026». */
export const dataComAno = (iso: string): string => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

/** «14/11/2026 a 16/11/2026». */
export const periodoComAno = (x: Pick<PeriodoExterno, "check_in" | "check_out">): string => `${dataComAno(x.check_in)} a ${dataComAno(x.check_out)}`;

/** Frase junto de «Escolher todos» quando há períodos longos que ficam de fora; null se não há. */
export function textoLongosDeFora(n: number): string | null {
  if (n <= 0) return null;
  return `«Escolher todos» não inclui ${n === 1 ? "1 período" : `${n} períodos`} com mais de 30 noites.`;
}

/** Casas distintas a mostrar no diálogo de confirmação em lote (as restantes contam-se em «+ N mais»). */
export const LIMITE_CASAS_DIALOGO = 5;

/** Nomes distintos (por ordem) até ao limite, e quantos ficaram de fora. */
export function resumoDeCasas(casas: string[], limite: number = LIMITE_CASAS_DIALOGO): { nomes: string[]; mais: number } {
  const unicas = [...new Set(casas)];
  return { nomes: unicas.slice(0, limite), mais: Math.max(0, unicas.length - limite) };
}

/** «De: Casa A, Casa B» ou «De: A, B, C, D, E + 2 mais» (texto simples, p. ex. para leitores de ecrã). */
export function textoDeCasas(casas: string[]): string {
  const { nomes, mais } = resumoDeCasas(casas);
  if (nomes.length === 0) return "";
  return `De: ${nomes.join(", ")}${mais > 0 ? ` + ${mais} mais` : ""}`;
}

/** Texto do diálogo de confirmação de «Marcar como bloqueio» em lote. */
export function textoConfirmarBloqueio(n: number, casas: string[] = []): { titulo: string; descricao: string; casas: string; listaCasas: { nomes: string[]; mais: number }; confirmar: string } {
  return {
    titulo: n === 1 ? "Marcar 1 período como bloqueio?" : `Marcar ${n} períodos como bloqueio?`,
    descricao: `${n === 1 ? "Fica ignorado" : "Ficam ignorados"}: não ${n === 1 ? "cria" : "criam"} limpezas e não voltamos a perguntar por ${n === 1 ? "ele" : "eles"}. Não dá para desfazer.`,
    casas: textoDeCasas(casas),
    listaCasas: resumoDeCasas(casas),
    confirmar: n === 1 ? "Marcar como bloqueio" : `Marcar ${n} como bloqueio`,
  };
}
