"""Assistente de configuração: valida o bot, descobre o ID do usuário e grava `config.env`."""
from __future__ import annotations

import asyncio
import secrets
from getpass import getpass
from pathlib import Path

from .canais import ErroCanal
from .canais.telegram import ApiTelegram
from .config import gravar_arquivo, ler_arquivo

# Preço em dólares por milhão de tokens (entrada / saída), conferido em 12/2026.
MODELOS = {
    "1": ("claude-haiku-5-5", "mais barato, 0,10 / 0,50"),
    "2": ("claude-sonnet-5-6", "intermediário, 2 / 10"),
    "3": ("claude-opus-5-6", "mais capaz, 4 / 20"),
}


async def parear(api: ApiTelegram, codigo: str) -> int:
    """Espera a mensagem `/start <codigo>` em conversa privada e devolve o ID de quem mandou."""
    offset = 0
    while True:
        for novidade in await api.chamar(
            "getUpdates", offset=offset, timeout=50, allowed_updates=["message"]
        ):
            offset = novidade["update_id"] + 1
            mensagem = novidade.get("message") or {}
            privada = mensagem.get("chat", {}).get("type") == "private"
            if privada and mensagem.get("text") == f"/start {codigo}":
                await api.chamar("getUpdates", offset=offset, timeout=0)  # marca como lida
                await api.chamar("sendMessage", chat_id=mensagem["from"]["id"], text="Pareado.")
                return mensagem["from"]["id"]


def _perguntar_segredo(rotulo: str, atual: str | None) -> str:
    dica = " (Enter mantém o atual)" if atual else ""
    return getpass(f"{rotulo}{dica}: ").strip() or atual or ""


def _perguntar_modelo() -> str:
    print("\nModelo (US$ por milhão de tokens, entrada / saída):")
    for opcao, (modelo, descricao) in MODELOS.items():
        print(f"  {opcao}) {modelo}: {descricao}")
    while (escolha := input("Escolha 1, 2 ou 3: ").strip()) not in MODELOS:
        pass
    return MODELOS[escolha][0]


async def configurar(pasta: Path) -> None:
    caminho = pasta / "config.env"
    valores = ler_arquivo(caminho)

    print("No Telegram, fale com @BotFather, mande /newbot e copie o token. O que você colar não aparece.")
    token = _perguntar_segredo("Token do bot", valores.get("CAPRI_TELEGRAM_TOKEN"))
    api = ApiTelegram(token)
    try:
        bot = await api.chamar("getMe")
        codigo = secrets.token_hex(4)
        print(f"\nAbra https://t.me/{bot['username']}?start={codigo} e toque em Iniciar.")
        print("Aguardando...")
        usuario = await parear(api, codigo)
    except ErroCanal as erro:
        raise SystemExit(f"O Telegram recusou: {erro}") from None
    finally:
        await api.fechar()
    print(f"Pareado com o usuário {usuario}.\n")

    print("Crie uma chave em https://platform.claude.com (a API é cobrada à parte da assinatura).")
    chave = _perguntar_segredo("Chave da API da Anthropic", valores.get("ANTHROPIC_API_KEY"))

    valores |= {
        "CAPRI_TELEGRAM_TOKEN": token,
        "CAPRI_TELEGRAM_USUARIO": str(usuario),
        "CAPRI_MODELO": _perguntar_modelo(),
    }
    if chave:
        valores["ANTHROPIC_API_KEY"] = chave
    gravar_arquivo(caminho, valores)
    print(f"\nConfiguração gravada em {caminho}. Agora rode: capri")


def executar(pasta: Path) -> None:
    asyncio.run(configurar(pasta))
