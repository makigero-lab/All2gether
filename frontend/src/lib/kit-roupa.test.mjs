import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const src = readFileSync(new URL("./kit-roupa.ts", import.meta.url), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const mod = { exports: {} };
new Function("module", "exports", js)(mod, mod.exports);
const K = mod.exports;

const L = (peca_id, nome, plural, previsto, entregue = 0) => ({ peca_id, nome, nome_plural: plural, previsto, entregue, falta: Math.max(0, previsto - entregue) });
const linhas = (e = [0, 0, 0, 0]) => [
  L("cama", "Jogo de cama", "Jogos de cama", 3, e[0]),
  L("banho", "Toalha de banho", "Toalhas de banho", 6, e[1]),
  L("rosto", "Toalha de rosto", "Toalhas de rosto", 6, e[2]),
  L("tapete", "Tapete de banho", "Tapetes de banho", 1, e[3]),
];
const kit = (estado, ls) => ({ estado, legado: false, linhas: ls, rev: 2, total_previsto: 16 });

test("frase: em falta, entregue e em parte (singular e plural)", () => {
  assert.equal(K.fraseKit(kit("falta", linhas())), "Em falta: serão entregues 3 jogos de cama, 6 toalhas de banho, 6 toalhas de rosto e 1 tapete de banho.");
  assert.equal(K.fraseKit(kit("entregue", linhas([3, 6, 6, 1]))), "Entregue: 3 jogos de cama, 6 toalhas de banho, 6 toalhas de rosto e 1 tapete de banho.");
  assert.equal(K.fraseKit(kit("parcial", linhas([3, 5, 6, 0]))), "Entregue em parte: falta 1 toalha de banho e 1 tapete de banho.");
  assert.equal(K.fraseKit({ ...kit("entregue", null), legado: true }), "Entregue.");
});

test("nomes: curtos para as peças de série, completos para as outras", () => {
  assert.equal(K.nomeCurto(L("banho", "Toalha de banho", "Toalhas de banho", 2), 2), "banho");
  assert.equal(K.nomeCurto(L("cama", "Jogo de cama", "Jogos de cama", 2), 1), "jogo de cama");
  assert.equal(K.nomeCurto(L("p1234abcd", "Roupão", "Roupões", 2), 2), "roupões");
  assert.equal(K.textoPecas(1), "1 peça");
  assert.equal(K.textoPecas(16), "16 peças");
});

test("ajustar quantidade respeita 0 e previsto + 3", () => {
  assert.equal(K.ajustarQuantidade(0, -1, 4), 0);
  assert.equal(K.ajustarQuantidade(7, 1, 4), 7);
  assert.equal(K.ajustarQuantidade(3, 1, 4), 4);
});

test("corpos dos pedidos: levam o rev e as linhas vistas; corrigir completa em falta com 0", () => {
  const k = kit("falta", linhas());
  assert.deepEqual(K.corpoEntregar(k).entregue.map((e) => e.qtd), [3, 6, 6, 1]);
  assert.equal(K.corpoEntregar(k).rev, 2);
  assert.deepEqual(K.corpoCorrigir(k, { cama: 2 }).entregue.map((e) => e.qtd), [2, 0, 0, 0]);
  assert.deepEqual(K.corpoDesfazer(k), { acao: "desfazer", rev: 2 });
  assert.deepEqual(Object.values(K.quantidadesIniciais(k)), [3, 6, 6, 1]);
  assert.deepEqual(Object.values(K.quantidadesIniciais(kit("parcial", linhas([2, 3, 4, 0])))), [2, 3, 4, 0]);
});

test("carrinha do dia: dia de Lisboa, canceladas fora, concluídas não contam por levar", () => {
  const t = (data, estado, k) => ({ data, estado, kit: k });
  const a = t("2026-12-07T10:00:00Z", "atribuida", kit("falta", linhas()));
  const b = t("2026-12-07T11:00:00Z", "atribuida", kit("entregue", linhas([3, 6, 6, 1])));
  const c = t("2026-12-07T12:00:00Z", "cancelada", kit("falta", linhas()));
  const d = t("2026-12-07T12:00:00Z", "concluida", kit("falta", linhas()));
  const e = t("2026-12-08T10:00:00Z", "atribuida", kit("falta", linhas()));
  const f = t("2026-12-07T23:30:00Z", "atribuida", kit("falta", linhas())); // Lisboa no inverno = 23:30, ainda dia 7
  const r = K.carrinhaDoDia([a, b, c, d, e, f], "2026-12-07");
  assert.equal(r.casas, 4);
  assert.equal(r.casas_entregues, 1);
  assert.equal(r.pecas_previstas, 64);
  assert.equal(r.pecas_por_levar, 32);
  assert.equal(K.percentagemLevada(r), 50);
  assert.equal(K.percentagemLevada({ pecas_previstas: 0, pecas_por_levar: 0 }), 100);
});

test("pré-visualização: T0, T3 com 6, desconhecida e ajuste", () => {
  const regra = { hospedes_por_quarto: 2, pecas: [
    { id: "cama", nome: "", nome_plural: "", por: "quarto", qtd: 1 },
    { id: "banho", nome: "", nome_plural: "", por: "hospede", qtd: 1 },
    { id: "tapete", nome: "", nome_plural: "", por: "casa", qtd: 1 },
  ] };
  assert.deepEqual(K.calcularPreVisualizacao(regra, 0, 2).quantidades, [1, 2, 1]);
  assert.deepEqual(K.calcularPreVisualizacao(regra, 3, 6).quantidades, [3, 6, 1]);
  const d = K.calcularPreVisualizacao(regra, null, 3);
  assert.equal(d.quartos, 2);
  assert.equal(d.estimado, true);
  assert.deepEqual(K.calcularPreVisualizacao(regra, 2, 4, { cama: 1, tapete: -5 }).quantidades, [3, 4, 0]);
  assert.equal(K.calcularPreVisualizacao(regra, null, null).hospedes, 2);
});
