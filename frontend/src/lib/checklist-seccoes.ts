/**
 * A checklist dinâmica da tarefa pode ter secções sem itens. O ecrã não as mostra, mas o servidor
 * identifica as secções pelo índice do array ORIGINAL. Por isso cada secção visível guarda o seu
 * índice de origem (`origem`) e é esse que se envia ao servidor, nunca a posição na lista filtrada.
 */
export interface SeccaoOrigem {
  nome: string;
  items: { texto: string; concluido: boolean }[];
}

export interface SeccaoVisivel extends SeccaoOrigem {
  /** Índice desta secção em `checklist_dinamica` (o do servidor). */
  origem: number;
}

export function seccoesVisiveis(
  checklist: ReadonlyArray<{ nome?: string; items?: ReadonlyArray<{ texto: string; concluido: boolean }> }> | null | undefined,
  jaConcluida = false
): SeccaoVisivel[] {
  const out: SeccaoVisivel[] = [];
  (checklist ?? []).forEach((s, origem) => {
    if (!s || !Array.isArray(s.items) || s.items.length === 0) return;
    out.push({
      nome: s.nome ?? "",
      origem,
      items: s.items.map((it) => ({ texto: it.texto, concluido: jaConcluida ? true : it.concluido })),
    });
  });
  return out;
}

export function urlItemChecklist(tarefaId: string | number, origem: number, itemIndex: number): string {
  return `/api/staff/tarefas/${tarefaId}/checklist/${origem}/item/${itemIndex}`;
}

export function urlSeccaoChecklist(tarefaId: string | number, origem: number): string {
  return `/api/staff/tarefas/${tarefaId}/checklist/${origem}`;
}
