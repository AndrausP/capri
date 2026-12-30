import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { DIA, HORA } from "../core/tempo.ts";
import { destrancar } from "../servidor/copia.ts";
import { assinar, Deposito } from "../servidor/deposito.ts";
import { montar } from "./apoio.ts";
import { DepositoFalso } from "./falsos.ts";

const BALDE = "https://conta.r2.cloudflarestorage.com/meu-balde";
const SENHA = "uma senha bem comprida";

function ligar() {
  const casa = montar([]);
  const la = new DepositoFalso();
  const deposito = new Deposito(casa.capri.banco, casa.capri.tempo, () => casa.relogio.agora, la.fetch);
  return { ...casa, la, deposito, conectar: (endereco = BALDE) => deposito.ligar(endereco, "id-da-chave", "segredo-da-chave", SENHA) };
}

const calado = async (trabalho: () => Promise<unknown>) => {
  const { error } = console;
  console.error = () => {};
  try {
    return await trabalho();
  } finally {
    console.error = error;
  }
};

test("a assinatura bate com os exemplos da documentação da AWS", () => {
  const chave = { id: "AKIAIOSFODNN7EXAMPLE", segredo: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
  const resumo = (texto: string) => createHash("sha256").update(texto).digest("hex");
  const comum = { "x-amz-date": "20130524T000000Z" };
  assert.match(
    assinar("PUT", new URL("https://examplebucket.s3.amazonaws.com/test%24file.text"), {
      ...comum, date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY",
      "x-amz-content-sha256": resumo("Welcome to Amazon S3."),
    }, chave, "us-east-1"),
    /Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd$/,
  );
  assert.match(
    assinar("GET", new URL("https://examplebucket.s3.amazonaws.com/test.txt"), {
      ...comum, range: "bytes=0-9", "x-amz-content-sha256": resumo(""),
    }, chave, "us-east-1"),
    /Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41$/,
  );
});

test("a primeira cópia sai ao ligar, trancada, e depois uma por dia", async () => {
  const { capri, relogio, la, deposito, conectar } = ligar();
  capri.agenda.criarTarefa("Achar esta tarefa", null, relogio.agora);
  await conectar(`${BALDE}/`);
  const [endereco, arquivo] = [...la.arquivos][0]!;
  assert.equal(endereco, `${BALDE}/capri-dia-28.capri`);
  assert.equal(arquivo.includes("Achar esta tarefa"), false);
  assert.ok(destrancar(arquivo, SENHA).includes("Achar esta tarefa"));
  assert.match(la.pedidos[0]!.headers.get("authorization")!, /Credential=id-da-chave\/20261228\/auto\/s3\/aws4_request/);
  assert.deepEqual(deposito.situacao(), {
    ligado: true, onde: "conta.r2.cloudflarestorage.com", enviadaEm: relogio.agora, problema: null,
  });
  await deposito.sincronizar();
  assert.equal(la.pedidos.length, 1);
  await deposito.sincronizar(true);
  assert.equal(la.pedidos.length, 2);
  relogio.agora += DIA;
  await deposito.sincronizar();
  await deposito.sincronizar();
  assert.deepEqual([...la.arquivos.keys()].map((k) => k.slice(-9, -6)), ["-28", "-29"]);
  await deposito.desligar();
  relogio.agora += DIA;
  await deposito.sincronizar();
  assert.equal(la.pedidos.length, 3);
  assert.equal(deposito.situacao().ligado, false);
});

test("chave recusada ou endereço ruim não liga nada", async () => {
  const { la, deposito, conectar } = ligar();
  for (const endereco of [
    "http://conta.r2.cloudflarestorage.com/balde", "https://eu:senha@exemplo.com/balde", `${BALDE}?a=1`, "ftp://exemplo.com", "",
  ]) {
    await assert.rejects(conectar(endereco), /começa com https/);
  }
  await assert.rejects(deposito.ligar(BALDE, "id-da-chave", "segredo-da-chave", "curta"), /12 caracteres/);
  assert.equal(la.pedidos.length, 0);
  la.falhar = () => new Response("<Error><Code>AccessDenied</Code></Error>", { status: 403 });
  await calado(() => assert.rejects(conectar(), /recusou a chave/));
  la.falhar = () => new Response("<Error><Code>NoSuchBucket</Code></Error>", { status: 404 });
  await calado(() => assert.rejects(conectar(), /Não achei esse balde/));
  assert.equal(deposito.situacao().ligado, false);
});

test("falha espera uma hora, só vira aviso depois de dois dias e some quando volta", async () => {
  const { relogio, la, deposito, conectar } = ligar();
  await conectar();
  la.falhar = () => { throw new TypeError("sem rede"); };
  relogio.agora += DIA;
  await calado(() => deposito.sincronizar());
  await deposito.sincronizar();
  assert.equal(la.pedidos.length, 2);
  assert.match(deposito.situacao().problema!, /não respondeu/);
  assert.deepEqual(deposito.quedas(), []);
  relogio.agora += DIA;
  await calado(() => deposito.sincronizar());
  const [queda] = deposito.quedas();
  assert.match(queda!.texto, /não sai do servidor/);
  relogio.agora += DIA;
  await calado(() => deposito.sincronizar());
  assert.equal(deposito.quedas()[0]!.chave, queda!.chave); // Mesma falha, mesmo aviso.
  la.falhar = () => undefined;
  relogio.agora += HORA;
  await deposito.sincronizar();
  assert.deepEqual(deposito.quedas(), []);
  assert.equal(deposito.situacao().problema, null);
});
