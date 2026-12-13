# Segurança

## Relatar um problema

Para falhas de segurança, use o relato privado de vulnerabilidades do GitHub (aba Security do repositório), e não uma issue pública. Para os demais problemas, abra uma issue.

Nunca inclua em um relato: arquivo de certificado, senha, `config-local.json`, XML de notas reais ou dados de clientes.

## Como conferir o que você instala

- Cada versão tem uma tag (`vX.Y.Z`) e o arquivo `dist/SHA256SUMS`.
- A skill de instalação fixa a versão e o SHA-256 do arquivo do app, e manda parar se o arquivo baixado não conferir.
- As dependências do motor têm versão exata e `package-lock.json`.

## O que o app toca

- Lê o certificado A1 no caminho que você escolheu.
- Grava só dentro da pasta do motor.
- Fala com `sefin.nfse.gov.br`, `adn.nfse.gov.br` e os equivalentes de Produção Restrita. A consulta de CEP a terceiros, que a biblioteca oferece, fica desligada.
