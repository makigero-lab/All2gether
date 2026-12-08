/**
 * Configuração e helpers para chamadas à API backend (All2gether).
 *
 * v1.14.0 — Arquitetura com cookie httpOnly + proxy:
 *   As chamadas à API admin vão para SAME-ORIGIN (/api/gestor/...), não
 *   diretamente para o backend. O catch-all proxy em
 *   app/api/gestor/[...path]/route.ts lê o token do cookie httpOnly e
 *   injeta o header Authorization ao encaminhar para o backend.
 *
 *   Isto significa que o browser NUNCA tem acesso ao token JWT — ele
 *   vive exclusivamente no cookie httpOnly, e apenas o servidor Next.js
 *   o lê para adicionar o header.
 */

/* ------------------------------------------------------------------ */
/* Helpers de fetch admin (same-origin via proxy)                     */
/* ------------------------------------------------------------------ */

/**
 * Faz um GET a um endpoint admin (via proxy same-origin).
 * O token é injetado automaticamente pelo proxy no servidor.
 */
export async function adminGet<T>(path: string): Promise<T> {
  const res = await fetch(path, {
    method: "GET",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    cache: "no-store",
  });
  return handleResponse<T>(res);
}

/**
 * Faz um POST a um endpoint admin com JSON no corpo.
 */
export async function adminPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "include",
    cache: "no-store",
  });
  return handleResponse<T>(res);
}

/**
 * Faz um PUT a um endpoint admin com JSON no corpo.
 */
export async function adminPut<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "include",
    cache: "no-store",
  });
  return handleResponse<T>(res);
}

/**
 * Faz um PATCH a um endpoint admin com JSON no corpo.
 */
export async function adminPatch<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    credentials: "include",
    cache: "no-store",
  });
  return handleResponse<T>(res);
}

/**
 * Faz um DELETE a um endpoint admin.
 */
export async function adminDelete<T>(path: string): Promise<T> {
  const res = await fetch(path, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    cache: "no-store",
  });
  return handleResponse<T>(res);
}

async function handleResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    let mensagem = `${res.status} ${res.statusText}`;
    let codigo: string | undefined;
    try {
      const data = await res.json();
      if (data?.erro) mensagem = data.erro;
      if (typeof data?.codigo === "string") codigo = data.codigo;
    } catch {
      /* corpo não-JSON, manter mensagem padrão */
    }
    const err = new Error(mensagem) as Error & { status?: number; codigo?: string };
    err.status = res.status;
    err.codigo = codigo;
    throw err;
  }
  return (await res.json()) as T;
}

/* ------------------------------------------------------------------ */
/* Tipos que espelham os modelos do backend                            */
/* ------------------------------------------------------------------ */

export type Role = "admin" | "gestor" | "staff" | "parceiro" | "fornecedor";

export type EstadoTarefa =
  | "por_atribuir"
  | "atribuida"
  | "em_curso"
  | "concluida"
  | "cancelada";

export type TipoTarefa =
  | "limpeza"
  | "check_in"
  | "check_out"
  | "manutencao"
  | "outro";

export interface TarefaMock {
  id: string;
  propriedade_nome: string;
  /** Nome com a rua entre parênteses só se há casas homónimas (se faltar, usa `propriedade_nome`). */
  rotulo_casa?: string;
  hora_limite: string;
  tempo_estimado_minutos: number;
  estado: EstadoTarefa;
  tipo: TipoTarefa;
  endereco?: string;
  checklist?: string[];
  // v1.56.0 (Prompt 78) — data ISO real da tarefa (para extrair hora de início).
  data?: string;
  // Prompt 95 (Fase 1.5) — Detalhes da reserva Smoobu (para card de destaque).
  detalhes_reserva?: DetalhesReservaDTO | null;
  // Prompt 114 — Lotação máxima da propriedade (para destaque no detalhe).
  capacidade_hospedes?: number | null;
  // Tipo de limpeza (sem o campo = normal).
  tipo_limpeza?: string | null;
  // A checklist desta tarefa é uma checklist PRÓPRIA do tipo de limpeza (não a base da casa).
  checklist_do_tipo?: boolean;
  // Prompt 126 — Observações/notes internas da propriedade (ex.: regras de acesso).
  observacoes_propriedade?: string | null;
  // Notas que o proprietário escreveu na reserva (só leitura; o backend só as envia quando a limpeza vem de uma reserva do proprietário).
  notas_proprietario?: string | null;
  // Prompt 133 — Checklist dinâmica (snapshot do ModeloChecklist associado à
  // propriedade no momento da criação da tarefa). Quando existe, o detalhe do
  // staff renderiza secções + items em vez da checklist flat (array de strings).
  checklist_dinamica?: Array<{
    nome: string;
    items: Array<{ texto: string; concluido: boolean }>;
  }>;
  // Prompt 138 (136 V2) — Tempo de viagem (em minutos) entre a tarefa
  // anterior do staff e esta. Guardado pelo scheduler para o frontend
  // poder desenhar rotas e mostrar o itinerário.
  tempo_viagem_minutos?: number | null;
  // Equipa da limpeza (2+ pessoas): nomes, responsável primeiro. `eu` = a própria pessoa.
  equipa_nomes?: Array<{ _id: string; nome: string; responsavel: boolean; eu?: boolean }> | null;
  // Início da limpeza (botão «Comecei» ou automático à hora marcada).
  observacoes_staff?: string | null;
  iniciada_em?: string | null;
  inicio_origem?: "botao" | "automatico" | null;
  // Fechada pelo sistema às 20:00 sem confirmação: a pessoa ainda a pode confirmar (fotos/notas).
  conclusao_origem?: "staff" | "gestor" | "automatica" | null;
  fechada_automaticamente_em?: string | null;
  // «Não consegui começar»: último registo do staff.
  nao_consegui_comecar?: { motivo: string; nota?: string; em?: string } | null;
  // Lavandaria: a casa tem lavandaria associada? (só então se mostra «Roupa limpa»).
  tem_lavandaria?: boolean;
  roupa_entregue?: boolean;
  // Kit de roupa limpa calculado pelo servidor (null/ausente = a limpeza não leva kit).
  kit?: import("@/lib/kit-roupa").KitDTO | null;
  // Avarias por resolver nesta casa (reportadas noutras limpezas).
  avarias_abertas_casa?: Array<{ descricao: string; data_registo?: string | null }> | null;
}

/**
 * Prompt 133 — Modelo de Checklist (template gerido pelo gestor).
 * Cada modelo pertence a uma empresa e tem secções com items.
 */
export interface ModeloChecklistDTO {
  _id: string;
  empresa_id: string;
  nome: string;
  descricao?: string;
  seccoes: Array<{
    nome: string;
    items: string[];
  }>;
  createdAt?: string;
  updatedAt?: string;
}

/** Prompt 95 — Detalhes da reserva Smoobu associada a uma tarefa. */
export interface DetalhesReservaDTO {
  checkin?: string | null;
  checkout?: string | null;
  pax?: number | null;
  nome_hospede?: string | null;
  // Dados adicionais vindos do Smoobu.
  hora_checkin?: string | null;
  hora_checkout?: string | null;
  adultos?: number | null;
  criancas?: number | null;
  notas_hospede?: string | null;
  tipo_reserva?: string | null;
}

/** Email/telefone do hóspede — só o admin os obtém (GET /api/gestor/tarefas/:id/contacto-hospede). */
export interface ContactoHospedeDTO {
  email?: string | null;
  telefone?: string | null;
}

export interface PropriedadeDTO {
  _id: string;
  smoobu_id: string;
  nome: string;
  morada?: string;
  coordenadas?: { lat: number | null; lng: number | null };
  empresa_id: string;
  tempo_limpeza_minutos: number;
  ativo: boolean;
  checklist?: string[];
  // Tipos de limpeza — tempo (min) e checklist próprios por tipo; sem valor = os da casa.
  tempos_limpeza_por_tipo?: Partial<Record<"intermedia" | "profunda" | "preparacao", number | null>>;
  checklists_por_tipo?: Partial<Record<"intermedia" | "profunda" | "preparacao", string[]>>;
  // v1.61.0 (Prompt 84) — Capacidade máxima de hóspedes (do Smoobu).
  capacidade_hospedes?: number | null;
  // Prompt 92 (Fase 1.5) — Funcionário preferencial (Algoritmo VIP).
  funcionario_preferencial_id?: string | null;
  // FIX (equipas preferenciais) — Array de staff preferenciais.
  // Staff com `exclusivo_preferenciais: true` SÓ são elegíveis para
  // propriedades onde o seu ID consta neste array. O load balancer dá
  // prioridade a estes membros ao atribuir tarefas de limpeza.
  equipa_preferencial?: string[];
  // Prompt 133 — Referência ao ModeloChecklist (template dinâmico).
  modelo_checklist_id?: string | null;
  // HF21 — Nº de staff necessário para limpar esta propriedade.
  staff_necessario?: number;
  /** true = nº de pessoas posto à mão (a regra por defeito não lhe mexe). */
  staff_necessario_manual?: boolean;
  /** Tipologia (nº de quartos): 0 = T0, 2 = T2... null = desconhecida. */
  tipologia?: number | null;
  /** Kit de roupa limpa: ajuste desta casa à regra geral (ausente = regra geral). */
  kit_roupa_ajuste?: import("@/lib/kit-roupa").AjusteKitDTO | null;
  /** Casa de um cliente particular: com T2+ leva 2 pessoas por defeito. */
  cliente_particular?: boolean;
  // HF22 — Dias fixos de limpeza (0=Dom, 1=Seg, ..., 6=Sáb).
  dias_fixos_limpeza?: number[];
  // HF23 — Campos de gestão da propriedade.
  nome_responsavel?: string;
  contato?: string;
  frequencia_limpeza?: "semanal" | "quinzenal" | "mensal";
  horario_limpeza?: string;
  // FIX (parceiro associado) — Observações livres da propriedade (notas
  // internas do gestor). A lógica legacy de "Parceiro Associado: [nome]"
  // foi substituída por parceiro_id (relacional), mas o campo mantém-se
  // para notas livres gerais.
  observacoes?: string;
  // FIX (parceiro associado relacional) — ID do parceiro B2B associado.
  // Populado pelo backend com { _id, nome, email, role } para o frontend
  // mostrar no Badge sem extrair das observações.
  parceiro_id?: string | { _id: string; nome: string; email: string; role: string; ativo?: boolean } | null;
  // FIX (restrição lavandaria) — Fornecedor (lavandaria) atribuído à propriedade.
  fornecedor_id?: string | { _id: string; nome: string; email: string; role: string } | null;
  // FIX (morada estruturada) — Morada decomposta (rua, codigo_postal, cidade).
  // Retrocompatível: se vazio, o frontend faz fallback para `morada` (string única).
  morada_estruturada?: {
    rua: string;
    codigo_postal: string;
    cidade: string;
  };
  // FIX (morada estruturada) — Virtual do backend: morada completa concatenada.
  // Pode não estar presente se o backend não enviar virtuals (mas toJSON está configurado).
  moradaCompleta?: string;
  // Precisão da localização e morada que o geocoder encontrou.
  coordenadas_precisao?: "exata" | "aproximada" | "manual" | null;
  morada_localizada?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface UtilizadorDTO {
  _id: string;
  nome: string;
  email: string;
  empresa_id: string;
  role: Role;
  responsavel_id: string | null;
  responsavel?: {
    _id: string;
    nome: string;
    email: string;
    role: Role;
  } | null;
  ativo: boolean;
  dias_folga?: number[];
  // HF10 — Folgas rotativas: datas específicas (além das fixas semanais).
  // Cada entrada é { data: string|Date, motivo: string }.
  // O webhook Smoobu verifica se o staff exclusivo tem folga rotativa no
  // dia do check-out e cria a tarefa com alerta se sim.
  folgas_rotativas?: {
    _id?: string;
    data: string | Date;
    motivo: string;
  }[];
  telefone?: string;
  // FIX (gestão de parceiros) — NIF e observações livres do utilizador.
  nif?: string;
  observacoes?: string;
  // FIX (equipas preferenciais) — Se true, só é elegível para propriedades
  // onde consta na equipa_preferencial. Usado pelo load balancer para
  // restringir o pool de staff exclusivos a certas propriedades.
  exclusivo_preferenciais?: boolean;
  // FIX (alocação bidirecional) — Propriedades às quais este staff está alocado.
  propriedades_alocadas?: string[];
  // FIX (atribuição bidirecional fornecedor) — Propriedades atribuídas ao
  // fornecedor (lavandaria). Injetado pelo backend no getEquipa.
  propriedades_atribuidas?: string[];
  /** Cor no calendário (#rrggbb); null = automática (ver lib/cores-equipa). */
  cor?: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export type TipoAusencia = "ferias" | "folga";

export interface AusenciaDTO {
  _id: string;
  utilizador_id: string;
  utilizador?: {
    _id: string;
    nome: string;
    email: string;
    role: Role;
  } | null;
  empresa_id: string;
  data_inicio: string;
  data_fim: string;
  tipo: TipoAusencia;
  notas?: string;
  createdAt?: string;
  updatedAt?: string;
}

/** Resposta do POST /api/auth/login (via proxy — sem token, só utilizador) */
export interface LoginResponse {
  utilizador: {
    id: string;
    nome: string;
    email: string;
    role: Role;
    empresa_id: string;
  };
}
