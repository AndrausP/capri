import { simples } from "./texto.ts";

/** Palpite pelo nome que aparece no extrato. A primeira que bate vale; o que ele corrigir vale mais. */
const PISTAS: [categoria: string, pista: RegExp][] = [
  ["Delivery", /\b(ifood|ifd|rappi|ze delivery|aiqfome|uber ?eats)\b/],
  ["Assinaturas", /\b(netflix|spotify|youtube|google one|icloud|apple com|prime video|amazon prime|disney|hbo|max com|deezer|openai|chatgpt|anthropic|claude|github|steam|playstation|xbox|globoplay)\b/],
  ["Transporte", /\b(uber|99 ?app|99 ?pop|99 ?taxi|cabify|metro|cptm|bilhete unico|sptrans|sem parar|conectcar|veloe|estacionamento|estapar)\b/],
  ["Moto", /\b(posto|combustivel|gasolina|shell|ipiranga|petrobras|moto|motos|yamaha|honda|oficina|pneus?)\b/],
  ["Mercado", /\b(mercado(?! ?(pago|livre))|supermercados?|hortifruti|atacad\w*|assai|carrefour|pao de acucar|extra|dia brasil|sacolao|acougue|padaria|panificadora)\b/],
  ["Saúde", /\b(farmacia|drogaria|drogasil|droga raia|raia|pague menos|hospital|clinica|laboratorio|odonto\w*|dentista|unimed|academia|smart ?fit|gympass|wellhub)\b/],
  ["Casa", /\b(aluguel|condominio|enel|sabesp|comgas|cpfl|cemig|light|copel|energia|vivo|claro|tim|internet)\b/],
  ["Comida fora", /\b(restaurante|lanchonete|burg\w*|mc ?donald\w*|bk brasil|subway|pizza\w*|sushi|bar|cafe|cafeteria|starbucks|sorvet\w*|acai|churrasc\w*)\b/],
  ["Compras", /\b(mercado ?livre|amazon|shopee|shein|aliexpress|magalu|magazine|americanas|kabum|renner|riachuelo|cea)\b/],
  ["Lazer", /\b(cinema|cinemark|ingresso\w*|sympla|eventim|teatro|show)\b/],
];

/** Pagar a fatura move dinheiro da conta para o cartão: as compras dela já foram contadas uma a uma. */
const FATURA = /\b(pagamento|pagto|pgto|pag) (de |da |do )?(fatura|cartao)|\bfatura (de |do )?cartao\b/;
/** Dinheiro que ele guardou, não que gastou. */
const GUARDADO = /\b(aplicacao|rdb|cdb|tesouro direto|poupanca|caixinha|cofrinho|dinheiro guardado)\b/;

function limpar(descricao: string): string {
  return simples(descricao).replace(/[^a-z0-9]+/g, " ").trim();
}

export function adivinhar(descricao: string): string | undefined {
  const texto = limpar(descricao);
  return PISTAS.find(([, pista]) => pista.test(texto))?.[0];
}

export function naoEhGasto(descricao: string): boolean {
  const texto = limpar(descricao);
  return FATURA.test(texto) || GUARDADO.test(texto);
}

/** O estabelecimento sem o que muda a cada compra: número de parcela, data e código. */
export function assunto(descricao: string): string {
  return limpar(descricao).replace(/\b\w*\d\w*\b/g, " ").replace(/\s+/g, " ").trim();
}
