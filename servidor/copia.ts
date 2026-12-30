import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

const MARCA = Buffer.from("CAPRI1");
const CUSTO = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const [SAL, INICIO, SELO] = [16, 12, 16];

/** Tranca uma cópia do banco com a senha dele. Formato: marca, sal, início, selo e conteúdo. */
export function trancar(conteudo: Uint8Array, senha: string): Buffer {
  const [sal, inicio] = [randomBytes(SAL), randomBytes(INICIO)];
  const cifra = createCipheriv("aes-256-gcm", scryptSync(senha, sal, 32, CUSTO), inicio);
  cifra.setAAD(MARCA);
  const trancado = Buffer.concat([cifra.update(conteudo), cifra.final()]);
  return Buffer.concat([MARCA, sal, inicio, cifra.getAuthTag(), trancado]);
}

/** Falha se a senha estiver errada ou se o arquivo tiver mudado. */
export function destrancar(arquivo: Buffer, senha: string): Buffer {
  if (!arquivo.subarray(0, MARCA.length).equals(MARCA)) throw new Error("Este arquivo não é uma cópia da Capri.");
  let lido = MARCA.length;
  const parte = (tamanho: number) => arquivo.subarray(lido, lido += tamanho);
  const [sal, inicio, selo] = [parte(SAL), parte(INICIO), parte(SELO)];
  const cifra = createDecipheriv("aes-256-gcm", scryptSync(senha, sal, 32, CUSTO), inicio, { authTagLength: SELO });
  cifra.setAAD(MARCA);
  cifra.setAuthTag(selo);
  try {
    return Buffer.concat([cifra.update(arquivo.subarray(lido)), cifra.final()]);
  } catch {
    throw new Error("Senha errada ou arquivo estragado.");
  }
}
