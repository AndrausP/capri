import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { serve } from "@hono/node-server";
import { WebPushError } from "web-push";
import { Banco } from "../core/banco.ts";
import { DIA, HORA } from "../core/tempo.ts";
import { criarApp } from "../servidor/app.ts";
import { Login } from "../servidor/login.ts";
import { Push, type Inscricao } from "../servidor/push.ts";
import { copiar } from "../servidor/rotina.ts";
import { destrancar } from "../servidor/copia.ts";
import { Deposito } from "../servidor/deposito.ts";
import { Google } from "../servidor/google.ts";
import { Pluggy } from "../servidor/pluggy.ts";
import { DepositoFalso, GoogleFalso, PluggyFalsa } from "./falsos.ts";
import { diz, montar, SEGUNDA_10H, usa } from "./apoio.ts";
import { Autenticador } from "./autenticador.ts";

const ORIGEM = "https://capri.exemplo.com";

function ligar(...args: Parameters<typeof montar>) {
  const casa = montar(...args);
  const endereco = new URL(ORIGEM);
  const relogio = () => casa.relogio.agora;
  const login = new Login(casa.capri.banco, endereco, relogio);
  const enviados: { para: string; corpo: any }[] = [];
  const falhas = new Map<string, number>();
  const push = new Push(casa.capri.banco, casa.capri.avisos, endereco, relogio, async (inscricao, corpo) => {
    const falha = falhas.get(inscricao.endpoint);
    if (falha) throw new WebPushError("simulado", falha, {}, "", inscricao.endpoint);
    enviados.push({ para: inscricao.endpoint, corpo: JSON.parse(corpo) });
  });
  const [la, banco, balde] = [new GoogleFalso(), new PluggyFalsa(), new DepositoFalso()];
  const google = new Google(casa.capri.banco, casa.capri.agenda, casa.capri.tempo, endereco, relogio, la.fetch);
  const pluggy = new Pluggy(casa.capri.banco, casa.capri.dinheiro, casa.capri.tempo, relogio, banco.fetch);
  const deposito = new Deposito(casa.capri.banco, casa.capri.tempo, relogio, balde.fetch);
  const app = criarApp({ capri: casa.capri, login, push, google, pluggy, deposito, endereco });
  let cookie = "";
  const pedir = async (metodo: string, caminho: string, corpo?: unknown, cabecalhos: Record<string, string> = {}) => {
    const resposta = await app.request(`/api${caminho}`, {
      method: metodo,
      headers: { Origin: ORIGEM, "Content-Type": "application/json", ...(cookie && { Cookie: cookie }), ...cabecalhos },
      body: corpo === undefined ? undefined : JSON.stringify(corpo),
    });
    const novo = resposta.headers.get("Set-Cookie");
    if (novo) cookie = novo.split(";")[0]!;
    return resposta;
  };
  const cadastrar = async (convite = login.convidar().split("convite=")[1]!, passkey = new Autenticador(ORIGEM)) => {
    const opcoes = await pedir("POST", "/cadastro/opcoes", { convite });
    if (!opcoes.ok) return { resposta: opcoes, passkey };
    return { resposta: await pedir("POST", "/cadastro", { convite, resposta: passkey.cadastrar(await opcoes.json()) }), passkey };
  };
  const entrar = async (passkey: Autenticador, origem = ORIGEM) =>
    pedir("POST", "/entrar", passkey.entrar(await (await pedir("POST", "/entrar/opcoes")).json(), origem));
  return { ...casa, app, la, banco, balde, google, pluggy, login, push, enviados, falhas, pedir, cadastrar, entrar, cookie: () => cookie, esquecerCookie: () => { cookie = ""; } };
}

const calado = async (trabalho: () => Promise<void>) => {
  const { warn } = console;
  console.warn = () => {};
  try {
    await trabalho();
  } finally {
    console.warn = warn;
  }
};

test("sem sessão nada responde, a não ser o necessário para entrar", async () => {
  const { pedir } = ligar();
  const rotas = [
    ["GET", "/hoje"], ["GET", "/conversa"], ["GET", "/dinheiro"], ["GET", "/puxoes"], ["GET", "/memorias"], ["POST", "/conversa"],
    ["PUT", "/puxoes"], ["PUT", "/tarefas/1"], ["POST", "/cartoes/1"], ["DELETE", "/memorias/1"], ["POST", "/push"], ["POST", "/sair"],
    ["POST", "/push/testar"], ["POST", "/push/desligar"], ["POST", "/avisos/1/aberto"], ["GET", "/qualquer"],
    ["GET", "/ligacoes"], ["PUT", "/ligacoes/google"], ["POST", "/ligacoes/google/entrar"], ["DELETE", "/ligacoes/google"],
    ["PUT", "/ligacoes/banco"], ["POST", "/ligacoes/banco/ler"], ["DELETE", "/ligacoes/banco"], ["POST", "/copia"],
    ["PUT", "/ligacoes/copia"], ["POST", "/ligacoes/copia/enviar"], ["DELETE", "/ligacoes/copia"],
  ];
  for (const [metodo, rota] of rotas) {
    assert.equal((await pedir(metodo!, rota!, metodo === "GET" ? undefined : {})).status, 401, `${metodo} ${rota}`);
  }
  assert.equal((await pedir("GET", "/saude")).status, 200);
});

test("cadastro com convite, sessão protegida, sair e entrar de novo", async () => {
  const { pedir, cadastrar, entrar, relogio } = ligar();
  const { resposta, passkey } = await cadastrar();
  assert.equal(resposta.status, 200);
  assert.match(resposta.headers.get("Set-Cookie")!, /^__Host-capri=.*HttpOnly.*Secure.*SameSite=Strict/);
  assert.equal((await pedir("GET", "/hoje")).status, 200);
  await pedir("POST", "/sair");
  assert.equal((await pedir("GET", "/hoje")).status, 401);
  assert.equal((await entrar(passkey)).status, 200);
  assert.equal((await pedir("GET", "/hoje")).status, 200);
  relogio.agora += 90 * DIA;
  assert.equal((await pedir("GET", "/hoje")).status, 401);
});

test("convite não serve inventado, vencido nem duas vezes", async () => {
  const { cadastrar, login, relogio } = ligar();
  assert.equal((await cadastrar("inventado")).resposta.status, 403);
  const vencido = login.convidar().split("convite=")[1]!;
  relogio.agora += HORA;
  assert.equal((await cadastrar(vencido)).resposta.status, 403);
  const bom = login.convidar().split("convite=")[1]!;
  assert.equal((await cadastrar(bom)).resposta.status, 200);
  assert.equal((await cadastrar(bom)).resposta.status, 403);
});

test("dois cadastros ao mesmo tempo não gastam o mesmo convite", async () => {
  const { cadastrar, login, capri } = ligar();
  const convite = login.convidar().split("convite=")[1]!;
  const respostas = await Promise.all([cadastrar(convite), cadastrar(convite)]);
  assert.deepEqual(respostas.map((r) => r.resposta.status).sort(), [200, 403]);
  assert.equal(capri.banco.todos("SELECT id FROM passkeys").length, 1);
});

test("passkey de fora, de outro site, sem verificação ou com desafio repetido é barrada", async () => calado(async () => {
  const { cadastrar, entrar, pedir } = ligar();
  const { passkey } = await cadastrar();
  assert.equal((await entrar(new Autenticador(ORIGEM))).status, 403);
  assert.equal((await entrar(passkey, "https://outro.exemplo.com")).status, 403);
  passkey.verifica = false;
  assert.equal((await entrar(passkey)).status, 403);
  passkey.verifica = true;
  const resposta = passkey.entrar(await (await pedir("POST", "/entrar/opcoes")).json());
  assert.equal((await pedir("POST", "/entrar", resposta)).status, 200);
  assert.equal((await pedir("POST", "/entrar", resposta)).status, 403);
}));

test("pedido vindo de outro site é recusado mesmo com o cookie", async () => {
  const { cadastrar, pedir } = ligar();
  await cadastrar();
  assert.equal((await pedir("POST", "/sair", {}, { Origin: "https://mal.exemplo.com" })).status, 403);
  assert.equal((await pedir("GET", "/hoje")).status, 200);
});

test("códigos de sessão e convite não ficam legíveis no banco", async () => {
  const { cadastrar, login, capri } = ligar();
  const { resposta } = await cadastrar();
  const convite = login.convidar().split("convite=")[1]!;
  const sessao = resposta.headers.get("Set-Cookie")!.split(";")[0]!.split("=")[1]!;
  const banco = JSON.stringify([capri.banco.todos("SELECT * FROM sessoes"), capri.banco.todos("SELECT * FROM convites")]);
  assert.ok(!banco.includes(sessao) && !banco.includes(convite));
});

test("conversa transmitida, cartão tocado e tela Hoje atualizada", async () => {
  const evento = { nome: "Dentista", inicio: "2026-12-28T15:00", fim: "2026-12-28T16:00", detalhe: null, avisar_min: 20, substitui: null };
  const { cadastrar, pedir } = ligar([usa("propor_evento", evento), diz("Hoje às 15h?")]);
  await cadastrar();
  const resposta = await pedir("POST", "/conversa", { chave: "abcdefgh-1", texto: "marca dentista", tela: "celular" });
  assert.match(resposta.headers.get("Content-Type")!, /text\/event-stream/);
  const eventos = (await resposta.text()).trim().split("\n\n").map((e) => JSON.parse(e.replace("data: ", "")));
  const { mensagem } = eventos.at(-1);
  assert.equal(mensagem.texto, "Hoje às 15h?");
  const cartao = await (await pedir("POST", `/cartoes/${mensagem.cartoes[0].id}`, { confirmar: true })).json();
  assert.match(cartao.resultado, /^Marcado: segunda, 15:00/);
  const hoje = await (await pedir("GET", "/hoje")).json();
  assert.equal(hoje.eventos[0].nome, "Dentista");
  const { mensagens, emCurso } = await (await pedir("GET", "/conversa")).json();
  assert.deepEqual([mensagens.length, mensagens[1].cartoes[0].situacao, emCurso], [2, "confirmada", []]);
});

test("pedido malformado é recusado sem derrubar nada", async () => {
  const { cadastrar, pedir, capri } = ligar();
  await cadastrar();
  const preferencias = capri.avisos.preferencias();
  const ruins: [string, string, unknown][] = [
    ["POST", "/conversa", { chave: "abcdefgh", texto: " " }], ["POST", "/conversa", { chave: "x", texto: "oi" }],
    ["POST", "/conversa", { chave: "abcdefgh", texto: "a".repeat(8001) }], ["POST", "/conversa", []],
    ["PUT", "/puxoes", { ...preferencias, nivel: "brutal" }], ["PUT", "/puxoes", { ...preferencias, silencio: { de: 24, ate: 8 } }],
    ["PUT", "/puxoes", { nivel: "leve", silencio: { de: 1, ate: 2 } }], ["POST", "/cartoes/x", { confirmar: true }],
    ["POST", "/cartoes/1", { confirmar: "sim" }], ["POST", "/push", { endpoint: "https://push.apple.com/x" }],
  ];
  for (const [metodo, rota, corpo] of ruins) {
    assert.equal((await pedir(metodo, rota, corpo)).status, 400, `${rota} ${JSON.stringify(corpo).slice(0, 60)}`);
  }
  assert.equal((await pedir("POST", "/conversa", { texto: "a".repeat(70_000) })).status, 413);
  assert.equal((await pedir("PUT", "/puxoes", { ...preferencias, nivel: "semdo" })).status, 200);
  assert.equal(capri.avisos.preferencias().nivel, "semdo");
  assert.equal(capri.conversa.recentes(5).length, 0);
});

const inscricao = (endpoint: string): Inscricao => ({ endpoint, keys: { p256dh: "chave", auth: "auth" } });

test("push só aceita os serviços conhecidos", () => {
  const { push } = ligar();
  for (const ruim of [
    "http://web.push.apple.com/x", "https://169.254.169.254/x", "https://push.apple.com.mal.com/x", "https://malpush.apple.com/x",
    "https://web.push.apple.com:8080/x", "nada",
  ]) assert.equal(push.inscrever(inscricao(ruim)), false, ruim);
  assert.equal(push.inscrever(inscricao("https://web.push.apple.com/x")), true);
  assert.equal(push.inscrever(inscricao("https://fcm.googleapis.com/fcm/send/x")), true);
});

test("aviso vai para o aparelho; falha temporária tenta de novo e aparelho morto sai da lista", async () => calado(async () => {
  const { capri, push, enviados, falhas, relogio } = ligar();
  const [vivo, morto] = ["https://web.push.apple.com/vivo", "https://web.push.apple.com/morto"];
  push.inscrever(inscricao(vivo));
  push.inscrever(inscricao(morto));
  falhas.set(vivo, 503).set(morto, 410);
  capri.agenda.criarLembrete("água", SEGUNDA_10H, "nunca", false);
  capri.avisos.verificar(relogio.agora);
  await push.entregar();
  assert.equal(enviados.length, 0);
  assert.equal(push.aparelhos(), 1);
  falhas.clear();
  await push.entregar();
  await push.entregar();
  assert.deepEqual(enviados.map((e) => [e.para, e.corpo.texto]), [[vivo, "Lembrete: água"]]);
  assert.ok(enviados[0]!.corpo.id > 0);
}));

test("aviso velho demais não chega fora de hora", async () => {
  const { capri, push, enviados, relogio } = ligar();
  capri.agenda.criarLembrete("água", SEGUNDA_10H, "nunca", false);
  capri.avisos.verificar(relogio.agora);
  push.inscrever(inscricao("https://web.push.apple.com/x"));
  relogio.agora += 31 * 60;
  await push.entregar();
  assert.equal(enviados.length, 0);
});

test("resposta continua quando o aparelho desconecta no meio", async () => {
  let liberar = () => {};
  const espera = new Promise<void>((r) => { liberar = r; });
  const { app, cadastrar, capri } = ligar([{ blocos: [{ texto: "Resposta inteira." }], espera }]);
  const { resposta } = await cadastrar();
  const servidor = serve({ fetch: app.fetch, port: 0 });
  try {
    await new Promise((r) => servidor.once("listening", r));
    const { port } = servidor.address() as { port: number };
    const corte = new AbortController();
    const fluxo = await fetch(`http://localhost:${port}/api/conversa`, {
      method: "POST", signal: corte.signal, body: JSON.stringify({ chave: "abcdefgh-2", texto: "oi", tela: "pc" }),
      headers: { Origin: ORIGEM, Cookie: resposta.headers.get("Set-Cookie")!.split(";")[0]! },
    });
    await fluxo.body!.getReader().read();
    corte.abort();
    liberar();
    await capri.terminar();
    assert.equal(capri.conversa.recentes(1)[0]!.texto, "Resposta inteira.");
  } finally {
    servidor.close();
  }
});

test("uma cópia por dia, só as sete últimas, e a cópia abre", () => {
  const pasta = mkdtempSync(join(tmpdir(), "capri-"));
  try {
    const { capri } = montar();
    capri.conversa.guardarMemoria("Prefere café sem açúcar.", "conversa", SEGUNDA_10H);
    for (let d = 10; d <= 18; d++) copiar(capri.banco, pasta, `2026-12-${d}`);
    copiar(capri.banco, pasta, "2026-12-18");
    const copias = readdirSync(pasta).sort();
    assert.deepEqual([copias.length, copias[0], copias.at(-1)], [7, "capri-2026-12-12.db", "capri-2026-12-18.db"]);
    const copia = new Banco(join(pasta, copias.at(-1)!));
    assert.equal(copia.um<{ texto: string }>("SELECT texto FROM memorias")!.texto, "Prefere café sem açúcar.");
    copia.fechar();
  } finally {
    rmSync(pasta, { recursive: true, force: true });
  }
});

test("liga o Google pela tela: chave, ida, volta sem cookie e desligar", async () => {
  const { cadastrar, pedir, esquecerCookie, app, la } = ligar();
  const { resposta } = await cadastrar();
  const cookie = resposta.headers.get("Set-Cookie")!.split(";")[0]!;
  assert.equal((await pedir("POST", "/ligacoes/google/entrar")).status, 409);
  const { url } = await (await pedir("PUT", "/ligacoes/google", { id: " 1-a.apps.googleusercontent.com ", segredo: "GOCSPX-segredo-de-teste" })).json();
  const ida = new URL(url);
  assert.equal(ida.origin + ida.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(ida.searchParams.get("redirect_uri"), `${ORIGEM}/api/google/volta`);
  assert.equal(url.includes("GOCSPX"), false);

  esquecerCookie();
  const volta = (estado: string) => app.request(`/api/google/volta?state=${estado}&code=codigo`);
  assert.equal((await volta("outro")).headers.get("Location"), "/ligacoes?google=invalido");
  const certa = await volta(ida.searchParams.get("state")!);
  assert.equal(certa.headers.get("Location"), "/ligacoes?google=ok");
  assert.equal(certa.headers.get("Set-Cookie"), null);

  const ver = async () => (await pedir("GET", "/ligacoes", undefined, { Cookie: cookie })).text();
  const tela = await ver();
  assert.equal(JSON.parse(tela).google.ligado, true);
  assert.doesNotMatch(tela, /GOCSPX|acesso-|renovar/);
  await pedir("DELETE", "/ligacoes/google", undefined, { Cookie: cookie });
  assert.equal(la.permitido, false);
  assert.equal(JSON.parse(await ver()).google.ligado, false);
});

test("a cópia sai trancada, abre só com a senha e volta inteira", async () => {
  const { cadastrar, pedir, capri } = ligar();
  await cadastrar();
  capri.agenda.criarTarefa("Achar esta tarefa", null, capri.relogio());
  assert.equal((await pedir("POST", "/copia", { senha: "curta" })).status, 409);
  const resposta = await pedir("POST", "/copia", { senha: "uma senha bem comprida" });
  assert.match(resposta.headers.get("Content-Disposition")!, /capri-2026-12-28\.capri/);
  const arquivo = Buffer.from(await resposta.arrayBuffer());
  assert.equal(arquivo.includes("Achar esta tarefa"), false);
  assert.throws(() => destrancar(arquivo, "outra senha comprida"), /Senha errada/);
  assert.ok(destrancar(arquivo, "uma senha bem comprida").includes("Achar esta tarefa"));
  arquivo[arquivo.length - 1]! ^= 1;
  assert.throws(() => destrancar(arquivo, "uma senha bem comprida"), /Senha errada/);
});

test("a cópia automática se liga pela tela e nunca devolve chave nem senha", async () => {
  const { cadastrar, pedir, balde } = ligar();
  await cadastrar();
  const corpo = { endereco: "s3.us-west-004.backblazeb2.com/meu-balde", id: "id-da-chave", segredo: "segredo-da-chave", senha: "uma senha bem comprida" };
  assert.equal((await pedir("PUT", "/ligacoes/copia", { ...corpo, senha: "curta" })).status, 409);
  assert.equal((await pedir("PUT", "/ligacoes/copia", corpo)).status, 200);
  assert.match(balde.pedidos[0]!.headers.get("authorization")!, /\/us-west-004\/s3\//);
  assert.equal((await pedir("POST", "/ligacoes/copia/enviar", {})).status, 200);
  assert.equal(balde.pedidos.length, 2);
  const visto = await (await pedir("GET", "/ligacoes")).text();
  assert.equal(JSON.parse(visto).copia.onde, "s3.us-west-004.backblazeb2.com");
  assert.doesNotMatch(visto, /segredo-da-chave|id-da-chave|bem comprida/);
  assert.equal((await pedir("DELETE", "/ligacoes/copia")).status, 200);
  assert.equal(JSON.parse(await (await pedir("GET", "/ligacoes")).text()).copia.ligado, false);
});

test("arquivo só sobe e desce com sessão, dentro do limite, e vai junto na mensagem", async () => {
  const casa = ligar([diz("Vi.")]);
  const foto = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 9]);
  const subir = (chave: string, corpo: Uint8Array<ArrayBuffer>, origem = ORIGEM) => casa.app.request(`/api/anexos/${chave}?nome=nota%20fiscal.jpg`, {
    method: "PUT", headers: { Origin: origem, Cookie: casa.cookie() }, body: corpo,
  });
  assert.equal((await subir("foto-0001", foto)).status, 401);
  await casa.cadastrar();
  assert.equal((await subir("foto-0001", foto, "https://outro.exemplo.com")).status, 403);
  assert.deepEqual(await (await subir("foto-0001", foto)).json(), { chave: "foto-0001", tipo: "foto", nome: "nota fiscal.jpg", guardado: true });
  assert.equal((await subir("x", foto)).status, 400);
  assert.equal((await subir("zip-00001", new Uint8Array([0x50, 0x4b, 0, 0]))).status, 409);
  assert.equal((await subir("grande-01", new Uint8Array(5 * 1024 * 1024 + 1).fill(65))).status, 413);
  await subir("texto-001", new TextEncoder().encode("<script>alert(1)</script>"));

  const volta = await casa.pedir("GET", "/anexos/foto-0001");
  assert.equal(volta.headers.get("Content-Type"), "image/jpeg");
  assert.equal(volta.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(new Uint8Array(await volta.arrayBuffer()), foto);
  const texto = await casa.pedir("GET", "/anexos/texto-001");
  assert.equal(texto.headers.get("Content-Disposition"), "attachment");
  assert.match(texto.headers.get("Content-Type")!, /^text\/plain/);

  assert.equal((await casa.pedir("POST", "/conversa", { chave: "chave-vazia", texto: "" })).status, 400);
  assert.equal((await casa.pedir("POST", "/conversa", { chave: "chave-perdida", texto: "", anexos: ["nao-chegou"] })).status, 409);
  const resposta = await casa.pedir("POST", "/conversa", { chave: "chave-foto1", texto: "", anexos: ["foto-0001"] });
  assert.match(await resposta.text(), /"tipo":"fim"/);

  assert.equal((await casa.pedir("DELETE", "/anexos/foto-0001")).status, 200);
  assert.equal((await casa.pedir("GET", "/anexos/foto-0001")).status, 404);
  casa.esquecerCookie();
  assert.equal((await casa.pedir("GET", "/anexos/texto-001")).status, 401);
});
