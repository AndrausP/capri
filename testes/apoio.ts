import Anthropic from "@anthropic-ai/sdk";
import { Banco } from "../core/banco.ts";
import { Capri, type EventoDoTurno } from "../core/capri.ts";
import { Tempo } from "../core/tempo.ts";

export const FUSO = "America/Sao_Paulo";
export const tempo = new Tempo(FUSO);
/** Segunda-feira, 28 de dezembro de 2026. */
export const local = (texto: string) => tempo.deLocal(texto)!;
export const SEGUNDA_10H = local("2026-12-28T10:00");

type Bloco =
  | { texto: string }
  | { ferramenta: string; entrada: unknown; id?: string }
  | { troca: [de: string, para: string] }
  | { pensa: string };

export interface Fala {
  blocos: Bloco[];
  parada?: string;
  uso?: Record<string, unknown>;
  /** Derruba a conexão antes de terminar. */
  cai?: boolean;
  /** Troca o JSON da ferramenta por texto quebrado. */
  jsonQuebrado?: boolean;
  /** Segura o fim até ser chamado. */
  espera?: Promise<void>;
  status?: number;
  /** Milissegundos entre um evento e outro, para ver o texto saindo. */
  ritmo?: number;
}

/** API do Claude simulada na camada HTTP: o SDK de verdade monta o pedido e lê a transmissão. */
export function simular(falas: (Fala | ((pedido: any) => Fala))[]) {
  const pedidos: any[] = [];
  /** Quantos tokens a contagem diz que o pedido tem, e o que foi contado. */
  const contagem = { tokens: 5000, pedidos: [] as any[] };
  const fetch: typeof globalThis.fetch = async (url, init) => {
    const pedido = JSON.parse(String(init!.body));
    if (String(url).includes("/count_tokens")) {
      contagem.pedidos.push(pedido);
      return Response.json({ input_tokens: contagem.tokens });
    }
    pedidos.push(pedido);
    const proxima = falas.shift();
    if (!proxima) throw new Error("O teste não esperava mais uma chamada à API");
    const fala = typeof proxima === "function" ? proxima(pedido) : proxima;
    if (fala.status) {
      return Response.json({ type: "error", error: { type: "api_error", message: "simulado" } }, { status: fala.status });
    }
    return new Response(transmitir(fala, pedido.model), { headers: { "content-type": "text/event-stream" } });
  };
  return { cliente: new Anthropic({ apiKey: "teste", maxRetries: 0, fetch }), pedidos, contagem };
}

function transmitir(fala: Fala, modelo: string): ReadableStream<Uint8Array> {
  const usaFerramenta = fala.blocos.some((b) => "ferramenta" in b);
  async function* eventos(): AsyncGenerator<Record<string, any>> {
    yield {
      type: "message_start",
      message: {
        id: "msg_1", type: "message", role: "assistant", model: modelo, content: [], stop_reason: null, stop_sequence: null,
        usage: { input_tokens: 1000, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...fala.uso },
      },
    };
    for (const [index, bloco] of fala.blocos.entries()) {
      if ("texto" in bloco) {
        yield { type: "content_block_start", index, content_block: { type: "text", text: "", citations: null } };
        for (const parte of bloco.texto.match(/\S+\s*/g) ?? []) {
          yield { type: "content_block_delta", index, delta: { type: "text_delta", text: parte } };
        }
      } else if ("pensa" in bloco) {
        yield { type: "content_block_start", index, content_block: { type: "thinking", thinking: "", signature: "" } };
        yield { type: "content_block_delta", index, delta: { type: "signature_delta", signature: bloco.pensa } };
      } else if ("troca" in bloco) {
        const [from, to] = bloco.troca;
        yield { type: "content_block_start", index, content_block: { type: "fallback", from: { model: from }, to: { model: to } } };
      } else {
        const id = bloco.id ?? `toolu_${index}`;
        yield { type: "content_block_start", index, content_block: { type: "tool_use", id, name: bloco.ferramenta, input: {} } };
        const json = JSON.stringify(bloco.entrada);
        yield { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: fala.jsonQuebrado ? `${json}}x` : json } };
      }
      yield { type: "content_block_stop", index };
    }
    await fala.espera;
    yield {
      type: "message_delta",
      delta: { stop_reason: fala.parada ?? (usaFerramenta ? "tool_use" : "end_turn"), stop_sequence: null },
      usage: { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...fala.uso },
    };
    yield { type: "message_stop" };
  }
  const codificador = new TextEncoder();
  return new ReadableStream({
    async start(controle) {
      for await (const evento of eventos()) {
        if (fala.ritmo) await new Promise((r) => setTimeout(r, fala.ritmo));
        if (fala.cai && evento.type === "message_delta") return controle.error(new Error("conexão caiu"));
        controle.enqueue(codificador.encode(`event: ${evento.type}\ndata: ${JSON.stringify(evento)}\n\n`));
      }
      controle.close();
    },
  });
}

export const usa = (ferramenta: string, entrada: unknown = {}): Fala => ({ blocos: [{ ferramenta, entrada }] });
export const diz = (texto: string): Fala => ({ blocos: [{ texto }] });

export function montar(falas: Parameters<typeof simular>[0] = [], opcoes: { agora?: number; teto?: number; modelo?: string; semChave?: boolean } = {}) {
  const relogio = { agora: opcoes.agora ?? SEGUNDA_10H };
  const { cliente, pedidos, contagem } = simular(falas);
  const erros: unknown[] = [];
  const capri = new Capri({
    banco: new Banco(":memory:"), tempo, cliente: opcoes.semChave ? null : cliente, modelo: opcoes.modelo ?? "claude-opus-5-6",
    tetoDolares: opcoes.teto ?? 10, relogio: () => relogio.agora, registrarErro: (e) => erros.push(e),
  });
  let numero = 0;
  const falar = (texto: string, chave = `chave-${++numero}-teste`, anexos: string[] = []) => {
    const eventos: EventoDoTurno[] = [];
    return new Promise<{ eventos: EventoDoTurno[]; fim: Extract<EventoDoTurno, { tipo: "fim" }>["mensagem"] | undefined; erro: string | undefined }>((pronto) => {
      capri.receber(chave, texto, "celular", anexos).ouvir((e) => {
        eventos.push(e);
        if (e.tipo === "fim") pronto({ eventos, fim: e.mensagem, erro: undefined });
        if (e.tipo === "erro") pronto({ eventos, fim: undefined, erro: e.texto });
      });
    });
  };
  return { capri, relogio, pedidos, contagem, erros, falar };
}
