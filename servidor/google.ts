import { NaoDa, type Agenda, type DoGoogle, type PorEnviar } from "../core/agenda.ts";
import type { Banco } from "../core/banco.ts";
import { DIA, MINUTO, type Relogio, type Tempo } from "../core/tempo.ts";
import { deFora } from "../core/texto.ts";
import { resumo, segredo } from "./segredos.ts";

const ENTRADA = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const REVOGAR = "https://oauth2.googleapis.com/revoke";
const EVENTOS = "https://www.googleapis.com/calendar/v3/calendars/primary/events";
/** Só os compromissos das agendas dele: nem as configurações, nem as agendas dos outros. */
const ESCOPO = "https://www.googleapis.com/auth/calendar.events.owned";
export const VOLTA_DO_GOOGLE = "/api/google/volta";

const JANELA = 180 * DIA;
const PRAZO = 15_000;
const VALIDADE_PEDIDO = 10 * MINUTO;
const AVISO_PADRAO = 20;
const MAX_AVISO = 1440;

interface Chaves {
  id: string;
  segredo: string;
}

interface Acesso {
  refresh: string;
  token: string;
  vence: number;
  ligadoEm: number;
  /** O Google recusou renovar: só entrando de novo. */
  vencido: boolean;
}

/** Liga a agenda do aplicativo à agenda principal dele no Google, nos dois sentidos. */
export class Google {
  readonly #banco: Banco;
  readonly #agenda: Agenda;
  readonly #tempo: Tempo;
  readonly #relogio: Relogio;
  readonly #volta: string;
  readonly #buscar: typeof fetch;
  /** Um pedido por vez: duas cópias ao mesmo tempo desfariam uma à outra. */
  #fila: Promise<unknown> = Promise.resolve();

  constructor(banco: Banco, agenda: Agenda, tempo: Tempo, endereco: URL, relogio: Relogio, buscar: typeof fetch = fetch) {
    this.#banco = banco;
    this.#agenda = agenda;
    this.#tempo = tempo;
    this.#relogio = relogio;
    this.#volta = new URL(VOLTA_DO_GOOGLE, endereco).href;
    this.#buscar = buscar;
  }

  situacao() {
    const acesso = this.#acesso();
    return {
      temChaves: this.#chaves() !== undefined,
      volta: this.#volta,
      ligado: acesso !== undefined,
      vencido: acesso?.vencido ?? false,
      atualizadoEm: this.#agenda.copiadaEm(),
      esperando: acesso ? this.#agenda.porEnviar(this.#relogio()).length : 0,
    };
  }

  queda(): { chave: string; texto: string } | null {
    const acesso = this.#acesso();
    return acesso?.vencido
      ? { chave: `google:${acesso.ligadoEm}`, texto: "Perdi o acesso à tua agenda do Google. Entra em Ligações e conecta de novo, é um minuto." }
      : null;
  }

  guardarChaves(id: string, chave: string): void {
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) {
      throw new NaoDa("O ID do cliente termina em .apps.googleusercontent.com. Confere se copiou o campo certo.");
    }
    if (!/^[\w-]{10,200}$/.test(chave)) throw new NaoDa("A chave secreta do cliente não parece certa. Copia de novo.");
    this.#banco.gravar("google_chaves", JSON.stringify({ id, segredo: chave } satisfies Chaves));
  }

  /** Endereço da tela de permissão do Google. O código de ida só vale uma vez e por dez minutos. */
  entrada(): string {
    const chaves = this.#chaves();
    if (!chaves) throw new NaoDa("Antes de conectar, cola o ID e a chave do cliente do Google.");
    const estado = segredo(32);
    this.#banco.gravar("google_pedido", JSON.stringify({ hash: resumo(estado), vence: this.#relogio() + VALIDADE_PEDIDO }));
    return `${ENTRADA}?${new URLSearchParams({
      client_id: chaves.id, redirect_uri: this.#volta, response_type: "code", scope: ESCOPO,
      access_type: "offline", prompt: "consent", state: estado,
    })}`;
  }

  /** A volta da tela do Google. Não depende da sessão: quem prova que o pedido saiu daqui é o código de ida. */
  async voltar(estado: string, codigo: string): Promise<"ok" | "invalido" | "recusado" | "sem-permissao"> {
    const pedido = this.#ler<{ hash: string; vence: number }>("google_pedido");
    if (!pedido || pedido.hash !== resumo(estado) || pedido.vence <= this.#relogio()) return "invalido";
    this.#banco.apagar("google_pedido");
    if (!codigo) return "recusado";
    const r = await this.#pedirToken({ grant_type: "authorization_code", code: codigo, redirect_uri: this.#volta });
    // Ele pode ter desmarcado a permissão na tela do Google, e a troca funciona mesmo assim.
    if (!String(r.scope).split(" ").includes(ESCOPO) || typeof r.refresh_token !== "string") return "sem-permissao";
    const agora = this.#relogio();
    await this.#naVez(() => this.#guardar({
      refresh: r.refresh_token as string, token: String(r.access_token), vence: agora + Number(r.expires_in), ligadoEm: agora, vencido: false,
    }));
    return "ok";
  }

  /** Devolve a permissão ao Google e apaga daqui o que veio de lá. As chaves do cliente ficam. */
  async desligar(): Promise<void> {
    await this.#naVez(async () => {
      const acesso = this.#acesso();
      if (!acesso) return;
      this.#banco.apagar("google_acesso");
      this.#agenda.separar();
      // Se o Google não responder, a permissão já não existe deste lado; ele ainda pode tirá-la na conta.
      await this.#buscar(REVOGAR, {
        method: "POST", body: new URLSearchParams({ token: acesso.refresh }), signal: AbortSignal.timeout(PRAZO),
      }).catch((erro: unknown) => console.error("O Google não confirmou a saída:", erro));
    });
  }

  /** Leva o que mudou aqui e traz a agenda de lá. Sem ligação, não faz nada. */
  async sincronizar(): Promise<void> {
    await this.#naVez(async () => {
      if (!this.#ativo()) return;
      const mandados = new Set<string>();
      for (const evento of this.#agenda.porEnviar(this.#relogio())) {
        try {
          if (await this.#enviar(evento)) mandados.add(evento.google_id);
          this.#agenda.enviado(evento);
        } catch (erro) {
          if (!this.#ativo()) return;
          // Um compromisso recusado não segura os outros: fica na espera e tenta na próxima.
          console.error(`Compromisso ${evento.id} não chegou ao Google:`, erro);
        }
      }
      const de = this.#tempo.inicioDoDia(this.#tempo.dia(this.#relogio()));
      const eventos = await this.#listar(de, de + JANELA);
      if (!eventos) return;
      this.#agenda.receber(eventos, de, de + JANELA, mandados, this.#relogio());
    });
  }

  /** Devolve se criou agora. Repetir é seguro: o número do compromisso nasce aqui, e o repetido volta 409. */
  async #enviar(e: PorEnviar): Promise<boolean> {
    if (e.pendente === "apagar") {
      const r = await this.#pedir("DELETE", `${EVENTOS}/${e.google_id}`);
      if (!r.ok && r.status !== 404 && r.status !== 410) throw await falha(r);
      return false;
    }
    const r = await this.#pedir("POST", EVENTOS, {
      id: e.google_id, summary: e.nome, location: e.detalhe || undefined,
      start: { dateTime: iso(e.inicio) }, end: { dateTime: iso(e.fim) },
    });
    if (!r.ok && r.status !== 409) throw await falha(r);
    return r.ok;
  }

  async #listar(de: number, ate: number): Promise<DoGoogle[] | null> {
    const eventos: DoGoogle[] = [];
    let pagina = "";
    do {
      const r = await this.#pedir("GET", `${EVENTOS}?${new URLSearchParams({
        timeMin: iso(de), timeMax: iso(ate), singleEvents: "true", maxResults: "2500",
        fields: "nextPageToken,defaultReminders,items(id,status,eventType,summary,location,start,end,attendees(self,responseStatus),reminders)",
        ...(pagina && { pageToken: pagina }),
      })}`);
      if (!this.#ativo()) return null;
      if (!r.ok) throw await falha(r);
      const corpo = await r.json() as Pagina;
      const padrao = minutos(corpo.defaultReminders) ?? AVISO_PADRAO;
      for (const item of corpo.items ?? []) {
        const evento = traduzir(item, this.#tempo, padrao);
        if (evento) eventos.push(evento);
      }
      pagina = corpo.nextPageToken ?? "";
    } while (pagina);
    return eventos;
  }

  async #pedir(method: string, url: string, corpo?: object): Promise<Response> {
    const tentar = async (token: string) => this.#buscar(url, {
      method, signal: AbortSignal.timeout(PRAZO),
      headers: { Authorization: `Bearer ${token}`, ...(corpo && { "Content-Type": "application/json" }) },
      ...(corpo && { body: JSON.stringify(corpo) }),
    });
    const resposta = await tentar(await this.#token());
    return resposta.status === 401 ? tentar(await this.#token(true)) : resposta;
  }

  async #token(renovar = false): Promise<string> {
    const acesso = this.#acesso();
    if (!acesso) throw new Error("Google desligado.");
    if (!renovar && acesso.vence - MINUTO > this.#relogio()) return acesso.token;
    try {
      const r = await this.#pedirToken({ grant_type: "refresh_token", refresh_token: acesso.refresh });
      this.#guardar({ ...acesso, token: String(r.access_token), vence: this.#relogio() + Number(r.expires_in) });
      return String(r.access_token);
    } catch (erro) {
      if (erro instanceof PermissaoPerdida) this.#guardar({ ...acesso, vencido: true });
      throw erro;
    }
  }

  async #pedirToken(campos: Record<string, string>): Promise<Record<string, unknown>> {
    const chaves = this.#chaves()!;
    const r = await this.#buscar(TOKEN, {
      method: "POST", signal: AbortSignal.timeout(PRAZO),
      body: new URLSearchParams({ client_id: chaves.id, client_secret: chaves.segredo, ...campos }),
    });
    const corpo = await r.json().catch(() => ({})) as Record<string, unknown>;
    if (r.ok) return corpo;
    if (corpo.error === "invalid_grant") throw new PermissaoPerdida("O Google recusou a permissão: vencida, usada ou retirada.");
    throw new Error(`O Google respondeu ${r.status} ao pedido de acesso: ${deFora(corpo.error)}`);
  }

  #naVez<T>(trabalho: () => T | Promise<T>): Promise<T> {
    const vez = this.#fila.then(trabalho);
    this.#fila = vez.catch(() => {});
    return vez;
  }

  #ativo(): boolean {
    const acesso = this.#acesso();
    return acesso !== undefined && !acesso.vencido;
  }

  #guardar(acesso: Acesso): void {
    this.#banco.gravar("google_acesso", JSON.stringify(acesso));
  }

  #acesso(): Acesso | undefined {
    return this.#ler("google_acesso");
  }

  #chaves(): Chaves | undefined {
    return this.#ler("google_chaves");
  }

  #ler<T>(chave: string): T | undefined {
    const texto = this.#banco.ler(chave);
    return texto === undefined ? undefined : JSON.parse(texto) as T;
  }
}

class PermissaoPerdida extends Error {}

interface Avisar {
  method?: string;
  minutes?: number;
}

interface Item {
  id: string;
  status?: string;
  eventType?: string;
  summary?: string;
  location?: string;
  start?: { date?: string; dateTime?: string };
  end?: { date?: string; dateTime?: string };
  attendees?: { self?: boolean; responseStatus?: string }[];
  reminders?: { useDefault?: boolean; overrides?: Avisar[] };
}

interface Pagina {
  nextPageToken?: string;
  defaultReminders?: Avisar[];
  items?: Item[];
}

/** Compromisso do Google na forma daqui; nulo para o que não é compromisso dele. */
function traduzir(item: Item, tempo: Tempo, padrao: number): DoGoogle | null {
  if (item.status === "cancelled" || item.eventType === "workingLocation") return null;
  if (item.attendees?.some((a) => a.self && a.responseStatus === "declined")) return null;
  const momento = (ponta: Item["start"]) =>
    ponta?.date ? tempo.inicioDoDia(ponta.date) : Math.floor(Date.parse(ponta?.dateTime ?? "") / 1000);
  const [inicio, fim] = [momento(item.start), momento(item.end)];
  if (!Number.isFinite(inicio) || !Number.isFinite(fim) || fim < inicio) return null;
  const dia_todo = item.start?.date !== undefined;
  return {
    google_id: item.id, inicio, fim, dia_todo,
    nome: deFora(item.summary) || "Sem título",
    detalhe: deFora(item.location),
    avisar_min: dia_todo ? 0 : minutos(item.reminders?.overrides) ?? padrao,
    convidados: item.attendees?.filter((a) => !a.self).length ?? 0,
  };
}

/** O aviso mais adiantado entre os que apareceriam na tela. */
function minutos(avisos: Avisar[] | undefined): number | undefined {
  const lista = avisos?.filter((a) => a.method === "popup" && a.minutes && a.minutes <= MAX_AVISO).map((a) => a.minutes!) ?? [];
  return lista.length ? Math.max(...lista) : undefined;
}

function iso(momento: number): string {
  return new Date(momento * 1000).toISOString();
}

async function falha(r: Response): Promise<Error> {
  const corpo = await r.json().catch(() => null) as { error?: { message?: unknown } } | null;
  return new Error(`O Google respondeu ${r.status}: ${deFora(corpo?.error?.message, 200)}`);
}
