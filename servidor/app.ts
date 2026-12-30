import { resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import { streamSSE } from "hono/streaming";
import { NaoDa } from "../core/agenda.ts";
import { AnexoRecusado, MAX_ANEXOS, MAX_ARQUIVO, type TipoDeAnexo } from "../core/anexos.ts";
import { MAXIMO_POR_DIA, type Preferencias } from "../core/avisos.ts";
import type { Capri, EventoDoTurno } from "../core/capri.ts";
import { trancar } from "./copia.ts";
import { conferirSenha, type Deposito } from "./deposito.ts";
import { VOLTA_DO_GOOGLE, type Google } from "./google.ts";
import { Barrado, VALIDADE_SESSAO, type Login } from "./login.ts";
import type { Pluggy } from "./pluggy.ts";
import type { Push } from "./push.ts";

const MAX_TEXTO = 8000;
const PAGINA = 50;
const BATIMENTO = 15_000;
const FORMATOS: Record<TipoDeAnexo, string> = {
  foto: "image/jpeg", pdf: "application/pdf", texto: "text/plain; charset=utf-8",
};
const SITE = resolve(import.meta.dirname, "../dist");

/** Pedido malformado: a tela nunca manda isso, então basta recusar. */
class Invalido extends Error {}

interface Partes {
  capri: Capri;
  login: Login;
  push: Push;
  google: Google;
  pluggy: Pluggy;
  deposito: Deposito;
  endereco: URL;
}

export function criarApp({ capri, login, push, google, pluggy, deposito, endereco }: Partes): Hono {
  const app = new Hono();
  const seguro = endereco.protocol === "https:";
  const cookie = seguro ? "__Host-capri" : "capri";

  const levarParaOGoogle = () => {
    google.sincronizar().catch((erro: unknown) => console.error("A agenda do Google não veio:", erro));
  };

  const darSessao = (c: Context, codigo: string) => {
    setCookie(c, cookie, codigo, { path: "/", httpOnly: true, secure: seguro, sameSite: "Strict", maxAge: VALIDADE_SESSAO });
    return c.json({ ok: true });
  };

  app.use(secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"], imgSrc: ["'self'", "blob:"], objectSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"], frameAncestors: ["'none'"],
    },
    strictTransportSecurity: seguro ? "max-age=31536000" : false,
  }));
  app.onError((erro, c) => {
    if (erro instanceof Barrado) return c.json({ erro: erro.message }, 403);
    if (erro instanceof NaoDa || erro instanceof AnexoRecusado) return c.json({ erro: erro.message }, 409);
    if (erro instanceof Invalido || erro instanceof SyntaxError) return c.json({ erro: "Pedido inválido." }, 400);
    console.error(erro);
    return c.json({ erro: "Deu erro no servidor. O motivo ficou no registro." }, 500);
  });

  const api = new Hono();

  const limitar = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ erro: "Texto grande demais." }, 413) });
  // Arquivo tem limite próprio, na rota dele, depois de conferir a sessão.
  api.use((c, next) => (c.req.path.startsWith("/api/anexos/") ? next() : limitar(c, next)));
  api.use(async (c, next) => {
    c.header("Cache-Control", "no-store");
    if (c.req.method !== "GET" && c.req.header("Origin") !== endereco.origin) {
      return c.json({ erro: "Origem recusada." }, 403);
    }
    await next();
  });

  // Aberto: só o necessário para entrar

  api.get("/saude", (c) => c.json({ ok: true }));
  api.post("/entrar/opcoes", async (c) => c.json(await login.opcoesDeEntrada()));
  api.post("/entrar", async (c) => darSessao(c, await login.entrar(await objeto(c) as never)));
  api.post("/cadastro/opcoes", async (c) => c.json(await login.opcoesDeCadastro(texto((await objeto(c)).convite))));
  api.post("/cadastro", async (c) => {
    const { convite, resposta } = await objeto(c);
    if (typeof resposta !== "object" || !resposta) throw new Invalido();
    return darSessao(c, await login.cadastrar(texto(convite), resposta as never, aparelho(c)));
  });

  // O navegador chega aqui vindo do Google, sem o cookie da sessão, que é só do próprio site.
  api.get(VOLTA_DO_GOOGLE.slice("/api".length), async (c) => {
    const fim = await google.voltar(c.req.query("state") ?? "", c.req.query("code") ?? "").catch((erro: unknown) => {
      console.error("A volta do Google falhou:", erro);
      return "falhou" as const;
    });
    if (fim === "ok") levarParaOGoogle();
    return c.redirect(`/ligacoes?google=${fim}`);
  });

  // Daqui para baixo, só com sessão

  api.use(async (c, next) => {
    if (!login.sessaoValida(getCookie(c, cookie))) return c.json({ erro: "Entra de novo." }, 401);
    await next();
  });

  api.post("/sair", (c) => {
    login.sair(getCookie(c, cookie)!);
    deleteCookie(c, cookie, { path: "/", secure: seguro });
    return c.json({ ok: true });
  });

  api.get("/hoje", (c) => {
    const agora = capri.relogio();
    const { livre, porDia, pagamento } = capri.dinheiro.resumo(agora);
    return c.json({ ...capri.agenda.hoje(agora), dinheiro: { livre, porDia, pagamento } });
  });
  api.put("/tarefas/:id", async (c) => {
    const { feita } = await objeto(c);
    const deu = booleano(feita)
      ? capri.agenda.concluirTarefa(id(c), capri.relogio())
      : capri.agenda.reabrirTarefa(id(c));
    return deu ? c.json({ ok: true }) : c.json({ erro: "Essa tarefa mudou. Atualiza a tela." }, 409);
  });

  api.get("/conversa", (c) => {
    const antes = Number(c.req.query("antes")) || undefined;
    const mensagens = capri.conversa.recentes(PAGINA, antes);
    return c.json({ mensagens: capri.naTela(mensagens), mais: mensagens.length === PAGINA, emCurso: capri.emCurso() });
  });
  api.post("/conversa", async (c) => {
    const corpo = await objeto(c);
    const mensagem = texto(corpo.texto).trim();
    const anexos = corpo.anexos ?? [];
    if (!Array.isArray(anexos) || anexos.length > MAX_ANEXOS) throw new Invalido();
    if ((!mensagem && !anexos.length) || mensagem.length > MAX_TEXTO) throw new Invalido();
    const turno = capri.receber(chave(corpo.chave), mensagem, corpo.tela === "pc" ? "pc" : "celular", anexos.map(chave));

    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, (fluxo) => new Promise<void>((acabou) => {
      let largar = () => {};
      const batimento = setInterval(() => void fluxo.writeSSE({ event: "vivo", data: "" }), BATIMENTO);
      const fechar = () => {
        clearInterval(batimento);
        largar();
        acabou();
      };
      fluxo.onAbort(fechar);
      largar = turno.ouvir((evento: EventoDoTurno) => {
        const escrita = fluxo.writeSSE({ data: JSON.stringify(evento) });
        if (evento.tipo === "fim" || evento.tipo === "erro") void escrita.finally(fechar);
      });
    }));
  });
  api.put(
    "/anexos/:chave",
    bodyLimit({ maxSize: MAX_ARQUIVO, onError: (c) => c.json({ erro: `Arquivo grande demais: o limite é ${MAX_ARQUIVO / 1024 ** 2} MB.` }, 413) }),
    async (c) => {
      const dados = new Uint8Array(await c.req.arrayBuffer());
      return c.json(capri.anexos.guardar(chave(c.req.param("chave")), c.req.query("nome") ?? "", dados, capri.relogio()));
    },
  );
  api.get("/anexos/:chave", (c) => {
    const achado = capri.anexos.conteudo(c.req.param("chave"));
    if (!achado) return c.json({ erro: "Esse arquivo não está mais guardado." }, 404);
    // Só a foto abre no endereço do aplicativo; o resto baixa.
    if (achado.tipo !== "foto") c.header("Content-Disposition", "attachment");
    return c.body(achado.dados, 200, { "Content-Type": FORMATOS[achado.tipo] });
  });
  api.delete("/anexos/:chave", (c) => {
    capri.anexos.apagar(c.req.param("chave"));
    return c.json({ ok: true });
  });
  api.post("/cartoes/:id", async (c) => {
    const confirmar = booleano((await objeto(c)).confirmar);
    const cartao = capri.agenda.resolver(id(c), confirmar, capri.relogio(), capri.avisos.preferencias().regras.sair);
    if (confirmar) levarParaOGoogle();
    return c.json(cartao);
  });

  api.get("/dinheiro", (c) => c.json(capri.dinheiro.resumo(capri.relogio())));

  api.get("/puxoes", (c) => c.json({
    preferencias: capri.avisos.preferencias(),
    hoje: capri.avisos.enviadosHoje(capri.relogio()),
    maximo: MAXIMO_POR_DIA,
    chavePush: push.chavePublica,
  }));
  api.put("/puxoes", async (c) => {
    capri.avisos.salvarPreferencias(preferencias(await objeto(c)));
    return c.json({ ok: true });
  });
  api.post("/push", async (c) => {
    const { endpoint, keys } = await objeto(c) as { endpoint: unknown; keys?: Record<string, unknown> };
    const aceito = push.inscrever({ endpoint: texto(endpoint), keys: { p256dh: texto(keys?.p256dh), auth: texto(keys?.auth) } });
    return aceito ? c.json({ ok: true }) : c.json({ erro: "Esse navegador usa um serviço de push que eu não conheço." }, 400);
  });
  api.post("/push/testar", async (c) =>
    await push.testar() ? c.json({ ok: true }) : c.json({ erro: "O aviso de teste não saiu. Desliga e liga de novo." }, 502));
  api.post("/push/desligar", async (c) => {
    push.desinscrever(texto((await objeto(c)).endpoint));
    return c.json({ ok: true });
  });
  api.post("/avisos/:id/aberto", (c) => {
    capri.avisos.aberto(id(c), capri.relogio());
    return c.json({ ok: true });
  });

  api.get("/memorias", (c) => c.json({
    memorias: capri.conversa.memorias().reverse(),
    gasto: capri.gastoDoMes(), teto: capri.tetoDolares, modelo: capri.modelo,
  }));
  api.delete("/memorias/:id", (c) => {
    capri.conversa.esquecerMemoria(id(c));
    return c.json({ ok: true });
  });

  api.get("/ligacoes", (c) => c.json({ google: google.situacao(), banco: pluggy.situacao(), copia: deposito.situacao() }));
  api.put("/ligacoes/google", async (c) => {
    const corpo = await objeto(c);
    google.guardarChaves(texto(corpo.id).trim(), texto(corpo.segredo).trim());
    return c.json({ url: google.entrada() });
  });
  api.post("/ligacoes/google/entrar", (c) => c.json({ url: google.entrada() }));
  api.delete("/ligacoes/google", async (c) => {
    await google.desligar();
    return c.json({ ok: true });
  });
  api.put("/ligacoes/banco", async (c) => {
    const corpo = await objeto(c);
    if (!Array.isArray(corpo.conexoes)) throw new Invalido();
    await pluggy.ligar(texto(corpo.id).trim(), texto(corpo.segredo).trim(), corpo.conexoes.map((x) => texto(x).trim()));
    return c.json({ ok: true });
  });
  api.post("/ligacoes/banco/ler", async (c) => {
    await pluggy.sincronizar(true);
    return c.json({ ok: true });
  });
  api.delete("/ligacoes/banco", async (c) => {
    await pluggy.desligar();
    return c.json({ ok: true });
  });

  api.put("/ligacoes/copia", async (c) => {
    const corpo = await objeto(c);
    await deposito.ligar(texto(corpo.endereco).trim(), texto(corpo.id).trim(), texto(corpo.segredo).trim(), texto(corpo.senha));
    return c.json({ ok: true });
  });
  api.post("/ligacoes/copia/enviar", async (c) => {
    await deposito.sincronizar(true);
    return c.json({ ok: true });
  });
  api.delete("/ligacoes/copia", async (c) => {
    await deposito.desligar();
    return c.json({ ok: true });
  });

  api.post("/copia", async (c) => {
    const senha = texto((await objeto(c)).senha);
    conferirSenha(senha);
    const nome = `capri-${capri.tempo.dia(capri.relogio())}.capri`;
    return c.body(new Uint8Array(trancar(capri.banco.copia(), senha)), 200, {
      "Content-Type": "application/octet-stream", "Content-Disposition": `attachment; filename="${nome}"`,
    });
  });
  api.all("*", (c) => c.json({ erro: "Não existe." }, 404));
  app.route("/api", api); // Por último: o Hono copia as rotas que existem neste momento.

  // Telas

  app.use("/assets/*", serveStatic({
    root: SITE, onFound: (_, c) => c.header("Cache-Control", "public, max-age=31536000, immutable"),
  }));
  app.use(serveStatic({ root: SITE, onFound: (_, c) => c.header("Cache-Control", "no-cache") }));
  app.get("*", serveStatic({ root: SITE, path: "index.html", onFound: (_, c) => c.header("Cache-Control", "no-cache") }));
  return app;
}

async function objeto(c: Context): Promise<Record<string, unknown>> {
  const corpo: unknown = await c.req.json();
  if (typeof corpo !== "object" || corpo === null || Array.isArray(corpo)) throw new Invalido();
  return corpo as Record<string, unknown>;
}

function texto(valor: unknown): string {
  if (typeof valor !== "string") throw new Invalido();
  return valor;
}

function chave(valor: unknown): string {
  const achada = texto(valor);
  if (!/^[\w-]{8,64}$/.test(achada)) throw new Invalido();
  return achada;
}

function booleano(valor: unknown): boolean {
  if (typeof valor !== "boolean") throw new Invalido();
  return valor;
}

function id(c: Context): number {
  const valor = Number(c.req.param("id"));
  if (!Number.isSafeInteger(valor) || valor < 1) throw new Invalido();
  return valor;
}

function preferencias(corpo: Record<string, unknown>): Preferencias {
  const { nivel } = corpo;
  const regras = (corpo.regras ?? {}) as Record<string, unknown>;
  const { de, ate } = (corpo.silencio ?? {}) as Record<string, unknown>;
  const hora = (v: unknown): v is number => Number.isInteger(v) && Number(v) >= 0 && Number(v) < 24;
  if ((nivel !== "leve" && nivel !== "normal" && nivel !== "semdo") || !hora(de) || !hora(ate)) throw new Invalido();
  return {
    nivel,
    regras: {
      parada: booleano(regras.parada), sair: booleano(regras.sair), limite: booleano(regras.limite),
      sumiu: booleano(regras.sumiu), manha: booleano(regras.manha), noite: booleano(regras.noite),
    },
    silencio: { de, ate },
  };
}

function aparelho(c: Context): string {
  const agente = c.req.header("User-Agent") ?? "";
  return /iPhone|iPad|Android|Windows|Macintosh|Linux/.exec(agente)?.[0] ?? "outro";
}
