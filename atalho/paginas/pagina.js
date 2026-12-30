const busca = new URLSearchParams(location.search);
const falas = {
  "novo": ["Onde eu moro?", "Cola aqui o endereço do meu servidor, o mesmo que tu abre no celular."],
  "trocar": ["Mudei de casa?", "Cola o endereço novo do meu servidor."],
  "invalido": ["Esse endereço não serve", "Precisa ser HTTPS, tipo capri.teudominio.com."],
  "sem-resposta": ["Não consegui falar com o servidor", "Confere a internet e o endereço, e tenta de novo."],
  "tecla-ocupada": ["Esse atalho já tem dono", "Outro programa usa essas teclas. Escolhe outras no ícone da Capri, perto do relógio."],
};
const [titulo, texto] = falas[busca.get("motivo")] ?? falas.novo;
document.querySelector("h1").textContent = titulo;
document.querySelector("p").textContent = texto;
const campo = document.querySelector("input");
campo.value = busca.get("servidor") ?? "";

/** O título é o único canal da página com o programa. Limpar antes faz o mesmo pedido valer duas vezes. */
function pedir(pedido) {
  document.title = "";
  setTimeout(() => { document.title = `Capri: ${pedido}`; }, 30);
}
const focar = () => campo.focus();
focar();
addEventListener("focus", focar);
document.querySelector("form").addEventListener("submit", (e) => {
  e.preventDefault();
  pedir(`ligar ${campo.value.trim()}`);
});
document.querySelector("#fechar").addEventListener("click", () => pedir("fechar"));
addEventListener("keydown", (e) => { if (e.key === "Escape") pedir("fechar"); });
