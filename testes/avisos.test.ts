import assert from "node:assert/strict";
import { test } from "node:test";
import type { Preferencias } from "../core/avisos.ts";
import { diz, local, montar, SEGUNDA_10H, usa } from "./apoio.ts";

function preparar(mudar: (p: Preferencias) => void = () => {}, agora = SEGUNDA_10H) {
  const casa = montar([], { agora });
  const { avisos } = casa.capri;
  const preferencias = avisos.preferencias();
  for (const regra of Object.keys(preferencias.regras) as (keyof Preferencias["regras"])[]) preferencias.regras[regra] = false;
  mudar(preferencias);
  avisos.salvarPreferencias(preferencias);
  /** Avança o relógio e devolve só o que saiu nessa rodada. */
  const em = (texto: string) => {
    casa.relogio.agora = local(texto);
    avisos.verificar(casa.relogio.agora);
    const novos = avisos.pendentes(casa.relogio.agora);
    for (const { id } of novos) avisos.marcar(id, "enviado");
    return novos.map((a) => a.texto);
  };
  return { ...casa, ...casa.capri, em };
}

function marcar({ agenda }: ReturnType<typeof preparar>, nome: string, inicio: string, avisar_min = 20) {
  const quando = local(inicio);
  const id = agenda.proporMarcar({ nome, detalhe: "", inicio: quando, fim: quando + 3600, avisar_min, substitui: null }, SEGUNDA_10H);
  agenda.resolver(id, true, SEGUNDA_10H, true);
}

test("lembrete sai na hora, uma vez, e aparece na conversa", () => {
  const { agenda, em, conversa } = preparar();
  agenda.criarLembrete("ligar pro banco", local("2026-12-28T14:00"), "nunca", false);
  assert.deepEqual(em("2026-12-28T13:59"), []);
  assert.deepEqual(em("2026-12-28T14:00"), ["Lembrete: ligar pro banco"]);
  assert.deepEqual(em("2026-12-28T14:01"), []);
  assert.deepEqual(conversa.recentes(5).map((m) => [m.papel, m.texto]), [["assistant", "Lembrete: ligar pro banco"]]);
});

test("lembrete atrasado diz para quando era", () => {
  const { agenda, em } = preparar();
  agenda.criarLembrete("ligar pro banco", local("2026-12-28T14:00"), "nunca", false);
  assert.deepEqual(em("2026-12-29T09:00"), ["Lembrete: ligar pro banco (era pra ontem 14:00)"]);
});

test("lembrete que se repete anda sem acumular, e o mensal respeita o fim do mês", () => {
  const { agenda, em } = preparar();
  agenda.criarLembrete("remédio", local("2026-12-28T20:00"), "dia", false);
  assert.equal(em("2026-12-31T21:00").length, 1);
  assert.deepEqual(agenda.lembretes().map((l) => l.quando), [local("2027-01-01T20:00")]);
  const outro = preparar();
  outro.agenda.criarLembrete("fatura", local("2027-01-31T09:00"), "mes", false);
  outro.em("2027-01-31T09:00");
  assert.equal(outro.agenda.lembretes()[0]!.quando, local("2027-02-28T09:00"));
  outro.em("2027-02-28T09:00");
  assert.equal(outro.agenda.lembretes()[0]!.quando, local("2027-03-31T09:00"));
});

test("silêncio segura o lembrete até de manhã, menos o que ele mandou furar", () => {
  const { agenda, em } = preparar();
  agenda.criarLembrete("comum", local("2026-12-29T02:00"), "nunca", false);
  agenda.criarLembrete("remédio da madrugada", local("2026-12-29T02:00"), "nunca", true);
  assert.deepEqual(em("2026-12-29T02:00"), ["Lembrete: remédio da madrugada"]);
  assert.deepEqual(em("2026-12-29T07:59"), []);
  assert.deepEqual(em("2026-12-29T08:00"), ["Lembrete: comum (era pra 02:00)"]);
});

test("a ferramenta de lembrete pergunta antes de marcar dentro do silêncio", async () => {
  const dentro = { texto: "x", quando: "2026-12-29T02:00", repetir: "nunca", furar_silencio: false };
  const { falar, pedidos, capri } = montar([
    usa("criar_lembrete", dentro), diz("Te chamo mesmo assim?"),
    usa("criar_lembrete", { ...dentro, furar_silencio: true }), diz("Fechou."),
  ]);
  await falar("me acorda às 2h");
  assert.match(pedidos[1].messages.at(-1).content[0].content, /cai no silêncio/);
  assert.equal(capri.agenda.lembretes().length, 0);
  await falar("sim");
  assert.equal(capri.agenda.lembretes().length, 1);
});

test("hora de sair avisa na antecedência combinada, até no silêncio", () => {
  const casa = preparar((p) => { p.regras.sair = true; });
  marcar(casa, "Voo", "2026-12-29T06:00", 90);
  assert.deepEqual(casa.em("2026-12-29T04:29"), []);
  assert.deepEqual(casa.em("2026-12-29T04:30"), ["Voo às 06:00. Faltam 1 h 30 min. Bora se mexer."]);
  assert.deepEqual(casa.em("2026-12-29T04:31"), []);
});

test("regra desligada não avisa", () => {
  const casa = preparar();
  marcar(casa, "Dentista", "2026-12-28T15:00");
  casa.agenda.criarTarefa("Parada", null, local("2026-12-01T10:00"));
  assert.deepEqual(casa.em("2026-12-28T14:50"), []);
});

test("tarefa parada: o texto e a paciência seguem o nível", () => {
  const casos = [
    ["leve", 4, []], ["leve", 5, ['Oi! "Responder o e-mail" ainda tá na lista. Quer ver isso hoje?']],
    ["normal", 3, ['Bora resolver "Responder o e-mail"? Já são 3 dias enrolando.']],
    ["semdo", 2, ['Já são 2 dias, mano. "Responder o e-mail". Para de enrolar e faz essa porra agora.']], ["semdo", 1, []],
  ] as const;
  for (const [nivel, dias, esperado] of casos) {
    const { agenda, em } = preparar((p) => { p.nivel = nivel; p.regras.parada = true; });
    agenda.criarTarefa("Responder o e-mail", null, SEGUNDA_10H - dias * 86400);
    assert.deepEqual(em("2026-12-28T10:00"), esperado, `${nivel} ${dias}`);
  }
});

test("puxões ficam espaçados, limitados por dia e só em horário decente", () => {
  const { agenda, em } = preparar((p) => { p.regras.parada = true; });
  for (const nome of ["A", "B", "C"]) agenda.criarTarefa(nome, null, local("2026-12-20T10:00"));
  assert.equal(em("2026-12-28T08:30").length, 0);
  assert.equal(em("2026-12-28T09:00").length, 1);
  assert.equal(em("2026-12-28T11:59").length, 0);
  assert.equal(em("2026-12-28T12:01").length, 1);
  assert.equal(em("2026-12-28T16:00").length, 0);
  assert.equal(em("2026-12-29T21:30").length, 0);
});

test("no máximo 5 avisos por conta dela, mas lembrete pedido nunca é engolido", () => {
  const { agenda, dinheiro, em } = preparar((p) => { p.regras.limite = true; });
  for (let i = 1; i <= 6; i++) agenda.criarLembrete(`n${i}`, local("2026-12-28T14:00"), "nunca", false);
  dinheiro.definirLimite("Delivery", 100);
  dinheiro.registrarGasto(200, "delivery", "pizza", local("2026-12-28T12:00"));
  assert.equal(em("2026-12-28T14:00").length, 6);
  assert.deepEqual(em("2026-12-29T10:00"), ["Delivery passou R$ 1 do combinado. Segura a mão até virar o mês."]);
  assert.deepEqual(em("2026-12-30T10:00"), []);
});

test("sumiço só à noite e só se ele não falou no dia", () => {
  const { conversa, em } = preparar((p) => { p.regras.sumiu = true; });
  assert.deepEqual(em("2026-12-28T20:30"), []);
  conversa.adicionar("user", "oi", local("2026-12-29T09:00"), "celular", { chave: "a" });
  assert.deepEqual(em("2026-12-29T20:30"), []);
  assert.deepEqual(em("2026-12-30T19:59"), []);
  assert.deepEqual(em("2026-12-30T20:00"), ["Sumiu hoje, hein? Me conta como foi o dia."]);
  assert.deepEqual(em("2026-12-30T21:00"), []);
});

test("bom dia resume o dia quando o silêncio acaba, e fica quieto se não há nada", () => {
  const casa = preparar((p) => { p.regras.manha = true; });
  assert.deepEqual(casa.em("2026-12-29T08:00"), []);
  marcar(casa, "Dentista", "2026-12-30T15:00");
  casa.agenda.criarTarefa("Pagar o boleto", "2026-12-30", SEGUNDA_10H);
  assert.deepEqual(casa.em("2026-12-30T07:59"), []);
  assert.deepEqual(casa.em("2026-12-30T08:00"), ["Bom dia. Hoje: 15:00 Dentista. Pra não passar de hoje: Pagar o boleto."]);
});

test("à noite ela conta o que ele fez, sem inventar e sem repetir a pergunta do sumiço", () => {
  const casa = preparar((p) => { p.regras.noite = true; });
  const { agenda, conversa, dinheiro, avisos, em } = casa;
  assert.deepEqual(em("2026-12-28T21:00"), [], "dia vazio não vira aviso");

  marcar(casa, "Dentista", "2026-12-29T15:00");
  marcar(casa, "Jantar", "2026-12-29T20:30");
  agenda.concluirTarefa(agenda.criarTarefa("Pagar o boleto", null, SEGUNDA_10H), local("2026-12-28T23:00"));
  agenda.concluirTarefa(agenda.criarTarefa("Trocar o óleo", null, SEGUNDA_10H), local("2026-12-29T11:00"));
  dinheiro.registrarGasto(9900, "Mercado", "ontem", local("2026-12-28T22:00"));
  dinheiro.registrarGasto(4550, "Mercado", "feira", local("2026-12-29T12:00"));
  assert.deepEqual(em("2026-12-29T20:59"), []);
  assert.deepEqual(em("2026-12-29T21:00"), ["Teu dia. Riscou da lista: Trocar o óleo. Teve: Dentista. Gastou R$ 45,50."]);
  assert.deepEqual(em("2026-12-29T22:00"), []);

  const pref = avisos.preferencias();
  avisos.salvarPreferencias({ ...pref, silencio: { de: 21, ate: 8 } });
  dinheiro.registrarGasto(1000, "Lazer", "cinema", local("2026-12-30T12:00"));
  assert.deepEqual(em("2026-12-30T20:00"), ["Teu dia. Gastou R$ 10."], "silêncio às 21h adianta a mensagem");

  avisos.salvarPreferencias({ ...pref, regras: { ...pref.regras, sumiu: true } });
  conversa.adicionar("user", "oi", local("2026-12-30T21:00"), "celular", { chave: "a" });
  dinheiro.registrarGasto(1000, "Lazer", "cinema", local("2026-12-31T12:00"));
  assert.equal(em("2026-12-31T20:00").length, 1);
  assert.deepEqual(em("2026-12-31T21:00"), []);
});

test("silêncio vale atravessando a meia-noite, no mesmo dia, e desligado", () => {
  const { avisos } = preparar();
  const as = (h: string) => local(`2026-12-28T${h}`);
  assert.deepEqual(["22:59", "23:00", "07:59", "08:00"].map((h) => avisos.emSilencio(as(h), { de: 23, ate: 8 })), [false, true, true, false]);
  assert.deepEqual(["12:59", "13:00", "14:59", "15:00"].map((h) => avisos.emSilencio(as(h), { de: 13, ate: 15 })), [false, true, true, false]);
  assert.equal(avisos.emSilencio(as("03:00"), { de: 0, ate: 0 }), false);
});
