// Aplicativo completo com dados inventados e respostas prontas. Não usa a API do Claude nem grava nada em disco.
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { Banco } from "../core/banco.ts";
import { Capri } from "../core/capri.ts";
import { DIA, diaDoMes, HORA, relogioReal, somarDias, Tempo } from "../core/tempo.ts";
import { criarApp } from "../servidor/app.ts";
import { Google } from "../servidor/google.ts";
import { Pluggy } from "../servidor/pluggy.ts";
import { Deposito } from "../servidor/deposito.ts";
import { DepositoFalso, GoogleFalso, PluggyFalsa } from "./falsos.ts";
import { Login } from "../servidor/login.ts";
import { Push } from "../servidor/push.ts";
import { FUSO, simular, type Fala } from "./apoio.ts";
import { Autenticador } from "./autenticador.ts";

const PORTA = Number(process.env.CAPRI_PORTA) || 8788;
const endereco = new URL(`http://localhost:${PORTA}`);
const tempo = new Tempo(FUSO);
const hoje = tempo.dia(relogioReal());
const as = (hora: string, dia = hoje) => tempo.deLocal(`${dia}T${hora}`)!;
/** Na demonstração são sempre 10 da manhã quando ela começa. */
const desvio = as("10:00") - relogioReal();
const relogio = () => relogioReal() + desvio;

const falas: ((pedido: any) => Fala)[] = [];
falas.push(function responder(pedido) {
  falas.push(responder);
  return { ...resposta(pedido.messages.at(-1).content), ritmo: 40 };
});

function resposta(conteudo: string | { type: string }[]): Fala {
  if (typeof conteudo !== "string") {
    if (conteudo.some((b) => b.type === "image")) {
      return { blocos: [{ ferramenta: "registrar_gasto", entrada: { valor: 47.9, categoria: "Mercado", descricao: "Recibo da foto", dia: null } }] };
    }
    if (conteudo.some((b) => b.type === "document")) return { blocos: [{ texto: "Li o arquivo inteiro. Quer que eu resuma ou que eu ache alguma coisa nele?" }] };
    return { blocos: [{ texto: "Pronto. Confere aí e me diz se tá certo." }] };
  }
  const texto = conteudo.split("</contexto>").at(-1)!;
  if (/dentista|marca/i.test(texto)) {
    const dia = somarDias(hoje, 3);
    return { blocos: [
      { texto: "Achei um buraco no teu dia que cabe isso. " },
      { ferramenta: "propor_evento", entrada: { nome: "Dentista", inicio: `${dia}T12:15`, fim: `${dia}T13:00`, detalhe: null, avisar_min: 20, substitui: null } },
    ] };
  }
  const gasto = /gastei (\d+)/i.exec(texto);
  if (gasto) return { blocos: [{ ferramenta: "registrar_gasto", entrada: { valor: Number(gasto[1]), categoria: "Mercado", descricao: "Compra", dia: null } }] };
  if (/quanto/i.test(texto)) return { blocos: [{ texto: "R$ 870 no mês. O delivery passou R$ 90 do que tu combinou, e olha que tu que escolheu o número." }] };
  if (/erro/i.test(texto)) return { blocos: [], status: 500 };
  if (/hoje/i.test(texto)) return { blocos: [{ texto: "Hoje tem reunião às 11h e academia às 18h30.\n\nE o e-mail da faculdade continua lá, te olhando." }] };
  return { blocos: [{ texto: "Isso aqui é a demonstração, então eu só sei umas falas prontas. Tenta “marca o dentista” ou “gastei 32 no mercado”." }] };
}

const banco = new Banco(":memory:");
const capri = new Capri({ banco, tempo, cliente: simular(falas).cliente, modelo: "claude-opus-5-6", tetoDolares: 10, relogio });
const { agenda, dinheiro, conversa } = capri;

const marcar = (nome: string, detalhe: string, de: string, ate: string) => {
  const id = agenda.proporMarcar({ nome, detalhe, inicio: as(de), fim: as(ate), avisar_min: 20, substitui: null }, as("07:00"));
  agenda.resolver(id, true, as("07:05"), true);
};
marcar("Café com a Bia", "Padaria da esquina", "08:00", "08:45");
marcar("Reunião do projeto", "Online", "11:00", "12:00");
marcar("Academia", "Treino de perna", "18:30", "19:30");
agenda.criarTarefa("Responder o e-mail da faculdade", somarDias(hoje, -1), relogio() - 4 * DIA);
agenda.criarTarefa("Trocar o óleo da moto", somarDias(hoje, 2), relogio() - DIA);
agenda.criarTarefa("Comprar ração", null, relogio() - DIA);

const mes = [Number(hoje.slice(0, 4)), Number(hoje.slice(5, 7))] as const;
dinheiro.registrarGasto(48000, "Mercado", "Compra do mês", as("00:00", diaDoMes(...mes, 1)));
dinheiro.registrarGasto(39000, "Delivery", "Pedidos", as("00:00", diaDoMes(...mes, 1)));
dinheiro.definirLimite("Mercado", 60000);
dinheiro.definirLimite("Delivery", 30000);
dinheiro.criarConta("Internet", 11000, Number(somarDias(hoje, 3).slice(8)), relogio());
dinheiro.criarConta("Aluguel", 120000, 5, relogio());
dinheiro.informarSaldo(195000, relogio());
dinheiro.definirMeta("Viagem", 300000, diaDoMes(mes[0], mes[1] + 6, 30), 85000);
dinheiro.definirMeta("Capacete novo", 90000, null, 90000);

conversa.adicionar("user", "Bom dia", relogio() - DIA - HORA, "celular");
conversa.adicionar("assistant", "Bom dia nada, tu sumiu ontem. Como foi o dia?", relogio() - DIA - HORA, "celular");
conversa.guardarMemoria("Prefere consulta e compromisso médico no horário de almoço.", "conversa", relogio() - 3 * DIA);
conversa.guardarMemoria("A Bia é a melhor amiga; café com ela não se desmarca.", "conversa", relogio() - DIA);

const login = new Login(banco, endereco, relogioReal);
const push = new Push(banco, capri.avisos, endereco, relogio);

// Ligações começam desligadas. Na tela, qualquer chave no formato certo serve; o banco é o itemId abaixo.
const googleFalso = new GoogleFalso();
const evento = (id: string, nome: string, de: string, ate: string, dia = hoje) => googleFalso.por(id, {
  summary: nome, start: { dateTime: `${dia}T${de}:00-03:00` }, end: { dateTime: `${dia}T${ate}:00-03:00` },
});
evento("almoco", "Almoço com o time", "12:30", "13:30");
evento("moto", "Revisão da moto", "09:00", "10:00", somarDias(hoje, 2));
const pluggyFalsa = new PluggyFalsa();
const gasto = (id: string, valor: number, dias: number, description: string) => ({
  id, type: "DEBIT", amount: -valor, date: `${somarDias(hoje, -dias)}T15:00:00.000Z`, description, status: "POSTED",
});
const lidoEm = new Date((relogio() - HORA) * 1000).toISOString();
pluggyFalsa.bancos.set("aaaaaaaa-2222-4333-8444-555555555555", {
  item: { status: "UPDATED", connector: { name: "Banco Azul" }, lastUpdatedAt: lidoEm },
  contas: [
    { id: "corrente", subtype: "CHECKING_ACCOUNT", balance: 2640.75, currencyCode: "BRL" },
    { id: "guardado", subtype: "SAVINGS_ACCOUNT", balance: 1500, currencyCode: "BRL" },
    { id: "cartao", subtype: "CREDIT_CARD", balance: 412.3, currencyCode: "BRL", creditData: { balanceDueDate: `${somarDias(hoje, 4)}T00:00:00.000Z` } },
  ],
});
pluggyFalsa.movimentos.set("corrente", [gasto("d1", 32.9, 1, "MERCADO DO BAIRRO"), gasto("d2", 60, 2, "POSTO SHELL")]);
pluggyFalsa.movimentos.set("cartao", [{ ...gasto("d3", 58.4, 1, "IFOOD *PIZZARIA"), amount: 58.4 }]);
const google = new Google(banco, agenda, tempo, endereco, relogio, googleFalso.fetch);
const pluggy = new Pluggy(banco, dinheiro, tempo, relogio, pluggyFalsa.fetch);
const deposito = new Deposito(banco, tempo, relogio, new DepositoFalso().fetch);
const app = criarApp({ capri, login, push, google, pluggy, deposito, endereco });

/** Entra com uma passkey de mentira e devolve o cookie da sessão. */
async function sessao(): Promise<string> {
  const convite = login.convidar().split("convite=")[1]!;
  const pedir = (caminho: string, corpo: unknown) => app.request(`/api${caminho}`, {
    method: "POST", headers: { Origin: endereco.origin, "Content-Type": "application/json" }, body: JSON.stringify(corpo),
  });
  const opcoes = await (await pedir("/cadastro/opcoes", { convite })).json();
  const resposta = await pedir("/cadastro", { convite, resposta: new Autenticador(endereco.origin).cadastrar(opcoes) });
  return resposta.headers.get("Set-Cookie")!;
}

const cookie = await sessao();
const fora = new Hono();
fora.get("/demo", (c) => {
  c.header("Set-Cookie", cookie);
  return c.redirect("/");
});
fora.route("/", app);
setInterval(() => {
  capri.avisos.verificar(relogio());
  void push.entregar();
}, 5000);
serve({ fetch: fora.fetch, port: PORTA, hostname: "127.0.0.1" }, () => console.log(`Demonstração em ${endereco.origin}/demo`));
