import assert from "node:assert/strict";
import { test } from "node:test";
import { DIA, HORA } from "../core/tempo.ts";
import { Pluggy } from "../servidor/pluggy.ts";
import { diz, local, montar, usa } from "./apoio.ts";
import { PluggyFalsa } from "./falsos.ts";

const CLIENTE = "11111111-2222-4333-8444-555555555555";
const NU = "aaaaaaaa-2222-4333-8444-555555555555";
const ITAU = "bbbbbbbb-2222-4333-8444-555555555555";
const SEGREDO = "segredo-de-teste-da-pluggy";

let numero = 0;
const mov = (type: "DEBIT" | "CREDIT", valor: number, dia: string, description: string, resto = {}) => ({
  id: `t${++numero}`, type, amount: type === "DEBIT" ? -valor : valor, date: `${dia}T15:00:00.000Z`, description, status: "POSTED", ...resto,
});
const conta = (id: string, subtype: string, balance: number, resto = {}) => ({ id, subtype, balance, currencyCode: "BRL", ...resto });

function ligar(falas: Parameters<typeof montar>[0] = []) {
  const casa = montar(falas);
  const la = new PluggyFalsa();
  la.bancos.set(NU, {
    item: { status: "UPDATED", connector: { name: "Nubank" }, lastUpdatedAt: "2026-12-28T09:00:00.000Z" },
    contas: [conta("nu", "CHECKING_ACCOUNT", 2000.5), conta("nu-cartao", "CREDIT_CARD", 300, { creditData: { balanceDueDate: "2027-01-03T00:00:00.000Z" } })],
  });
  const { dinheiro } = casa.capri;
  const pluggy = new Pluggy(casa.capri.banco, dinheiro, casa.capri.tempo, () => casa.relogio.agora, la.fetch);
  const resumo = () => dinheiro.resumo(casa.relogio.agora);
  const gastos = () => dinheiro.ultimosGastos(50).map((g) => [g.descricao, g.categoria, g.centavos]);
  return { ...casa, la, pluggy, dinheiro, resumo, gastos, conectar: (itens = [NU]) => pluggy.ligar(CLIENTE, SEGREDO, itens) };
}

const calado = async (trabalho: () => Promise<unknown>) => {
  const { error } = console;
  console.error = () => {};
  try {
    return await trabalho();
  } finally {
    console.error = error;
  }
};

test("só entra o que foi gasto: fatura, estorno, entre contas, guardado e parcela futura ficam de fora", async () => {
  const { la, conectar, gastos, resumo } = ligar();
  la.porPagina = 2;
  la.bancos.set(ITAU, { item: { status: "UPDATED", connector: { name: "Itaú" } }, contas: [conta("itau", "CHECKING_ACCOUNT", 100)] });
  la.movimentos.set("nu", [
    mov("DEBIT", 54.9, "2026-12-20", "IFOOD *RESTAURANTE"),
    mov("DEBIT", 800, "2026-12-10", "Pagamento de fatura"),
    mov("DEBIT", 801, "2026-12-10", "Débito", { operationType: "PAGAMENTO_FATURA" }),
    mov("DEBIT", 250, "2026-12-12", "Pix enviado"),
    mov("DEBIT", 90, "2026-12-13", "Aplicação RDB"),
    mov("CREDIT", 5000, "2026-12-05", "Salário"),
  ]);
  la.movimentos.set("itau", [mov("CREDIT", 250, "2026-12-12", "Pix recebido")]);
  la.movimentos.set("nu-cartao", [
    { ...mov("DEBIT", 120, "2026-12-15", "SUPERMERCADO BOM"), amount: 120 },
    { ...mov("DEBIT", 70, "2026-12-16", "Loja Z"), amount: 70 },
    { ...mov("CREDIT", 70, "2026-12-17", "Estorno Loja Z"), amount: -70 },
    { ...mov("DEBIT", 99, "2027-01-16", "Celular 2/10"), amount: 99, status: "PENDING" },
    { ...mov("DEBIT", 50, "2026-11-20", "Farmácia"), amount: 50 },
  ]);
  await conectar([NU, ITAU]);
  assert.deepEqual(gastos().sort((a, b) => Number(a[2]) - Number(b[2])), [
    ["Farmácia", "Saúde", 5000], ["IFOOD *RESTAURANTE", "Delivery", 5490], ["SUPERMERCADO BOM", "Mercado", 12000],
  ]);
  assert.equal(resumo().gasto, 17490);
  assert.ok(la.pedidos.every(({ metodo, caminho }) => metodo === "GET" || caminho === "/auth"));
  assert.equal(la.pedidos.some(({ caminho }) => caminho === "/transactions"), false);
});

test("o valor livre bate com a conta feita na mão", async () => {
  const { la, dinheiro, relogio, conectar, resumo } = ligar();
  dinheiro.definirDiaDoPagamento(5);
  dinheiro.criarConta("Aluguel", 100000, 2, relogio.agora);
  la.movimentos.set("nu", []);
  await conectar();
  // 2.000,50 na conta, menos 300 da fatura que vence dia 3 e 1.000 de aluguel dia 2.
  assert.equal(resumo().livre, 70050);
  dinheiro.registrarGasto(5000, "Lazer", "Cinema", relogio.agora);
  assert.equal(resumo().livre, 65050);
  dinheiro.guardarNaMeta(dinheiro.definirMeta("Viagem", 300000, null, null), 15000, relogio.agora);
  assert.equal(resumo().livre, 50050, "guardado depois da leitura do banco também sai");
  assert.equal(resumo().banco.length, 2);
});

test("gasto que ele já contou não aparece duas vezes, nem quando o banco troca o número", async () => {
  const { la, pluggy, dinheiro, relogio, conectar, gastos } = ligar();
  dinheiro.registrarGasto(4200, "Comida fora", "Almoço com a Bia", relogio.agora);
  la.movimentos.set("nu", [mov("DEBIT", 42, "2026-12-28", "PAG*XPTO", { status: "PENDING", date: "2026-12-28T12:00:00.000Z" })]);
  await conectar();
  assert.deepEqual(gastos(), [["Almoço com a Bia", "Comida fora", 4200]]);
  la.movimentos.set("nu", [mov("DEBIT", 42, "2026-12-28", "XPTO LTDA", { date: "2026-12-28T12:30:00.000Z" })]);
  await pluggy.sincronizar(true);
  await pluggy.sincronizar(true);
  assert.deepEqual(gastos(), [["Almoço com a Bia", "Comida fora", 4200]]);
  la.movimentos.set("nu", []);
  await pluggy.sincronizar(true);
  assert.deepEqual(gastos(), []);
});

test("a correção de categoria vale para os iguais e para os próximos", async () => {
  const { la, pluggy, dinheiro, conectar, gastos } = ligar();
  la.movimentos.set("nu", [mov("DEBIT", 10, "2026-12-20", "BARBEARIA 01"), mov("DEBIT", 11, "2026-12-21", "BARBEARIA 02")]);
  await conectar();
  assert.deepEqual(gastos().map((g) => g[1]), ["Outros", "Outros"]);
  const { id } = dinheiro.ultimosGastos(1)[0]!;
  assert.equal(dinheiro.mudarCategoria(id, "Cuidado pessoal")!.mudou, 2);
  la.movimentos.get("nu")!.push(mov("DEBIT", 12, "2026-12-22", "BARBEARIA 03"));
  await pluggy.sincronizar(true);
  assert.deepEqual(gastos().map((g) => g[1]), Array(3).fill("Cuidado pessoal"));
});

test("a conversa vê o que veio do banco, corrige categoria e não aceita saldo por cima", async () => {
  const { la, pedidos, falar, conectar, gastos } = ligar([
    usa("consultar_dinheiro"), diz("tá aí"),
    usa("mudar_categoria", { id: 1, categoria: "Barba" }), diz("mudei"),
    usa("mudar_categoria", { id: 99, categoria: "Barba" }), diz("não achei"),
    usa("informar_saldo", { valor: 5 }), diz("vem do banco"),
  ]);
  la.movimentos.set("nu", [mov("DEBIT", 10, "2026-12-20", "BARBEARIA 01")]);
  await conectar();
  for (const fala of ["como tá a grana?", "isso é barba", "e o 99?", "tenho 5 reais"]) await falar(fala);
  const [visto, mudou, sumido, saldo] = [1, 3, 5, 7].map((i) => pedidos[i].messages.at(-1).content[0]);
  assert.match(visto.content, /saldo lido do banco/);
  assert.match(visto.content, /- Cartão Nubank[^\n]*: fatura de R\$ 300, vence domingo, 3 de janeiro/);
  assert.match(visto.content, /- 1: 2026-12-20, BARBEARIA 01, Outros, R\$ 10/);
  assert.match(mudou.content, /BARBEARIA 01 agora é Barba/);
  assert.deepEqual(gastos(), [["BARBEARIA 01", "Barba", 1000]]);
  assert.ok(sumido.is_error);
  assert.ok(saldo.is_error);
});

test("a conta mensal se paga sozinha quando sai do banco", async () => {
  const { la, dinheiro, relogio, conectar, gastos, resumo } = ligar();
  dinheiro.criarConta("Internet", 11000, 29, relogio.agora);
  la.movimentos.set("nu", [mov("DEBIT", 110, "2026-12-27", "VIVO FIBRA")]);
  await conectar();
  assert.deepEqual(gastos(), [["VIVO FIBRA", "Contas fixas", 11000]]);
  assert.equal(resumo().contas[0]!.vence, "2027-01-29");
});

test("conta que ele deu por paga antes de o banco lançar entra como conta fixa, e a outra de mesmo valor não se perde", async () => {
  const { la, pluggy, dinheiro, relogio, conectar, gastos, resumo } = ligar();
  await conectar();
  const internet = dinheiro.criarConta("Internet", 11000, 29, relogio.agora);
  dinheiro.criarConta("Academia", 11000, 30, relogio.agora);
  dinheiro.pagarConta(internet, relogio.agora);
  la.movimentos.set("nu", [mov("DEBIT", 110, "2026-12-27", "VIVO FIBRA"), mov("DEBIT", 110, "2026-12-27", "SMARTFIT")]);
  await pluggy.sincronizar(true);
  assert.deepEqual(gastos().map((g) => g[1]), ["Contas fixas", "Contas fixas"]);
  assert.deepEqual(resumo().contas.map((c) => [c.nome, c.vence]), [["Internet", "2027-01-29"], ["Academia", "2027-01-30"]]);
});

test("lê no máximo uma vez por hora; fora do ar, mantém o que tinha", async () => {
  const { la, pluggy, relogio, conectar, gastos } = ligar();
  la.movimentos.set("nu", [mov("DEBIT", 10, "2026-12-20", "Padaria")]);
  await conectar();
  await pluggy.sincronizar();
  const antes = la.pedidos.length;
  await pluggy.sincronizar();
  assert.equal(la.pedidos.length, antes);
  relogio.agora += 2 * HORA;
  la.fora = true;
  await assert.rejects(pluggy.sincronizar());
  assert.equal(gastos().length, 1);
  assert.deepEqual(pluggy.quedas(), []);
});

test("chave errada não é guardada, e o segredo não volta para a tela", async () => {
  const { la, pluggy, conectar } = ligar();
  la.recusa = "CLIENT_KEYS_UNAUTHORIZED";
  await assert.rejects(conectar(), /recusou/);
  assert.equal(pluggy.situacao().ligado, false);
  la.recusa = null;
  await assert.rejects(conectar([ITAU]), /não conhece o itemId que termina em 555555/);
  await assert.rejects(pluggy.ligar(CLIENTE, SEGREDO, ["qualquer"]), /itemId/);
  la.fora = true;
  await calado(() => assert.rejects(conectar(), /não respondeu/));
  la.fora = false;
  await conectar();
  assert.equal(pluggy.situacao().ligado, true);
  assert.doesNotMatch(JSON.stringify(pluggy.situacao()), new RegExp(`${SEGREDO}|${CLIENTE}`));
});

test("avisa quando o banco pede autorização, quando o segredo vence e quando está perto disso", async () => {
  const { la, pluggy, relogio, conectar } = ligar();
  await conectar();
  la.bancos.get(NU)!.item.status = "LOGIN_ERROR";
  await pluggy.sincronizar(true);
  const [queda] = pluggy.quedas();
  assert.match(queda!.texto, /Nubank: .*autorizar/);
  await pluggy.sincronizar(true);
  assert.equal(pluggy.quedas()[0]!.chave, queda!.chave);
  la.bancos.get(NU)!.item.status = "UPDATED";
  await pluggy.sincronizar(true);
  assert.deepEqual(pluggy.quedas(), []);
  relogio.agora += 175 * DIA;
  assert.match(pluggy.quedas()[0]!.texto, /180 dias/);
  la.recusa = "CLIENT_SECRET_EXPIRED";
  await pluggy.sincronizar(true);
  assert.match(pluggy.quedas()[0]!.texto, /venceu/);
});

test("desligar apaga o extrato e deixa o que ele contou", async () => {
  const { la, pluggy, dinheiro, conectar, gastos, resumo } = ligar();
  la.movimentos.set("nu", [mov("DEBIT", 10, "2026-12-20", "Padaria")]);
  await conectar();
  dinheiro.registrarGasto(700, "Lazer", "Sinuca", local("2026-12-27T20:00"));
  await pluggy.desligar();
  assert.deepEqual(gastos(), [["Sinuca", "Lazer", 700]]);
  assert.equal(resumo().banco.length, 0);
  assert.equal(pluggy.situacao().ligado, false);
});
