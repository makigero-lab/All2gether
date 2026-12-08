/**
 * O que a equipa (role `staff`) pode ver de uma tarefa. Um só sítio, aplicado a TODAS as respostas JSON dos
 * endpoints de equipa (ver middleware/respostaEquipa.js), para nenhuma resposta nova voltar a deixar escapar dados.
 *
 *  - `detalhes_reserva.notas_hospede`: só é escrito pela integração Smoobu (smoobuController, campo `notice`);
 *    é dado pessoal do hóspede e a equipa não precisa dele (RGPD: minimização). Removido sempre.
 *  - `entregue_por` (kit de roupa): quem registou a entrega não interessa à equipa. Removido sempre.
 *  - `observacoes` da tarefa: campo partilhado (o gestor também o escreve ao criar uma limpeza avulsa), por isso
 *    nunca vai tal e qual. Só quando a tarefa nasceu de uma reserva do proprietário (`origem_parceiro === true`,
 *    marca posta pelas reservas manuais/iCal) é entregue, com o nome `notas_proprietario`. As outras ficam de fora.
 */

function pareceTarefa(o) {
  return 'propriedade_id' in o && 'estado' in o && 'tipo' in o;
}

/** Percorre a resposta (já em JSON simples) e aplica as regras. Devolve uma cópia. */
function limparParaEquipa(valor) {
  if (Array.isArray(valor)) return valor.map(limparParaEquipa);
  if (!valor || typeof valor !== 'object') return valor;
  const o = {};
  for (const [k, v] of Object.entries(valor)) {
    if (k === 'notas_hospede' || k === 'entregue_por') continue;
    o[k] = limparParaEquipa(v);
  }
  if (pareceTarefa(valor)) {
    const obs = typeof valor.observacoes === 'string' ? valor.observacoes.trim() : '';
    delete o.observacoes;
    delete o.origem_parceiro;
    o.notas_proprietario = valor.origem_parceiro === true && obs ? obs : null;
  }
  return o;
}

module.exports = { limparParaEquipa };
