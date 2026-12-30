#!/bin/sh
# Instala ou atualiza a Capri em um servidor com Docker. Pode rodar de novo quando quiser.
set -eu
cd "$(dirname "$0")"

if ! docker compose version >/dev/null 2>&1; then
  echo "Falta o Docker com o Compose: https://docs.docker.com/engine/install/" >&2
  exit 1
fi

umask 077
if [ ! -f .env ]; then
  printf 'Domínio que já aponta para este servidor (ex.: capri.exemplo.com): '
  read -r dominio
  case "$dominio" in
    ''|*/*|*:*|*' '*) echo "Só o domínio, sem https:// e sem barra." >&2; exit 1 ;;
  esac
  echo "CAPRI_DOMINIO=$dominio" > .env
fi

if [ ! -f capri.env ]; then
  printf 'Chave da API do Claude (não aparece na tela; Enter para deixar para depois): '
  [ -t 0 ] && stty -echo
  read -r chave || chave=''
  [ -t 0 ] && stty echo
  echo
  printf 'ANTHROPIC_API_KEY=%s\nCAPRI_MODELO=claude-opus-5-6\nCAPRI_TETO_USD=10\nCAPRI_FUSO=America/Sao_Paulo\n' "$chave" > capri.env
  nova=sim
fi

docker compose up -d --build --wait
[ "${nova:-}" = sim ] && docker compose exec -T capri npm run --silent convite
echo "No ar. Para mudar modelo, teto ou chave: edite capri.env e rode ./instalar.sh de novo."
