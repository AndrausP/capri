"""Uso: `capri` inicia a assistente; `capri configurar` prepara o bot e as credenciais."""
from __future__ import annotations

import argparse
import asyncio
import contextlib
import logging
from datetime import datetime, timezone

from anthropic import AsyncAnthropic

from . import configurar
from .app import App
from .banco import Banco
from .canais.telegram import ApiTelegram, Telegram
from .cerebro import Cerebro
from .config import Config, ErroConfig, carregar, pasta_padrao


def agora() -> datetime:
    return datetime.now(timezone.utc)


async def rodar(config: Config) -> None:
    banco = Banco(config.dados / "capri.db")
    api = ApiTelegram(config.telegram_token)
    try:
        canal = Telegram(api, config.telegram_usuario, banco)
        async with AsyncAnthropic(api_key=config.chave_api) as cliente:
            cerebro = Cerebro(config, banco, cliente, agora)
            logging.info("no ar com %s", config.modelo)
            await App(config, banco, canal, cerebro, agora).rodar()
    finally:
        await api.fechar()
        banco.fechar()


def main() -> None:
    analisador = argparse.ArgumentParser(prog="capri", description=__doc__)
    analisador.add_argument("comando", nargs="?", choices=["rodar", "configurar"], default="rodar")
    comando = analisador.parse_args().comando

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    # Em INFO, o cliente HTTP registra a URL, e a do Telegram contém o token.
    for nome in ("httpx2", "httpcore2", "httpx", "httpcore", "anthropic"):
        logging.getLogger(nome).setLevel(logging.WARNING)

    with contextlib.suppress(KeyboardInterrupt):
        if comando == "configurar":
            configurar.executar(pasta_padrao())
            return
        try:
            config = carregar()
        except ErroConfig as erro:
            raise SystemExit(str(erro)) from None
        asyncio.run(rodar(config))


if __name__ == "__main__":
    main()
