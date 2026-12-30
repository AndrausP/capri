import type { Banco } from "./banco.ts";
import { DIA, diaDoMes, diasEntre, somarDias, type Tempo } from "./tempo.ts";
import { adivinhar, assunto } from "./categorias.ts";
import { simples } from "./texto.ts";

export interface Conta {
  id: number;
  nome: string;
  centavos: number;
  dia: number;
  /** Último mês pago, AAAA-MM. */
  paga_ate: string;
}

interface Saldo {
  centavos: number;
  dia: string;
  ultimaTransacao: number;
  /** Falta no saldo informado antes de existirem metas. */
  ultimoGuardado?: number;
}

export interface Meta {
  id: number;
  nome: string;
  alvo: number;
  guardado: number;
  ate: string | null;
}

export interface ContaNoBanco {
  id: string;
  nome: string;
  tipo: "corrente" | "poupanca" | "cartao";
  /** Na conta, quanto há; no cartão, quanto se deve na fatura. */
  centavos: number;
  /** Vencimento da fatura, quando o banco informa. */
  vence: string | null;
  atualizada_em: number;
}

/** Dinheiro que saiu, como veio do banco. Entrada, transferência entre contas dele e fatura paga não contam. */
export interface GastoNoBanco {
  externo: string;
  descricao: string;
  centavos: number;
  quando: number;
}

const DIA_DO_PAGAMENTO = 5;
/** Distância entre o dia em que ele contou o gasto e o dia em que o banco lançou. */
const FOLGA_DO_LANCAMENTO = 3 * DIA;

/** Contas em centavos. Os gastos chegam pela conversa e, com o banco ligado, também pelo extrato. */
export class Dinheiro {
  readonly #banco: Banco;
  readonly #tempo: Tempo;

  constructor(banco: Banco, tempo: Tempo) {
    this.#banco = banco;
    this.#tempo = tempo;
  }

  registrarGasto(centavos: number, categoria: string, descricao: string, quando: number): number {
    return this.#banco.rodar(
      "INSERT INTO transacoes (origem, descricao, categoria, centavos, quando) VALUES ('conversa', ?, ?, ?, ?)",
      descricao, this.#categoria(categoria), centavos, quando,
    ).id;
  }

  apagarGasto(id: number): boolean {
    return this.#banco.rodar("DELETE FROM transacoes WHERE id = ? AND origem = 'conversa'", id).mudou > 0;
  }

  /** Corrige a categoria e aprende: os próximos gastos no mesmo lugar já entram nela. */
  mudarCategoria(id: number, categoria: string): { descricao: string; mudou: number } | undefined {
    return this.#banco.transacao(() => {
      const gasto = this.#banco.um<{ descricao: string; origem: string }>("SELECT descricao, origem FROM transacoes WHERE id = ?", id);
      if (!gasto) return undefined;
      const nova = this.#categoria(categoria);
      this.#banco.rodar("UPDATE transacoes SET categoria = ? WHERE id = ?", nova, id);
      const chave = assunto(gasto.descricao);
      if (gasto.origem !== "banco" || !chave) return { descricao: gasto.descricao, mudou: 1 };
      this.#banco.rodar(
        "INSERT INTO categorias VALUES (?, ?) ON CONFLICT (chave) DO UPDATE SET categoria = excluded.categoria", chave, nova,
      );
      const iguais = this.#banco.todos<{ id: number; descricao: string }>(
        "SELECT id, descricao FROM transacoes WHERE origem = 'banco' AND id <> ?", id,
      ).filter((t) => assunto(t.descricao) === chave);
      for (const t of iguais) this.#banco.rodar("UPDATE transacoes SET categoria = ? WHERE id = ?", nova, t.id);
      return { descricao: gasto.descricao, mudou: iguais.length + 1 };
    });
  }

  informarSaldo(centavos: number, agora: number): void {
    const { ultimaTransacao, ultimoGuardado } = this.#banco.um<{ ultimaTransacao: number; ultimoGuardado: number }>(
      `SELECT (SELECT coalesce(max(id), 0) FROM transacoes) AS ultimaTransacao,
              (SELECT coalesce(max(id), 0) FROM guardados) AS ultimoGuardado`,
    )!;
    const saldo: Saldo = { centavos, dia: this.#tempo.dia(agora), ultimaTransacao, ultimoGuardado };
    this.#banco.gravar("saldo", JSON.stringify(saldo));
  }

  definirLimite(categoria: string, centavos: number): void {
    this.#banco.rodar(
      "INSERT INTO limites VALUES (?, ?) ON CONFLICT (categoria) DO UPDATE SET centavos = excluded.centavos",
      this.#categoria(categoria), centavos,
    );
  }

  definirDiaDoPagamento(dia: number): void {
    this.#banco.gravar("dia_do_pagamento", String(dia));
  }

  /** Conta mensal. Se o dia já passou neste mês, a primeira que falta é a do mês que vem. */
  criarConta(nome: string, centavos: number, dia: number, agora: number): number {
    const hoje = this.#tempo.dia(agora);
    const [ano, mes] = [Number(hoje.slice(0, 4)), Number(hoje.slice(5, 7))];
    const jaPassou = diaDoMes(ano, mes, dia) < hoje;
    const pagaAte = diaDoMes(ano, jaPassou ? mes : mes - 1, 1).slice(0, 7);
    return this.#banco.rodar(
      "INSERT INTO contas (nome, centavos, dia, paga_ate) VALUES (?, ?, ?, ?)", nome, centavos, dia, pagaAte,
    ).id;
  }

  apagarConta(id: number): boolean {
    return this.#banco.rodar("DELETE FROM contas WHERE id = ?", id).mudou > 0;
  }

  pagarConta(id: number, agora: number): Conta | undefined {
    return this.#banco.transacao(() => {
      const conta = this.#banco.um<Conta>("SELECT * FROM contas WHERE id = ?", id);
      if (!conta) return undefined;
      const mes = vencimento(conta).slice(0, 7);
      this.#banco.rodar("UPDATE contas SET paga_ate = ? WHERE id = ?", mes, id);
      // Com o banco ligado, o gasto chega pelo extrato.
      if (!this.bancoLigado()) this.registrarGasto(conta.centavos, "Contas fixas", conta.nome, agora);
      return conta;
    });
  }

  // Metas: só anotação, quem guarda o dinheiro é ele

  metas(): Meta[] {
    return this.#banco.todos(
      `SELECT m.id, m.nome, m.alvo, m.ate, m.inicial + coalesce(sum(g.centavos), 0) AS guardado
         FROM metas m LEFT JOIN guardados g ON g.meta = m.id
        GROUP BY m.id ORDER BY m.ate IS NULL, m.ate, m.id`,
    );
  }

  /** Cria a meta ou, se já existe uma com esse nome, troca o valor e o prazo. `guardado` corrige o total sem mexer no valor livre. */
  definirMeta(nome: string, alvo: number, ate: string | null, guardado: number | null): number {
    return this.#banco.transacao(() => {
      const antiga = this.metas().find((m) => simples(m.nome) === simples(nome));
      if (!antiga) return this.#banco.rodar("INSERT INTO metas (nome, alvo, inicial, ate) VALUES (?, ?, ?, ?)", nome, alvo, guardado ?? 0, ate).id;
      this.#banco.rodar(
        "UPDATE metas SET alvo = ?, ate = ?, inicial = inicial + ? WHERE id = ?",
        alvo, ate, (guardado ?? antiga.guardado) - antiga.guardado, antiga.id,
      );
      return antiga.id;
    });
  }

  /** Dinheiro que saiu da conta para a meta; negativo quando ele pega de volta. Devolve como ela ficou. */
  guardarNaMeta(id: number, centavos: number, agora: number): Meta | undefined {
    return this.#banco.transacao(() => {
      if (!this.metas().some((m) => m.id === id)) return undefined;
      this.#banco.rodar("INSERT INTO guardados (meta, centavos, quando) VALUES (?, ?, ?)", id, centavos, agora);
      return this.metas().find((m) => m.id === id);
    });
  }

  apagarMeta(id: number): boolean {
    return this.#banco.rodar("DELETE FROM metas WHERE id = ?", id).mudou > 0;
  }

  // Extrato do banco

  bancoLigado(): boolean {
    return this.#banco.um("SELECT 1 FROM contas_banco") !== undefined;
  }

  contasNoBanco(): ContaNoBanco[] {
    return this.#banco.todos("SELECT * FROM contas_banco ORDER BY tipo = 'cartao', nome, id");
  }

  /**
   * Troca a cópia do extrato, de um momento em diante. O gasto que ele já tinha contado vira o do
   * banco, com o nome e a categoria que ele deu, em vez de aparecer duas vezes.
   */
  receberDoBanco(contas: ContaNoBanco[], gastos: GastoNoBanco[], desde: number): void {
    this.#banco.transacao(() => {
      this.#banco.rodar("DELETE FROM contas_banco");
      for (const c of contas) {
        this.#banco.rodar("INSERT INTO contas_banco VALUES (?, ?, ?, ?, ?, ?)", c.id, c.nome, c.tipo, c.centavos, c.vence, c.atualizada_em);
      }

      const vieram = new Set(gastos.map((g) => g.externo));
      const aqui = this.#banco.todos<{ id: number; externo: string }>(
        "SELECT id, externo FROM transacoes WHERE origem = 'banco' AND quando >= ?", desde,
      );
      // Lançamento pendente troca de número quando o banco confirma: solta o velho para o novo achar.
      for (const { id, externo } of aqui) {
        if (!vieram.has(externo)) this.#banco.rodar("UPDATE transacoes SET externo = NULL, origem = 'solto' WHERE id = ?", id);
      }
      for (const g of gastos) this.#receberGasto(g);
      this.#banco.rodar("DELETE FROM transacoes WHERE origem = 'solto'");
    });
  }

  #receberGasto(g: GastoNoBanco): void {
    const { mudou } = this.#banco.rodar("UPDATE transacoes SET centavos = ?, quando = ? WHERE externo = ?", g.centavos, g.quando, g.externo);
    if (mudou) return;
    const mesmo = this.#banco.um<{ id: number }>(
      `SELECT id FROM transacoes WHERE externo IS NULL AND origem IN ('conversa', 'solto') AND centavos = ? AND abs(quando - ?) <= ?
        ORDER BY abs(quando - ?), id LIMIT 1`,
      g.centavos, g.quando, FOLGA_DO_LANCAMENTO, g.quando,
    );
    if (mesmo) {
      this.#banco.rodar("UPDATE transacoes SET origem = 'banco', externo = ?, quando = ? WHERE id = ?", g.externo, g.quando, mesmo.id);
      return;
    }
    const conta = this.#contaPagaPor(g);
    if (conta) this.#banco.rodar("UPDATE contas SET paga_ate = ? WHERE id = ?", conta.mes, conta.id);
    this.#banco.rodar(
      "INSERT INTO transacoes (origem, descricao, categoria, centavos, quando, externo) VALUES ('banco', ?, ?, ?, ?, ?)",
      g.descricao, conta ? "Contas fixas" : this.#categoriaDe(g), g.centavos, g.quando, g.externo,
    );
  }

  /**
   * Conta mensal que este gasto quitou, e de que mês: mesmo valor, perto do vencimento. A que falta
   * pagar vem antes; depois, a que ele já tinha dado por paga e só agora o banco lançou.
   */
  #contaPagaPor(g: GastoNoBanco): { id: number; mes: string } | undefined {
    const dia = this.#tempo.dia(g.quando);
    const contas = this.#banco.todos<Conta>("SELECT * FROM contas WHERE centavos = ? ORDER BY id", g.centavos);
    return [...contas.map((c) => ({ id: c.id, vence: vencimento(c) })), ...contas.map((c) => ({ id: c.id, vence: vencimento(c, 0) }))]
      .filter(({ vence }) => dia >= somarDias(vence, -10) && dia <= somarDias(vence, 5))
      .map(({ id, vence }) => ({ id, mes: vence.slice(0, 7) }))[0];
  }

  #categoriaDe(g: GastoNoBanco): string {
    const aprendida = this.#banco.um<{ categoria: string }>("SELECT categoria FROM categorias WHERE chave = ?", assunto(g.descricao));
    return aprendida?.categoria ?? this.#categoria(adivinhar(g.descricao) ?? "Outros");
  }

  /** Apaga a cópia do extrato. O que ele contou e o banco ainda não tinha lançado continua. */
  esquecerBanco(): void {
    this.#banco.transacao(() => {
      this.#banco.rodar("DELETE FROM contas_banco");
      this.#banco.rodar("DELETE FROM transacoes WHERE origem = 'banco'");
    });
  }

  ultimosGastos(limite = 10): { id: number; descricao: string; categoria: string; centavos: number; quando: number }[] {
    return this.#banco.todos("SELECT * FROM transacoes ORDER BY quando DESC, id DESC LIMIT ?", limite);
  }

  resumo(agora: number) {
    const hoje = this.#tempo.dia(agora);
    const pagamento = this.#proximoPagamento(hoje);
    const contas = this.#banco.todos<Conta>("SELECT * FROM contas")
      .map((c) => ({ id: c.id, nome: c.nome, centavos: c.centavos, vence: vencimento(c) }))
      .sort((a, b) => a.vence.localeCompare(b.vence) || a.id - b.id);

    const inicioDoMes = this.#tempo.inicioDoDia(`${hoje.slice(0, 7)}-01`);
    const categorias = this.#banco.todos<{ categoria: string; gasto: number; limite: number | null }>(
      `SELECT categoria, coalesce(sum(gasto), 0) AS gasto, max(limite) AS limite FROM (
         SELECT categoria, centavos AS gasto, NULL AS limite FROM transacoes WHERE quando >= ?
         UNION ALL SELECT categoria, NULL, centavos FROM limites
       ) GROUP BY categoria ORDER BY gasto DESC, categoria`,
      inicioDoMes,
    );

    const banco = this.contasNoBanco();
    const correntes = banco.filter((c) => c.tipo === "corrente");
    const saldo = banco.length ? this.#saldoNoBanco(correntes) : this.#saldoInformado();
    const faturas = banco.filter((c) => c.tipo === "cartao" && c.centavos > 0 && (c.vence === null || c.vence <= pagamento));
    const livre = saldo && saldo.centavos
      - contas.filter((c) => c.vence <= pagamento).reduce((soma, c) => soma + c.centavos, 0)
      - faturas.reduce((soma, c) => soma + c.centavos, 0);
    const dias = diasEntre(hoje, pagamento) + 1;
    return {
      mes: hoje.slice(0, 7),
      pagamento,
      livre: livre ?? null,
      porDia: livre == null ? null : Math.max(0, Math.floor(livre / dias)),
      saldoDe: saldo?.dia ?? null,
      gasto: categorias.reduce((soma, c) => soma + c.gasto, 0),
      categorias,
      contas,
      metas: this.metas().map((m) => ({ ...m, porMes: porMes(m, hoje) })),
      banco: banco.map(({ id, nome, tipo, centavos, vence, atualizada_em }) => ({ id, nome, tipo, centavos, vence, atualizadaEm: atualizada_em })),
    };
  }

  /** O que saiu num dia, para a mensagem da noite. */
  gastoNoDia(dia: string): number {
    return this.#banco.um<{ total: number }>(
      "SELECT coalesce(sum(centavos), 0) AS total FROM transacoes WHERE quando >= ? AND quando < ?",
      this.#tempo.inicioDoDia(dia), this.#tempo.inicioDoDia(somarDias(dia, 1)),
    )!.total;
  }

  estourados(agora: number): { categoria: string; excesso: number }[] {
    return this.resumo(agora).categorias
      .filter((c) => c.limite !== null && c.gasto > c.limite)
      .map((c) => ({ categoria: c.categoria, excesso: c.gasto - c.limite! }));
  }

  /** O que ele disse ter, menos o que gastou depois: anotação atrasada já estava descontada no banco. */
  #saldoInformado(): { centavos: number; dia: string } | undefined {
    const texto = this.#banco.ler("saldo");
    if (!texto) return undefined;
    const saldo = JSON.parse(texto) as Saldo;
    const { total } = this.#banco.um<{ total: number }>(
      `SELECT (SELECT coalesce(sum(centavos), 0) FROM transacoes WHERE id > ? AND quando >= ?)
            + (SELECT coalesce(sum(centavos), 0) FROM guardados WHERE id > ?) AS total`,
      saldo.ultimaTransacao, this.#tempo.inicioDoDia(saldo.dia), saldo.ultimoGuardado ?? 0,
    )!;
    return { centavos: saldo.centavos - total, dia: saldo.dia };
  }

  /** O saldo das contas, menos o que ele contou depois da última leitura e o banco ainda não mostrou. */
  #saldoNoBanco(correntes: ContaNoBanco[]): { centavos: number; dia: string } | undefined {
    if (!correntes.length) return undefined;
    const lido = Math.min(...correntes.map((c) => c.atualizada_em));
    const { total } = this.#banco.um<{ total: number }>(
      `SELECT (SELECT coalesce(sum(centavos), 0) FROM transacoes WHERE origem = 'conversa' AND quando > ?)
            + (SELECT coalesce(sum(centavos), 0) FROM guardados WHERE quando > ?) AS total`,
      lido, lido,
    )!;
    return { centavos: correntes.reduce((soma, c) => soma + c.centavos, 0) - total, dia: this.#tempo.dia(lido) };
  }

  #proximoPagamento(hoje: string): string {
    const dia = Number(this.#banco.ler("dia_do_pagamento") ?? DIA_DO_PAGAMENTO);
    const [ano, mes] = [Number(hoje.slice(0, 4)), Number(hoje.slice(5, 7))];
    const deste = diaDoMes(ano, mes, dia);
    return deste > hoje ? deste : diaDoMes(ano, mes + 1, dia);
  }

  /** Reaproveita a grafia que já existe: "ifood" e "iFood" são a mesma categoria. */
  #categoria(nome: string): string {
    const existentes = this.#banco.todos<{ categoria: string }>(
      "SELECT categoria FROM limites UNION SELECT categoria FROM transacoes",
    );
    return existentes.find((e) => simples(e.categoria) === simples(nome))?.categoria ?? nome;
  }
}

/** Vencimento da próxima parcela; com 0 meses à frente, o da última paga. */
function vencimento(conta: Conta, mesesDepois = 1): string {
  return diaDoMes(Number(conta.paga_ate.slice(0, 4)), Number(conta.paga_ate.slice(5, 7)) + mesesDepois, conta.dia);
}

/** Quanto guardar por mês para chegar no prazo, em reais inteiros. Sem prazo, vencida ou completa, não há conta a fazer. */
function porMes({ alvo, guardado, ate }: Meta, hoje: string): number | null {
  if (!ate || ate < hoje || guardado >= alvo) return null;
  const meses = (Number(ate.slice(0, 4)) - Number(hoje.slice(0, 4))) * 12 + Number(ate.slice(5, 7)) - Number(hoje.slice(5, 7));
  return Math.ceil((alvo - guardado) / Math.max(1, meses) / 100) * 100;
}

/** 164050 vira "R$ 1.640,50"; valor redondo fica sem os centavos. */
export function reais(centavos: number): string {
  const redondo = centavos % 100 === 0;
  return (centavos / 100).toLocaleString("pt-BR", {
    style: "currency", currency: "BRL", minimumFractionDigits: redondo ? 0 : 2, maximumFractionDigits: 2,
  }).replace(/\u00a0/g, " ");
}
