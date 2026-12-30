import { NaoDa } from "../core/agenda.ts";
import type { Banco } from "../core/banco.ts";
import { naoEhGasto } from "../core/categorias.ts";
import type { ContaNoBanco, Dinheiro, GastoNoBanco } from "../core/dinheiro.ts";
import { DIA, HORA, MINUTO, type Relogio, type Tempo } from "../core/tempo.ts";
import { deFora } from "../core/texto.ts";

const API = "https://api.pluggy.ai";
const PRAZO = 30_000;
/** A Pluggy lê o banco uma vez por dia; perguntar mais que isso só serve para pegar a leitura cedo. */
const INTERVALO = HORA;
const VALIDADE_DO_ACESSO = 100 * MINUTO;
/** O segredo da Pluggy dura 180 dias. */
const VALIDADE_DO_SEGREDO = 180 * DIA;
const ANTECEDENCIA = 7 * DIA;
const MAX_CONEXOES = 5;
const MAX_PAGINAS = 100;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface Chaves {
  id: string;
  segredo: string;
  conexoes: string[];
  desde: number;
}

interface Situacao {
  /** Quando esta cópia foi feita. */
  lidoEm: number | null;
  conexoes: { id: string; nome: string; problema: string | null }[];
  /** Algo que impede ler tudo: chave recusada ou vencida. */
  problema: string | null;
}

/** Lê o extrato dele pela Pluggy. Só faz consulta: nenhum endereço de pagamento aparece aqui. */
export class Pluggy {
  readonly #banco: Banco;
  readonly #dinheiro: Dinheiro;
  readonly #tempo: Tempo;
  readonly #relogio: Relogio;
  readonly #buscar: typeof fetch;
  #acesso = { chave: "", vence: 0 };
  #tentouEm = 0;
  #fila: Promise<unknown> = Promise.resolve();

  constructor(banco: Banco, dinheiro: Dinheiro, tempo: Tempo, relogio: Relogio, buscar: typeof fetch = fetch) {
    this.#banco = banco;
    this.#dinheiro = dinheiro;
    this.#tempo = tempo;
    this.#relogio = relogio;
    this.#buscar = buscar;
  }

  situacao() {
    const chaves = this.#chaves();
    return { ligado: chaves !== undefined, venceEm: chaves ? chaves.desde + VALIDADE_DO_SEGREDO : null, ...this.#situacao() };
  }

  /** O que parou e só ele resolve, para virar aviso. */
  quedas(): { chave: string; texto: string }[] {
    const chaves = this.#chaves();
    if (!chaves) return [];
    const { problema, conexoes } = this.#situacao();
    const quedas = conexoes.filter((c) => c.problema).map((c) => ({
      chave: `banco:${c.id}:${this.#banco.ler(`pluggy_queda_${c.id}`)}`, texto: `${c.nome}: ${c.problema}`,
    }));
    if (problema) quedas.push({ chave: `banco:${chaves.desde}`, texto: `Parei de ler teu banco. ${problema}` });
    const vence = chaves.desde + VALIDADE_DO_SEGREDO;
    if (!problema && vence - ANTECEDENCIA <= this.#relogio()) {
      quedas.push({ chave: `banco:vence:${chaves.desde}`, texto: "O segredo da Pluggy dura 180 dias e está acabando. Gera outro lá e cola em Ligações." });
    }
    return quedas;
  }

  /** Confere as chaves lendo o banco de verdade; se não der, nada é guardado. */
  async ligar(id: string, segredo: string, conexoes: string[]): Promise<void> {
    if (!UUID.test(id)) throw new NaoDa("O Client ID tem 36 caracteres, com traços. Copia de novo.");
    if (!/^[\x21-\x7e]{10,500}$/.test(segredo)) throw new NaoDa("O Client Secret não parece certo. Copia de novo.");
    const unicas = [...new Set(conexoes)];
    if (!unicas.length || unicas.length > MAX_CONEXOES || !unicas.every((c) => UUID.test(c))) {
      throw new NaoDa(`Cola de um a ${MAX_CONEXOES} itemId, um por linha. Cada um tem 36 caracteres, com traços.`);
    }
    await this.#naVez(async () => {
      this.#acesso = { chave: "", vence: 0 };
      const chaves: Chaves = { id, segredo, conexoes: unicas, desde: this.#relogio() };
      try {
        await this.#ler(chaves);
      } catch (erro) {
        if (erro instanceof Recusado) throw new NaoDa(erro.message);
        console.error("A Pluggy não respondeu:", erro);
        throw new NaoDa("A Pluggy não respondeu agora. Tenta de novo daqui a pouco.");
      }
      this.#banco.gravar("pluggy_chaves", JSON.stringify(chaves));
    });
  }

  async desligar(): Promise<void> {
    await this.#naVez(() => {
      for (const { id } of this.#situacao().conexoes) this.#banco.apagar(`pluggy_queda_${id}`);
      this.#banco.apagar("pluggy_chaves", "pluggy_situacao");
      this.#acesso = { chave: "", vence: 0 };
      this.#dinheiro.esquecerBanco();
    });
  }

  /** Traz o extrato, no máximo uma vez por hora; `jaJa` fura a espera. */
  async sincronizar(jaJa = false): Promise<void> {
    await this.#naVez(async () => {
      const chaves = this.#chaves();
      if (!chaves || (!jaJa && this.#tentouEm + INTERVALO > this.#relogio())) return;
      this.#tentouEm = this.#relogio();
      try {
        await this.#ler(chaves);
      } catch (erro) {
        if (!(erro instanceof Recusado)) throw erro;
        this.#anotar({ ...this.#situacao(), problema: erro.message });
      }
    });
  }

  async #ler(chaves: Chaves): Promise<void> {
    const agora = this.#relogio();
    // Desde o mês passado: o que o banco confirma atrasado ainda cai no lugar certo.
    const mes = this.#tempo.dia(agora).slice(0, 7);
    const primeiro = this.#tempo.dia(this.#tempo.inicioDoDia(`${mes}-01`) - DIA).slice(0, 8) + "01";
    const desde = this.#tempo.inicioDoDia(primeiro);

    const conexoes: Situacao["conexoes"] = [];
    const contas: ContaNoBanco[] = [];
    const movimentos: Movimento[] = [];
    for (const id of chaves.conexoes) {
      const item = await this.#pedir<Item>(chaves, `/items/${id}`);
      const nome = deFora(item.connector?.name, 40) || "Banco";
      conexoes.push({ id, nome, problema: problemaDe(item, agora) });
      const lidaEm = segundos(item.lastUpdatedAt) ?? agora;
      const { results } = await this.#pedir<{ results: Conta[] }>(chaves, `/accounts?itemId=${id}`);
      for (const c of results) {
        if (c.currencyCode && c.currencyCode !== "BRL") continue;
        contas.push({
          id: c.id, nome: `${nome}, ${TIPOS[c.subtype]?.[1] ?? "conta"}`, tipo: TIPOS[c.subtype]?.[0] ?? "corrente",
          centavos: centavos(c.balance),
          vence: c.creditData?.balanceDueDate ? c.creditData.balanceDueDate.slice(0, 10) : null, atualizada_em: lidaEm,
        });
        movimentos.push(...await this.#extrato(chaves, c.id, primeiro));
      }
    }

    this.#dinheiro.receberDoBanco(contas, gastos(movimentos, desde, agora), desde);
    for (const c of conexoes) {
      const chave = `pluggy_queda_${c.id}`;
      if (!c.problema) this.#banco.apagar(chave);
      else if (!this.#banco.ler(chave)) this.#banco.gravar(chave, String(agora));
    }
    this.#anotar({ lidoEm: agora, conexoes, problema: null });
  }

  async #extrato(chaves: Chaves, conta: string, desde: string): Promise<Movimento[]> {
    const movimentos: Movimento[] = [];
    let caminho: string | null = `?${new URLSearchParams({ accountId: conta, dateFrom: desde })}`;
    for (let i = 0; caminho; i++) {
      if (i === MAX_PAGINAS) throw new Error("O extrato da Pluggy não termina.");
      const pagina: { results: Omit<Movimento, "conta">[]; next: string | null } =
        await this.#pedir(chaves, `/v2/transactions${caminho}`);
      movimentos.push(...pagina.results.map((m) => ({ ...m, conta })));
      caminho = pagina.next && pagina.next.slice(pagina.next.indexOf("?"));
    }
    return movimentos;
  }

  async #pedir<T>(chaves: Chaves, caminho: string): Promise<T> {
    if (this.#acesso.vence <= this.#relogio()) {
      const r = await this.#buscar(`${API}/auth`, {
        method: "POST", headers: { "Content-Type": "application/json" }, signal: AbortSignal.timeout(PRAZO),
        body: JSON.stringify({ clientId: chaves.id, clientSecret: chaves.segredo }),
      });
      if (r.status === 401 || r.status === 403) {
        const { codeDescription } = await r.json().catch(() => ({})) as { codeDescription?: unknown };
        throw new Recusado(codeDescription === "CLIENT_SECRET_EXPIRED"
          ? "O segredo da Pluggy venceu. Gera outro lá e cola aqui."
          : "A Pluggy recusou o Client ID ou o Client Secret.");
      }
      if (!r.ok) throw new Error(`A Pluggy respondeu ${r.status} ao pedido de acesso.`);
      const { apiKey } = await r.json() as { apiKey: string };
      this.#acesso = { chave: apiKey, vence: this.#relogio() + VALIDADE_DO_ACESSO };
    }
    const r = await this.#buscar(API + caminho, {
      headers: { "X-API-KEY": this.#acesso.chave }, signal: AbortSignal.timeout(PRAZO),
    });
    if (r.status === 401 || r.status === 403) this.#acesso.vence = 0;
    if (r.status === 404 && caminho.startsWith("/items/")) {
      throw new Recusado(`A Pluggy não conhece o itemId que termina em ${caminho.slice(-6)}.`);
    }
    if (!r.ok) throw new Error(`A Pluggy respondeu ${r.status} em ${caminho.split("?")[0]}.`);
    return await r.json() as T;
  }

  #naVez<T>(trabalho: () => T | Promise<T>): Promise<T> {
    const vez = this.#fila.then(trabalho);
    this.#fila = vez.catch(() => {});
    return vez;
  }

  #chaves(): Chaves | undefined {
    const texto = this.#banco.ler("pluggy_chaves");
    return texto === undefined ? undefined : JSON.parse(texto) as Chaves;
  }

  #situacao(): Situacao {
    const texto = this.#banco.ler("pluggy_situacao");
    return texto === undefined ? { lidoEm: null, conexoes: [], problema: null } : JSON.parse(texto) as Situacao;
  }

  #anotar(situacao: Situacao): void {
    this.#banco.gravar("pluggy_situacao", JSON.stringify(situacao));
  }
}

/** A Pluggy disse não por um motivo que ele resolve. O texto pode ir para a tela. */
class Recusado extends Error {}

interface Item {
  status?: string;
  connector?: { name?: string };
  consentExpiresAt?: string | null;
  lastUpdatedAt?: string | null;
}

interface Conta {
  id: string;
  subtype: string;
  balance: number;
  currencyCode?: string;
  creditData?: { balanceDueDate?: string | null } | null;
}

interface Movimento {
  id: string;
  conta: string;
  type: "DEBIT" | "CREDIT";
  amount: number;
  amountInAccountCurrency?: number | null;
  date: string;
  description?: string;
  operationType?: string | null;
}

const TIPOS: Record<string, [ContaNoBanco["tipo"], string] | undefined> = {
  CHECKING_ACCOUNT: ["corrente", "conta"],
  SAVINGS_ACCOUNT: ["poupanca", "poupança"],
  CREDIT_CARD: ["cartao", "cartão"],
};

function problemaDe(item: Item, agora: number): string | null {
  if (item.status === "LOGIN_ERROR" || item.status?.startsWith("WAITING_USER")) {
    return "o banco pediu para você autorizar de novo. É no meu.pluggy.ai.";
  }
  const vence = segundos(item.consentExpiresAt);
  if (vence !== undefined && vence - ANTECEDENCIA <= agora) return "a autorização do banco está acabando. Renova no meu.pluggy.ai.";
  return null;
}

/**
 * Só o que ele gastou. Ficam de fora a fatura paga (as compras já contam uma a uma), o dinheiro
 * guardado, o que passou de uma conta dele para outra, a compra estornada e a parcela futura.
 */
function gastos(movimentos: Movimento[], desde: number, agora: number): GastoNoBanco[] {
  const valor = (m: Movimento) => Math.abs(centavos(m.amountInAccountCurrency ?? m.amount));
  const quando = (m: Movimento) => segundos(m.date) ?? 0;
  const entradas = movimentos.filter((m) => m.type === "CREDIT");
  const saidas = movimentos.filter((m) => m.type === "DEBIT" && valor(m) > 0).sort((a, b) => quando(a) - quando(b));
  const usadas = new Set<Movimento>();
  const anulada = (saida: Movimento) => {
    const par = entradas.find((e) => !usadas.has(e) && valor(e) === valor(saida) && (e.conta === saida.conta
      ? ehEstorno(e) && quando(e) >= quando(saida)
      : Math.abs(quando(e) - quando(saida)) <= DIA));
    if (par) usadas.add(par);
    return par !== undefined;
  };
  return saidas.filter((m) => {
    const texto = m.description ?? "";
    return !anulada(m) && m.operationType !== "PAGAMENTO_FATURA" && !naoEhGasto(texto) && quando(m) >= desde && quando(m) <= agora;
  }).map((m) => ({ externo: m.id, descricao: deFora(m.description) || "Sem descrição", centavos: valor(m), quando: quando(m) }));
}

function ehEstorno(m: Movimento): boolean {
  return m.operationType === "ESTORNO" || /estorno|reembolso|devolu/i.test(m.description ?? "");
}

function centavos(valor: number): number {
  return Math.round(valor * 100);
}

function segundos(data: string | null | undefined): number | undefined {
  const momento = Date.parse(data ?? "");
  return Number.isNaN(momento) ? undefined : Math.floor(momento / 1000);
}
