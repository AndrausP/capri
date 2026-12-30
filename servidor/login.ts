import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import type { Banco } from "../core/banco.ts";
import { DIA, HORA, MINUTO, type Relogio } from "../core/tempo.ts";
import { resumo, segredo } from "./segredos.ts";

export const VALIDADE_SESSAO = 90 * DIA;
const VALIDADE_CONVITE = HORA;
const VALIDADE_DESAFIO = 5 * MINUTO;
const MAX_DESAFIOS = 200;

interface Passkey {
  id: string;
  chave_publica: Uint8Array;
  contador: number;
  transportes: string;
}

/** Login recusado. O texto pode ir para a tela. */
export class Barrado extends Error {}

/**
 * Uma pessoa só, com passkey. Não existe cadastro aberto: criar passkey exige um convite de
 * uso único, gerado no servidor.
 */
export class Login {
  readonly #banco: Banco;
  readonly #endereco: URL;
  readonly #relogio: Relogio;
  readonly #desafios = new Map<string, number>();

  constructor(banco: Banco, endereco: URL, relogio: Relogio) {
    this.#banco = banco;
    this.#endereco = endereco;
    this.#relogio = relogio;
  }

  temPasskey(): boolean {
    return this.#banco.um("SELECT 1 FROM passkeys") !== undefined;
  }

  /** Link de uso único para cadastrar um aparelho. O código vai depois do #, que não chega a registro nenhum. */
  convidar(): string {
    const codigo = segredo(16);
    this.#banco.rodar("DELETE FROM convites WHERE expira_em <= ?", this.#relogio());
    this.#banco.rodar("INSERT INTO convites VALUES (?, ?)", resumo(codigo), this.#relogio() + VALIDADE_CONVITE);
    return new URL(`/entrar#convite=${codigo}`, this.#endereco).href;
  }

  async opcoesDeCadastro(convite: string) {
    this.#conferirConvite(convite);
    const opcoes = await generateRegistrationOptions({
      rpName: "Capri",
      rpID: this.#endereco.hostname,
      userName: "Andraus",
      userID: this.#usuario(),
      attestationType: "none",
      excludeCredentials: this.#passkeys().map(({ id }) => ({ id })),
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    });
    this.#lembrarDesafio(opcoes.challenge);
    return opcoes;
  }

  async cadastrar(convite: string, resposta: RegistrationResponseJSON, aparelho: string): Promise<string> {
    this.#conferirConvite(convite);
    const { verified, registrationInfo } = await verifyRegistrationResponse({
      response: resposta,
      expectedChallenge: (desafio) => this.#gastarDesafio(desafio),
      expectedOrigin: this.#endereco.origin,
      expectedRPID: this.#endereco.hostname,
      requireUserVerification: true,
    }).catch(recusar);
    if (!verified) throw new Barrado("Não deu para confirmar a passkey. Tenta de novo.");

    const { id, publicKey, counter, transports } = registrationInfo.credential;
    return this.#banco.transacao(() => {
      // Dentro da transação: dois cadastros ao mesmo tempo não gastam o mesmo convite.
      const { mudou } = this.#banco.rodar("DELETE FROM convites WHERE hash = ?", resumo(convite));
      if (!mudou) throw new Barrado("Esse convite já foi usado.");
      this.#banco.rodar(
        "INSERT INTO passkeys VALUES (?, ?, ?, ?, ?, ?)",
        id, publicKey, counter, JSON.stringify(transports ?? []), aparelho, this.#relogio(),
      );
      return this.#abrirSessao();
    });
  }

  async opcoesDeEntrada() {
    const opcoes = await generateAuthenticationOptions({
      rpID: this.#endereco.hostname,
      userVerification: "required",
    });
    this.#lembrarDesafio(opcoes.challenge);
    return opcoes;
  }

  async entrar(resposta: AuthenticationResponseJSON): Promise<string> {
    const passkey = this.#passkeys().find((p) => p.id === resposta.id);
    if (!passkey) throw new Barrado("Essa passkey não é daqui.");
    const { verified, authenticationInfo } = await verifyAuthenticationResponse({
      response: resposta,
      expectedChallenge: (desafio) => this.#gastarDesafio(desafio),
      expectedOrigin: this.#endereco.origin,
      expectedRPID: this.#endereco.hostname,
      requireUserVerification: true,
      credential: {
        id: passkey.id,
        publicKey: new Uint8Array(passkey.chave_publica),
        counter: passkey.contador,
        transports: JSON.parse(passkey.transportes) as AuthenticatorTransport[],
      },
    }).catch(recusar);
    if (!verified) throw new Barrado("Não deu para confirmar a passkey. Tenta de novo.");
    this.#banco.rodar("UPDATE passkeys SET contador = ? WHERE id = ?", authenticationInfo.newCounter, passkey.id);
    return this.#abrirSessao();
  }

  sessaoValida(codigo: string | undefined): boolean {
    if (!codigo) return false;
    return this.#banco.um(
      "SELECT 1 FROM sessoes WHERE hash = ? AND expira_em > ?", resumo(codigo), this.#relogio(),
    ) !== undefined;
  }

  sair(codigo: string): void {
    this.#banco.rodar("DELETE FROM sessoes WHERE hash = ?", resumo(codigo));
  }

  #abrirSessao(): string {
    const codigo = segredo(32);
    this.#banco.rodar("DELETE FROM sessoes WHERE expira_em <= ?", this.#relogio());
    this.#banco.rodar("INSERT INTO sessoes VALUES (?, ?)", resumo(codigo), this.#relogio() + VALIDADE_SESSAO);
    return codigo;
  }

  #conferirConvite(convite: string): void {
    const valido = this.#banco.um(
      "SELECT 1 FROM convites WHERE hash = ? AND expira_em > ?", resumo(convite), this.#relogio(),
    );
    if (!valido) throw new Barrado("Esse convite não vale mais. Gera outro no servidor com: npm run convite");
  }

  #passkeys(): Passkey[] {
    return this.#banco.todos("SELECT id, chave_publica, contador, transportes FROM passkeys");
  }

  /** Identificador fixo da conta na passkey: o aparelho troca a antiga em vez de listar duas. */
  #usuario(): Uint8Array<ArrayBuffer> {
    let id = this.#banco.ler("usuario");
    if (!id) this.#banco.gravar("usuario", id = segredo(32));
    return new Uint8Array(Buffer.from(id, "base64url"));
  }

  #lembrarDesafio(desafio: string): void {
    this.#desafios.set(desafio, this.#relogio() + VALIDADE_DESAFIO);
    // Qualquer um pode pedir um desafio: a memória tem limite e o mais antigo sai.
    if (this.#desafios.size > MAX_DESAFIOS) this.#desafios.delete(this.#desafios.keys().next().value!);
  }

  #gastarDesafio(desafio: string): boolean {
    const validade = this.#desafios.get(desafio);
    this.#desafios.delete(desafio);
    return validade !== undefined && validade > this.#relogio();
  }
}

function recusar(erro: unknown): never {
  console.warn("Passkey recusada:", erro instanceof Error ? erro.message : erro);
  throw new Barrado("Não deu para confirmar a passkey. Tenta de novo.");
}
