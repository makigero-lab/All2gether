import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import vm from "node:vm";

const require = createRequire(import.meta.url);
const ts = require("typescript");
const src = readFileSync(new URL("./tema.ts", import.meta.url), "utf8");
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
const mod = { exports: {} };
new Function("module", "exports", js)(mod, mod.exports);
const { lerPreferencia, resolverEscuro, SCRIPT_TEMA } = mod.exports;

test("lerPreferencia: cookie ausente, desconhecido ou 'system' = Sistema", () => {
  assert.equal(lerPreferencia(""), "system");
  assert.equal(lerPreferencia("a=1; b=2"), "system");
  assert.equal(lerPreferencia("all2gether_theme=roxo"), "system");
  assert.equal(lerPreferencia("all2gether_theme=system"), "system");
});

test("lerPreferencia: claro e escuro, no meio de outros cookies", () => {
  assert.equal(lerPreferencia("x=1; all2gether_theme=dark; y=2"), "dark");
  assert.equal(lerPreferencia("all2gether_theme=light"), "light");
  assert.equal(lerPreferencia("xall2gether_theme=dark"), "system");
});

test("resolverEscuro: só 'system' segue o sistema", () => {
  assert.equal(resolverEscuro("dark", false), true);
  assert.equal(resolverEscuro("light", true), false);
  assert.equal(resolverEscuro("system", true), true);
  assert.equal(resolverEscuro("system", false), false);
});

// O script do <head> tem de dar o mesmo resultado que as funções acima.
function correrScript(cookie, sistemaEscuro) {
  const classes = new Set();
  const meta = { content: "", setAttribute(_, v) { this.content = v; } };
  const raiz = { classList: { add: (c) => classes.add(c) }, style: {} };
  const ctx = {
    document: { cookie, documentElement: raiz, querySelector: () => meta },
    window: { matchMedia: () => ({ matches: sistemaEscuro }) },
  };
  vm.runInNewContext(SCRIPT_TEMA, ctx);
  return { escuro: classes.has("dark"), esquema: raiz.style.colorScheme, barra: meta.content };
}

test("SCRIPT_TEMA: mesma regra que resolverEscuro", () => {
  for (const cookie of ["", "all2gether_theme=system", "all2gether_theme=dark", "all2gether_theme=light", "all2gether_theme=lixo"]) {
    for (const sis of [true, false]) {
      const r = correrScript(cookie, sis);
      assert.equal(r.escuro, resolverEscuro(lerPreferencia(cookie), sis), `${cookie} sis=${sis}`);
      assert.equal(r.esquema, r.escuro ? "dark" : "light");
      assert.equal(r.barra, r.escuro ? "#0B1216" : "#0B5D6B");
    }
  }
});

test("SCRIPT_TEMA: sem matchMedia ou com erro não rebenta (fica claro)", () => {
  const ctx = { document: { cookie: "", documentElement: { classList: { add() {} }, style: {} }, querySelector: () => null }, window: {} };
  assert.doesNotThrow(() => vm.runInNewContext(SCRIPT_TEMA, ctx));
});
