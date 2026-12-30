# Capri

Assistente pessoal com memória e lembretes, acessível por mensageiro. Atende uma única pessoa. O canal atual é o Telegram.

## Primeiro uso

Requer [uv](https://docs.astral.sh/uv/).

```
uv sync
uv run capri configurar
uv run capri
```

`configurar` pede o token do bot (criado no @BotFather), descobre o ID do usuário por um link de pareamento, pede a chave da API da Anthropic e pergunta o modelo. O resultado fica em `~/.capri/config.env`, e o banco em `~/.capri/capri.db`, ambos fora desta pasta. Os dois contêm dados sensíveis.

Em máquina própria, dá para deixar a chave em branco e usar outra credencial:

```
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

## Configuração

Variável de ambiente vale mais que `config.env`.

| Variável | Obrigatória | Padrão |
|---|---|---|
| `CAPRI_TELEGRAM_TOKEN` | sim | |
| `CAPRI_TELEGRAM_USUARIO` | sim | |
| `CAPRI_MODELO` | sim | |
| `ANTHROPIC_API_KEY` | na nuvem | |
| `CAPRI_ESFORCO` | não | `low` |
| `CAPRI_FUSO` | não | `America/Sao_Paulo` |
| `CAPRI_LIMITE_DIARIO` | não | `200` chamadas à API por dia |
| `CAPRI_DADOS` | não | `~/.capri` |

## Como funciona

| Arquivo | Papel |
|---|---|
| `capri/app.py` | Dois laços: um atende mensagens, o outro entrega lembretes a cada 10 s |
| `capri/cerebro.py` | Laço do agente: modelo, ferramentas, resposta |
| `capri/ferramentas.py` | O que o modelo pode fazer: memórias, busca e lembretes |
| `capri/banco.py` | SQLite: conversa, memórias, lembretes, uso da API |
| `capri/canais/` | Contrato `Canal` e a implementação do Telegram |
| `capri/persona.md` | Personalidade e regras de conversa |

- A cada mensagem, o modelo recebe a persona, as memórias (até 200) e as últimas 30 a 59 mensagens. O que ficou para trás é alcançado pela ferramenta `buscar`.
- Lembrete é entregue sem passar pelo modelo, então funciona mesmo com a API fora do ar. Se o programa estiver parado na hora marcada, a entrega acontece quando ele voltar, com aviso de atraso.
- Uma queda no meio do atendimento ou da entrega pode repetir uma mensagem, mas não perdê-la.
- Só pode haver uma instância rodando por bot: o Telegram não aceita duas leituras simultâneas.
- Um canal novo implementa `Canal` e é escolhido em `capri/__main__.py`.

## Testes

```
uv run pytest
```

A API da Anthropic e o Telegram são simulados; os testes não gastam crédito.

## Docker

```
docker build -t capri .
docker run -d --name capri --restart unless-stopped -v capri-dados:/dados --env-file <arquivo> capri
```

O volume `/dados` guarda o banco e precisa ser persistente.
