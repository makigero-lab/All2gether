/**
 * «Comecei» / «Não consegui começar» só existem no próprio dia (ou em dias passados por fechar): o servidor recusa com 400
 * uma limpeza de amanhã. Mesma regra no cartão da lista e no detalhe, para os botões não aparecerem quando não valem.
 * Sem data conhecida, não se mostra (o detalhe tem de receber `data` da página: ver `tarefaAdaptada`).
 */
export function podeComecarLimpeza(
  tarefa: { estado: string; data?: string | Date | null },
  agora: Date = new Date()
): boolean {
  if (tarefa.estado !== "atribuida" || !tarefa.data) return false;
  const d = tarefa.data instanceof Date ? tarefa.data : new Date(tarefa.data);
  if (Number.isNaN(d.getTime())) return false;
  const fimDeHoje = new Date(agora.getTime());
  fimDeHoje.setHours(23, 59, 59, 999);
  return d.getTime() <= fimDeHoje.getTime();
}
