import { createHash, randomBytes } from "node:crypto";

/** Código aleatório que cabe em um endereço. */
export function segredo(bytes: number): string {
  return randomBytes(bytes).toString("base64url");
}

/** O que se guarda de um código: serve para conferir, não para usar. */
export function resumo(codigo: string): string {
  return createHash("sha256").update(codigo).digest("hex");
}
