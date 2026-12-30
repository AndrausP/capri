# Capri

Assistente pessoal de uma pessoa só. Aplicativo web instalável (PWA) com um servidor próprio, que conversa pela API do Claude, cuida de agenda, tarefas, lembretes e dinheiro, e avisa por push.

## Ver funcionando

Precisa do Node 24 ou mais novo.

```sh
npm ci --ignore-scripts
npm run build
npm run demo      # http://localhost:8788/demo, com dados inventados, sem API e sem gravar nada
```

## Usar de verdade neste computador

1. Crie uma chave em <https://platform.claude.com> e rode `npm run chave`. O comando pede a chave sem mostrá-la, o modelo e o teto do mês, confere com a API sem gastar nada e grava em `~/.capri/capri.env`. Os dados ficam na mesma pasta, fora do projeto. A conferência não olha o saldo da conta.
2. `npm run build` e `npm start`.
3. Abra o convite que aparece no terminal e crie a passkey.

Sem a chave o aplicativo abre, mas ela não conversa. Outro aparelho entra com um convite novo: `npm run convite`.

## Colocar no ar

O iPhone só aceita instalar, passkey e push em endereço HTTPS. Em um servidor com Docker e um domínio apontando para ele, com as portas 80 e 443 abertas:

```sh
./instalar.sh
```

Ele pergunta o domínio e a chave, sobe o aplicativo com certificado e mostra o convite. No iPhone: abra o convite no Safari, crie a passkey, use Compartilhar > Adicionar à Tela de Início, abra pelo ícone e ligue os avisos em Puxões.

A passkey fica presa ao domínio: trocar de domínio exige um convite novo.

## Google Agenda e banco

As duas ligações são opcionais e se fazem no aplicativo, em Puxões > Ligações. As chaves ficam no banco de dados do servidor.

**Google Agenda.** No Google Cloud, ative a Google Calendar API e crie um cliente OAuth do tipo Aplicativo da Web com o endereço de retorno que a tela mostra (`<endereço>/api/google/volta`). Publique o aplicativo OAuth: em modo de teste o acesso vence em 7 dias. A permissão pedida é `calendar.events.owned`, só os eventos das agendas da própria pessoa.

**Banco, pelo Pluggy.** Em <https://meu.pluggy.ai>, autorize os bancos, abra Acesso à API, ative e selecione as conexões. Copie para a tela o Client ID, o Client Secret e o `itemId` de cada banco. O servidor só lê saldo, fatura e extrato; os dados são atualizados pelo Pluggy a cada 24 horas e o Client Secret vale 180 dias.

## Fotos, arquivos e voz

Na conversa dá para mandar foto, PDF e arquivo de texto pelo clipe, colando ou, no computador, arrastando. Na barra do Windows, só colando.

- Até 5 por mensagem e 5 MB cada; texto puro, até 256 KB. Planilha do Excel e documento do Word não são lidos: exporte em PDF ou CSV.
- A foto é reduzida no próprio aparelho antes de subir, sem localização nem dados da câmera.
- O conteúdo vai para a API do Claude quando a mensagem é respondida e quando ela reabre um anexo antigo. Isso conta no teto do mês.
- O arquivo fica no banco do servidor por 30 dias; depois só o nome permanece. Dá para apagar antes, tocando no anexo.
- Enquanto há um arquivo à vista, ela não pode apagar nada, e a memória guardada nesse momento mostra que veio de um arquivo.

O botão de som na conversa lê as respostas em voz alta, só com vozes instaladas no aparelho: o texto não vai para um serviço de voz. Para falar em vez de digitar, use o ditado do teclado (microfone do teclado no iPhone, Windows + H no Windows): a API do Claude não recebe áudio.

## Atalho no Windows

`atalho/` é um programa pequeno, em Tauri, que abre a página `/atalho` do servidor por cima de qualquer janela com Ctrl + Espaço. Compila com Docker, sem instalar Rust:

```sh
cd atalho
docker build --output pronto .
```

Deixe `Capri.exe` e `WebView2Loader.dll` na mesma pasta e abra o `Capri.exe`. Na primeira vez ele pede o endereço do servidor, que precisa ser HTTPS ou `localhost`. O ícone perto do relógio troca o atalho do teclado e o endereço, liga a abertura com o Windows e encerra o programa.

- Ctrl + Espaço vale para o Windows inteiro e tira essa tecla do autocompletar do VS Code e do Visual Studio. As alternativas são Ctrl + Shift + Espaço e Alt + Espaço.
- O executável não é assinado: o SmartScreen avisa na primeira vez, e um computador de empresa pode bloquear.
- O programa guarda só o endereço e a tecla escolhida. O login fica no perfil do WebView2, e a página não tem acesso a nenhum comando do Tauri.

## Configuração

Lida do ambiente ou de `capri.env`.

| Variável | Padrão | Para que serve |
|---|---|---|
| `ANTHROPIC_API_KEY` | | Chave da API do Claude, cobrada por uso |
| `CAPRI_MODELO` | `claude-opus-5-6` | Também aceita `claude-sonnet-5-6` e `claude-haiku-5-5` |
| `CAPRI_TETO_USD` | `10` | Gasto máximo com IA por mês; ao bater, ela para de responder e os lembretes continuam |
| `CAPRI_ENDERECO` | `http://localhost:8787` | Endereço que aparece no navegador |
| `CAPRI_PORTA` | `8787` | Porta do servidor |
| `CAPRI_ESCUTA` | `127.0.0.1` | Interface de rede |
| `CAPRI_PASTA` | `~/.capri` | Banco, cópias e `capri.env` |
| `CAPRI_FUSO` | `America/Sao_Paulo` | Fuso horário |

## Como é por dentro

- `core/`: tudo o que ela sabe fazer, sem saber de tela nem de rede. Um canal novo entra por aqui.
- `servidor/`: login por passkey, API, push e a rotina que cria avisos e copia o banco.
- `web/`: as telas, em React.
- `atalho/`: a barra do Windows, em Rust. Não faz parte da imagem do servidor.
- `testes/`: `npm test`. A API do Claude é simulada.
- `anterior-python/`: a primeira versão, guardada para consulta.

Durante o desenvolvimento, `npm run dev` recompila as telas a cada mudança e o servidor as entrega.

## Regras que o código garante

- Compromisso só entra, muda ou sai da agenda depois do toque no cartão.
- Não existe ferramenta que paga ou transfere dinheiro, e do Pluggy só se usam consultas.
- Um usuário, cadastro só com convite de uso único que vale 1 hora.
- No máximo 5 avisos por dia e silêncio das 23h às 8h. Lembrete pedido e compromisso marcado passam do limite do dia; só compromisso e lembrete com autorização furam o silêncio.
- Meta de dinheiro é só anotação: guardar tira do valor livre e não conta como gasto, mas não move dinheiro. Apagar a meta não devolve o valor.
- O resumo da manhã e o da noite (às 21h, ou uma hora antes do silêncio, se ele começar mais cedo) são texto fixo, sem uso do modelo. O da noite não sai em dia sem nada para contar.
- A resposta da API nunca fica no cache do aparelho.

## Cópias

O servidor guarda uma por dia em `copias/`, sete no total. Elas ficam no mesmo disco e **não são criptografadas**: contêm tudo o que está no banco, inclusive as chaves do Google e do Pluggy.

Para guardar fora do servidor, há dois caminhos em Puxões > Ligações, os dois com o arquivo `.capri` criptografado (AES-256-GCM) antes de sair:

- **Cópia todo dia**: envio automático para um balde compatível com S3 (Cloudflare R2, Backblaze B2, AWS S3). Informe o endereço com o nome do balde, a chave e a senha da cópia; a primeira vai na hora, para testar. O nome gira pelo dia do mês (`capri-dia-01.capri` a `capri-dia-31.capri`), então fica um mês guardado. Falhou, tenta de novo a cada hora; passou de dois dias sem cópia, chega um aviso.
- **Cópia na mão**: baixa o arquivo com a senha escolhida na hora.

Sem a senha não há como abrir a cópia: guarde-a fora do servidor. Use uma chave que só valha nesse balde (no R2, "Object Read & Write" restrita a ele; no B2, "Write Only"). A senha e a chave do balde ficam no banco do servidor, como as outras ligações. No B2, marque no balde para manter só a última versão de cada arquivo.

Para restaurar, com o servidor parado:

```sh
npm run restaurar -- capri-AAAA-MM-DD.capri
```

O comando pede a senha da cópia sem mostrá-la. Com a senha errada, nada é alterado.

No servidor com Docker, na pasta do projeto:

```sh
docker compose stop capri
docker compose run --rm -v "$PWD/capri-AAAA-MM-DD.capri:/copia.capri:ro" capri npm run restaurar -- /copia.capri
docker compose up -d
```

O banco que estava no lugar é mantido ao lado, com `.antes-de-restaurar` no nome.
