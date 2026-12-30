import assert from "node:assert/strict";
import { test } from "node:test";
import { NaoDa } from "../core/agenda.ts";
import { diz, local, montar, SEGUNDA_10H, usa } from "./apoio.ts";

const moto = {
  nome: "Buscar a moto", inicio: "2026-12-30T12:15", fim: "2026-12-30T13:00", detalhe: null, avisar_min: 20, substitui: null,
};

test("compromisso só entra na agenda depois do toque em Marcar", async () => {
  const { capri, falar, relogio } = montar([usa("propor_evento", moto), diz("Que tal quarta?")]);
  const { fim } = await falar("marca de buscar a moto");
  const cartao = fim!.cartoes[0]!;
  assert.deepEqual(
    [cartao.titulo, cartao.quando, cartao.situacao], ["Buscar a moto", "Quarta, 30 de dezembro, 12:15 às 13:00", "proposta"],
  );
  assert.equal(capri.agenda.eventos(SEGUNDA_10H, local("2027-01-05T00:00")).length, 0);

  const depois = capri.agenda.resolver(cartao.id, true, relogio.agora, true);
  assert.equal(depois.resultado, "Marcado: quarta, 12:15. Te aviso 20 min antes, e não adianta silenciar.");
  // Toque repetido e arrependimento tardio não duplicam nem desfazem.
  capri.agenda.resolver(cartao.id, true, relogio.agora, true);
  assert.equal(capri.agenda.resolver(cartao.id, false, relogio.agora, true).situacao, "confirmada");
  assert.equal(capri.agenda.eventos(SEGUNDA_10H, local("2027-01-05T00:00")).length, 1);
  assert.equal(capri.naTela(capri.conversa.recentes(1))[0]!.cartoes[0]!.situacao, "confirmada");
});

test("Outro dia recusa, e cartão com horário vencido não marca", async () => {
  const { capri, falar, relogio } = montar([usa("propor_evento", moto), diz("Quarta?"), usa("propor_evento", moto), diz("E agora?")]);
  const recusado = (await falar("a")).fim!.cartoes[0]!;
  assert.equal(capri.agenda.resolver(recusado.id, false, relogio.agora, true).situacao, "recusada");
  const vencido = (await falar("b")).fim!.cartoes[0]!;
  relogio.agora = local("2026-12-30T12:16");
  assert.throws(() => capri.agenda.resolver(vencido.id, true, relogio.agora, true), NaoDa);
  assert.equal(capri.agenda.eventos(0, local("2027-01-05T00:00")).length, 0);
});

test("remarcar troca o compromisso antigo, e desmarcar também pede toque", async () => {
  const { capri, falar, relogio } = montar([
    usa("propor_evento", moto), diz("Quarta?"),
    usa("propor_evento", { ...moto, inicio: "2026-12-31T09:00", fim: "2026-12-31T10:00", substitui: 1 }), diz("Quinta então?"),
    usa("propor_desmarcar", { id: 2 }), diz("Tiro?"),
  ]);
  const ativos = () => capri.agenda.eventos(SEGUNDA_10H, local("2027-01-05T00:00")).map((e) => capri.tempo.porExtenso(e.inicio));
  for (const esperado of [["quarta, 30 de dezembro de 2026, 12:15"], ["quinta, 31 de dezembro de 2026, 09:00"], []]) {
    const antes = ativos();
    const cartao = (await falar("vai")).fim!.cartoes[0]!;
    assert.deepEqual(ativos(), antes);
    capri.agenda.resolver(cartao.id, true, relogio.agora, true);
    assert.deepEqual(ativos(), esperado);
  }
});

test("proposta avisa o modelo quando bate com outro compromisso", async () => {
  const { capri, falar, pedidos, relogio } = montar([
    usa("propor_evento", moto), diz("Quarta?"),
    usa("propor_evento", { ...moto, nome: "Médico", inicio: "2026-12-30T12:30", fim: "2026-12-30T14:00" }), diz("Bate."),
  ]);
  capri.agenda.resolver((await falar("a")).fim!.cartoes[0]!.id, true, relogio.agora, true);
  await falar("b");
  assert.match(pedidos[3].messages.at(-1).content[0].content, /bate com Buscar a moto \(12:15 às 13:00\)/);
});

test("proposta no passado, sem fim ou longa demais volta como erro", async () => {
  for (const troca of [
    { inicio: "2026-12-28T09:00" }, { fim: "2026-12-30T12:15" }, { fim: "2027-01-02T12:15" }, { inicio: "amanhã" }, { substitui: 9 },
  ]) {
    const { falar, pedidos, capri } = montar([usa("propor_evento", { ...moto, ...troca }), diz("ops")]);
    const { fim } = await falar("marca");
    assert.equal(pedidos[1].messages.at(-1).content[0].is_error, true, JSON.stringify(troca));
    assert.deepEqual(fim!.cartoes, []);
    assert.equal(capri.agenda.decisoesDesde(0).length, 0);
  }
});

test("cartão de resposta que falhou não fica solto", async () => {
  const { capri, falar } = montar([usa("propor_evento", moto), { blocos: [], status: 500 }]);
  assert.ok((await falar("marca")).erro);
  assert.equal(capri.agenda.resolver(1, true, SEGUNDA_10H, true).situacao, "recusada");
  assert.equal(capri.agenda.eventos(0, local("2027-01-05T00:00")).length, 0);
});

test("tela Hoje mostra compromissos, tarefas de hoje e o que está parado", () => {
  const { capri } = montar();
  const { agenda } = capri;
  agenda.criarTarefa("Responder o e-mail", null, local("2026-12-24T10:00"));
  agenda.criarTarefa("Pagar o boleto", "2026-12-28", SEGUNDA_10H);
  agenda.criarTarefa("Só no ano que vem", "2027-01-20", SEGUNDA_10H);
  const cartao = agenda.proporMarcar({
    nome: "Dentista", detalhe: "Centro", inicio: local("2026-12-28T15:00"), fim: local("2026-12-28T16:00"), avisar_min: 20, substitui: null,
  }, SEGUNDA_10H);
  agenda.resolver(cartao, true, SEGUNDA_10H, true);

  const hoje = agenda.hoje(SEGUNDA_10H);
  assert.equal(hoje.titulo, "Só Dentista às 15h. O resto é teu.");
  assert.match(hoje.resumo, /"Responder o e-mail" tá parada faz 4 dias/);
  assert.deepEqual(hoje.eventos.map((e) => [e.hora, e.nome, e.info, e.proximo]), [["15:00", "Dentista", "Centro", true]]);
  const boleto = hoje.tarefas.find((t) => t.nome === "Pagar o boleto")!;
  assert.equal(boleto.prazo, "é hoje");
  agenda.concluirTarefa(boleto.id, SEGUNDA_10H);
  assert.equal(agenda.hoje(SEGUNDA_10H).tarefas.find((t) => t.id === boleto.id)!.feita, true);
  agenda.reabrirTarefa(boleto.id);
  assert.equal(agenda.hoje(SEGUNDA_10H).tarefas.find((t) => t.id === boleto.id)!.feita, false);
  // Feita ontem não aparece hoje.
  agenda.concluirTarefa(boleto.id, SEGUNDA_10H);
  assert.equal(agenda.hoje(local("2026-12-29T10:00")).tarefas.some((t) => t.id === boleto.id), false);
});
