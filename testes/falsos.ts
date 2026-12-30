const json = (corpo: unknown, status = 200) => Response.json(corpo, { status });

export interface CompromissoLa {
  id: string;
  status?: string;
  [campo: string]: unknown;
}

/** Um Google de mentira: guarda compromissos, confere o acesso e aceita ordens de falhar. */
export class GoogleFalso {
  readonly eventos = new Map<string, CompromissoLa>();
  readonly pedidos: { metodo: string; url: URL; corpo: any }[] = [];
  escopo = "https://www.googleapis.com/auth/calendar.events.owned";
  avisosPadrao = [{ method: "popup", minutes: 30 }];
  porPagina = 100;
  permitido = true;
  /** Devolve a falha a dar neste pedido, ou nada para atender. */
  falhar: (metodo: string, url: URL) => Response | undefined = () => undefined;
  #acessos = 0;
  #valido = "";

  por(id: string, resto: Record<string, unknown>): void {
    this.eventos.set(id, { id, status: "confirmed", eventType: "default", ...resto });
  }

  vencerAcesso(): void {
    this.#valido = "";
  }

  readonly fetch = (async (entrada: string, opcoes: RequestInit = {}) => {
    const url = new URL(entrada);
    const metodo = opcoes.method ?? "GET";
    const corpo = opcoes.body instanceof URLSearchParams ? Object.fromEntries(opcoes.body)
      : opcoes.body ? JSON.parse(String(opcoes.body)) : null;
    this.pedidos.push({ metodo, url, corpo });
    const falha = this.falhar(metodo, url);
    if (falha) return falha;
    if (url.pathname === "/revoke") {
      this.permitido = false;
      return json({});
    }
    if (url.pathname === "/token") {
      if (!this.permitido || corpo.code === "usado") return json({ error: "invalid_grant" }, 400);
      this.#valido = `acesso-${++this.#acessos}`;
      return json({
        access_token: this.#valido, expires_in: 3600, scope: this.escopo,
        ...(corpo.grant_type === "authorization_code" && { refresh_token: "renovar" }),
      });
    }
    if (new Headers(opcoes.headers).get("Authorization") !== `Bearer ${this.#valido}`) return json({ error: { message: "Invalid Credentials" } }, 401);
    const id = url.pathname.split("/events/")[1];
    if (metodo === "DELETE") return new Response(null, { status: this.eventos.delete(id!) ? 204 : 410 });
    if (metodo === "POST") {
      if (this.eventos.has(corpo.id)) return json({ error: { message: "The requested identifier already exists." } }, 409);
      this.por(corpo.id, corpo);
      return json(this.eventos.get(corpo.id));
    }
    const de = Number(url.searchParams.get("pageToken") ?? 0);
    const todos = [...this.eventos.values()];
    return json({
      defaultReminders: this.avisosPadrao, items: todos.slice(de, de + this.porPagina),
      ...(de + this.porPagina < todos.length && { nextPageToken: String(de + this.porPagina) }),
    });
  }) as typeof fetch;
}

/** Uma Pluggy de mentira, com os bancos que o teste montar. */
export class PluggyFalsa {
  readonly bancos = new Map<string, { item: Record<string, unknown>; contas: Record<string, unknown>[] }>();
  readonly movimentos = new Map<string, Record<string, unknown>[]>();
  readonly pedidos: { metodo: string; caminho: string }[] = [];
  recusa: string | null = null;
  porPagina = 100;
  fora = false;

  readonly fetch = (async (entrada: string, opcoes: RequestInit = {}) => {
    const url = new URL(entrada);
    const metodo = opcoes.method ?? "GET";
    this.pedidos.push({ metodo, caminho: url.pathname });
    if (this.fora) return json({}, 503);
    if (url.pathname === "/auth") {
      return this.recusa ? json({ codeDescription: this.recusa }, 401) : json({ apiKey: "chave" });
    }
    if (new Headers(opcoes.headers).get("X-API-KEY") !== "chave") return json({}, 403);
    if (url.pathname.startsWith("/items/")) {
      const banco = this.bancos.get(url.pathname.slice("/items/".length));
      return banco ? json(banco.item) : json({ code: 404 }, 404);
    }
    if (url.pathname === "/accounts") return json({ results: this.bancos.get(url.searchParams.get("itemId")!)!.contas });
    if (url.pathname !== "/v2/transactions") return json({}, 404);
    const desde = url.searchParams.get("dateFrom")!;
    const pulo = Number(url.searchParams.get("after") ?? 0);
    const todos = (this.movimentos.get(url.searchParams.get("accountId")!) ?? []).filter((m) => String(m.date) >= desde);
    url.searchParams.set("after", String(pulo + this.porPagina));
    return json({ results: todos.slice(pulo, pulo + this.porPagina), next: pulo + this.porPagina < todos.length ? url.search : null });
  }) as typeof fetch;
}

/** Um depósito S3 de mentira: guarda arquivos por endereço e aceita ordens de falhar. */
export class DepositoFalso {
  readonly arquivos = new Map<string, Buffer>();
  readonly pedidos: Request[] = [];
  falhar: () => Response | undefined = () => undefined;

  readonly fetch = (async (entrada: URL, opcoes: RequestInit) => {
    const pedido = new Request(entrada, opcoes);
    this.pedidos.push(pedido);
    const falha = this.falhar();
    if (falha) return falha;
    this.arquivos.set(pedido.url, Buffer.from(await pedido.arrayBuffer()));
    return new Response(null, { status: 200 });
  }) as typeof fetch;
}
