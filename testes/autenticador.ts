import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";

type Cbor = number | string | Uint8Array | Map<Cbor, Cbor>;

function cbor(valor: Cbor): Buffer {
  const cabeca = (tipo: number, n: number) =>
    n < 24 ? Buffer.from([tipo << 5 | n]) : n < 256 ? Buffer.from([tipo << 5 | 24, n]) : Buffer.from([tipo << 5 | 25, n >> 8, n & 255]);
  if (typeof valor === "number") return valor >= 0 ? cabeca(0, valor) : cabeca(1, -1 - valor);
  if (typeof valor === "string") return Buffer.concat([cabeca(3, Buffer.byteLength(valor)), Buffer.from(valor)]);
  if (valor instanceof Map) return Buffer.concat([cabeca(5, valor.size), ...[...valor].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
  return Buffer.concat([cabeca(2, valor.length), valor]);
}

const sha256 = (dados: string | Buffer) => createHash("sha256").update(dados).digest();

/** Passkey em software, o suficiente para exercitar o login sem navegador. */
export class Autenticador {
  readonly id = randomBytes(16);
  readonly #privada: KeyObject;
  readonly #publica: { x: string; y: string };
  readonly #origem: string;
  /** Se conferiu rosto, digital ou senha do aparelho. */
  verifica = true;

  constructor(origem: string) {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    this.#privada = privateKey;
    this.#publica = publicKey.export({ format: "jwk" }) as { x: string; y: string };
    this.#origem = origem;
  }

  cadastrar(opcoes: { challenge: string; rp: { id?: string } }, origem = this.#origem) {
    const chave = cbor(new Map<Cbor, Cbor>([
      [1, 2], [3, -7], [-1, 1], [-2, Buffer.from(this.#publica.x, "base64url")], [-3, Buffer.from(this.#publica.y, "base64url")],
    ]));
    const credencial = Buffer.concat([Buffer.alloc(16), Buffer.from([0, this.id.length]), this.id, chave]);
    const authData = Buffer.concat([this.#dados(opcoes.rp.id!, 0x40), credencial]);
    return this.#resposta({
      clientDataJSON: this.#cliente("webauthn.create", opcoes.challenge, origem).toString("base64url"),
      attestationObject: cbor(new Map<Cbor, Cbor>([["fmt", "none"], ["attStmt", new Map()], ["authData", authData]])).toString("base64url"),
      transports: ["internal"],
    });
  }

  entrar(opcoes: { challenge: string; rpId?: string }, origem = this.#origem) {
    const cliente = this.#cliente("webauthn.get", opcoes.challenge, origem);
    const dados = this.#dados(opcoes.rpId!, 0);
    return this.#resposta({
      clientDataJSON: cliente.toString("base64url"),
      authenticatorData: dados.toString("base64url"),
      signature: sign("sha256", Buffer.concat([dados, sha256(cliente)]), this.#privada).toString("base64url"),
    });
  }

  #cliente(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  #dados(rpId: string, extra: number): Buffer {
    return Buffer.concat([sha256(rpId), Buffer.from([0x01 | (this.verifica ? 0x04 : 0) | extra]), Buffer.alloc(4)]);
  }

  #resposta(response: object) {
    const id = this.id.toString("base64url");
    return { id, rawId: id, type: "public-key", clientExtensionResults: {}, response };
  }
}
