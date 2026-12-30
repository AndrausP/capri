import { generateVAPIDKeys, sendNotification, WebPushError, type RequestOptions } from "web-push";
import type { Avisos } from "../core/avisos.ts";
import type { Banco } from "../core/banco.ts";
import type { Relogio } from "../core/tempo.ts";

/** Únicos destinos aceitos: o servidor não faz pedido para endereço que veio de fora. */
const SERVICOS = ["push.apple.com", "fcm.googleapis.com", "push.services.mozilla.com", "notify.windows.com"];

export interface Inscricao {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export type Enviar = (inscricao: Inscricao, corpo: string, opcoes: RequestOptions) => Promise<unknown>;

export class Push {
  readonly #banco: Banco;
  readonly #avisos: Avisos;
  readonly #relogio: Relogio;
  readonly #enviar: Enviar;
  readonly #vapid: { subject: string; publicKey: string; privateKey: string };

  constructor(banco: Banco, avisos: Avisos, endereco: URL, relogio: Relogio, enviar: Enviar = sendNotification) {
    this.#banco = banco;
    this.#avisos = avisos;
    this.#relogio = relogio;
    this.#enviar = enviar;
    let chaves = banco.ler("vapid");
    if (!chaves) banco.gravar("vapid", chaves = JSON.stringify(generateVAPIDKeys()));
    this.#vapid = { subject: `https://${endereco.hostname}`, ...JSON.parse(chaves) };
  }

  get chavePublica(): string {
    return this.#vapid.publicKey;
  }

  inscrever({ endpoint, keys }: Inscricao): boolean {
    if (!destinoAceito(endpoint)) return false;
    this.#banco.rodar(
      `INSERT INTO inscricoes VALUES (?, ?, ?, ?)
       ON CONFLICT (endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
      endpoint, keys.p256dh, keys.auth, this.#relogio(),
    );
    return true;
  }

  desinscrever(endpoint: string): void {
    this.#banco.rodar("DELETE FROM inscricoes WHERE endpoint = ?", endpoint);
  }

  aparelhos(): number {
    return this.#banco.um<{ n: number }>("SELECT count(*) AS n FROM inscricoes")!.n;
  }

  /** Manda o que está na fila. O que falhar fica para a próxima rodada até perder a validade. */
  async entregar(): Promise<void> {
    for (const aviso of this.#avisos.pendentes(this.#relogio())) {
      if (!this.aparelhos()) this.#avisos.marcar(aviso.id, "sem_aparelho");
      else if (await this.#mandar({ id: aviso.id, texto: aviso.texto })) this.#avisos.marcar(aviso.id, "enviado");
    }
  }

  async testar(): Promise<boolean> {
    return this.#mandar({ id: 0, texto: "Tô te ouvindo. É assim que eu vou te chamar." });
  }

  /** Verdadeiro se pelo menos um aparelho recebeu. */
  async #mandar(aviso: { id: number; texto: string }): Promise<boolean> {
    const inscricoes = this.#banco.todos<{ endpoint: string; p256dh: string; auth: string }>("SELECT * FROM inscricoes");
    const envios = await Promise.all(inscricoes.map(async ({ endpoint, p256dh, auth }) => {
      try {
        await this.#enviar({ endpoint, keys: { p256dh, auth } }, JSON.stringify(aviso), {
          vapidDetails: this.#vapid, TTL: 3600, urgency: "high", timeout: 10_000,
        });
        return true;
      } catch (erro) {
        const situacao = erro instanceof WebPushError ? erro.statusCode : 0;
        if (situacao === 404 || situacao === 410) this.desinscrever(endpoint);
        // O endereço da inscrição é segredo do aparelho: só o servidor de push vai para o registro.
        else console.warn(`Push falhou em ${new URL(endpoint).hostname}: ${situacao || (erro as Error).message}`);
        return false;
      }
    }));
    return envios.includes(true);
  }
}

function destinoAceito(endpoint: string): boolean {
  if (!URL.canParse(endpoint)) return false;
  const { protocol, hostname, port } = new URL(endpoint);
  return protocol === "https:" && !port && SERVICOS.some((s) => hostname === s || hostname.endsWith(`.${s}`));
}
