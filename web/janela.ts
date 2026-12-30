/** A janela do atalho no PC não dá nenhum poder à página: ela só escuta o título, e este título pede para sumir. */
const FECHAR = "Capri: fechar";
const NORMAL = document.title;

export function fecharJanela(): void {
  document.title = FECHAR;
  setTimeout(() => { document.title = NORMAL; }, 200);
}
