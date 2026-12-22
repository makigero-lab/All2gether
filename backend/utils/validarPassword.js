/**
 * Regras para uma password nova (criar conta ou mudar a password).
 *
 * - Mínimo 10 caracteres; máximo 72 bytes (o bcrypt ignora o que passar disso, em silêncio).
 * - Recusa as passwords mais comuns, sem distinguir maiúsculas: `dados/passwords-comuns.txt` é a lista pública
 *   SecLists «xato-net-10-million-passwords-10000» (as 10 000 mais usadas em fugas de dados; licença MIT,
 *   https://github.com/danielmiessler/SecLists, Passwords/Common-Credentials), mais umas palavras portuguesas e do
 *   próprio produto (PALAVRAS_LOCAIS).
 * - Recusa uma palavra comum seguida só de números/símbolos ("Dragon2024!", "benfica1904").
 * - Recusa padrões triviais: um só carácter repetido, um bloco curto repetido ("abcabcabca"), sequências
 *   ("1234567890", "abcdefghij") e filas do teclado ("qwertyuiop").
 * - Recusa a password que contém o email (parte antes do @) ou o nome da pessoa.
 *
 * Sem consulta em linha (Have I Been Pwned fica como opção futura).
 * Uso: `const r = validarPassword(pw, { email, nome }); if (!r.ok) return res.status(400).json({ erro: r.erro });`
 */
const fs = require('fs');
const path = require('path');

const MIN_CARACTERES = 10;
const MAX_BYTES = 72;

const MSG = {
  obrigatoria: 'A password é obrigatória.',
  curta: `A password deve ter pelo menos ${MIN_CARACTERES} caracteres.`,
  longa: `A password é demasiado longa (máximo ${MAX_BYTES} caracteres; letras com acento contam a dobrar).`,
  comum: 'Esta password é demasiado comum e fácil de adivinhar. Escolha outra, por exemplo três ou quatro palavras ao acaso.',
  padrao: 'Esta password é demasiado previsível (o mesmo carácter repetido ou uma sequência como 1234… ou qwerty…). Escolha outra.',
  pessoal: 'A password não pode conter o email nem o nome da pessoa.',
};

// Palavras que a lista internacional não apanha mas que qualquer atacante em Portugal tentaria.
const PALAVRAS_LOCAIS = [
  'all2gether', 'alltogether', 'palavrapasse', 'palavra-passe', 'senha', 'segredo', 'portugal', 'lisboa', 'porto',
  'benfica', 'sporting', 'fcporto', 'braga', 'algarve', 'alojamento', 'alojamentolocal', 'limpeza', 'limpezas',
  'airbnb', 'booking', 'smoobu', 'gestor', 'parceiro', 'fornecedor', 'lavandaria', 'staff', 'admin', 'administrador',
  'bemvindo', 'bem-vindo', 'obrigado', 'amor', 'saudade', 'cristiano', 'ronaldo', 'cr7',
];

let conjuntoComuns = null;
function comuns() {
  if (conjuntoComuns) return conjuntoComuns;
  const texto = fs.readFileSync(path.join(__dirname, 'dados', 'passwords-comuns.txt'), 'utf8');
  conjuntoComuns = new Set();
  for (const linha of texto.split(/\r?\n/)) {
    const p = linha.trim().toLowerCase();
    if (p) conjuntoComuns.add(p);
  }
  for (const p of PALAVRAS_LOCAIS) conjuntoComuns.add(p);
  return conjuntoComuns;
}

const SEQUENCIAS = (() => {
  const base = ['01234567890123456789', 'abcdefghijklmnopqrstuvwxyz', 'qwertyuiop', 'qwertzuiop', 'azertyuiop', 'asdfghjkl', 'zxcvbnm', '1qaz2wsx3edc4rfv5tgb6yhn7ujm8ik9ol0p'];
  return [...base, ...base.map((s) => [...s].reverse().join(''))];
})();

/** Um bloco de 1 a 3 caracteres repetido ("aaaaaaaaaa", "ababababab", "123123123123"). */
function eRepeticao(s) {
  for (let k = 1; k <= 3; k += 1) {
    const unidade = s.slice(0, k);
    if (unidade.repeat(Math.ceil(s.length / k)).slice(0, s.length) === s) return true;
  }
  return false;
}

function eSequencia(s) {
  return SEQUENCIAS.some((seq) => seq.includes(s));
}

/** "Dragon2024!" → "dragon": palavra comum com só números/símbolos no fim (ou no início). */
function baseSemEnfeites(s) {
  return s.replace(/[^a-z]+$/, '').replace(/^[^a-z]+/, '');
}

function partesPessoais({ email, nome } = {}) {
  const partes = [];
  if (typeof email === 'string') {
    const local = email.toLowerCase().trim().split('@')[0];
    if (local.length >= 4) partes.push(local);
  }
  if (typeof nome === 'string') {
    for (const palavra of nome.toLowerCase().trim().split(/\s+/)) if (palavra.length >= 4) partes.push(palavra);
  }
  return partes;
}

/**
 * Valida uma password nova. Devolve `{ ok: true }` ou `{ ok: false, erro }` (mensagem em português, pronta para o ecrã).
 * `contexto` opcional: `{ email, nome }` da pessoa a quem se define a password.
 */
function validarPassword(password, contexto = {}) {
  if (typeof password !== 'string' || password.trim() === '') return { ok: false, erro: MSG.obrigatoria };
  if ([...password].length < MIN_CARACTERES) return { ok: false, erro: MSG.curta };
  if (Buffer.byteLength(password, 'utf8') > MAX_BYTES) return { ok: false, erro: MSG.longa };

  const minusculas = password.toLowerCase();
  const lista = comuns();
  if (lista.has(minusculas) || lista.has(minusculas.trim())) return { ok: false, erro: MSG.comum };
  const base = baseSemEnfeites(minusculas);
  if (base.length >= 3 && base !== minusculas && lista.has(base)) return { ok: false, erro: MSG.comum };

  if (eRepeticao(minusculas) || eSequencia(minusculas)) return { ok: false, erro: MSG.padrao };
  // Com números/símbolos à volta continua trivial: "abcdefgh12", "aaaaaaaa!!".
  if (base.length >= 6 && base !== minusculas && (eRepeticao(base) || eSequencia(base))) return { ok: false, erro: MSG.padrao };

  if (partesPessoais(contexto).some((p) => minusculas.includes(p))) return { ok: false, erro: MSG.pessoal };

  return { ok: true };
}

module.exports = { validarPassword, MIN_CARACTERES, MAX_BYTES, MENSAGENS: MSG };
