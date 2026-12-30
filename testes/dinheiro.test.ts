import assert from "node:assert/strict";
import { test } from "node:test";
import { reais } from "../core/dinheiro.ts";
import { gastos } from "../core/precos.ts";
import { diz, local, montar, SEGUNDA_10H, usa } from "./apoio.ts";

test("valor livre desconta contas até o pagamento e gastos depois do saldo", () => {
  const { dinheiro } = montar().capri;
  assert.equal(dinheiro.resumo(SEGUNDA_10H).livre, null);
  dinheiro.registrarGasto(5000, "Mercado", "antes do saldo", SEGUNDA_10H);
  dinheiro.informarSaldo(200000, SEGUNDA_10H);
  dinheiro.definirDiaDoPagamento(5);
  dinheiro.criarConta("Internet", 11000, 30, SEGUNDA_10H);
  dinheiro.criarConta("Aluguel", 90000, 5, SEGUNDA_10H);
  dinheiro.criarConta("Academia", 9000, 10, SEGUNDA_10H);
  dinheiro.registrarGasto(9000, "Mercado", "feira", SEGUNDA_10H + 60);
  const r = dinheiro.resumo(SEGUNDA_10H + 60);
  assert.equal(r.pagamento, "2027-01-05");
  assert.equal(r.livre, 200000 - 11000 - 90000 - 9000);
  assert.equal(r.porDia, 10000);
  assert.equal(r.gasto, 14000);
  assert.deepEqual(r.contas.map((c) => [c.nome, c.vence]), [["Internet", "2026-12-30"], ["Aluguel", "2027-01-05"], ["Academia", "2027-01-10"]]);
});

test("pagar uma conta não muda o valor livre e joga o vencimento para o mês seguinte", () => {
  const { dinheiro } = montar().capri;
  dinheiro.informarSaldo(100000, SEGUNDA_10H);
  const id = dinheiro.criarConta("Internet", 11000, 30, SEGUNDA_10H);
  const antes = dinheiro.resumo(SEGUNDA_10H).livre;
  dinheiro.pagarConta(id, SEGUNDA_10H);
  const depois = dinheiro.resumo(SEGUNDA_10H);
  assert.equal(depois.livre, antes);
  assert.equal(depois.contas[0]!.vence, "2027-01-30");
});

test("categoria escrita de outro jeito é a mesma, e o limite acusa o excesso", () => {
  const { dinheiro } = montar().capri;
  dinheiro.definirLimite("Lazer", 10000);
  dinheiro.registrarGasto(12550, " LAZER ", "show", SEGUNDA_10H);
  assert.deepEqual(dinheiro.estourados(SEGUNDA_10H), [{ categoria: "Lazer", excesso: 2550 }]);
  assert.equal(reais(2550), "R$ 25,50");
  assert.deepEqual(dinheiro.estourados(local("2027-01-01T10:00")), []);
});

test("a conversa anota gasto em reais e devolve a conta pronta para o modelo", async () => {
  const { falar, pedidos, capri } = montar([
    usa("informar_saldo", { valor: 640 }), diz("Anotado."),
    usa("registrar_gasto", { valor: 39.9, categoria: "Delivery", descricao: "pizza", dia: null }), diz("De novo pizza?"),
  ]);
  await falar("tenho 640 na conta");
  await falar("gastei 39,90 na pizza");
  assert.equal(capri.dinheiro.ultimosGastos()[0]!.centavos, 3990);
  assert.match(pedidos[3].messages.at(-1).content[0].content, /Livre até terça, 5 de janeiro: R\$ 600,10/);
});

test("gasto zerado, no futuro ou com texto no valor volta como erro", async () => {
  const bom = { valor: 10, categoria: "Lazer", descricao: "x", dia: null };
  for (const troca of [{ valor: 0 }, { valor: -5 }, { valor: "10" }, { dia: "2026-12-29" }]) {
    const { falar, pedidos, capri } = montar([usa("registrar_gasto", { ...bom, ...troca }), diz("ops")]);
    await falar("gastei");
    assert.equal(pedidos[1].messages.at(-1).content[0].is_error, true, JSON.stringify(troca));
    assert.equal(capri.dinheiro.ultimosGastos().length, 0);
  }
});

test("custo por modelo, com cache e com o preço de contexto longo do Haiku", () => {
  const uso = (entrada: number, saida: number, escrita = 0, leitura = 0) =>
    ({ input_tokens: entrada, output_tokens: saida, cache_creation_input_tokens: escrita, cache_read_input_tokens: leitura }) as never;
  const dolares = (modelo: string, u: never) => Number(gastos(modelo, u)[0]!.dolares.toFixed(6));
  assert.equal(dolares("claude-opus-5-6", uso(1000, 1000, 1000, 1000)), 0.0292);
  assert.equal(dolares("claude-sonnet-5-6", uso(1000, 1000, 1000, 1000)), 0.0146);
  assert.equal(dolares("claude-haiku-5-5", uso(1000, 1000, 1000, 1000)), 0.000735);
  assert.equal(dolares("claude-haiku-5-5", uso(1000, 1000, 0, 100000)), 0.008);
});

test("meta: guardar sai do valor livre, não é gasto, e o ritmo sai do prazo", () => {
  const { dinheiro } = montar().capri;
  const id = dinheiro.definirMeta("Viagem", 300000, "2027-06-30", 50000);
  dinheiro.guardarNaMeta(id, 10000, SEGUNDA_10H);
  dinheiro.informarSaldo(100000, SEGUNDA_10H);
  assert.equal(dinheiro.resumo(SEGUNDA_10H).livre, 100000, "o que foi guardado antes já não está no saldo");
  dinheiro.guardarNaMeta(id, 20000, SEGUNDA_10H + 60);
  dinheiro.guardarNaMeta(id, -5000, SEGUNDA_10H + 120);
  const r = dinheiro.resumo(SEGUNDA_10H + 120);
  assert.equal(r.livre, 85000);
  assert.equal(r.gasto, 0);
  assert.deepEqual({ ...r.metas[0] }, { id, nome: "Viagem", alvo: 300000, guardado: 75000, ate: "2027-06-30", porMes: 37500 });

  assert.equal(dinheiro.definirMeta(" viagem", 200000, null, null), id, "mesmo nome é a mesma meta");
  assert.equal(dinheiro.definirMeta("Viagem", 200000, null, 90000), id);
  assert.deepEqual({ ...dinheiro.metas()[0] }, { id, nome: "Viagem", alvo: 200000, guardado: 90000, ate: null });
  assert.equal(dinheiro.resumo(SEGUNDA_10H + 120).livre, 85000, "corrigir o total não mexe no livre");
  dinheiro.apagarMeta(id);
  assert.deepEqual(dinheiro.metas(), []);
  assert.equal(dinheiro.resumo(SEGUNDA_10H + 120).livre, 85000, "apagar a meta não devolve o dinheiro");
});

test("meta pela conversa: valida, avisa quando bate e recusa tirar mais do que tem", async () => {
  const { falar, pedidos } = montar([
    usa("definir_meta", { nome: "Moto", valor: 100, ate: "2026-12-01", guardado: null }),
    usa("definir_meta", { nome: "Moto", valor: 100, ate: null, guardado: 40 }),
    usa("guardar_na_meta", { id: 1, valor: -50 }),
    usa("guardar_na_meta", { id: 1, valor: 60 }),
    diz("Bateu."),
  ]);
  await falar("quero juntar 100 pra moto");
  const respostas = pedidos.at(-1).messages.flatMap((m: any) => Array.isArray(m.content) ? m.content : [])
    .filter((b: any) => b.type === "tool_result").map((b: any) => JSON.stringify(b.content));
  assert.match(respostas[0], /Esse prazo já passou/);
  assert.match(respostas[1], /Moto, R\$ 40 de R\$ 100/);
  assert.match(respostas[2], /só há R\$ 40/);
  assert.match(respostas[3], /R\$ 100 de R\$ 100\. Meta batida/);
});
