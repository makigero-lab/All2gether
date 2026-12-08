/**
 * Modelo: Empresa (Gestora de Alojamento Local)
 * Representa a entidade principal do satélite All2gether (single-tenant).
 * Cada empresa agrupa Propriedades, Utilizadores e Tarefas.
 *
 * HF6 — Descentralização de integrações: a gestão da integração Smoobu
 * (api_key, ativo) e das rotinas de sincronização (frequência, estado)
 * passa a viver aqui, no All2gether, em vez de na Nave-Mãe (Autocell).
 * Isto respeita o princípio de separation of concerns: cada satélite gere
 * as suas próprias integrações. A env var SMOOBU_API_KEY mantém-se como
 * fallback (retrocompatibilidade / dev), mas a fonte de verdade em produção
 * passa a ser o campo `integracoes.smoobu.api_key` desta coleção.
 *
 * F0: Removido smoobu_api_key (integração Smoobu eliminada).
 * HF6: Re-introduzido como sub-documento `integracoes.smoobu` (mais rico).
 *
 * DCE-B: Removido plano_ativo (campo informativo SaaS sem enforcement —
 *        a gestão de Planos SaaS passou para a Nave-Mãe). O controlo
 *        operacional efetivo é o campo `ativa`.
 */
const mongoose = require('mongoose');

const empresaSchema = new mongoose.Schema(
  {
    nome: {
      type: String,
      required: true,
      trim: true,
      index: true,
    },
    nif: {
      type: String,
      trim: true,
    },
    // Prompt 116 — Estado da empresa (controlo operacional). Quando `false`:
    //   - o login é bloqueado para todos os utilizadores desta empresa;
    //   - as tarefas desta empresa não são processadas pelo load balancer.
    // É o bloqueio operacional efetivo (DCE-B: o antigo `plano_ativo`,
    // meramente informativo, foi removido — a gestão de Planos SaaS passou
    // para a Nave-Mãe).
    ativa: {
      type: Boolean,
      default: true,
      index: true,
    },
    // Prompt 122 — Soft Delete (Lixeira de Empresas). Quando `true`:
    //   - a empresa desaparece da aba "Ativas" e aparece na "Reciclagem";
    //   - `ativa` é forçada para false (bloqueia login + processamento);
    //   - pode ser restaurada via PATCH /api/admin/empresas/:id/restaurar.
    // Não apaga fisicamente — preserva os dados para auditoria/restauro.
    apagada: {
      type: Boolean,
      default: false,
      index: true,
    },
    // Dados da empresa.
    // RGPD (art. 28.º, n.º 3, al. g): eliminação definitiva no fim do contrato, com período de
    // segurança. Enquanto `eliminacao_agendada_para` estiver preenchido a empresa fica desativada
    // (ver utils/rgpdEmpresa.js); o job diário apaga tudo depois dessa data.
    eliminacao_agendada_para: { type: Date, default: null, index: true },
    eliminacao_pedida_em: { type: Date, default: null },
    eliminacao_pedida_por: { type: mongoose.Schema.Types.ObjectId, ref: 'Utilizador', default: null },
    eliminacao_ativa_antes: { type: Boolean, default: null },
    morada: {
      type: String,
      default: '',
      trim: true,
    },
    telefone: {
      type: String,
      default: '',
      trim: true,
    },
    email: {
      type: String,
      default: '',
      lowercase: true,
      trim: true,
    },

    // ----------------------------------------------------------------
    // HF6 — Integrações externas (descentralizadas da Nave-Mãe).
    // ----------------------------------------------------------------
    // Cada integração é um sub-documento para permitir futuras adições
    // (ex.: Airbnb, Booking) sem migrar o schema. A fonte de verdade das
    // credenciais passa a ser aqui (não mais env vars globais).
    integracoes: {
      // Integração Smoobu (plataforma de Alojamento Local).
      smoobu: {
        // API key do Smoobu (gerada no painel do Smoobu → Settings → API).
        // Usada para: (a) autenticar webhooks INBOUND (Smoobu → All2gether),
        // (b) chamar a REST API do Smoobu (GET /api/apartments, /api/reservations).
        // ATENÇÃO: campo sensível — nunca expor em claro no GET (mascarar).
        api_key: {
          type: String,
          default: '',
          trim: true,
        },
        // HMAC da chave (so existe quando a chave esta cifrada): identifica a empresa no webhook sem guardar
        // a chave em claro. Nao e a chave.
        api_key_hmac: { type: String, default: '' },
        // Segredo HMAC da chave (Smoobu → Advanced → API Keys; só é mostrado uma vez).
        // Obrigatório desde 31/10/2026 para assinar os pedidos. Nunca sai nas leituras
        // (select: false); só utils/smoobuApi o usa, via obterApiKeySmoobu.
        api_secret: {
          type: String,
          default: '',
          trim: true,
          select: false,
        },
        // Resultado da última sincronização manual (corre em segundo plano, por isso
        // o gestor só o vê aqui): { em, ok, mensagem }.
        ultimo_resultado: {
          em: { type: Date, default: null },
          ok: { type: Boolean, default: null },
          mensagem: { type: String, default: '' },
        },
        // Toggle on/off da integração (sem apagar a chave).
        ativo: {
          type: Boolean,
          default: false,
        },
        // Timestamp da última sincronização de reservas bem-sucedida
        // (atualizado pelo job sincronizacaoSmoobu ou pelo endpoint manual).
        ultima_sincronizacao: {
          type: Date,
          default: null,
        },
      },
    },

    // ----------------------------------------------------------------
    // HF6 — Rotinas de sincronização automática.
    // ----------------------------------------------------------------
    // Configurações que o cron job `sincronizacaoSmoobu` lê para decidir
    // se deve correr a sincronização para esta empresa.
    rotinas: {
      // Toggle global da sincronização automática (cron job).
      sincronizacao_automatica: {
        type: Boolean,
        default: false,
      },
      // Frequência da sincronização automática em horas (1, 6, 12, 24).
      // O cron job corre a cada hora e verifica se
      //   ultima_sincronizacao + frequencia_horas < agora
      // para decidir se dispara a sincronização desta empresa.
      frequencia_horas: {
        type: Number,
        default: 24,
        min: 1,
      },
    },
  },
  { timestamps: true }
);


// Kit de roupa limpa: regra geral da empresa. Sem este subdocumento usa-se REGRA_PADRAO (utils/kitRoupa.js).
// `versao` serve de controlo de concorrência entre gestores; os IDs das peças são estáveis e nunca reutilizados.
const pecaKitSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, match: /^[a-z0-9_-]{2,24}$/ },
    nome: { type: String, required: true, trim: true, minlength: 1, maxlength: 40 },
    nome_plural: { type: String, required: true, trim: true, minlength: 1, maxlength: 40 },
    por: { type: String, enum: ['quarto', 'hospede', 'casa'], required: true },
    qtd: { type: Number, required: true, min: 0, max: 10, validate: Number.isInteger },
    composicao: { type: String, default: '', trim: true, maxlength: 120 },
    ordem: { type: Number, default: 0, min: 0, max: 99, validate: Number.isInteger },
  },
  { _id: false }
);
empresaSchema.add({
  kit_roupa: {
    type: new mongoose.Schema(
      {
        versao: { type: Number, default: 0, min: 0 },
        hospedes_por_quarto: { type: Number, default: 2, min: 1, max: 6, validate: Number.isInteger },
        tipos_limpeza: {
          type: [String],
          default: ['normal', 'preparacao', 'profunda'],
          validate: (a) => a.every((t) => ['normal', 'intermedia', 'profunda', 'preparacao'].includes(t)),
        },
        pecas: {
          type: [pecaKitSchema],
          validate: [(a) => a.length >= 1 && a.length <= 20 && new Set(a.map((x) => x.id)).size === a.length, 'pecas: 1 a 20, ids únicos'],
        },
        avisar_tipologia_em_falta: { type: Boolean, default: true },
        congelar_apos_entrega: { type: Boolean, default: true },
        avisar_mais_hospedes: { type: Boolean, default: true },
        atualizado_em: { type: Date, default: null },
        atualizado_por: { type: mongoose.Schema.Types.ObjectId, ref: 'Utilizador', default: null },
      },
      { _id: false }
    ),
    default: undefined,
  },
});

module.exports = mongoose.model('Empresa', empresaSchema);
